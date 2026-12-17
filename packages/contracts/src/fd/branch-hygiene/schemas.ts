import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../baseSchemas.ts";

/** The most rows one listing page holds, and the most targets one removal takes. */
const BRANCH_LIST_PAGE_MAX = 200;
export const BRANCH_REMOVE_MAX = 100;

/** Branches no cleanup or action deletes. `*` matches within one path segment, `**` across them. */
export const BranchProtectionSettings = Schema.Struct({
  patterns: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200)))
    .check(Schema.isMaxLength(50))
    .pipe(Schema.withDecodingDefault(Effect.succeed(["main", "master", "release/*"]))),
});
export type BranchProtectionSettings = typeof BranchProtectionSettings.Type;

const BranchName = TrimmedNonEmptyString.check(Schema.isMaxLength(1024));
const CommitSha = Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/));

/**
 * Why a branch or worktree stays. The last four can be confirmed for one branch at a time; the
 * rest are refused whatever the caller confirms.
 */
export const BranchKeepReason = Schema.Literals([
  "default_branch",
  "protected",
  "checked_out",
  "open_pull_request",
  "pull_requests_unreadable",
  "active_delivery",
  "other_remote",
  "moved",
  "missing",
  "main_checkout",
  "dirty",
  "locked",
  "in_use",
  "unreadable",
  "unmerged",
  "unpushed",
  "pull_requests_unsupported",
  "open_thread",
]);
export type BranchKeepReason = typeof BranchKeepReason.Type;

/** The reasons an explicit confirmation of that one branch or worktree lifts. */
export const CONFIRMABLE_BRANCH_KEEP_REASONS: ReadonlySet<BranchKeepReason> = new Set([
  "unmerged",
  "unpushed",
  "pull_requests_unsupported",
  "open_thread",
]);

/** What uses a branch or worktree. `active` is one that works there or still needs it. */
export const BranchUse = Schema.Struct({
  kind: Schema.Literals(["worktree", "thread", "delivery", "pull_request"]),
  /** A worktree's path, a thread's or pull request's title, a delivery's item. */
  label: Schema.String,
  /** A thread id, delivery id or pull request URL; a worktree's path. */
  id: Schema.String,
  active: Schema.Boolean,
});
export type BranchUse = typeof BranchUse.Type;

export const BranchScope = Schema.Literals(["local", "remote"]);
export type BranchScope = typeof BranchScope.Type;

/**
 * One of a project's repositories by its tracked folder's name. Absent for the project's own
 * folder, which is the only one of a project that is one repository and tracks no other.
 */
const RepositoryName = Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128)));

export const BranchEntry = Schema.Struct({
  repository: RepositoryName,
  scope: BranchScope,
  /** The remote a remote branch is on; null for a local one. */
  remote: Schema.NullOr(Schema.String),
  name: Schema.String,
  sha: Schema.String,
  /** Commits the base lacks, and commits it has that the branch lacks; null when not computed. */
  ahead: Schema.NullOr(NonNegativeInt),
  behind: Schema.NullOr(NonNegativeInt),
  merged: Schema.Boolean,
  /** A local branch whose tip no remote-tracking branch holds. */
  unpushed: Schema.Boolean,
  committedAt: Schema.NullOr(IsoDateTime),
  subject: Schema.String,
  uses: Schema.Array(BranchUse),
  /** Why deleting it is refused or needs a confirmation; empty when nothing holds it. */
  keep: Schema.Array(BranchKeepReason),
});
export type BranchEntry = typeof BranchEntry.Type;

export const BranchRemote = Schema.Struct({
  name: Schema.String,
  branchCount: NonNegativeInt,
  /** Whether Foredeck deletes branches there: only the project's own remote, never `upstream`. */
  deletable: Schema.Boolean,
});
export type BranchRemote = typeof BranchRemote.Type;

export const BranchListInput = Schema.Struct({
  projectId: ProjectId,
  /** Lists only this repository; every one of the project when absent. */
  repository: RepositoryName,
  scope: BranchScope,
  /** The remote to list, for the remote scope; the project's own when absent. */
  remote: Schema.optionalKey(TrimmedNonEmptyString),
  query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  status: Schema.Literals(["all", "merged", "unmerged"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("all" as const)),
  ),
  offset: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: BRANCH_LIST_PAGE_MAX })).pipe(
    Schema.withDecodingDefault(Effect.succeed(100)),
  ),
});
export type BranchListInput = typeof BranchListInput.Type;

export const PullRequestKnowledge = Schema.Literals(["known", "unsupported", "unreadable"]);
export type PullRequestKnowledge = typeof PullRequestKnowledge.Type;

export const BranchListResult = Schema.Struct({
  /** The branch ahead, behind and merged are measured against. */
  base: Schema.String,
  remotes: Schema.Array(BranchRemote),
  localCount: NonNegativeInt,
  /** Rows matching the query and status, and how many of the scope's branches are merged. */
  total: NonNegativeInt,
  mergedCount: NonNegativeInt,
  entries: Schema.Array(BranchEntry),
  nextOffset: Schema.NullOr(PositiveInt),
  pullRequests: PullRequestKnowledge,
});
export type BranchListResult = typeof BranchListResult.Type;

