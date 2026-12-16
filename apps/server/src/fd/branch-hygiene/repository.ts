import { BranchHygieneError } from "@t3tools/contracts/fd/branch-hygiene";
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";
import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import {
  parseRefRows,
  parseWorktreeRows,
  refFormat,
  type RefRow,
  type WorktreeRow,
} from "./refs.ts";

type Git = Pick<GitVcsDriver.GitVcsDriver["Service"], "execute">;

/** A remote someone else owns. Nothing here ever pushes to it, whatever the project configures. */
const UPSTREAM = "upstream";
/** Refs of a repository with tens of thousands of branches. */
const REF_LIST_MAX_BYTES = 32 * 1024 * 1024;
const READ_TIMEOUT_MS = 60_000;

/** Fails or answers without ever asking a person for credentials. */
export const UNATTENDED = {
  GCM_INTERACTIVE: "never",
  GIT_ASKPASS: "",
  GIT_TERMINAL_PROMPT: "0",
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
} satisfies NodeJS.ProcessEnv;

const MESSAGES = {
  project_missing: "This project is not stored in Foredeck.",
  not_a_repository: "This project's folder is not a Git repository.",
  no_base: "This repository has no default branch to compare against. Fetch its remote first.",
  unknown_remote: "This repository has no remote with that name.",
  remote_refused: "Foredeck does not change branches on that remote.",
  branch_exists: "A branch with that name exists again, so it was not restored over.",
  commit_missing: "The deleted branch's commit is no longer in this repository.",
  git_failed: "Git could not finish that. The server log has the details.",
  unavailable: "Could not read what uses this project's branches, so nothing was changed.",
} as const satisfies Record<BranchHygieneError["code"], string>;

export const hygieneError = (code: BranchHygieneError["code"]) =>
  new BranchHygieneError({ code, message: MESSAGES[code] });

/** Runs Git for its stdout; any failure is logged and becomes `code`. */
export const readGit = Effect.fnUntraced(function* (
  git: Git,
  root: string,
  args: ReadonlyArray<string>,
  code: BranchHygieneError["code"] = "git_failed",
) {
  const result = yield* git
    .execute({
      operation: "BranchHygiene.read",
      cwd: root,
      args,
      env: { GIT_OPTIONAL_LOCKS: "0" },
      maxOutputBytes: REF_LIST_MAX_BYTES,
      timeoutMs: READ_TIMEOUT_MS,
    })
    .pipe(
      Effect.tapError((error) => Effect.logDebug("branch hygiene git read failed", { error })),
      Effect.mapError(() => hygieneError(code)),
    );
  // A cut list would show a branch as free or absent that is neither.
  return result.stdoutTruncated ? yield* hygieneError("git_failed") : result.stdout;
});

export interface Repository {
  readonly root: string;
  readonly remotes: ReadonlyArray<string>;
  /** The project's own remote; null without one. */
  readonly own: string | null;
  /** Whether branches may be deleted there: never on `upstream`, whatever name reaches it. */
  readonly ownDeletable: boolean;
  readonly base: { readonly name: string; readonly label: string; readonly sha: string };
}

const readRemotes = Effect.fnUntraced(function* (git: Git, root: string) {
  const urls = new Map<string, Set<string>>();
  for (const line of (yield* readGit(git, root, ["remote", "-v"], "not_a_repository")).split(
    "\n",
  )) {
    const match = /^([^\t]+)\t(.+) \((?:fetch|push)\)/.exec(line);
    if (match === null) continue;
    const [, name = "", url = ""] = match;
    urls.set(name, (urls.get(name) ?? new Set()).add(normalizeGitRemoteUrl(url)));
  }
  return urls;
});

export const openRepository = Effect.fn("BranchHygiene.openRepository")(function* (
  git: Git,
  root: string,
) {
  const urls = yield* readRemotes(git, root);
  const remotes = [...urls.keys()];
  const others = remotes.filter((name) => name !== UPSTREAM);
  const own = urls.has("origin") ? "origin" : others.length === 1 ? (others[0] ?? null) : null;
  const upstreamUrls = urls.get(UPSTREAM) ?? new Set<string>();
  const ownDeletable =
    own !== null && [...(urls.get(own) ?? [])].every((url) => !upstreamUrls.has(url));

  const prefix = own === null ? "refs/heads/" : `refs/remotes/${own}/`;
  const head =
    own === null
      ? ""
      : (yield* readGit(git, root, [
          "for-each-ref",
          "--format=%(symref)",
          `refs/remotes/${own}/HEAD`,
        ])).trim();
  const named = [head, `${prefix}main`, `${prefix}master`, "refs/heads/main", "refs/heads/master"];
  const tips = new Map(
    (yield* readGit(git, root, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      "--",
      ...named.filter((ref) => ref !== ""),
    ]))
      .split("\n")
      .map((line) => line.split(" ") as [string, string]),
  );
  for (const ref of named) {
    const sha = tips.get(ref);
    if (ref === "" || sha === undefined) continue;
    return {
      root,
      remotes,
      own,
      ownDeletable,
      base: {
        name: ref.startsWith(prefix) ? ref.slice(prefix.length) : ref.slice("refs/heads/".length),
        label: ref.replace(/^refs\/(?:heads|remotes)\//, ""),
        sha,
      },
    } satisfies Repository;
  }
  return yield* hygieneError("no_base");
});

