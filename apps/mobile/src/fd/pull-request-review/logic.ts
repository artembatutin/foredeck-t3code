import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AgentReviewConcern,
  AgentReviewConcernId,
  AgentReviewProposal,
} from "@t3tools/contracts/fd/agent-review";

/** The concerns the owner may still post or fix: the proposed ones they did not untick. */
export function tickedConcernIds(
  proposal: Pick<AgentReviewProposal, "concerns">,
  unticked: ReadonlySet<string>,
): ReadonlyArray<AgentReviewConcernId> {
  return proposal.concerns
    .filter((concern) => concern.state.type === "proposed" && !unticked.has(concern.id))
    .map((concern) => concern.id);
}

/** Whether a fix thread may still change this read: only an open review with a concern fixing. */
export const proposalFixRunning = (read: { readonly proposal: AgentReviewProposal | null }) =>
  read.proposal?.state === "open" &&
  read.proposal.concerns.some((concern) => concern.state.type === "fixing");

export const concernLocation = (concern: Pick<AgentReviewConcern, "file" | "line">) =>
  concern.line === null ? concern.file : `${concern.file}:${concern.line}`;

export const shortSha = (sha: string) => sha.slice(0, 7);

/** Whether the pull request moved past the head the review read; unknown heads never count. */
export const reviewHeadMoved = (
  proposal: Pick<AgentReviewProposal, "pullRequest">,
  headSha: string | null | undefined,
) => headSha != null && headSha !== proposal.pullRequest.headSha;

/** Whether a fix pushed from this review would land on someone else's branch. */
export function fixLandsOnAnotherAuthor(
  detail: {
    readonly author: { readonly login: string } | null;
    readonly viewer?: string | undefined;
  } | null,
): boolean {
  const author = detail?.author?.login;
  const viewer = detail?.viewer;
  return (
    author !== undefined && viewer !== undefined && author.toLowerCase() !== viewer.toLowerCase()
  );
}

/** The newer of two reads of one proposal: a write's answer can arrive before the query's. */
export function newerProposal(
  read: AgentReviewProposal | null,
  written: AgentReviewProposal | null,
): AgentReviewProposal | null {
  if (written === null || read === null || written.id !== read.id) return read;
  return written.revision > read.revision ? written : read;
}

/** A failed command's own message, else null so the caller says something general. */
export function reviewCommandError(result: AtomCommandResult<unknown, unknown>): string | null {
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  return error instanceof Error && error.message.trim().length > 0 ? error.message : null;
}
