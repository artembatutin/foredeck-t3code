import * as Effect from "effect/Effect";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const FETCH_TIMEOUT_MS = 300_000;

/** What a merged submodule's pin comes to: kept as it is, or moved to `commit`. */
export type FactoryMergedPin =
  | { readonly type: "kept" }
  | { readonly type: "moved"; readonly commit: string; readonly reviewed: boolean };

const runIn = (cwd: string, operation: string, args: ReadonlyArray<string>, timeoutMs = 30_000) =>
  Effect.flatMap(GitVcsDriver.GitVcsDriver, (git) =>
    git.execute({
      operation: `FactorySubmodulePins.${operation}`,
      cwd,
      args,
      allowNonZeroExit: true,
      timeoutMs,
      maxOutputBytes: 1_000_000,
    }),
  );

/**
 * Where a merged submodule is pinned from now on: kept when its freshly fetched base holds the pin,
 * as after a merge commit, else the host's `mergeCommit` that base holds, or its tip; `reviewed`
 * when that commit has the files of `approvedSha`. Null when anything cannot be read.
 */
export const readMergedPin = Effect.fn("FactorySubmodulePins.read")(
  function* (input: {
    readonly ownerPath: string;
    readonly ownerCommit: string;
    /** The submodule's path in its owner. */
    readonly relative: string;
    readonly submodulePath: string;
    readonly branch: string;
    readonly baseBranch: string;
    readonly mergeCommit: string | undefined;
    readonly approvedSha: string;
  }) {
    const git = yield* GitVcsDriver.GitVcsDriver;
    // `<mode> <type> <id>\t<path>\0`, one entry for the path asked about.
    const listed = yield* runIn(input.ownerPath, "pinned", [
      "ls-tree",
      "-z",
      input.ownerCommit,
      "--",
      input.relative,
    ]);
    const [mode, , pinned] = (listed.stdout.split("\0")[0] ?? "").split("\t")[0]!.split(" ");
    if (listed.exitCode !== 0 || mode !== "160000" || pinned === undefined) return null;
    const target = yield* git.resolveCheckedPushTarget(input.submodulePath, input.branch);
    if (target === null) return null;
    const tracking = `refs/remotes/${target.remoteName}/${input.baseBranch}`;
    const fetched = yield* runIn(
      input.submodulePath,
      "fetch",
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        "--",
        target.remoteName,
        `+refs/heads/${input.baseBranch}:${tracking}`,
      ],
      FETCH_TIMEOUT_MS,
    );
    if (fetched.exitCode !== 0) return null;
    const tip = (yield* runIn(input.submodulePath, "tip", [
      "rev-parse",
      "--verify",
      `${tracking}^{commit}`,
    ])).stdout.trim();
    if (!OBJECT_ID.test(tip)) return null;
    const onBase = (commit: string) =>
      runIn(input.submodulePath, "onBase", ["merge-base", "--is-ancestor", commit, tip]).pipe(
        Effect.map(({ exitCode }) => (exitCode === 0 ? true : exitCode === 1 ? false : null)),
      );
    const kept = yield* onBase(pinned);
    if (kept === null) return null;
    if (kept) return { type: "kept" } satisfies FactoryMergedPin;
    const commit =
      input.mergeCommit !== undefined && (yield* onBase(input.mergeCommit)) === true
        ? input.mergeCommit
        : tip;
    const treeOf = (at: string) =>
      runIn(input.submodulePath, "tree", ["rev-parse", "--verify", `${at}^{tree}`]).pipe(
        Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout.trim() : null)),
      );
    const tree = yield* treeOf(commit);
    if (tree === null) return null;
    return {
      type: "moved",
      commit,
      reviewed: tree === (yield* treeOf(input.approvedSha)),
    } satisfies FactoryMergedPin;
  },
  Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
);

/**
 * Commits in `ownerPath` each of its submodules at its checkout's head, the `moving` ones checked
 * out at their new commit first, under the identity that committed HEAD. Never rewrites: the new
 * commit's parent is HEAD. False when a step fails, with what it changed left for the caller.
 */
export const commitPins = Effect.fn("FactorySubmodulePins.commit")(function* (input: {
  readonly ownerPath: string;
  readonly moving: ReadonlyArray<{ readonly submodulePath: string; readonly commit: string }>;
  /** Each submodule's path in the owner, the moving ones included. */
  readonly relatives: ReadonlyArray<string>;
}) {
  for (const { submodulePath, commit } of input.moving) {
    const checkedOut = yield* runIn(submodulePath, "checkout", [
      "checkout",
      "--quiet",
      "--detach",
      commit,
    ]);
    if (checkedOut.exitCode !== 0) return false;
  }
  const added = yield* runIn(input.ownerPath, "add", ["add", "--", ...input.relatives]);
  if (added.exitCode !== 0) return false;
  // The approved commit's committer makes the commit, as the branch's commits are made.
  const committer = (yield* runIn(input.ownerPath, "committer", [
    "log",
    "-1",
    "--format=%cn%x00%ce",
    "HEAD",
  ])).stdout
    .trim()
    .split("\0");
  const [name, email] = committer;
  if (committer.length !== 2 || !name || !email) return false;
  const committed = yield* runIn(input.ownerPath, "commit", [
    "-c",
    `user.name=${name}`,
    "-c",
    `user.email=${email}`,
    "commit",
    "--quiet",
    "-m",
    `chore: update the pin of ${input.relatives.join(", ")}`,
  ]);
  return committed.exitCode === 0;
});
