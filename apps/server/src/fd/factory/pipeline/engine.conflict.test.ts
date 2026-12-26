import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { describe, expect, it } from "vite-plus/test";

import { advance } from "./engine.ts";
import { FOLLOW_THROUGH_ROUNDS, queuedDeliveryState } from "./state.ts";
import type {
  FactoryAdvance,
  FactoryDeliveryState,
  FactoryEvent,
  FactoryOpenedPullRequest,
  FactoryResumeCheck,
} from "./state.ts";

const author = ThreadId.make("thread-author");
const reviewer = ThreadId.make("thread-reviewer");
const secondReviewer = ThreadId.make("thread-reviewer-2");
const authorRun = RunId.make("run-author");
const reviewRun = RunId.make("run-review");
const conflictRun = RunId.make("run-conflict");
const secondReviewRun = RunId.make("run-review-2");
const worktreePath = "/worktrees/item-7";
const head = "a".repeat(40);
const merged = "d".repeat(40);
const baseTip = "e".repeat(40);

const receiptOf = (headSha: string): FactoryVerifyReceipt => ({
  version: 1,
  headSha,
  tree: "c".repeat(40),
  startedAt: "2026-12-12T10:00:00.000Z",
  finishedAt: "2026-12-12T10:01:00.000Z",
  code: 0,
  timedOut: false,
  durationMs: 60_000,
  command: { executable: "vp", args: ["run", "fd:check"] },
  settingsHash: "settings-1",
  platform: "darwin-arm64",
  logPath: "/t3/userdata/fd-factory/delivery-1/verify-1.log",
  outputHash: "output-1",
});

const pullRequest: FactoryOpenedPullRequest = {
  number: 255,
  url: "https://github.com/acme/alpha/pull/255",
  headBranch: "fd/item-7",
};

/** The PR stage's result, with the watch it started, as the worker reports it. */
const opened = (effectId: number): FactoryEvent => ({
  type: "pr.opened",
  effectId,
  pullRequest,
  watch: { firstAt: 10, at: 10, armed: true, held: "2026-12-12T10:06:00.000Z" },
});

const passingReview = (round: number, threadId: ThreadId, runId: RunId, headSha: string) =>
  ({
    type: "review.submitted",
    round,
    threadId,
    runId,
    judgment: {
      type: "accepted",
      review: {
        source: "mcp",
        summary: {
          headSha,
          verdict: "pass",
          blocking: false,
          findings: { high: 0, medium: 0, low: 0 },
          reviewedAt: "2026-12-12T10:05:00.000Z",
        },
        evidencePath: `/t3/userdata/fd-factory/delivery-1/review-${round}.json`,
      },
    },
  }) satisfies FactoryEvent;

/** Feeds events in order and returns the last step. */
const run = (delivery: FactoryDeliveryState, ...events: FactoryEvent[]): FactoryAdvance =>
  events.reduce<FactoryAdvance>((last, event) => advance(last.delivery, event), {
    delivery,
    effects: [],
  });

// Effect ids, issued in order: the author launch (1), its settle check (2), verify (3), the
// reviewer launch (4), record (5), the PR (6), then the merge (7).
const MERGE = 7;

/** A single item on a pipeline that merges by itself, whose pull request opened and is merging. */
const merging = run(
  queuedDeliveryState({
    branch: "fd/item-7",
    baseRef: "main",
    pipeline: {
      start: "owner",
      codeReview: true,
      planApproval: "owner",
      reviewers: [],
      merge: "automatic",
    },
  }),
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
  { type: "command.finished", effectId: 3, outcome: { type: "receipt", receipt: receiptOf(head) } },
  {
    type: "thread.launched",
    effectId: 4,
    threadId: reviewer,
    runId: reviewRun,
    worktreePath,
    baseline: head,
  },
  passingReview(1, reviewer, reviewRun, head),
  { type: "run.finished", threadId: reviewer, runId: reviewRun, status: "completed" },
  {
    type: "approval.recorded",
    effectId: 5,
    outcome: { type: "approved", evidencePath: "/t3/userdata/fd-factory/delivery-1/approval.json" },
  },
  opened(6),
);

