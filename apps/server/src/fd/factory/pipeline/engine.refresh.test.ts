import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryPipelineSettings, FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { describe, expect, it } from "vite-plus/test";

import { advance } from "./engine.ts";
import { queuedDeliveryState } from "./state.ts";
import type {
  FactoryAdvance,
  FactoryDeliveryState,
  FactoryEvent,
  FactoryOpenedPullRequest,
} from "./state.ts";

const author = ThreadId.make("thread-author");
const reviewer = ThreadId.make("thread-reviewer");
const authorRun = RunId.make("run-author");
const reviewRun = RunId.make("run-review");
const worktreePath = "/worktrees/item-7";
const head = "a".repeat(40);
const base = "d".repeat(40);
const mergeCommit = "e".repeat(40);

const receiptOn = (headSha: string, code = 0): FactoryVerifyReceipt => ({
  version: 1,
  headSha,
  tree: "c".repeat(40),
  startedAt: "2026-10-24T10:00:00.000Z",
  finishedAt: "2026-10-24T10:01:00.000Z",
  code,
  timedOut: false,
  durationMs: 60_000,
  command: { executable: "vp", args: ["test", "run"] },
  settingsHash: "settings-1",
  platform: "darwin-arm64",
  logPath: "/t3/userdata/fd-factory/delivery-1/verify-1.log",
  outputHash: "output-1",
});

const pullRequest: FactoryOpenedPullRequest = {
  number: 42,
  url: "https://github.com/acme/alpha/pull/42",
  headBranch: "fd/item-7",
};

const automatic: FactoryPipelineSettings = {
  start: "owner",
  codeReview: true,
  planApproval: "owner",
  reviewers: [],
  merge: "automatic",
};

const run = (delivery: FactoryDeliveryState, ...events: FactoryEvent[]): FactoryAdvance =>
  events.reduce<FactoryAdvance>((last, event) => advance(last.delivery, event), {
    delivery,
    effects: [],
  });

// Effect ids, issued in order: the author launch (1), its settle check (2), verify (3), the
// reviewer launch (4), record (5), the PR (6), then its merge (7).
const MERGE = 7;

/** A single item whose pipeline merges by itself, awaiting the merge of its open pull request. */
const merging = run(
  queuedDeliveryState({ branch: "fd/item-7", baseRef: "main", pipeline: automatic }),
  { type: "start" },
  {
    type: "thread.launched",
    effectId: 1,
    threadId: author,
    runId: authorRun,
    worktreePath,
    baseline: "b".repeat(40),
  },
  { type: "run.finished", threadId: author, runId: authorRun, status: "completed" },
  { type: "settle.checked", effectId: 2, result: { status: "settled" } },
  { type: "command.finished", effectId: 3, outcome: { type: "receipt", receipt: receiptOn(head) } },
  {
    type: "thread.launched",
    effectId: 4,
    threadId: reviewer,
    runId: reviewRun,
    worktreePath,
    baseline: head,
  },
  {
    type: "review.submitted",
    round: 1,
    threadId: reviewer,
    runId: reviewRun,
    judgment: {
      type: "accepted",
      review: {
        source: "mcp",
        summary: {
          headSha: head,
          verdict: "pass",
          blocking: false,
          findings: { high: 0, medium: 0, low: 0 },
          reviewedAt: "2026-10-24T10:05:00.000Z",
        },
        evidencePath: "/t3/userdata/fd-factory/delivery-1/review-1.json",
      },
    },
  },
  { type: "run.finished", threadId: reviewer, runId: reviewRun, status: "completed" },
  {
    type: "approval.recorded",
    effectId: 5,
    outcome: { type: "approved", evidencePath: "/t3/userdata/fd-factory/delivery-1/approval.json" },
  },
  { type: "pr.opened", effectId: 6, pullRequest },
).delivery;

