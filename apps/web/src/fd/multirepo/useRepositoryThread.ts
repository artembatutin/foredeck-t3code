import type { RepositoryThread } from "@t3tools/client-runtime/fd/multirepo";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useQuietThreadShellSelector, useThreadWorkspace } from "../../state/entities";

const selectWorkspaceBinding = (shell: EnvironmentThreadShell | null) => shell?.workspaceBinding;

/** What the repository helpers read of a thread, without redrawing on its other shell changes. */
export function useRepositoryThread(threadRef: ScopedThreadRef | null): RepositoryThread | null {
  const workspace = useThreadWorkspace(threadRef);
  const workspaceBinding = useQuietThreadShellSelector(threadRef, selectWorkspaceBinding);
  if (threadRef === null || workspace === null) return null;
  return {
    id: threadRef.threadId,
    worktreePath: workspace.worktreePath,
    ...(workspaceBinding ? { workspaceBinding } : {}),
  };
}
