import { describe, expect, it } from "vite-plus/test";

import { renderConflictPrompt, renderWorkspaceConflictPrompt } from "./conflict.ts";

const STOP_AND_SAY_SO =
  "- Stop and say so when you need credentials you do not have or a decision only the owner can make.";

describe("the conflict round's rules", () => {
  // A conflict round runs outside the stages that accept `factory_ask_owner`, so this rule is
  // its only way to stop for the owner.
  it("keep the stop-and-say-so rule in a single repository's and a workspace's conflict prompt", () => {
    const branch = "feature/export";
    const sha = "a".repeat(40);
    for (const prompt of [
      renderConflictPrompt({
        branch,
        baseBranch: "main",
        baseSha: sha,
        files: ["src/a.ts"],
        verifyCommand: null,
      }),
      renderWorkspaceConflictPrompt({
        branch,
        repositories: [{ repository: "app", branch: "main", sha, files: ["src/a.ts"] }],
        verifyCommand: "vp run fd:check",
      }),
    ]) {
      expect(prompt).toContain(STOP_AND_SAY_SO);
      expect(prompt).not.toContain("factory_ask_owner");
    }
  });
});