const moved: FactoryEvent = { type: "pr.base_moved", effectId: MERGE, base, branch: "main" };
const refreshing = advance(merging, moved);
const verifying = advance(refreshing.delivery, {
  type: "base.refreshed",
  effectId: MERGE + 1,
  headSha: mergeCommit,
});
const verified = (code: number) =>
  advance(verifying.delivery, {
    type: "command.finished",
    effectId: MERGE + 2,
    outcome: {
      type: "receipt",
      receipt: receiptOn(mergeCommit, code),
      ...(code === 0 ? {} : { fingerprint: "verify:merge-tree" }),
    },
  });

describe("Factory engine: a merge whose base moved", () => {
  it("awaits its merge once its pull request opens", () => {
    expect(merging.status).toBe("pr_open");
    expect(merging.awaiting).toEqual({ type: "effect", effect: { id: MERGE, type: "merge_pr" } });
  });

  it("brings the base in on its branch instead of merging", () => {
    expect(refreshing.delivery).toMatchObject({
      status: "running",
      stage: "refresh",
      refresh: { base, branch: "main" },
    });
    expect(refreshing.effects).toEqual([
      { id: MERGE + 1, type: "refresh_base", base, branch: "main" },
    ]);
  });

  it("verifies the merge commit, judging its own commits from the base it merged", () => {
    expect(verifying.delivery.baseline).toBe(base);
    expect(verifying.delivery.stage).toBe("refresh");
    expect(verifying.effects).toEqual([{ id: MERGE + 2, type: "run_command", stage: "refresh" }]);
  });

  it("records a passing merge commit with no new review, then publishes and merges it", () => {
    const passed = verified(0);
    expect(passed.delivery.stage).toBe("record");
    expect(passed.effects).toEqual([{ id: MERGE + 3, type: "record_approval" }]);
    expect(passed.delivery.reviewRound).toBe(merging.reviewRound);
    expect(passed.delivery.reviews).toEqual(merging.reviews);
    expect(passed.delivery.receipts.at(-1)?.headSha).toBe(mergeCommit);

    const approved = advance(passed.delivery, {
      type: "approval.recorded",
      effectId: MERGE + 3,
      outcome: { type: "approved", evidencePath: "/t3/userdata/fd-factory/delivery-1/a.json" },
    });
    expect(approved.delivery).toMatchObject({ status: "approved", stage: "pr" });
    expect(approved.delivery.refresh).toBeUndefined();
    expect(approved.effects).toEqual([{ id: MERGE + 4, type: "open_pr" }]);

    const republished = advance(approved.delivery, {
      type: "pr.opened",
      effectId: MERGE + 4,
      pullRequest,
    });
    expect(republished.effects).toEqual([{ id: MERGE + 5, type: "merge_pr" }]);
  });

  it("answers a failing merge commit with a fix round, counted against the fix limit", () => {
    const failed = verified(3);
    expect(failed.delivery).toMatchObject({
      status: "running",
      stage: "repair",
      rounds: { fix: 1, review: 0 },
      fingerprints: ["verify:merge-tree"],
    });
    expect(failed.delivery.refresh).toBeUndefined();
    expect(failed.effects).toEqual([
      { id: MERGE + 3, type: "send_repair_turn", kind: "fix-verify", threadId: author, round: 1 },
    ]);
  });

  it("blocks a failing merge commit once the fix rounds are spent", () => {
    const spent = {
      ...verifying.delivery,
      rounds: { fix: verifying.delivery.limits.maxFixRounds, review: 0 },
    };
    const failed = advance(spent, {
      type: "command.finished",
      effectId: MERGE + 2,
      outcome: { type: "receipt", receipt: receiptOn(mergeCommit, 3) },
    });
    expect(failed.delivery.status).toBe("blocked");
    expect(failed.delivery.block).toEqual({ reason: "verify_failed" });
  });

  it("takes a move only for the merge it awaits, and a refresh only for its own effect", () => {
    expect(advance(merging, { ...moved, effectId: MERGE - 1 }).delivery).toBe(merging);
    expect(
      advance(refreshing.delivery, { type: "base.refreshed", effectId: MERGE, headSha: head })
        .delivery,
    ).toBe(refreshing.delivery);
  });
});
