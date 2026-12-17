import * as Effect from "effect/Effect";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";

/** The base a pull request merges into, as fetched now, and what of it conflicts with HEAD. */
export interface FactoryBaseConflict {
  readonly branch: string;
  /** The base branch's tip as fetched. */
  readonly sha: string;
  /** The paths a merge of `sha` into HEAD leaves conflicted; empty when it merges cleanly. */
  readonly files: ReadonlyArray<string>;
}

/** The base of one repository of a workspace, by its name there. */
export interface FactoryRepositoryBaseConflict extends FactoryBaseConflict {
  readonly repository: string;
}

/**
 * What a conflict round merges: the delivery's one base, or in a workspace of several
 * repositories each base it is asked to bring in, by repository.
 */
export type FactoryDeliveryBaseConflict =
  | FactoryBaseConflict
  | { readonly repositories: ReadonlyArray<FactoryRepositoryBaseConflict> };

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const FETCH_TIMEOUT_MS = 300_000;

/**
 * Fetches `baseBranch` from the remote the checked-out `branch` pushes to and reads, without
 * touching the worktree, which paths a merge of its tip into HEAD would leave conflicted. Null
 * when the remote, the fetch or the merge cannot be read.
 */
export const readBaseConflict = Effect.fn("FactoryBaseConflict.read")(
  function* (input: {
    readonly worktreePath: string;
    readonly branch: string;
    readonly baseBranch: string;
  }) {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const cwd = input.worktreePath;
    const target = yield* git.resolveCheckedPushTarget(cwd, input.branch);
    if (target === null) return null;
    const run = (operation: string, args: ReadonlyArray<string>, timeoutMs = 30_000) =>
      git.execute({
        operation: `FactoryBaseConflict.${operation}`,
        cwd,
        args,
        allowNonZeroExit: true,
        timeoutMs,
        maxOutputBytes: 1_000_000,
      });
    const fetched = yield* run(
      "fetch",
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        "--",
        target.remoteName,
        `refs/heads/${input.baseBranch}`,
      ],
      FETCH_TIMEOUT_MS,
    );
    if (fetched.exitCode !== 0) return null;
    const sha = (yield* run("tip", ["rev-parse", "--verify", "FETCH_HEAD^{commit}"])).stdout.trim();
    if (!OBJECT_ID.test(sha)) return null;
    // Exit 1 is a merge with conflicts: the tree's id, then each conflicted path once.
    const merged = yield* run("mergeTree", [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "HEAD",
      sha,
    ]);
    if (merged.exitCode !== 0 && merged.exitCode !== 1) return null;
    const files =
      merged.exitCode === 0
        ? []
        : merged.stdout
            .split("\n")
            .slice(1)
            .filter((line) => line.length > 0);
    return { branch: input.baseBranch, sha, files } satisfies FactoryBaseConflict;
  },
  Effect.catchTags({
    GitCommandError: () =>
      Effect.logWarning("factory could not read the pull request's base").pipe(Effect.as(null)),
  }),
);
