import type { FactoryDeliveryStatus } from "@t3tools/contracts/fd/factory";

import { carriesAiAttribution, namesAiTool } from "../git/publishedText.ts";
import { needsYou } from "../snapshot.ts";
import {
  type FactoryBlock,
  type FactoryDeliveryState,
  type FactoryEvent,
  leftCriteria,
} from "./state.ts";

/**
 * The Work comment a delivery's transition posts on its item, so a tracker shows what Factory
 * needs from the owner, or that the work is ready, without Foredeck open. Pure: the worker posts
 * what this returns once the step that made the transition is stored.
 */

/**
 * The statuses whose entry is announced. Cancelled is announced however it came, so each item's
 * last Factory comment says how its delivery ended. Running only when an unsettled block lifts by
 * itself, so the block's "needs you" is not the item's last word.
 */
export type FactoryCommentedStatus = Extract<
  FactoryDeliveryStatus,
  "blocked" | "waiting" | "approved" | "pr_open" | "cancelled" | "done" | "running"
>;

export interface FactoryTransitionComment {
  readonly status: FactoryCommentedStatus;
  readonly body: string;
}

/** A mention, which would notify someone on GitHub or Jira under the owner's credentials. */
const MENTION = /(?<![\w@])@(?=[A-Za-z0-9])/g;

/**
 * The text with each mention made inert by a zero-width space after its `@`, so a scoped package,
 * a decorator or an address stays readable and notifies no one.
 */
const inert = (text: string) => text.replace(MENTION, "@\u200b");

const publishable = (text: string) => !namesAiTool(text) && !carriesAiAttribution(text);

/**
 * The first of the texts that names no AI agent, model or provider and carries no attribution, else
 * `fixed`, which never does, with its mentions made inert. Each text drops more of the facts that
 * can bring those in: a quoted commit subject or branch, a review problem, an error tag, a
 * repository name in a URL.
 */
export const firstPublishable = (texts: ReadonlyArray<string>, fixed: string) =>
  inert(texts.find(publishable) ?? fixed);

/**
 * The block with none of the free text its problems, failure detail or planner's note quote, so
 * its message is the reason's fixed text alone. The other reasons' facts are roles, statuses,
 * stages and counts.
 */
const withoutFreeText = (block: FactoryBlock): FactoryBlock => {
  switch (block.reason) {
    case "unsettled":
    case "invalid_submission":
    case "allowance_exhausted":
      return { ...block, problems: [] };
    case "owner_decision":
      return { ...block, questions: [] };
    case "effect_failed":
    case "reviewed_refused":
      return { ...block, detail: "Factory could not complete a step." };
    case "plan_empty":
      return { ...block, note: null };
    case "follow_through_exhausted":
      return { ...block, report: null };
    case "merge_conflict":
      return { ...block, files: [] };
    default:
      return block;
  }
};

/**
 * The publishable entries of a list and, when some were dropped, a sentence saying how many. The
 * owner's questions always say it, as they are what the comment asks; other entries only when some
 * stay, as a reason's fixed text stands on its own.
 */
const keptEntries = (values: ReadonlyArray<string>, noun: string, always = false) => {
  const kept = values.filter(publishable);
  const omitted = values.length - kept.length;
  const note =
    omitted > 0 && (always || kept.length > 0)
      ? `${omitted} ${noun}${omitted === 1 ? " was" : "s were"} left out here; the full list is in the delivery's thread.`
      : "";
  return { kept, note };
};

/**
 * The block with each free-text entry that cannot be published dropped on its own, each such
 * single fact replaced by the reason's fixed text, and the note saying what it left out.
 */
const withPublishableFreeText = (
  block: FactoryBlock,
): { readonly block: FactoryBlock; readonly note: string } => {
  const single = (text: string | null) =>
    text === null || publishable(text) ? block : withoutFreeText(block);
  switch (block.reason) {
    case "unsettled":
    case "invalid_submission":
    case "allowance_exhausted": {
      const { kept, note } = keptEntries(block.problems, "problem");
      return { block: { ...block, problems: kept }, note };
    }
    case "owner_decision": {
      const { kept, note } = keptEntries(block.questions, "question", true);
      return { block: { ...block, questions: kept }, note };
    }
    case "merge_conflict": {
      const { kept, note } = keptEntries(block.files, "file");
      return { block: { ...block, files: kept }, note };
    }
    case "effect_failed":
    case "reviewed_refused":
      return { block: single(block.detail), note: "" };
    case "plan_empty":
      return { block: single(block.note), note: "" };
    case "follow_through_exhausted":
      return { block: single(block.report), note: "" };
    default:
      return { block, note: "" };
  }
};

