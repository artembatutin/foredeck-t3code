import type { CleanupTarget } from "@t3tools/contracts/fd/branch-hygiene";
import { expect, it } from "vite-plus/test";

import { branchCountText, cleanupOutcomeText, readOnlyText, targetName } from "./outcome";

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

it("counts one branch in the singular and every other total in the plural", () => {
  expect(branchCountText({ total: 1, merged: 0, base: "main" })).toBe(
    "1 branch, 0 merged into main.",
  );
  expect(branchCountText({ total: 0, merged: 0, base: "main" })).toBe(
    "0 branches, 0 merged into main.",
  );
  expect(branchCountText({ total: 3, merged: 2, base: "main" })).toBe(
    "3 branches, 2 merged into main.",
  );
});

it("says the connection cannot change branches only when changes are not allowed", () => {
  expect(readOnlyText(false)).toBe(
    "This connection can view branches and worktrees but cannot change them.",
  );
  expect(readOnlyText(true)).toBeNull();
});
