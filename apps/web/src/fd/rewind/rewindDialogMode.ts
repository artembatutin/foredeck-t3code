export type RewindDialogMode = "files" | "repositories" | "no-worktree" | "no-snapshot";

export function rewindDialogMode(input: {
  readonly worktreePath: string | null;
  readonly fileRestore: "files" | "repositories" | null;
}): RewindDialogMode {
  if (input.worktreePath === null) return "no-worktree";
  return input.fileRestore ?? "no-snapshot";
}