const listed = (label: string, values: ReadonlyArray<string>) =>
  values.length === 0 ? [] : [`${label}: ${values.join(", ")}.`];

/**
 * The item was already done, so no pull request carries the work: the comment says where it is,
 * as the author reported and the review accepted it.
 */
const alreadyDone = (
  after: FactoryDeliveryState,
  { report }: NonNullable<FactoryDeliveryState["doneClaim"]>,
): FactoryTransitionComment => {
  const commit = after.receipts.at(-1)?.headSha;
  const closing = `Verify and review passed${commit === undefined ? "" : ` on commit ${commit.slice(0, 7)}`}, so Factory opened no pull request and is done with it.`;
  const where = [
    ...listed("Commits", report.commits),
    ...listed("Files", report.files),
    ...listed("Tests", report.tests),
  ];
  const lead = "Factory found the work for this item already done on its base branch.";
  return {
    status: "done",
    body: firstPublishable(
      [
        [lead, report.summary.trim(), ...where, closing].filter((part) => part !== "").join(" "),
        [lead, ...where, closing].join(" "),
      ],
      `${lead} ${closing}`,
    ),
  };
};

/**
 * The criteria review left for the owner, with the reviewer's evidence, as a sentence after an
 * approval; empty when it left none. They never blocked the delivery.
 */
const leftForOwner = (after: FactoryDeliveryState) => {
  const left = leftCriteria(after).filter(({ leftFor }) => leftFor === "owner");
  if (left.length === 0) return "";
  const sentence = (text: string) => text.trim().replace(/[\s.;]+$/, "");
  const entries = left.map(
    ({ criterion, requirement, evidence }) =>
      `criterion ${criterion}${requirement === undefined ? "" : ` (${sentence(requirement)})`}: ${sentence(evidence)}`,
  );
  return ` Left for you to check: ${entries.join("; ")}.`;
};

/** `body` with what review left for the owner, when that can be published; `body` alone if not. */
const withLeftForOwner = (body: string, after: FactoryDeliveryState) => {
  const left = leftForOwner(after);
  return left === "" ? [body] : [`${body}${left}`, body];
};

const BLOCKED = "Factory is blocked on this item and needs you.";
const BLOCKED_ACTION = "Resume or cancel the delivery in Foredeck.";
const blockedBody = (reason: string | undefined, note = "") =>
  reason === undefined
    ? `${BLOCKED} ${BLOCKED_ACTION}`
    : `${BLOCKED} ${reason}${note === "" ? "" : ` ${note}`} ${BLOCKED_ACTION}`;

/**
 * The blocked comment's candidates, most facts first: the block with only its unpublishable
 * entries dropped, then with none of its free text.
 */
const blockedBodies = (after: FactoryDeliveryState, block: FactoryBlock | null) => {
  if (block === null) return [blockedBody(needsYou(after))];
  const kept = withPublishableFreeText(block);
  return [
    blockedBody(needsYou({ ...after, block: kept.block }), kept.note),
    blockedBody(needsYou({ ...after, block: withoutFreeText(block) })),
  ];
};

/**
 * The comment for moving from `before` to `after` on `event`: one for entering a commented status
 * from another, except approved for a delivery that is not a child, whose pull request comment
 * carries it, and running only when the author's later run lifted an unsettled block. A blocked
 * comment keeps the reason's fixed text when it drops the facts.
 */
