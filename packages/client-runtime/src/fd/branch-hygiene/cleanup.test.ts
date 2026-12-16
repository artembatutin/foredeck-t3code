import { describe, expect, it } from "@effect/vitest";
import type { CleanupPreview, CleanupTarget } from "@t3tools/contracts/fd/branch-hygiene";

import {
  cleanupBatches,
  cleanupChoices,
  cleanupTargetKey,
  deletedBranches,
  firmKeepReason,
} from "./index.ts";

const branch = (name: string, scope: "local" | "remote" = "local"): CleanupTarget => ({
  kind: "branch",
  scope,
  remote: scope === "remote" ? "origin" : null,
  name,
  sha: "a".repeat(40),
});
const worktree: CleanupTarget = {
  kind: "worktree",
  path: "/worktrees/a",
  branch: "a",
  sha: "a".repeat(40),
};
const preview: CleanupPreview = {
  base: "origin/main",
  pullRequests: "known",
  remove: [worktree, branch("a"), branch("a", "remote")],
  propose: [
    {
      target: branch("left"),
      keep: ["unmerged", "unpushed"],
      ahead: 2,
      subject: "feat: try it",
      delivery: "fd-aaaaaa",
      endedAt: "2026-12-01T00:00:00.000Z",
    },
  ],
  kept: [],
};

describe("a cleanup's choices", () => {
  it("takes every merged row and no proposal until the owner says otherwise", () => {
    expect(cleanupChoices(preview, new Set(), new Set()).map(({ target }) => target)).toEqual(
      preview.remove,
    );
    const chosen = cleanupChoices(
      preview,
      new Set([cleanupTargetKey(branch("a", "remote"))]),
      new Set([cleanupTargetKey(branch("left"))]),
    );
    expect(chosen).toEqual([
      { target: worktree, confirmed: [] },
      { target: branch("a"), confirmed: [] },
      { target: branch("left"), confirmed: ["unmerged", "unpushed"] },
    ]);
  });

  it("sends them in order, none twice", () => {
    const choices = Array.from({ length: 60 }, (_, index) => ({
      target: branch(`b${index}`),
      confirmed: [],
    }));
    const batches = cleanupBatches(choices);
    expect(batches.map((batch) => batch.length)).toEqual([25, 25, 10]);
    expect(batches.flat()).toEqual(choices);
  });

  it("offers back only the branches that went", () => {
    expect(
      deletedBranches([
        { target: worktree, outcome: "removed", reason: null },
        { target: branch("a"), outcome: "removed", reason: null },
        { target: branch("b"), outcome: "kept", reason: "moved" },
      ]),
    ).toEqual([{ scope: "local", remote: null, name: "a", sha: "a".repeat(40) }]);
  });
});

describe("firmKeepReason", () => {
  it("names what no confirmation lifts", () => {
    expect(firmKeepReason(["unmerged", "checked_out"])).toBe("checked_out");
    expect(firmKeepReason(["unmerged", "unpushed"])).toBeUndefined();
  });
});
