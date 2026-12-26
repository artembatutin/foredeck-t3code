import {
  resolveRepositoryFileReference,
  type RepositoryFileScope,
} from "@t3tools/client-runtime/fd/multirepo";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { readProject, readThreadShell } from "../../state/entities";
import { type FileTabMode, useRightPanelStore } from "../../rightPanelStore";

/** The repository a transcript path belongs to, and the path inside it. */
export function resolveThreadRepositoryFile(
  ref: ScopedThreadRef,
  path: string,
  scope?: RepositoryFileScope,
): { path: string; scope?: RepositoryFileScope } {
  if (scope) return { path, scope };
  const thread = readThreadShell(ref);
  const project = thread
    ? readProject({ environmentId: ref.environmentId, projectId: thread.projectId })
    : null;
  return resolveRepositoryFileReference(project, thread, path);
}

/** Unqualified transcript paths use the conversation's default checkout, never a later UI selection. */
export function openRepositoryFile(
  ref: ScopedThreadRef,
  path: string,
  line?: number,
  scope?: RepositoryFileScope,
  tabMode?: FileTabMode,
) {
  const resolved = resolveThreadRepositoryFile(ref, path, scope);
  useRightPanelStore
    .getState()
    .openFile(ref, resolved.path, line, tabMode, ...(resolved.scope ? [resolved.scope] : []));
}
