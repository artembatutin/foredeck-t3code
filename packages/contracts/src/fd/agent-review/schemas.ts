import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "../../baseSchemas.ts";
import { ModelSelection } from "../../modelSelection.ts";
import { PullRequestDiffSide, PullRequestReviewVerdict } from "../../pullRequest.ts";

/**
 * A review an agent proposed for a pull request, one per thread. Nothing reaches the host until
 * the owner posts the concerns they choose; they may instead discard them or hand them to a fix
 * thread. Every text and list is bounded so a proposal stays small on the wire.
 */

export const AGENT_REVIEW_SUMMARY_MAX_LENGTH = 4_000;
export const AGENT_REVIEW_CHECKS_MAX = 20;
export const AGENT_REVIEW_CHECK_NAME_MAX_LENGTH = 200;
export const AGENT_REVIEW_CHECK_NOTE_MAX_LENGTH = 500;
export const AGENT_REVIEW_NOT_VERIFIED_MAX = 20;
export const AGENT_REVIEW_NOT_VERIFIED_MAX_LENGTH = 500;
export const AGENT_REVIEW_CONCERNS_MAX = 50;
export const AGENT_REVIEW_CONCERN_BODY_MAX_LENGTH = 4_000;
export const AGENT_REVIEW_SUGGESTED_FIX_MAX_LENGTH = 4_000;
export const AGENT_REVIEW_PATH_MAX_LENGTH = 1_024;
export const AGENT_REVIEW_URL_MAX_LENGTH = 2_048;

const Text = (maxLength: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(maxLength));
const Key = Schema.String.check(Schema.isBetweenLength(1, 64));
const CommitSha = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

export const AgentReviewProposalId = Key.pipe(Schema.brand("AgentReviewProposalId"));
export type AgentReviewProposalId = typeof AgentReviewProposalId.Type;

export const AgentReviewConcernId = Key.pipe(Schema.brand("AgentReviewConcernId"));
export type AgentReviewConcernId = typeof AgentReviewConcernId.Type;

export const AgentReviewSeverity = Schema.Literals(["blocking", "should-fix", "nit"]);
export type AgentReviewSeverity = typeof AgentReviewSeverity.Type;

/** The pull request a proposal reviews, at the head commit the agent read. */
export const AgentReviewPullRequest = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
  repository: Text(512),
  number: PositiveInt,
  headSha: CommitSha,
});
export type AgentReviewPullRequest = typeof AgentReviewPullRequest.Type;

export const AgentReviewCheckResult = Schema.Literals(["passed", "failed", "not-run"]);
export type AgentReviewCheckResult = typeof AgentReviewCheckResult.Type;

/** A command the reviewer ran, or meant to run, against the change. */
export const AgentReviewCheck = Schema.Struct({
  name: Text(AGENT_REVIEW_CHECK_NAME_MAX_LENGTH),
  result: AgentReviewCheckResult,
  note: Schema.String.check(Schema.isMaxLength(AGENT_REVIEW_CHECK_NOTE_MAX_LENGTH)),
});
export type AgentReviewCheck = typeof AgentReviewCheck.Type;

/** Where a concern is in its life: only `proposed` and `discarded` are still the owner's draft. */
export const AgentReviewConcernState = Schema.Union([
  Schema.Struct({ type: Schema.Literal("proposed") }),
  Schema.Struct({ type: Schema.Literal("discarded") }),
  Schema.Struct({ type: Schema.Literal("posted"), url: Text(AGENT_REVIEW_URL_MAX_LENGTH) }),
  Schema.Struct({ type: Schema.Literal("fixing"), threadId: ThreadId }),
  Schema.Struct({ type: Schema.Literal("fixed"), commit: CommitSha }),
]);
export type AgentReviewConcernState = typeof AgentReviewConcernState.Type;

const editableConcern = {
  id: AgentReviewConcernId,
  severity: AgentReviewSeverity,
  file: Text(AGENT_REVIEW_PATH_MAX_LENGTH),
  /** Null when the concern is about the whole file. */
  line: Schema.NullOr(PositiveInt),
  side: PullRequestDiffSide,
  body: Text(AGENT_REVIEW_CONCERN_BODY_MAX_LENGTH),
};
const SuggestedFix = Text(AGENT_REVIEW_SUGGESTED_FIX_MAX_LENGTH);

export const AgentReviewConcern = Schema.Struct({
  ...editableConcern,
  suggestedFix: Schema.optionalKey(SuggestedFix),
  state: AgentReviewConcernState,
});
export type AgentReviewConcern = typeof AgentReviewConcern.Type;

/** A concern as the owner edits it. A null fix clears it; leaving it out keeps the stored one. */
export const AgentReviewConcernEdit = Schema.Struct({
  ...editableConcern,
  suggestedFix: Schema.optionalKey(Schema.NullOr(SuggestedFix)),
});
export type AgentReviewConcernEdit = typeof AgentReviewConcernEdit.Type;

export const AgentReviewProposalState = Schema.Literals(["open", "closed"]);
export type AgentReviewProposalState = typeof AgentReviewProposalState.Type;

const Summary = Text(AGENT_REVIEW_SUMMARY_MAX_LENGTH);

