import {
  BRANCH_REMOVE_MAX,
  type BranchKeepReason,
  type CleanupOutcome,
  type CleanupPreview,
  type CleanupTarget,
  CONFIRMABLE_BRANCH_KEEP_REASONS,
} from "@t3tools/contracts/fd/branch-hygiene";

/** A target's identity across reads: the same branch at another commit is the same row. */
export const cleanupTargetKey = (target: CleanupTarget) =>
  target.kind === "worktree"
    ? `worktree:${target.path}`
    : `${target.repository ?? ""}:${target.scope}:${target.remote ?? ""}:${target.name}`;

/**
 * A branch's name with the repository it is in, for a project that tracks several; the name
 * alone in the project's own folder.
 */
export const branchLabel = (branch: { readonly name: string; readonly repository?: string }) =>
  branch.repository === undefined ? branch.name : `${branch.repository} · ${branch.name}`;

/** The first reason no confirmation lifts; undefined when the owner may delete it. */
export const firmKeepReason = (keep: ReadonlyArray<BranchKeepReason>) =>
  keep.find((reason) => !CONFIRMABLE_BRANCH_KEEP_REASONS.has(reason));

export interface CleanupChoice {
  readonly target: CleanupTarget;
  /** What the owner was shown to hold it and confirmed. */
  readonly confirmed: ReadonlyArray<BranchKeepReason>;
}

/** The chosen rows of a preview, in the order they go: a worktree before the branch it holds. */
export const cleanupChoices = (
  preview: CleanupPreview,
  left: ReadonlySet<string>,
  added: ReadonlySet<string>,
): ReadonlyArray<CleanupChoice> => [
  ...preview.remove
    .filter((target) => !left.has(cleanupTargetKey(target)))
    .map((target) => ({ target, confirmed: [] })),
  ...preview.propose
    .filter(({ target }) => added.has(cleanupTargetKey(target)))
    .map(({ target, keep }) => ({ target, confirmed: keep })),
];

/** Requests of at most what one may carry. Small ones, so a long cleanup shows where it is. */
export const cleanupBatches = (
  choices: ReadonlyArray<CleanupChoice>,
  size = Math.min(25, BRANCH_REMOVE_MAX),
): ReadonlyArray<ReadonlyArray<CleanupChoice>> =>
  Array.from({ length: Math.ceil(choices.length / size) }, (_, index) =>
    choices.slice(index * size, (index + 1) * size),
  );

/** A deleted branch this client can still bring back. */
export interface DeletedBranch {
  /** Absent for the project's own folder. */
  readonly repository?: string;
  readonly scope: "local" | "remote";
  readonly remote: string | null;
  readonly name: string;
  readonly sha: string;
}

export const deletedBranches = (
  outcomes: ReadonlyArray<CleanupOutcome>,
): ReadonlyArray<DeletedBranch> =>
  outcomes.flatMap(({ target, outcome }) =>
    outcome !== "removed" || target.kind === "worktree"
      ? []
      : [
          {
            ...(target.repository === undefined ? {} : { repository: target.repository }),
            scope: target.scope,
            remote: target.remote,
            name: target.name,
            sha: target.sha,
          },
        ],
  );