const conflicted = (effectId = MERGE, files = ["src/a.ts", "src/b.ts"]): FactoryEvent => ({
  type: "pr.merge_conflicted",
  effectId,
  files,
});

const resume = (check: Partial<FactoryResumeCheck> = {}): FactoryEvent => ({
  type: "resume",
  check: { deletedThreads: [], unrecordedAuthorRunEnded: false, worktree: null, ...check },
});

/** The merge as it blocked before conflict rounds: fd-he4qwg's block, word for word. */
const refusedForConflicts = advance(merging.delivery, {
  type: "effect.failed",
  effectId: MERGE,
  detail:
    "Pull request #255 was not merged: GitHub refused the request with HTTP 200: Pull Request has merge conflicts (at mergePullRequest). Merge it yourself, or Resume to try again.",
}).delivery;

describe("Factory engine: a merge refused because the branch conflicts with its base", () => {
  it("starts from a merge the pipeline issued once the pull request opened", () => {
    expect(merging.effects).toEqual([{ id: MERGE, type: "merge_pr" }]);
    expect(merging.delivery.followThrough?.rounds ?? 0).toBe(0);
  });

  it("runs a conflict round on the author thread instead of blocking", () => {
    const round = advance(merging.delivery, conflicted());
    const effect = { id: MERGE + 1, type: "send_conflict_turn", threadId: author } as const;
    expect(round.effects).toEqual([effect]);
    expect(round.delivery).toMatchObject({
      status: "running",
      block: null,
      stage: "follow_through",
      awaiting: { type: "effect", effect },
      followThrough: { rounds: 1 },
    });
  });

  it("merges again once the round's branch passes verify and review", () => {
    const round = advance(merging.delivery, conflicted()).delivery;
    // The turn reports the base tip it asked the thread to merge: the task's baseline from now.
    const turn = advance(round, {
      type: "turn.started",
      effectId: MERGE + 1,
      runId: conflictRun,
      baseline: baseTip,
    }).delivery;
    expect(turn.baseline).toBe(baseTip);
    expect(turn.awaiting).toEqual({ type: "run", threadId: author, runId: conflictRun });

    const settling = advance(turn, {
      type: "run.finished",
      threadId: author,
      runId: conflictRun,
      status: "completed",
    });
    expect(settling.effects).toEqual([
      { id: MERGE + 2, type: "check_settle", threadId: author, runId: conflictRun },
    ]);
    const verifying = advance(settling.delivery, {
      type: "settle.checked",
      effectId: MERGE + 2,
      result: { status: "settled" },
    });
    expect(verifying.effects).toEqual([{ id: MERGE + 3, type: "run_command", stage: "verify" }]);
    // The round may change code beyond the conflicted hunks, so review runs as for any round.
    const reviewing = advance(verifying.delivery, {
      type: "command.finished",
      effectId: MERGE + 3,
      outcome: { type: "receipt", receipt: receiptOf(merged) },
    });
    expect(reviewing.effects).toMatchObject([
      { id: MERGE + 4, type: "launch_thread", role: "reviewer" },
    ]);
    const publishing = run(
      reviewing.delivery,
      {
        type: "thread.launched",
        effectId: MERGE + 4,
        threadId: secondReviewer,
        runId: secondReviewRun,
        worktreePath,
        baseline: merged,
      },
      passingReview(2, secondReviewer, secondReviewRun, merged),
      {
        type: "run.finished",
        threadId: secondReviewer,
        runId: secondReviewRun,
        status: "completed",
      },
      {
        type: "approval.recorded",
        effectId: MERGE + 5,
        outcome: {
          type: "approved",
          evidencePath: "/t3/userdata/fd-factory/delivery-1/approval-2.json",
        },
      },
    );
    expect(publishing.effects).toEqual([{ id: MERGE + 6, type: "open_pr" }]);
    const mergingAgain = advance(publishing.delivery, opened(MERGE + 6));
    expect(mergingAgain.effects).toEqual([{ id: MERGE + 7, type: "merge_pr" }]);
    expect(mergingAgain.delivery.status).toBe("pr_open");
    // The round still counts against the follow-through limit.
    expect(mergingAgain.delivery.followThrough?.rounds).toBe(1);
  });

  it("takes only the merge it awaits: a stale conflict result changes nothing", () => {
    const stale = advance(merging.delivery, conflicted(MERGE - 1));
    expect(stale.delivery).toBe(merging.delivery);
    expect(stale.effects).toEqual([]);
  });

  it("blocks naming the conflicted files once its follow-through rounds are spent", () => {
    const followThrough = merging.delivery.followThrough;
    if (followThrough === undefined) throw new Error("the pull request is not followed");
    const spent: FactoryDeliveryState = {
      ...merging.delivery,
      followThrough: { ...followThrough, rounds: FOLLOW_THROUGH_ROUNDS },
    };
    const step = advance(spent, conflicted());
    expect(step.effects).toEqual([]);
    expect(step.delivery).toMatchObject({
      status: "blocked",
      awaiting: null,
      block: { reason: "merge_conflict", files: ["src/a.ts", "src/b.ts"] },
    });
    // A project's own limit counts the same way.
    const ownLimit: FactoryDeliveryState = {
      ...merging.delivery,
      limits: { ...merging.delivery.limits, maxFollowThroughRounds: 0 },
    };
    expect(advance(ownLimit, conflicted()).delivery.block).toEqual({
      reason: "merge_conflict",
      files: ["src/a.ts", "src/b.ts"],
    });
  });

  it("starts a conflict round on resume, with the rounds allowed again", () => {
    const followThrough = merging.delivery.followThrough;
    if (followThrough === undefined) throw new Error("the pull request is not followed");
    const spent = advance(
      { ...merging.delivery, followThrough: { ...followThrough, rounds: FOLLOW_THROUGH_ROUNDS } },
      conflicted(),
    ).delivery;
    const resumed = advance(spent, resume());
    expect(resumed.effects).toEqual([
      { id: MERGE + 1, type: "send_conflict_turn", threadId: author },
    ]);
    expect(resumed.delivery).toMatchObject({
      status: "running",
      block: null,
      stage: "follow_through",
      followThrough: { rounds: 1 },
    });
  });

  it("starts a conflict round when resuming a merge refused for conflicts before rounds existed", () => {
    expect(refusedForConflicts.block?.reason).toBe("effect_failed");
    const resumed = advance(refusedForConflicts, resume());
    expect(resumed.effects).toEqual([
      { id: MERGE + 1, type: "send_conflict_turn", threadId: author },
    ]);
    expect(resumed.delivery).toMatchObject({ status: "running", block: null });
  });

  it("blocks on resume when the thread the round goes to was deleted", () => {
    const resumed = advance(refusedForConflicts, resume({ deletedThreads: [author] }));
    expect(resumed.effects).toEqual([]);
    expect(resumed.delivery.block).toEqual({ reason: "thread_deleted", threadId: author });
  });
});

describe("Factory engine: a merge refused for any other reason", () => {
  const refused = advance(merging.delivery, {
    type: "effect.failed",
    effectId: MERGE,
    detail:
      "Pull request #255 was not merged: GitHub refused the request with HTTP 405: Required status check is expected. Merge it yourself, or Resume to try again.",
  }).delivery;

  it("still blocks with the effect failure", () => {
    expect(refused).toMatchObject({
      status: "blocked",
      block: { reason: "effect_failed", effect: { id: MERGE, type: "merge_pr" } },
    });
  });

  it("runs no conflict round on resume", () => {
    const resumed = advance(refused, resume());
    expect(resumed.effects.map((effect) => effect.type)).not.toContain("send_conflict_turn");
  });
});