export const AgentReviewProposal = Schema.Struct({
  id: AgentReviewProposalId,
  threadId: ThreadId,
  pullRequest: AgentReviewPullRequest,
  verdict: PullRequestReviewVerdict,
  summary: Summary,
  checks: Schema.Array(AgentReviewCheck).check(Schema.isMaxLength(AGENT_REVIEW_CHECKS_MAX)),
  notVerified: Schema.Array(Text(AGENT_REVIEW_NOT_VERIFIED_MAX_LENGTH)).check(
    Schema.isMaxLength(AGENT_REVIEW_NOT_VERIFIED_MAX),
  ),
  concerns: Schema.Array(AgentReviewConcern).check(Schema.isMaxLength(AGENT_REVIEW_CONCERNS_MAX)),
  /** Moves on every change; a write names the one it was based on. */
  revision: NonNegativeInt,
  state: AgentReviewProposalState,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AgentReviewProposal = typeof AgentReviewProposal.Type;

/** Starts a review thread on this environment for one pull request of a project. */
export const AgentReviewStartInput = Schema.Struct({
  projectId: ProjectId,
  host: Schema.optionalKey(TrimmedNonEmptyString),
  repository: Text(512),
  number: PositiveInt,
});
export type AgentReviewStartInput = typeof AgentReviewStartInput.Type;

export const AgentReviewStartResult = Schema.Struct({ threadId: ThreadId });
export type AgentReviewStartResult = typeof AgentReviewStartResult.Type;

export const AgentReviewGetInput = Schema.Struct({ threadId: ThreadId });
export type AgentReviewGetInput = typeof AgentReviewGetInput.Type;

/** The thread's proposal, or null before the agent proposed one. */
export const AgentReviewGetResult = Schema.Struct({
  proposal: Schema.NullOr(AgentReviewProposal),
});
export type AgentReviewGetResult = typeof AgentReviewGetResult.Type;

const write = {
  proposalId: AgentReviewProposalId,
  expectedRevision: NonNegativeInt,
};
const ChosenConcerns = Schema.Array(AgentReviewConcernId).check(
  Schema.isBetweenLength(1, AGENT_REVIEW_CONCERNS_MAX),
);

/** Changes whichever of the verdict, the summary and one concern it carries. */
export const AgentReviewEditInput = Schema.Struct({
  ...write,
  verdict: Schema.optionalKey(PullRequestReviewVerdict),
  summary: Schema.optionalKey(Summary),
  concern: Schema.optionalKey(AgentReviewConcernEdit),
});
export type AgentReviewEditInput = typeof AgentReviewEditInput.Type;

/** Discards proposed concerns, or restores discarded ones to proposed. */
export const AgentReviewSetDiscardedInput = Schema.Struct({
  ...write,
  concernIds: ChosenConcerns,
  discarded: Schema.Boolean,
});
export type AgentReviewSetDiscardedInput = typeof AgentReviewSetDiscardedInput.Type;

/** Posts the chosen concerns as one review with the proposal's verdict and summary. */
export const AgentReviewPostInput = Schema.Struct({ ...write, concernIds: ChosenConcerns });
export type AgentReviewPostInput = typeof AgentReviewPostInput.Type;

/** Starts one thread that fixes the chosen concerns; each becomes `fixing` with that thread. */
export const AgentReviewFixInput = Schema.Struct({ ...write, concernIds: ChosenConcerns });
export type AgentReviewFixInput = typeof AgentReviewFixInput.Type;

export const AgentReviewCloseInput = Schema.Struct({ proposalId: AgentReviewProposalId });
export type AgentReviewCloseInput = typeof AgentReviewCloseInput.Type;

/**
 * A write's result. `stale` says the expected revision was not the current one: nothing was
 * written and `proposal` is the proposal as it is now.
 */
export const AgentReviewWriteResult = Schema.Struct({
  proposal: AgentReviewProposal,
  stale: Schema.Boolean,
});
export type AgentReviewWriteResult = typeof AgentReviewWriteResult.Type;

export const AgentReviewErrorReason = Schema.Literals([
  "not_found",
  "invalid_request",
  "unavailable",
  "host_failed",
]);
export type AgentReviewErrorReason = typeof AgentReviewErrorReason.Type;

export class AgentReviewError extends Schema.TaggedError<AgentReviewError>()("AgentReviewError", {
  reason: AgentReviewErrorReason,
  message: Schema.String,
}) {}

export const AGENT_REVIEW_INSTRUCTIONS_MAX_LENGTH = 4_000;
export const AGENT_REVIEW_CHECK_COMMANDS_MAX_LENGTH = 4_000;

/**
 * A project's Agent review settings. Each field has its own default, so a stored value that
 * lacks one, written before it existed, decodes to the default for that field alone.
 */
export const AgentReviewSettings = Schema.Struct({
  /** Null reviews with the project's default model. */
  modelSelection: Schema.NullOr(ModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  instructions: TrimmedString.check(Schema.isMaxLength(AGENT_REVIEW_INSTRUCTIONS_MAX_LENGTH)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  /** One command per line; the reviewer runs them in a throwaway copy of the change. */
  checkCommands: TrimmedString.check(
    Schema.isMaxLength(AGENT_REVIEW_CHECK_COMMANDS_MAX_LENGTH),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Concerns at these severities make the proposed verdict request changes. */
  blockingSeverities: Schema.Array(AgentReviewSeverity)
    .check(Schema.isMaxLength(3))
    .pipe(Schema.withDecodingDefault(Effect.succeed(["blocking"] as const))),
});
export type AgentReviewSettings = typeof AgentReviewSettings.Type;
