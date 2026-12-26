import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { WorkThreadLink } from "@t3tools/contracts/fd/work-management";
import { namesAiTool } from "@t3tools/shared/fd/publishedNames";

/**
 * The comment Work posts on an item when a linked thread's run ends, and the one that follows when
 * the thread gets a pull request later. Pure, and built from facts only: an outcome, a pull request
 * and an error class. Nothing a model wrote is quoted, and the fixed words name no tool.
 */

export interface ThreadResultFacts {
  readonly threadId: ThreadId;
  readonly title: string;
  /** The run's terminal status; one this build does not know reads as stopped. */
  readonly status: string;
  readonly pullRequest: ThreadResultPullRequest | null;
  readonly errorClass: string | null;
}

export interface ThreadResultPullRequest {
  readonly number: number;
  readonly url: string;
}

type ResultShell = Pick<
  OrchestrationV2ThreadShell,
  | "activeRunId"
  | "archivedAt"
  | "activityRunStatus"
  | "pendingRuntimeRequest"
  | "linkedPullRequest"
  | "pullRequests"
>;

/** The link fields the rule reads; a stored link and a wire link both satisfy it. */
interface ResultLink {
  readonly origin?: string | null | undefined;
  readonly snapshot: { readonly mode?: string | undefined };
  readonly run: WorkThreadLink["run"];
}

const TITLE_MAX_CHARS = 120;
/** A mention, which would notify someone on GitHub or Jira under the owner's credential. */
const MENTION = /(?<![\w@])@[A-Za-z0-9]/;

/** An issue or pull request reference, which GitHub links and records on that other issue. */
const ISSUE_REFERENCE = /#\d/;

/**
 * The title as a comment may quote it, or null when it could mention someone, link another issue,
 * name a tool or break the line. Titles are usually written by a model.
 */
const quotableTitle = (title: string): string | null => {
  const text = title.trim();
  return text.length === 0 ||
    text.length > TITLE_MAX_CHARS ||
    MENTION.test(text) ||
    ISSUE_REFERENCE.test(text) ||
    namesAiTool(text) ||
    /["`\r\n]/.test(text)
    ? null
    : text;
};

const ERROR_CLASSES: Record<string, string> = {
  usage_limit: "a usage limit was reached",
  provider_error: "the service reported an error",
  transport_error: "the connection failed",
  permission_error: "a permission was refused",
  validation_error: "the request was not valid",
};

const outcome = (subject: string, { status, errorClass }: ThreadResultFacts): string => {
  switch (status) {
    case "completed":
      return `${subject} finished its run.`;
    case "failed": {
      const reason = errorClass === null ? undefined : ERROR_CLASSES[errorClass];
      return reason === undefined
        ? `${subject} failed before it finished.`
        : `${subject} failed before it finished: ${reason}.`;
    }
    case "cancelled":
      return `${subject} was cancelled before it finished.`;
    case "interrupted":
      return `${subject} was interrupted before it finished.`;
    case "rolled_back":
      return `${subject} was rolled back.`;
    default:
      return `${subject} stopped before it finished.`;
  }
};

const pullRequestLine = ({ number, url }: ThreadResultPullRequest) =>
  /^https?:\/\//.test(url) ? `Pull request #${number}: ${url}` : `Pull request #${number}.`;

/**
 * The sentence that ends a result comment and finds it again in the item's comments after a crash
 * between posting and recording. It holds the thread's id only, so it names no one.
 */
export const threadResultReference = (threadId: ThreadId) => `Foredeck thread ${threadId}, result.`;

/** The same for the later pull request comment. */
export const threadPullRequestReference = (threadId: ThreadId, number: number) =>
  `Foredeck thread ${threadId}, pull request #${number}.`;

export const threadResultComment = (facts: ThreadResultFacts): string => {
  const title = quotableTitle(facts.title);
  const subject = title === null ? "A linked thread" : `The thread "${title}"`;
  return [
    outcome(subject, facts),
    ...(facts.pullRequest === null ? [] : [pullRequestLine(facts.pullRequest)]),
    threadResultReference(facts.threadId),
  ].join(" ");
};

export const threadPullRequestComment = (
  facts: Pick<ThreadResultFacts, "threadId" | "title">,
  pullRequest: ThreadResultPullRequest,
): string => {
  const title = quotableTitle(facts.title);
  const subject = title === null ? "A linked thread" : `The thread "${title}"`;
  return [
    `${subject} now has a pull request.`,
    pullRequestLine(pullRequest),
    threadPullRequestReference(facts.threadId, pullRequest.number),
  ].join(" ");
};

/** The pull request a thread's result names: one linked to it, never a dismissed stack member. */
export const threadResultPullRequest = (shell: ResultShell): ThreadResultPullRequest | null => {
  const linked =
    shell.pullRequests?.find(
      (link) => link.source !== "stack" && link.source !== "stack-dismissed",
    ) ?? shell.linkedPullRequest;
  return linked == null ? null : { number: linked.number, url: linked.url };
};

/**
 * Whether nothing runs and nothing waits on the owner; a run ends on every turn of a thread. An
 * archived thread is put away, so it is never at rest for a comment.
 */
const threadAtRest = (shell: ResultShell): boolean =>
  (shell.archivedAt ?? null) === null &&
  shell.activeRunId === null &&
  (shell.activityRunStatus ?? null) === null &&
  shell.pendingRuntimeRequest === null;

/**
 * Whether a link still owes a comment: its result, or the one for a pull request that appeared
 * after a result that named none. Factory and Break down links owe nothing.
 * A run with no result record owes one only to the caller that just saw it end (`runEnded`): a
 * link stored before results existed carries such a run, and its history is never posted.
 */
export const threadResultDue = (
  link: ResultLink,
  shell: ResultShell,
  runEnded: boolean,
): boolean => {
  if (link.origin === "factory" || link.run === null || !threadAtRest(shell)) return false;
  // A Break down thread's result is its proposal, which the owner reviews in the thread.
  if (link.snapshot.mode === "breakdown") return false;
  const result = link.run.result;
  if (result === undefined) return runEnded;
  if (result.postedAt === undefined) return true;
  return (
    result.pullRequestNumber === undefined &&
    result.pullRequestComment?.postedAt === undefined &&
    threadResultPullRequest(shell) !== null
  );
};