/**
 * Every branch under `prefix`, newest first, with its divergence from the base in one walk. Git
 * before 2.41 cannot count in `for-each-ref`: there only merged is known, and `withDivergence`
 * counts the rows a page shows.
 */
export const readRefs = Effect.fn("BranchHygiene.readRefs")(function* (
  git: Git,
  repository: Repository,
  prefix: string,
) {
  const { root, base } = repository;
  const refs = (format: string) => [
    "for-each-ref",
    "--sort=-committerdate",
    `--format=${format}`,
    prefix,
  ];
  return yield* readGit(git, root, refs(refFormat(base.sha))).pipe(
    Effect.map((stdout) => parseRefRows(stdout, true)),
    Effect.catch(
      Effect.fnUntraced(function* () {
        const rows = parseRefRows(yield* readGit(git, root, refs(refFormat(null))), false);
        const merged = new Set(
          (yield* readGit(git, root, [
            "for-each-ref",
            `--merged=${base.sha}`,
            "--format=%(refname)",
            prefix,
          ])).split("\n"),
        );
        return rows.map((row): RefRow => ({ ...row, merged: merged.has(row.ref) }));
      }),
    ),
  );
});

/** The rows with the counts `readRefs` could not give. */
export const withDivergence = (git: Git, repository: Repository, rows: ReadonlyArray<RefRow>) =>
  Effect.forEach(
    rows,
    (row) =>
      row.ahead !== null
        ? Effect.succeed(row)
        : readGit(git, repository.root, [
            "rev-list",
            "--left-right",
            "--count",
            `${repository.base.sha}...${row.sha}`,
          ]).pipe(
            Effect.map((stdout): RefRow => {
              const [behind = 0, ahead = 0] = stdout.trim().split(/\s+/).map(Number);
              return { ...row, ahead, behind };
            }),
          ),
    { concurrency: 4 },
  );

/** Tips of local branches that no remote-tracking branch holds. */
export const readUnpushedTips = (git: Git, repository: Repository) =>
  readGit(git, repository.root, [
    "rev-list",
    "--simplify-by-decoration",
    "--branches",
    "--not",
    "--remotes",
  ]).pipe(Effect.map((stdout): ReadonlySet<string> => new Set(stdout.split("\n").filter(Boolean))));

export const readWorktrees = (
  git: Git,
  root: string,
): Effect.Effect<ReadonlyArray<WorktreeRow>, BranchHygieneError> =>
  readGit(git, root, ["worktree", "list", "--porcelain", "-z"]).pipe(Effect.map(parseWorktreeRows));

export type WorktreeState = "clean" | "dirty" | "half_removed" | "missing" | "unreadable";

/**
 * What a worktree holds. A removal that stopped partway leaves tracked files gone and, with the
 * ignore files gone too, ignored ones showing as untracked. At least half of the tracked files
 * gone and none edited reads as that; `restoreHalfRemoved` then tells it from real changes.
 */
export const readWorktreeState = Effect.fn("BranchHygiene.readWorktreeState")(
  function* (git: Git, worktree: WorktreeRow) {
    if (worktree.prunable) return "missing" as const;
    const status = yield* readGit(git, worktree.path, [
      "-c",
      "status.showUntrackedFiles=normal",
      "status",
      "--porcelain",
      "-z",
      "--no-renames",
    ]);
    if (status === "") return "clean" as const;
    const changes = status.split("\0").filter(Boolean);
    const gone = changes.filter((line) => line.startsWith(" D ")).length;
    if (gone === 0 || changes.some((line) => !line.startsWith(" D ") && !line.startsWith("?? "))) {
      return "dirty" as const;
    }
    const tracked = (yield* readGit(git, worktree.path, ["ls-files", "-z"])).split("\0").length - 1;
    return gone * 2 >= tracked ? ("half_removed" as const) : ("dirty" as const);
  },
  Effect.orElseSucceed((): WorktreeState => "unreadable"),
);

/** Writes back only the tracked files that are gone, so a real change left in it still shows. */
export const restoreHalfRemoved = (git: Git, worktree: WorktreeRow) =>
  git
    .execute({
      operation: "BranchHygiene.restoreHalfRemoved",
      cwd: worktree.path,
      args: ["checkout-index", "--all", "--quiet"],
      timeoutMs: READ_TIMEOUT_MS,
      allowNonZeroExit: true,
    })
    .pipe(Effect.ignore, Effect.andThen(readWorktreeState(git, worktree)));
