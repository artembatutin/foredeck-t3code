import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import type * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import type { FactoryDeliveryState } from "../pipeline/state.ts";
import { FactoryBranchReadError, type FactoryWorktreeMissingError } from "./branchFacts.ts";
import { type FactoryRepositoryState, readWorkspaceState } from "./workspaceState.ts";
import { type FactoryWorktreeState, readWorktreeState } from "./worktreeState.ts";

/** One repository of a delivery's workspace, as core's task folder lays it out. */
export interface FactoryWorkspaceCheckout {
  /** Where it sits, relative to the workspace's project folder with `/` separators. */
  readonly name: string;
  /** Its worktree in the workspace. */
  readonly path: string;
  /** The commit its branch started at; null before its worktree was recorded. */
  readonly baseline: string | null;
}

/**
 * Built with a layer: each repository's worktree in the workspace of a delivery in a project of
 * several, in the delivery's order, found through core's task folders. Null for a delivery of a
 * single repository. A workspace or worktree core cannot find fails with its path.
 */
export const makeDeliveryCheckouts = Effect.gen(function* () {
  const taskFolders = Option.getOrUndefined(yield* Effect.serviceOption(TaskFolders.TaskFolders));
  const path = yield* Path.Path;
  const inside = (from: string, to: string) => {
    const relative = path.relative(from, to);
    return relative.startsWith("..") || path.isAbsolute(relative) ? null : relative;
  };
  return Effect.fn("FactoryDeliveryWorkspace.checkouts")(function* (state: FactoryDeliveryState) {
    const { repositories, worktreePath } = state;
    if (repositories === undefined) return null;
    const unreadable = (at: string) =>
      new FactoryBranchReadError({ operation: "workspace", path: at });
    if (worktreePath === null || taskFolders === undefined) {
      return yield* unreadable(worktreePath ?? "");
    }
    const folder = yield* taskFolders
      .find(worktreePath)
      .pipe(
        Effect.mapError(
          (cause) =>
            new FactoryBranchReadError({ operation: "workspace", path: worktreePath, cause }),
        ),
      );
    if (folder === null) return yield* unreadable(worktreePath);
    return yield* Effect.forEach(repositories, (repository) => {
      const checkout = folder.repositories.find(
        ({ repositoryPath }) => repositoryPath === repository.path,
      );
      if (checkout === undefined) return Effect.fail(unreadable(repository.path));
      // A repository beside the project folder is named from the workspace's root instead.
      const relative =
        inside(folder.projectPath, checkout.worktreePath) ??
        inside(folder.root, checkout.worktreePath) ??
        checkout.name;
      return Effect.succeed({
        name: relative.split(path.sep).join("/"),
        path: checkout.worktreePath,
        baseline: repository.baseline ?? null,
      } satisfies FactoryWorkspaceCheckout);
    });
  });
});

export type FactoryDeliveryCheckouts = Effect.Success<typeof makeDeliveryCheckouts>;

/** A delivery's worktree, or every repository of its workspace, as a receipt records it. */
export interface FactoryDeliveryWorkspaceState extends FactoryWorktreeState {
  /** Each repository of a workspace with its name, in the checkouts' order; absent for one. */
  readonly repositories:
    | ReadonlyArray<FactoryRepositoryState & { readonly name: string }>
    | undefined;
}

/**
 * Reads `worktreePath`, or with `checkouts` every repository of the workspace as one state (see
 * `readWorkspaceState`).
 */
export const readDeliveryWorkspace = Effect.fn("FactoryDeliveryWorkspace.state")(function* (
  worktreePath: string,
  checkouts: ReadonlyArray<{ readonly name: string; readonly path: string }> | null,
): Effect.fn.Return<
  FactoryDeliveryWorkspaceState,
  FactoryBranchReadError | FactoryWorktreeMissingError,
  FileSystem.FileSystem | GitVcsDriver.GitVcsDriver
> {
  if (checkouts === null) {
    return { ...(yield* readWorktreeState(worktreePath)), repositories: undefined };
  }
  const state = yield* readWorkspaceState(checkouts.map(({ path }) => path));
  return {
    ...state,
    repositories: checkouts.flatMap((checkout) => {
      const read = state.repositories.find(({ path }) => path === checkout.path);
      return read === undefined ? [] : [{ ...read, name: checkout.name }];
    }),
  };
});
