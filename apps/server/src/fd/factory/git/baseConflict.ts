import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { shownText, withoutSecrets } from "./shownText.ts";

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

/** Why a base could not be read: one short sentence naming the step that failed. */
export interface FactoryBaseUnread {
  readonly unread: string;
}

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** One fetch attempt's limit, and the pauses before the second and third, as the host retries. */
const FETCH_ATTEMPT_TIMEOUT = Duration.seconds(60);
const FETCH_RETRY_DELAYS = [Duration.seconds(5), Duration.seconds(20)] as const;
const STDERR_TAIL_CHARS = 400;
/**
 * The end of a failed fetch's stderr a block shows, short enough that `shownText` keeps it. Cut
 * only once redacted, as a cut inside a URL or a keyword would hide a credential from redaction.
 */
const STDERR_SHOWN_CHARS = 200;

/**
 * Fetches `baseBranch` from the remote the checked-out `branch` pushes to and reads, without
 * touching the worktree, which paths a merge of its tip into HEAD would leave conflicted. A fetch
 * that exits non-zero or runs out of time is tried again after each of the pauses. When the
 * remote, every fetch or the merge cannot be read, answers why.
 */
export const readBaseOrUnread = Effect.fn("FactoryBaseConflict.read")(
  function* (input: {
    readonly worktreePath: string;
    readonly branch: string;
    readonly baseBranch: string;
  }) {
    const unread = (text: string): FactoryBaseConflict | FactoryBaseUnread => ({ unread: text });
    const git = yield* GitVcsDriver.GitVcsDriver;
    const cwd = input.worktreePath;
    const target = yield* git.resolveCheckedPushTarget(cwd, input.branch);
    if (target === null) return unread("The branch has no remote to fetch its base from.");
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
    const startedAt = yield* Clock.currentTimeMillis;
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
      const attempts = `The last of ${FETCH_RETRY_DELAYS.length + 1} fetches of ${input.baseBranch}`;
      if (Option.isNone(fetched)) {
        const seconds = Math.floor(((yield* Clock.currentTimeMillis) - startedAt) / 1000);
        return unread(
          `${attempts} ran past its ${Duration.toSeconds(FETCH_ATTEMPT_TIMEOUT)} second limit; the read gave up ${seconds} seconds after the first began.`,
        );
      }
      const stderr = shownText(
        withoutSecrets(fetched.value.stderr.trim()).slice(-STDERR_SHOWN_CHARS),
      );
      return unread(
        `${attempts} exited ${fetched.value.exitCode}${stderr.length > 0 ? `: ${stderr}` : "."}`,
      );
    }
    const sha = (yield* run("tip", ["rev-parse", "--verify", "FETCH_HEAD^{commit}"])).stdout.trim();
    if (!OBJECT_ID.test(sha)) {
      return unread(`The fetched tip of ${input.baseBranch} could not be read.`);
    }
    // Exit 1 is a merge with conflicts: the tree's id, then each conflicted path once.
    const merged = yield* run("mergeTree", [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "HEAD",
      sha,
    ]);
    if (merged.exitCode !== 0 && merged.exitCode !== 1) {
      return unread(`A trial merge of ${input.baseBranch} into the branch could not be read.`);
    }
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
      Effect.logWarning("factory could not read the pull request's base").pipe(
        Effect.as<FactoryBaseConflict | FactoryBaseUnread>({
          unread: "Git could not be run to read the base.",
        }),
      ),
  }),
);

export const isBaseUnread = (
  read: FactoryBaseConflict | FactoryBaseUnread,
): read is FactoryBaseUnread => "unread" in read;

/** The base as `readBaseOrUnread` reads it, or null when it cannot be read. */
export const readBaseConflict = (input: Parameters<typeof readBaseOrUnread>[0]) =>
  readBaseOrUnread(input).pipe(Effect.map((read) => (isBaseUnread(read) ? null : read)));
