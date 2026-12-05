import { describe, expect, it } from "vite-plus/test";

import { folderGitState } from "./folderGitState";

describe("folderGitState", () => {
  it("says a worktree thread whose folder is not a repository lost its worktree", () => {
    expect(folderGitState({ worktreePath: "/worktrees/fd-1", isRepo: false })).toBe(
      "worktree-removed",
    );
  });

  it("keeps the initialize offer for a folder without a worktree that is not a repository", () => {
    expect(folderGitState({ worktreePath: null, isRepo: false })).toBe("not-repository");
    expect(folderGitState({ worktreePath: undefined, isRepo: false })).toBe("not-repository");
  });

  it("shows neither when the folder is a repository", () => {
    expect(folderGitState({ worktreePath: "/worktrees/fd-1", isRepo: true })).toBe("repository");
    expect(folderGitState({ worktreePath: null, isRepo: true })).toBe("repository");
  });
});
