import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type WorktreeSetupSnapshot } from "@t3tools/contracts/worktreeSetup";
import { assert, describe, it } from "@effect/vitest";

import {
  FactoryWorkspacePreparationError,
  preparationFailureReason,
} from "./FactoryThreadEffects.ts";

const threadId = ThreadId.make("factory-thread:delivery:1");

const stage = (
  id: WorktreeSetupSnapshot["stages"][number]["id"],
  status: WorktreeSetupSnapshot["stages"][number]["status"],
) => ({ id, status, startedAt: null, endedAt: null, percent: null, detail: null, tail: [] });

const snapshot = (overrides: Partial<WorktreeSetupSnapshot>): WorktreeSetupSnapshot => ({
  threadId,
  phase: "failed",
  startedAt: "2026-12-13T23:15:00.000Z",
  endedAt: "2026-12-13T23:15:01.000Z",
  branch: null,
  baseRef: null,
  worktreePath: null,
  setupScript: null,
  stages: [],
  error: null,
  sequence: 1,
  ...overrides,
});

describe("a workspace that could not be prepared", () => {
  it("names the git worktree failure and Git's own error", () => {
    const reason = preparationFailureReason(
      snapshot({
        stages: [stage("fetch", "done"), stage("checkout", "failed")],
        error:
          "Workspace preparation failed during create worktree: fatal: cannot lock ref 'refs/heads/feature/x': Operation not permitted",
      }),
    );
    assert.strictEqual(
      new FactoryWorkspacePreparationError({ threadId, reason }).message,
      `Factory could not prepare the workspace of thread ${threadId}: creating the git worktree failed: fatal: cannot lock ref 'refs/heads/feature/x': Operation not permitted.`,
    );
  });

  it("names a setup command that failed", () => {
    assert.strictEqual(
      preparationFailureReason(
        snapshot({
          stages: [stage("checkout", "done"), stage("setup-script", "failed")],
          error: "Workspace preparation failed during run setup script: exit code 1",
        }),
      ),
      "running the project's setup command failed: exit code 1",
    );
  });

  it("keeps core's text when no stage is marked failed", () => {
    assert.strictEqual(
      preparationFailureReason(
        snapshot({ error: "Workspace preparation failed: ENOSPC: no space left on device" }),
      ),
      "Workspace preparation failed: ENOSPC: no space left on device",
    );
    assert.strictEqual(preparationFailureReason(null), "its preparation ended without a worktree");
  });

  it("cuts credentials out of the cause", () => {
    assert.strictEqual(
      new FactoryWorkspacePreparationError({
        threadId,
        reason: "fetch failed: https://user:ghp_abcdefghijkl@github.com/o/r.git denied.",
      }).message,
      `Factory could not prepare the workspace of thread ${threadId}: fetch failed: https://github.com/o/r.git denied.`,
    );
  });
});
