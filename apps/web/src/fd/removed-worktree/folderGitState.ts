export type FolderGitState = "repository" | "worktree-removed" | "not-repository";

/** A thread given a worktree whose folder reads as no repository lost that worktree. */
export function folderGitState(input: {
  readonly worktreePath: string | null | undefined;
  readonly isRepo: boolean;
}): FolderGitState {
  if (input.isRepo) return "repository";
  return input.worktreePath ? "worktree-removed" : "not-repository";
}
