import {
  repositorySelectionAtom,
  repositoryWorkspace,
  repositoryWorkspaceKey,
  resolveRepositoryFileReference,
  type RepositoryProject,
  type RepositoryThread,
} from "@t3tools/client-runtime/fd/multirepo";
import {
  findLatestTurnChangingFile,
  type ThreadCheckpointSummary,
} from "@t3tools/client-runtime/state/thread-checkpoints";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

export interface TurnFileMatch {
  readonly summary: ThreadCheckpointSummary;
  readonly path: string;
  /** Set for a multi-repository thread: the repository whose diff holds the file. */
  readonly repositoryId?: string;
}

/**
 * Finds the latest turn that changed a linked file. A multi-repository thread records one diff per
 * repository, so its search stays in the repository that holds the file.
 */
export function findTurnChangingLinkedFile(input: {
  readonly project: RepositoryProject | null;
  readonly thread: RepositoryThread | null;
  readonly summaries: ReadonlyArray<ThreadCheckpointSummary>;
  readonly fullPath: string | undefined;
  readonly relativePath: string | undefined;
}): TurnFileMatch | null {
  const { project, thread, summaries, fullPath, relativePath } = input;
  if (!repositoryWorkspace(project, thread, null).isMultiRepository) {
    return relativePath ? findLatestTurnChangingFile(summaries, relativePath) : null;
  }
  const path = fullPath ?? relativePath;
  if (!path) return null;
  const file = resolveRepositoryFileReference(project, thread, path);
  const repositoryId = file.scope?.repository.id;
  if (repositoryId === undefined) return null;
  const found = findLatestTurnChangingFile(
    summaries.flatMap((summary) => {
      const group = summary.repositoryGroups?.find((entry) => entry.repository.id === repositoryId);
      return group?.available ? [{ summary, files: group.files }] : [];
    }),
    file.path,
  );
  return found ? { summary: found.summary.summary, path: found.path, repositoryId } : null;
}

export function selectThreadRepository(
  registry: AtomRegistry.AtomRegistry,
  project: RepositoryProject | null,
  thread: RepositoryThread | null,
  repositoryId: string,
) {
  registry.set(repositorySelectionAtom(repositoryWorkspaceKey(project, thread)), repositoryId);
}
