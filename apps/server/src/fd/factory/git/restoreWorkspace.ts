import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import type * as TaskFolders from "../../../workspace/TaskFolders.ts";
import type { FactoryDeliveryState } from "../pipeline/state.ts";
import type { FactoryWorkspaceCheckout } from "./deliveryWorkspace.ts";
import { repositoryLabel } from "./workspaceState.ts";

/**
 * Puts back each repository's worktree a workspace lost, checked out from the delivery's branch
 * through core's task folders, before a resume reads it. Returns the problems that block it: a
 * repository whose branch is gone too, by name, or a restore core could not finish. None when
 * nothing is missing.
 */
export const restoreWorkspace = Effect.fn("FactoryDeliveryWorkspace.restore")(function* (
  taskFolders: TaskFolders.TaskFolders["Service"],
  state: FactoryDeliveryState,
  checkouts: ReadonlyArray<FactoryWorkspaceCheckout>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const { worktreePath, branch } = state;
  if (worktreePath === null) return [];
  const missing = yield* Effect.filter(checkouts, (checkout) =>
    fileSystem.exists(path.join(checkout.path, ".git")).pipe(
      Effect.map((present) => !present),
      Effect.orElseSucceed(() => false),
    ),
  );
  if (missing.length === 0) return [];
  const repositoryOf = (checkout: FactoryWorkspaceCheckout) =>
    state.repositories?.[checkouts.indexOf(checkout)]?.path ?? checkout.path;
  const branchGone = yield* Effect.filter(missing, (checkout) =>
    git.listLocalBranchNames(repositoryOf(checkout)).pipe(
      Effect.map((names) => !names.includes(branch)),
      Effect.orElseSucceed(() => true),
    ),
  );
  if (branchGone.length > 0) {
    return branchGone.map(
      ({ name }) =>
        `In repository ${repositoryLabel(name)}: its worktree and branch ${branch} are both gone, so Factory cannot put its work back.`,
    );
  }
  const folder = yield* taskFolders.find(worktreePath).pipe(Effect.orElseSucceed(() => null));
  if (folder === null) {
    return [`The delivery's workspace at ${worktreePath} is no longer recorded.`];
  }
  return yield* taskFolders
    .restore({
      taskFolder: folder,
      branch,
      projectCommands: "permitted",
      recreate: (checkout) =>
        git.createWorktree({
          cwd: checkout.repositoryPath,
          refName: branch,
          path: checkout.worktreePath,
        }),
    })
    .pipe(
      Effect.as([] as ReadonlyArray<string>),
      Effect.catch((error) =>
        Effect.succeed([`Factory could not put back the workspace's worktrees: ${error.message}`]),
      ),
    );
});
