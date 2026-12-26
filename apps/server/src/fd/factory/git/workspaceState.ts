// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous hash keeps the digest a pure function.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";

import { type FactoryBranchFacts, FactoryBranchReadError, readBranchFacts } from "./branchFacts.ts";
import { readChangedPaths } from "./changedPaths.ts";
import { evaluateSettle } from "./settle.ts";
import { type FactoryWorktreeState, readWorktreeState } from "./worktreeState.ts";

/** One repository of a workspace, as `readWorktreeState` reads it. */
export interface FactoryRepositoryState extends FactoryWorktreeState {
  readonly path: string;
}

/**
 * A workspace of one or more repositories read as one state. For several, `headSha` and `tree` are
 * SHA-256 digests over the sorted paths with their commits or trees, so callers that only compare
 * them need not know how many repositories there are. For one, they are Git's own ids.
 */
export interface FactoryWorkspaceState extends FactoryWorktreeState {
  readonly repositories: ReadonlyArray<FactoryRepositoryState>;
}

/** How a settle problem or a block names a repository of a workspace, by its place there. */
export const repositoryLabel = (name: string) => (name === "" ? "the project folder" : name);

const READ_CONCURRENCY = 4;

const byPath = <A extends { readonly path: string }>(entries: ReadonlyArray<A>) =>
  [...entries].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );

const digest = (entries: ReadonlyArray<readonly [path: string, id: string]>) => {
  const hash = NodeCrypto.createHash("sha256");
  for (const [path, id] of entries) hash.update(`${path}\0${id}\n`);
  return hash.digest("hex");
};

const noRepositories = () => new FactoryBranchReadError({ operation: "workspace", path: "" });

/**
 * Reads HEAD, tree and cleanliness of every repository at `paths`, a few at a time. A missing or
 * unreadable repository fails the whole read with its path.
 */
export const readWorkspaceState = Effect.fn("FactoryWorkspaceState.read")(function* (
  paths: ReadonlyArray<string>,
) {
  const repositories = byPath(
    yield* Effect.forEach(
      [...new Set(paths)],
      (path) => Effect.map(readWorktreeState(path), (state) => ({ path, ...state })),
      { concurrency: READ_CONCURRENCY },
    ),
  );
  const [only, ...rest] = repositories;
  if (only === undefined) return yield* noRepositories();
  if (rest.length === 0) {
    return { headSha: only.headSha, tree: only.tree, clean: only.clean, repositories };
  }
  return {
    headSha: digest(repositories.map(({ path, headSha }) => [path, headSha])),
    tree: digest(repositories.map(({ path, tree }) => [path, tree])),
    clean: repositories.every(({ clean }) => clean),
    repositories,
  } satisfies FactoryWorkspaceState;
});

/** A repository of a workspace with the commit its delivery started from. */
export interface FactoryWorkspaceBaseline {
  readonly path: string;
  readonly baselineSha: string;
}

/**
 * Each repository's changed files between its own baseline and its HEAD. A repository with no
 * commit past its baseline has none.
 */
export const readWorkspaceChangedPaths = Effect.fn("FactoryWorkspaceState.changedPaths")(function* (
  repositories: ReadonlyArray<FactoryWorkspaceBaseline & { readonly headSha: string }>,
) {
  if (repositories.length === 0) return yield* noRepositories();
  return byPath(
    yield* Effect.forEach(
      repositories,
      ({ path, baselineSha, headSha }) =>
        Effect.map(readChangedPaths(path, baselineSha, headSha), (changedPaths) => ({
          path,
          changedPaths,
        })),
      { concurrency: READ_CONCURRENCY },
    ),
  );
});

export interface FactoryRepositoryBranchFacts {
  readonly path: string;
  readonly facts: FactoryBranchFacts;
}

/** Each repository's settle facts against its own baseline. */
export const readWorkspaceBranchFacts = Effect.fn("FactoryWorkspaceState.branchFacts")(function* (
  repositories: ReadonlyArray<FactoryWorkspaceBaseline>,
) {
  if (repositories.length === 0) return yield* noRepositories();
  return byPath(
    yield* Effect.forEach(
      repositories,
      ({ path, baselineSha }) =>
        Effect.map(readBranchFacts({ worktreePath: path, baselineSha }), (facts) => ({
          path,
          facts,
        })),
      { concurrency: READ_CONCURRENCY },
    ),
  ) satisfies ReadonlyArray<FactoryRepositoryBranchFacts>;
});

/**
 * Settles a workspace as one branch. Every repository must be on the branch, clean and past its
 * baseline; a repository without a commit since its baseline is unchanged, which is fine while
 * some other one changed. Every repository that has commits must change a file.
 */
export const evaluateWorkspaceSettle = (
  repositories: ReadonlyArray<FactoryRepositoryBranchFacts>,
  expectedBranch: string,
  alreadyDone = false,
) => {
  const all = repositories.map(({ facts }) => facts);
  const changed = all.filter(({ commits }) => commits.length > 0);
  const offBranch = all.find(({ branch }) => branch !== expectedBranch);
  return evaluateSettle(
    {
      branch: offBranch === undefined ? expectedBranch : offBranch.branch,
      clean: all.every(({ clean }) => clean),
      baselineIsAncestor: all.every(({ baselineIsAncestor }) => baselineIsAncestor),
      commits: changed.flatMap(({ commits }) => commits),
      changesFiles: changed.length > 0 && changed.every(({ changesFiles }) => changesFiles),
    },
    expectedBranch,
    alreadyDone,
  );
};
