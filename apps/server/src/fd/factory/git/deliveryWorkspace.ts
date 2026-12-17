import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import type { TaskFolder, TaskFolderRepository } from "@t3tools/contracts";

import type * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import type { FactoryDeliveryState } from "../pipeline/state.ts";
import type { FactoryReviewedRepository } from "../prompts/repositories.ts";
import { FactoryBranchReadError, type FactoryWorktreeMissingError } from "./branchFacts.ts";
import { readChangedPaths } from "./changedPaths.ts";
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
 * A repository's name in a workspace, `/`-separated: its path from the project folder when it is
 * inside it, else from the folder the workspace mirrors. `layout` is the task folder's
 * `projectPath` and `root`, or before one exists the project's own folder and the plan's anchor,
 * which the task folder mirrors, so both give the same name. `fallback` when it is in neither.
 */
export const workspaceRepositoryName = (
  path: Path.Path,
  layout: { readonly projectPath: string; readonly root: string },
  target: string,
  fallback: string,
): string => {
  const inside = (from: string) => {
    const relative = path.relative(from, target);
    return relative.startsWith("..") || path.isAbsolute(relative) ? null : relative;
  };
  const relative = inside(layout.projectPath) ?? inside(layout.root) ?? fallback;
  return relative.split(path.sep).join("/");
};

/**
 * A delivery repository's checkout in its workspace: the project folder's own worktree when the
 * project folder is a repository, which core keeps apart from the repositories it tracks.
 */
export const taskFolderCheckout = (
  folder: TaskFolder,
  repositoryPath: string,
): TaskFolderRepository | undefined =>
  folder.projectIsWorktree && repositoryPath === folder.projectRoot
    ? {
        repositoryPath,
        worktreePath: folder.projectPath,
        name: folder.projectRoot.split(/[\\/]/).at(-1) || folder.projectRoot,
      }
    : folder.repositories.find((checkout) => checkout.repositoryPath === repositoryPath);

/** Every checkout of a workspace, the project folder's own first when it is a repository. */
export const taskFolderCheckouts = (folder: TaskFolder): ReadonlyArray<TaskFolderRepository> => {
  const own = taskFolderCheckout(folder, folder.projectRoot);
  return folder.projectIsWorktree && own !== undefined
    ? [own, ...folder.repositories]
    : folder.repositories;
};

/**
 * The repositories core lays out for a workspace, apart from the project folder's own, which core
 * starts from the workspace's base and never takes as a tracked repository.
 */
export const trackedStarts = <A extends { readonly path: string }>(
  repositories: ReadonlyArray<A>,
  projectRoot: string,
): ReadonlyArray<A> => repositories.filter(({ path }) => path !== projectRoot);

/**
 * Built with a layer: each repository's worktree in the workspace of a delivery in a project of
 * several, in the delivery's order, found through core's task folders. Null for a delivery of a
 * single repository. A workspace or worktree core cannot find fails with its path.
 */
export const makeDeliveryCheckouts = Effect.gen(function* () {
  const taskFolders = Option.getOrUndefined(yield* Effect.serviceOption(TaskFolders.TaskFolders));
  const path = yield* Path.Path;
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
      const checkout = taskFolderCheckout(folder, repository.path);
      if (checkout === undefined) return Effect.fail(unreadable(repository.path));
      return Effect.succeed({
        name: workspaceRepositoryName(path, folder, checkout.worktreePath, checkout.name),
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

/**
 * Each repository of a workspace with the commit it began at and the head `receipt` verified, as
 * its review judges them. One the receipt or the delivery has no commit for is left out.
 */
export const reviewedRepositories = (
  checkouts: ReadonlyArray<FactoryWorkspaceCheckout>,
  receipt: Pick<FactoryVerifyReceipt, "repositories">,
): ReadonlyArray<FactoryReviewedRepository> =>
  checkouts.flatMap(({ name, path, baseline }) => {
    const headSha = receipt.repositories?.find((verified) => verified.path === name)?.headSha;
    return baseline === null || headSha === undefined ? [] : [{ name, path, baseline, headSha }];
  });

/**
 * The files the repositories' commits changed, each by its path from the workspace's project
 * folder, as a review's evidence paths name them.
 */
export const readWorkspaceChangedPaths = (repositories: ReadonlyArray<FactoryReviewedRepository>) =>
  Effect.forEach(
    repositories.filter(({ baseline, headSha }) => baseline !== headSha),
    ({ name, path, baseline, headSha }) =>
      readChangedPaths(path, baseline, headSha).pipe(
        Effect.map((files) => (name === "" ? files : files.map((file) => `${name}/${file}`))),
      ),
  ).pipe(Effect.map((changed) => changed.flat()));
