import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";

/** A commit the delivery added since its task baseline, with the raw (unmailmapped) identities. */
export interface FactoryBranchCommit {
  readonly sha: string;
  readonly subject: string;
  readonly body: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly committerName: string;
  readonly committerEmail: string;
}

/** What settle checks need from a delivery worktree. */
export interface FactoryBranchFacts {
  /** The checked-out branch, or null when HEAD is detached. */
  readonly branch: string | null;
  /** No staged, unstaged or untracked change (ignored files do not count). */
  readonly clean: boolean;
  readonly baselineIsAncestor: boolean;
  /** Commits reachable from HEAD (or the commit asked about) but not the baseline, oldest first. */
  readonly commits: ReadonlyArray<FactoryBranchCommit>;
  /** HEAD's (or the commit asked about) tree differs from the baseline's: some file changed. */
  readonly changesFiles: boolean;
}

export class FactoryWorktreeMissingError extends Schema.TaggedError<FactoryWorktreeMissingError>()(
  "FactoryWorktreeMissingError",
  { path: Schema.String },
) {
  override get message(): string {
    return `Factory worktree ${this.path} does not exist.`;
  }
}

/** A git read in the worktree failed. The command's output stays in `cause`, never the message. */
export class FactoryBranchReadError extends Schema.TaggedError<FactoryBranchReadError>()(
  "FactoryBranchReadError",
  {
    operation: Schema.String,
    path: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Factory could not read '${this.operation}' in worktree ${this.path}.`;
  }
}

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const FIELD = "%x00";
const LOG_FIELDS = ["%H", "%an", "%ae", "%cn", "%ce", "%s", "%b"];
const MAX_OUTPUT_BYTES = 1_000_000;
/** Bringing a moved tip here is a fetch, which can take as long as any other. */
const FETCH_TIMEOUT_MS = 300_000;

/**
 * Reads the branch facts of `worktreePath` relative to `baselineSha` (a full object id), of the
 * commits up to `headSha` when given, which a publication names since it publishes that commit by
 * its id whatever HEAD becomes, and up to HEAD otherwise. Each git call passes an argument array;
 * failures name the operation and path only.
 */
export const readBranchFacts = Effect.fn("FactoryBranchFacts.read")(function* (input: {
  readonly worktreePath: string;
  readonly baselineSha: string;
  readonly headSha?: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const path = input.worktreePath;

  const exists = yield* fileSystem.exists(path).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.fail(new FactoryBranchReadError({ operation: "worktree", path, cause })),
    }),
  );
  if (!exists) return yield* new FactoryWorktreeMissingError({ path });
  if (!OBJECT_ID.test(input.baselineSha)) {
    return yield* new FactoryBranchReadError({ operation: "baseline", path });
  }
  if (input.headSha !== undefined && !OBJECT_ID.test(input.headSha)) {
    return yield* new FactoryBranchReadError({ operation: "head", path });
  }
  const head = input.headSha ?? "HEAD";

  const run = (operation: string, args: ReadonlyArray<string>, allowNonZeroExit = false) =>
    git
      .execute({
        operation: `FactoryBranchFacts.${operation}`,
        cwd: path,
        args,
        allowNonZeroExit,
        timeoutMs: 30_000,
        maxOutputBytes: MAX_OUTPUT_BYTES,
      })
      .pipe(
        Effect.catchTags({
          GitCommandError: (cause) =>
            Effect.fail(new FactoryBranchReadError({ operation, path, cause })),
        }),
      );

  const branch = (yield* run("branch", ["branch", "--show-current"])).stdout.trim();
  const status = yield* run("status", ["status", "--porcelain=v1", "--untracked-files=all"]);

  const ancestry = yield* run(
    "ancestry",
    ["merge-base", "--is-ancestor", input.baselineSha, head],
    true,
  );
  if (ancestry.exitCode !== 0 && ancestry.exitCode !== 1) {
    return yield* new FactoryBranchReadError({ operation: "ancestry", path });
  }

  const log = yield* run("log", [
    "log",
    "--reverse",
    `--format=${LOG_FIELDS.join(FIELD)}${FIELD}`,
    `${input.baselineSha}..${head}`,
  ]);
  if (log.stdoutTruncated) return yield* new FactoryBranchReadError({ operation: "log", path });

  const [baselineTree = "", headTree = ""] = (yield* run("trees", [
    "rev-parse",
    `${input.baselineSha}^{tree}`,
    `${head}^{tree}`,
  ])).stdout
    .trim()
    .split("\n");

  return {
    branch: branch === "" ? null : branch,
    clean: status.stdout.trim() === "",
    baselineIsAncestor: ancestry.exitCode === 0,
    commits: parseLog(log.stdout),
    changesFiles: baselineTree !== headTree,
  } satisfies FactoryBranchFacts;
});

/**
 * The submodules whose pointer the commits from `baselineSha` to `headSha` move to a commit made
 * inside the submodule's checkout here and on none of its remote-tracking branches, by path,
 * `/`-separated. Factory never pushes such a commit. A move to a commit the submodule's remote
 * already holds, or one this checkout has no copy of, publishes as before.
 */
export const readSubmoduleCommits = Effect.fn("FactoryBranchFacts.submodules")(function* (input: {
  readonly worktreePath: string;
  readonly baselineSha: string;
  readonly headSha: string;
  /**
   * Submodules the delivery publishes to their own remote before this repository, by path here,
   * each with the commit it publishes: a move to that very commit is not counted.
   */
  readonly publishing?: ReadonlyMap<string, string>;
}) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const { worktreePath: path } = input;
  if (!OBJECT_ID.test(input.baselineSha) || !OBJECT_ID.test(input.headSha)) {
    return yield* new FactoryBranchReadError({ operation: "submodules", path });
  }
  const diff = yield* git
    .execute({
      operation: "FactoryBranchFacts.submodules",
      cwd: path,
      args: [
        "diff",
        "--raw",
        "-z",
        "--no-renames",
        "--no-abbrev",
        input.baselineSha,
        input.headSha,
      ],
      timeoutMs: 30_000,
      maxOutputBytes: MAX_OUTPUT_BYTES,
    })
    .pipe(
      Effect.catchTags({
        GitCommandError: (cause) =>
          Effect.fail(new FactoryBranchReadError({ operation: "submodules", path, cause })),
      }),
    );
  if (diff.stdoutTruncated) {
    return yield* new FactoryBranchReadError({ operation: "submodules", path });
  }
  // `:<old mode> <new mode> <old id> <new id> <status>\0<path>\0`, one pair per changed path.
  const fields = diff.stdout.split("\0");
  const moved: Array<string> = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [, newMode, , newId] = fields[index]!.split(" ");
    const submodule = fields[index + 1]!;
    if (newMode !== "160000" || newId === undefined || !OBJECT_ID.test(newId)) continue;
    if (input.publishing?.get(submodule) === newId) continue;
    if (yield* madeHereOnly(path, submodule, newId)) moved.push(submodule);
  }
  return moved;
});

/** `commit` is in the submodule checked out at `submodule` and on none of its remote-tracking refs. */
const madeHereOnly = Effect.fn("FactoryBranchFacts.submoduleCommit")(function* (
  worktreePath: string,
  submodule: string,
  commit: string,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const run = (args: ReadonlyArray<string>) =>
    git
      .execute({
        operation: "FactoryBranchFacts.submoduleCommit",
        cwd: worktreePath,
        args: ["-C", submodule, ...args],
        allowNonZeroExit: true,
        timeoutMs: 30_000,
        maxOutputBytes: MAX_OUTPUT_BYTES,
      })
      .pipe(
        Effect.catchTags({
          GitCommandError: (cause) =>
            Effect.fail(
              new FactoryBranchReadError({ operation: "submodules", path: worktreePath, cause }),
            ),
        }),
      );
  // An uninitialized submodule is a folder of the superproject (a non-empty prefix), or no folder.
  const prefix = yield* run(["rev-parse", "--show-prefix"]);
  if (prefix.exitCode !== 0 || prefix.stdout.trim() !== "") return false;
  const present = yield* run(["cat-file", "-e", `${commit}^{commit}`]);
  if (present.exitCode !== 0) return false;
  const tracking = yield* run(["branch", "-r", "--contains", commit]);
  if (tracking.exitCode !== 0 || tracking.stdoutTruncated) {
    return yield* new FactoryBranchReadError({ operation: "submodules", path: worktreePath });
  }
  return tracking.stdout.trim() === "";
});

/**
 * Whether the submodule checked out at `worktreePath` holds work of the delivery: its HEAD, or
 * `headSha` when given, is not the commit it was pinned at, and no remote-tracking branch holds it
 * but the delivery's own `branch`. A submodule moved to a commit its remote already holds, as by
 * `git submodule update --remote`, holds none: its pin is a change of the repository that pins it.
 */
export const readSubmoduleWork = Effect.fn("FactoryBranchFacts.submoduleWork")(function* (input: {
  readonly worktreePath: string;
  readonly baselineSha: string;
  readonly branch: string;
  readonly headSha?: string;
}) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const path = input.worktreePath;
  const run = (args: ReadonlyArray<string>) =>
    git
      .execute({
        operation: "FactoryBranchFacts.submoduleWork",
        cwd: path,
        args,
        timeoutMs: 30_000,
        maxOutputBytes: MAX_OUTPUT_BYTES,
      })
      .pipe(
        Effect.flatMap((result) =>
          result.stdoutTruncated
            ? Effect.fail(new FactoryBranchReadError({ operation: "submodules", path }))
            : Effect.succeed(result.stdout),
        ),
        Effect.catchTags({
          GitCommandError: (cause) =>
            Effect.fail(new FactoryBranchReadError({ operation: "submodules", path, cause })),
        }),
      );
  const head = input.headSha ?? (yield* run(["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  if (!OBJECT_ID.test(head)) return yield* new FactoryBranchReadError({ operation: "head", path });
  if (head === input.baselineSha) return false;
  const holders = (yield* run([
    "for-each-ref",
    "--format=%(refname)",
    "--contains",
    head,
    "refs/remotes",
  ]))
    .split("\n")
    .filter((ref) => ref.length > 0 && !ref.endsWith(`/${input.branch}`));
  return holders.length === 0;
});

/** A failed read's output and arguments can hold a remote's URL, so only which read is logged. */
const cannotTell = ({ operation }: { readonly operation: string }) =>
  Effect.logWarning(`factory could not read where a push goes or what it holds: ${operation}`).pipe(
    Effect.as(null),
  );

/**
 * Where the stacked action's push of the checked-out branch lands, URLs included, asked of the Git
 * driver rather than worked out here, since Git can push a branch under another name. The action
 * is bound to what this returns. Null when the push names none, or the read fails.
 */
export const readPushTarget = Effect.fn("FactoryBranchFacts.pushTarget")(
  function* (input: { readonly worktreePath: string; readonly branch: string }) {
    const git = yield* GitVcsDriver.GitVcsDriver;
    return yield* git.resolveCheckedPushTarget(input.worktreePath, input.branch);
  },
  Effect.catchTags({ GitCommandError: cannotTell }),
);

/**
 * Commits a push of `headSha` to `target` would newly publish, oldest first, that any pinned push
 * URL lacks, asked of the destination itself: tracking refs can be stale. Missing destination tips
 * are fetched first (objects only), or all history would count as outgoing. With `branchOnly`, only
 * the target branch there counts as holding a commit. Null when this cannot be established.
 */
export const readOutgoingCommits = Effect.fn("FactoryBranchFacts.outgoing")(
  function* (input: {
    readonly worktreePath: string;
    readonly target: GitVcsDriver.GitCheckedPushTarget;
    readonly headSha: string;
    readonly branchOnly?: boolean;
  }) {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const cwd = input.worktreePath;
    if (!OBJECT_ID.test(input.headSha)) return null;
    const run = (
      operation: string,
      args: ReadonlyArray<string>,
      options: {
        readonly stdin?: string;
        readonly env?: NodeJS.ProcessEnv;
        readonly timeoutMs?: number;
      } = {},
    ) =>
      git
        .execute({
          operation: `FactoryBranchFacts.${operation}`,
          cwd,
          args,
          ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
          ...(options.env === undefined ? {} : { env: options.env }),
          timeoutMs: options.timeoutMs ?? 30_000,
          maxOutputBytes: MAX_OUTPUT_BYTES,
        })
        .pipe(
          Effect.flatMap((result) =>
            result.stdoutTruncated
              ? Effect.fail(new FactoryBranchReadError({ operation, path: cwd }))
              : Effect.succeed(result.stdout),
          ),
        );
    const linesOf = (stdout: string) => stdout.split("\n").filter((line) => line.length > 0);
    const asStdin = (lines: ReadonlyArray<string>) => lines.map((line) => `${line}\n`).join("");

    if (input.target.pushUrls.length === 0) return null;

    const outgoing = new Map<string, FactoryBranchCommit>();
    for (const url of input.target.pushUrls) {
      // These come rewritten once, as the push rewrites them, and Git would rewrite one handed back
      // again, by the rules as they stand when each command runs: a rule sending this URL elsewhere,
      // there before or added in between, would read another repository's history while the push
      // goes here. Pinned, both commands reach this URL whatever the rules say.
      const pinned = yield* git.pinUrl(cwd, url);
      if (pinned === null) {
        yield* Effect.logWarning("factory could not hold a read to the URL a push goes to");
        return null;
      }
      const ask = pinned.repository;
      const advertised = linesOf(
        yield* run(
          "advertised",
          input.branchOnly === true
            ? ["ls-remote", "--heads", "--refs", "--", ask, `refs/heads/${input.target.branch}`]
            : ["ls-remote", "--heads", "--tags", "--refs", "--", ask],
          { env: pinned.env },
        ),
      ).map((line) => {
        const at = line.search(/\s/);
        return { sha: line.slice(0, at), name: line.slice(at + 1) };
      });
      const tips = advertised.map(({ sha }) => sha);
      const known = linesOf(
        yield* run("knownTips", ["cat-file", "--batch-check"], { stdin: asStdin(tips) }),
      );
      const missing = new Set(
        known.flatMap((line) => (line.endsWith(" missing") ? [line.split(" ")[0]] : [])),
      );
      const fetched = advertised.filter(({ sha }) => missing.has(sha)).map(({ name }) => name);
      if (fetched.length > 0) {
        // Objects only: no ref moves and no FETCH_HEAD. The empty `--refmap` stops a configured
        // remote's refspecs from moving tracking refs or branches; the prune flags stop
        // `fetch.pruneTags` deleting tags the destination lacks. See `fetchRemoteForStatus` for
        // `--no-auto-gc`.
        yield* run(
          "fetchTips",
          [
            "fetch",
            "--quiet",
            "--refmap=",
            "--no-tags",
            "--no-write-fetch-head",
            "--no-prune",
            "--no-prune-tags",
            "--no-recurse-submodules",
            "--no-auto-gc",
            "--stdin",
            "--",
            ask,
          ],
          { stdin: asStdin(fetched), env: pinned.env, timeoutMs: FETCH_TIMEOUT_MS },
        );
      }
      // By stdin, since a destination can have more refs than a command line holds. A ref that moved
      // since it was listed can leave its old tip unknown here, which excludes nothing: its commits
      // are judged too.
      const log = yield* run(
        "outgoing",
        [
          "log",
          "--reverse",
          `--format=${LOG_FIELDS.join(FIELD)}${FIELD}`,
          "--ignore-missing",
          "--stdin",
          input.headSha,
        ],
        { stdin: asStdin(tips.map((sha) => `^${sha}`)) },
      );
      for (const commit of parseLog(log)) outgoing.set(commit.sha, commit);
    }
    return [...outgoing.values()];
  },
  Effect.catchTags({
    GitCommandError: cannotTell,
    FactoryBranchReadError: cannotTell,
  }),
);

// Commit messages cannot hold NUL, so NUL-separated fields split unambiguously. Git puts a
// newline between records, which lands at the start of each later sha field.
const parseLog = (stdout: string): ReadonlyArray<FactoryBranchCommit> => {
  const fields = stdout.split("\0");
  const commits: FactoryBranchCommit[] = [];
  for (let index = 0; index + LOG_FIELDS.length <= fields.length; index += LOG_FIELDS.length) {
    const [
      sha = "",
      authorName = "",
      authorEmail = "",
      committerName = "",
      committerEmail = "",
      subject = "",
      body = "",
    ] = fields.slice(index, index + LOG_FIELDS.length);
    commits.push({
      sha: sha.trim(),
      subject,
      body: body.trim(),
      authorName,
      authorEmail,
      committerName,
      committerEmail,
    });
  }
  return commits;
};