export const WorktreeEntry = Schema.Struct({
  repository: RepositoryName,
  path: Schema.String,
  /** Null when its HEAD is detached. */
  branch: Schema.NullOr(Schema.String),
  sha: Schema.String,
  main: Schema.Boolean,
  /** `half_removed`: an earlier removal stopped partway, and nothing in it was edited. */
  state: Schema.Literals(["clean", "dirty", "half_removed", "missing", "unreadable"]),
  merged: Schema.Boolean,
  uses: Schema.Array(BranchUse),
  keep: Schema.Array(BranchKeepReason),
});
export type WorktreeEntry = typeof WorktreeEntry.Type;

export const BranchProjectInput = Schema.Struct({ projectId: ProjectId });
export type BranchProjectInput = typeof BranchProjectInput.Type;

export const WorktreeListResult = Schema.Struct({
  base: Schema.String,
  worktrees: Schema.Array(WorktreeEntry),
});
export type WorktreeListResult = typeof WorktreeListResult.Type;

/** One thing to remove, as it was when shown: a tip that moved since is kept. */
export const CleanupTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("branch"),
    repository: RepositoryName,
    scope: BranchScope,
    remote: Schema.NullOr(TrimmedNonEmptyString),
    name: BranchName,
    sha: CommitSha,
  }),
  Schema.Struct({
    kind: Schema.Literal("worktree"),
    repository: RepositoryName,
    path: TrimmedNonEmptyString,
    branch: Schema.NullOr(Schema.String),
    sha: CommitSha,
  }),
]);
export type CleanupTarget = typeof CleanupTarget.Type;

/** A branch the cleanup only proposes: the owner confirms each. */
export const CleanupProposal = Schema.Struct({
  target: CleanupTarget,
  keep: Schema.Array(BranchKeepReason),
  ahead: Schema.NullOr(NonNegativeInt),
  subject: Schema.String,
  /** The delivery that left it, and when it ended. */
  delivery: Schema.String,
  endedAt: IsoDateTime,
});
export type CleanupProposal = typeof CleanupProposal.Type;

/** What cleaning up merged work would remove. Reading it removes nothing. */
export const CleanupPreview = Schema.Struct({
  base: Schema.String,
  pullRequests: PullRequestKnowledge,
  /** Merged and held by nothing, in the order a cleanup removes them: worktrees first. */
  remove: Schema.Array(CleanupTarget),
  /** What finished or cancelled deliveries left unmerged. Never removed without a confirmation. */
  propose: Schema.Array(CleanupProposal),
  /** Merged, but held: how many for each first reason. */
  kept: Schema.Array(Schema.Struct({ reason: BranchKeepReason, count: PositiveInt })),
});
export type CleanupPreview = typeof CleanupPreview.Type;

export const CleanupRemoveInput = Schema.Struct({
  projectId: ProjectId,
  targets: Schema.Array(
    Schema.Struct({
      target: CleanupTarget,
      /** The reasons the owner was shown and confirmed for this one; only those are lifted. */
      confirmed: Schema.Array(BranchKeepReason).pipe(
        Schema.withDecodingDefault(Effect.succeed([])),
      ),
    }),
  ).check(Schema.isMaxLength(BRANCH_REMOVE_MAX)),
});
export type CleanupRemoveInput = typeof CleanupRemoveInput.Type;

export const CleanupOutcome = Schema.Struct({
  target: CleanupTarget,
  outcome: Schema.Literals(["removed", "kept", "failed"]),
  reason: Schema.NullOr(BranchKeepReason),
});
export type CleanupOutcome = typeof CleanupOutcome.Type;

export const CleanupRemoveResult = Schema.Struct({ outcomes: Schema.Array(CleanupOutcome) });
export type CleanupRemoveResult = typeof CleanupRemoveResult.Type;

export const BranchRestoreInput = Schema.Struct({
  projectId: ProjectId,
  repository: RepositoryName,
  scope: BranchScope,
  remote: Schema.NullOr(TrimmedNonEmptyString),
  name: BranchName,
  sha: CommitSha,
});
export type BranchRestoreInput = typeof BranchRestoreInput.Type;

export const BranchFetchInput = Schema.Struct({
  projectId: ProjectId,
  repository: RepositoryName,
  /** The project's own remote when absent. */
  remote: Schema.optionalKey(TrimmedNonEmptyString),
});
export type BranchFetchInput = typeof BranchFetchInput.Type;

/** How a branch operation failed. Messages are fixed text; Git's output stays on the server. */
export class BranchHygieneError extends Schema.TaggedError<BranchHygieneError>()(
  "BranchHygieneError",
  {
    code: Schema.Literals([
      "project_missing",
      "not_a_repository",
      "no_base",
      "unknown_remote",
      "remote_refused",
      "branch_exists",
      "commit_missing",
      "git_failed",
      "unavailable",
    ]),
    message: Schema.String,
  },
) {}
