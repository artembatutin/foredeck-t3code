import { describe, expect, it } from "vite-plus/test";

import { rewindDialogMode } from "./rewindDialogMode";

describe("rewindDialogMode", () => {
  it("offers only a chat rewind without a worktree", () => {
    expect(rewindDialogMode({ worktreePath: null, fileRestore: null })).toBe("no-worktree");
  });

  it("explains a missing snapshot in a worktree thread", () => {
    expect(rewindDialogMode({ worktreePath: "/w", fileRestore: null })).toBe("no-snapshot");
  });

  it("passes file restore through", () => {
    expect(rewindDialogMode({ worktreePath: "/w", fileRestore: "files" })).toBe("files");
  });

  it("passes repository restore through", () => {
    expect(rewindDialogMode({ worktreePath: "/w", fileRestore: "repositories" })).toBe(
      "repositories",
    );
  });
});