export const transitionComment = (
  before: FactoryDeliveryState,
  after: FactoryDeliveryState,
  event?: FactoryEvent,
): FactoryTransitionComment | undefined => {
  // Factory's own try of a merge whose base could not be read got past that read; a try that
  // could not blocks again, and its block was announced already.
  if (
    before.baseRetries !== undefined &&
    after.baseRetries === undefined &&
    (event?.type === "pr.merge_requested" ||
      event?.type === "pr.merge_conflicted" ||
      event?.type === "pr.base_moved") &&
    (after.status === "pr_open" || after.status === "running" || after.status === "done")
  ) {
    return {
      status: after.status,
      body: "Factory could not read the base branch of this item's pull request before, so it tried the merge again by itself, and this time it could; nothing is needed from you.",
    };
  }
  // While a try runs, and once it blocks on the base again, the item already says it is blocked.
  if (after.baseRetries !== undefined) return undefined;
  if (
    before.baseRetries !== undefined &&
    after.block?.reason === "effect_failed" &&
    after.block.baseUnreadable !== undefined
  ) {
    return undefined;
  }
  if (after.status === before.status) return undefined;
  switch (after.status) {
    case "running":
      // An owner's resume lifts a block too, and needs no word back.
      return event?.type === "branch.settled" &&
        before.status === "blocked" &&
        before.block?.reason === "unsettled"
        ? {
            status: "running",
            body: "The branch on this item settled after the author's later run, so Factory is carrying on with the delivery; nothing is needed from you.",
          }
        : undefined;
    case "blocked": {
      const { block } = after;
      return {
        status: "blocked",
        body: firstPublishable(blockedBodies(after, block), blockedBody(undefined)),
      };
    }
    case "waiting":
      return {
        status: "waiting",
        body: "Factory is waiting for your decision on this item in Foredeck.",
      };
    case "approved": {
      // Only a child announces its approval: any other delivery opens or updates its pull
      // request next, and that comment carries the approval.
      if (after.kind !== "child") return undefined;
      const commit = after.receipts.at(-1)?.headSha;
      const fixed = "Factory approved this item after verify and review.";
      return {
        status: "approved",
        body: firstPublishable(
          [
            ...(commit === undefined
              ? []
              : withLeftForOwner(
                  `Factory approved commit ${commit.slice(0, 7)} for this item after verify and review.`,
                  after,
                )),
            ...withLeftForOwner(fixed, after),
          ],
          fixed,
        ),
      };
    }
    case "pr_open": {
      const { pullRequest } = after;
      const commit = after.receipts.at(-1)?.headSha;
      const approved =
        commit === undefined
          ? "Factory approved this item after verify and review"
          : `Factory approved commit ${commit.slice(0, 7)} for this item after verify and review`;
      if (pullRequest === null) {
        const opened = `${approved} and opened a pull request.`;
        return {
          status: "pr_open",
          body: firstPublishable(withLeftForOwner(opened, after), opened),
        };
      }
      // A refresh round verifies the merge of the base and records it with no new review.
      const reviewed = after.reviews.at(-1)?.summary.headSha;
      if (
        before.pullRequest !== null &&
        commit !== undefined &&
        reviewed !== undefined &&
        reviewed !== commit
      ) {
        const refreshed = (url: string) =>
          `Factory brought the base branch into this item's branch, verified commit ${commit.slice(0, 7)} and updated pull request #${pullRequest.number}${url}.`;
        return {
          status: "pr_open",
          body: firstPublishable([refreshed(` ${pullRequest.url}`)], refreshed("")),
        };
      }
      // A follow-through round publishes to the pull request the delivery recorded before.
      const verb = before.pullRequest === null ? "opened" : "updated";
      const published = (url: string) =>
        `${approved} and ${verb} pull request #${pullRequest.number}${url}.`;
      return {
        status: "pr_open",
        body: firstPublishable(
          [
            ...withLeftForOwner(published(` ${pullRequest.url}`), after),
            ...withLeftForOwner(published(""), after),
          ],
          published(""),
        ),
      };
    }
    case "cancelled": {
      const { pullRequest } = after;
      if (pullRequest?.outcome !== "closed") {
        return { status: "cancelled", body: "The delivery was cancelled." };
      }
      const closed = (url: string) =>
        `Pull request #${pullRequest.number}${url} for this item was closed without merging, so Factory cancelled the delivery; its branch and worktree follow the project's cleanup settings.`;
      return {
        status: "cancelled",
        body: firstPublishable([closed(` ${pullRequest.url}`)], closed("")),
      };
    }
    case "done": {
      const { pullRequest, doneClaim } = after;
      if (pullRequest === null && doneClaim !== undefined) return alreadyDone(after, doneClaim);
      // A child's work merged with its parent's pull request.
      if (pullRequest === null) {
        return {
          status: "done",
          body: "The work for this item was merged, and Factory is done with it.",
        };
      }
      const merged = (url: string) =>
        `Pull request #${pullRequest.number}${url} for this item was merged, and Factory is done with it.`;
      return {
        status: "done",
        body: firstPublishable([merged(` ${pullRequest.url}`)], merged("")),
      };
    }
    default:
      return undefined;
  }
};
