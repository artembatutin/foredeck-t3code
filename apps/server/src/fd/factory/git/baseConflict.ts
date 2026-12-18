import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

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
/** One fetch attempt's limit, and the pauses before the second and third, as the host retries. */
const FETCH_ATTEMPT_TIMEOUT = Duration.seconds(60);
const FETCH_RETRY_DELAYS = [Duration.seconds(5), Duration.seconds(20)] as const;
const STDERR_TAIL_CHARS = 400;

/**
 * Fetches `baseBranch` from the remote the checked-out `branch` pushes to and reads, without
 * touching the worktree, which paths a merge of its tip into HEAD would leave conflicted. A fetch
 * that exits non-zero or runs out of time is tried again after each of the pauses. Null when the
 * remote, every fetch or the merge cannot be read.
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
    const run = (operation: string, args: ReadonlyArray<string>) =>
      git.execute({
        operation: `FactoryBaseConflict.${operation}`,
        cwd,
        args,
        allowNonZeroExit: true,
        timeoutMs: 30_000,
        maxOutputBytes: 1_000_000,
      });
    const fetchArgs = [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      "--",
      target.remoteName,
      `refs/heads/${input.baseBranch}`,
    ];
    // Our own limit rather than the driver's, so a fetch that ran out of time is told apart.
    const fetchOnce = git
      .execute({
        operation: "FactoryBaseConflict.fetch",
        cwd,
        args: fetchArgs,
        allowNonZeroExit: true,
        timeoutMs: null,
        maxOutputBytes: 1_000_000,
      })
      .pipe(Effect.timeoutOption(FETCH_ATTEMPT_TIMEOUT));
    let fetched = yield* fetchOnce;
    for (const delay of FETCH_RETRY_DELAYS) {
      if (Option.isSome(fetched) && fetched.value.exitCode === 0) break;
      yield* Effect.sleep(delay);
      fetched = yield* fetchOnce;
    }
    if (Option.isNone(fetched) || fetched.value.exitCode !== 0) {
      yield* Effect.logWarning("factory could not fetch the pull request's base", {
        remote: target.remoteName,
        baseBranch: input.baseBranch,
        attempts: FETCH_RETRY_DELAYS.length + 1,
        lastAttempt: Option.isNone(fetched) ? "timed out" : "exited non-zero",
        ...(Option.isSome(fetched)
          ? {
              exitCode: fetched.value.exitCode,
              stderr: fetched.value.stderr.trim().slice(-STDERR_TAIL_CHARS),
            }
          : {}),
      });
      return null;
    }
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
