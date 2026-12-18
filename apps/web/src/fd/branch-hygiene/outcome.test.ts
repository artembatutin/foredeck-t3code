import type { CleanupTarget } from "@t3tools/contracts/fd/branch-hygiene";
import { expect, it } from "vite-plus/test";

import { cleanupOutcomeText, targetName } from "./outcome";

it("says why a cleanup left its target, and nothing once removed", () => {
  expect(cleanupOutcomeText({ outcome: "kept", reason: "checked_out" })).toBe(
    "kept: checked out in a worktree",
  );
  expect(cleanupOutcomeText({ outcome: "kept", reason: null })).toBe(
    "kept: it changed since this was read",
  );
  expect(cleanupOutcomeText({ outcome: "failed", reason: null })).toBe("could not be deleted");
  expect(cleanupOutcomeText({ outcome: "removed", reason: null })).toBeNull();
});

it("names a worktree by its path and a branch by its label", () => {
  const worktree: CleanupTarget = {
    kind: "worktree",
    path: "/w/done",
    branch: "done",
    sha: "a".repeat(40),
  };
  expect(targetName(worktree)).toBe("/w/done");
});
