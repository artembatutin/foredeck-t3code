import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryPipelineSettings,
  FactoryReviewerSpec,
  FactoryReviewSummary,
  FactoryVerifyReceipt,
} from "@t3tools/contracts/fd/factory";
import { describe, expect, it } from "vite-plus/test";

import { advance } from "./engine.ts";
import { queuedDeliveryState } from "./state.ts";
import type {
  FactoryDeliveryState,
  FactoryEffect,
  FactoryEvent,
  FactoryResumeCheck,
} from "./state.ts";

const author = ThreadId.make("thread-author");
const worktreePath = "/worktrees/item-7";
const head = "a".repeat(40);

const receipt = (code: number): FactoryVerifyReceipt => ({
  version: 1,
  headSha: head,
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

const security: FactoryReviewerSpec = {
  id: "security",
  name: "Security",
  instructions: "Check every new endpoint for auth.",
  model: null,
};
const docs: FactoryReviewerSpec = {
  id: "docs",
  name: "Docs",
  instructions: "Check the user guide.",
  model: null,
};
const pipeline = (codeReview: boolean, ...reviewers: FactoryReviewerSpec[]) =>
  ({
    start: "owner",
    codeReview,
    planApproval: "owner",
    merge: "owner",
    reviewers,
  }) satisfies FactoryPipelineSettings;

const summary = (blocking: boolean): FactoryReviewSummary => ({
  headSha: head,
  verdict: blocking ? "changes-required" : "pass",
  blocking,
  findings: { high: blocking ? 1 : 0, medium: 0, low: 0 },
  reviewedAt: "2026-10-24T10:05:00.000Z",
});

let runs = 0;
const nextRun = () => RunId.make(`run-${(runs += 1)}`);

const awaited = (delivery: FactoryDeliveryState): FactoryEffect => {
  if (delivery.awaiting?.type !== "effect") throw new Error("The delivery awaits no effect.");
  return delivery.awaiting.effect;
};
const awaitedRun = (delivery: FactoryDeliveryState) => {
  if (delivery.awaiting?.type !== "run") throw new Error("The delivery awaits no run.");
  return delivery.awaiting;
};
const fold = (delivery: FactoryDeliveryState, ...events: FactoryEvent[]) =>
  events.reduce((current, event) => advance(current, event).delivery, delivery);

/** The awaited effect's result, as the worker reports it. */
const verified = (delivery: FactoryDeliveryState, code = 0) =>
  fold(delivery, {
    type: "command.finished",
    effectId: awaited(delivery).id,
    outcome: {
      type: "receipt",
      receipt: receipt(code),
      ...(code === 0 ? {} : { fingerprint: "fp-verify" }),
    },
  });

/** Starts the awaited reviewer launch or follow-up turn on `thread`. */
const reviewerStarts = (delivery: FactoryDeliveryState, thread: ThreadId) => {
  const effect = awaited(delivery);
  const runId = nextRun();
  return effect.type === "launch_thread"
    ? fold(delivery, {
        type: "thread.launched",
        effectId: effect.id,
        threadId: thread,
        runId,
        worktreePath,
        baseline: head,
      })
    : fold(delivery, { type: "turn.started", effectId: effect.id, runId });
};

/** The running reviewer submits a review and its run completes. */
const reviews = (
  delivery: FactoryDeliveryState,
  blocking: boolean,
  fingerprint = `fp-${delivery.reviewRound}`,
) => {
  const { threadId, runId } = awaitedRun(delivery);
  return fold(
    delivery,
    {
      type: "review.submitted",
      round: delivery.reviewRound,
      threadId,
      runId,
      judgment: {
        type: "accepted",
        review: {
          source: "mcp",
          summary: summary(blocking),
          evidencePath: `/t3/userdata/fd-factory/delivery-1/review-${delivery.reviewRound}.json`,
          ...(blocking ? { fingerprint } : {}),
        },
      },
    },
    { type: "run.finished", threadId, runId, status: "completed" },
  );
};

/** Runs the awaited fix-review turn on the author thread and settles its branch. */
const authorFixes = (delivery: FactoryDeliveryState) => {
  const runId = nextRun();
  const started = fold(delivery, { type: "turn.started", effectId: awaited(delivery).id, runId });
  const ended = fold(started, {
    type: "run.finished",
    threadId: author,
    runId,
    status: "completed",
  });
  return fold(ended, {
    type: "settle.checked",
    effectId: awaited(ended).id,
    result: { status: "settled" },
  });
};

/** A delivery with this pipeline whose author's branch settled, awaiting its first verify. */
const verifying = (settings: FactoryPipelineSettings | undefined) => {
  const authorRun = nextRun();
  return fold(
    queuedDeliveryState({
      branch: "fd/item-7",
      baseRef: "main",
      limits: { maxFixRounds: 0, maxReviewRounds: 2 },
      ...(settings === undefined ? {} : { pipeline: settings }),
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
  );
};

const codeThread = ThreadId.make("thread-code");
const securityThread = ThreadId.make("thread-security");
const docsThread = ThreadId.make("thread-docs");

/** The awaited effect, without its id. */
const request = (delivery: FactoryDeliveryState) => {
  const { id: _, ...rest } = awaited(delivery);
  return rest;
};
const launch = (reviewer?: string) => ({
  type: "launch_thread",
  role: "reviewer",
  workspace: { type: "existing_worktree", worktreePath },
  ...(reviewer === undefined ? {} : { reviewer }),
});

describe("review passes", () => {
  it("runs the code review, then each reviewer in order, and records after the last", () => {
    const first = verified(verifying(pipeline(true, security, docs)));
    expect(request(first)).toEqual(launch());
    const second = reviews(reviewerStarts(first, codeThread), false);
    expect(second).toMatchObject({ stage: "review", reviewRound: 2, reviewPass: 1 });
    expect(request(second)).toEqual(launch("security"));
    const third = reviews(reviewerStarts(second, securityThread), false);
    expect(request(third)).toEqual(launch("docs"));
    const done = reviews(reviewerStarts(third, docsThread), false);
    expect(done.stage).toBe("record");
    expect(request(done)).toEqual({ type: "record_approval" });
    expect(
      done.reviews.map(({ round, threadId, summary }) => [round, threadId, summary.reviewer]),
    ).toEqual([
      [1, codeThread, undefined],
      [2, securityThread, { id: "security", name: "Security" }],
      [3, docsThread, { id: "docs", name: "Docs" }],
    ]);
  });

  it("runs only the reviewers with the code review off", () => {
    const first = verified(verifying(pipeline(false, security)));
    expect(request(first)).toEqual(launch("security"));
    expect(request(reviews(reviewerStarts(first, securityThread), false))).toEqual({
      type: "record_approval",
    });
  });

  it("runs the one built-in review for a delivery stored without a pipeline", () => {
    const first = verified(verifying(undefined));
    expect(request(first)).toEqual(launch());
    expect(request(reviews(reviewerStarts(first, codeThread), false))).toEqual({
      type: "record_approval",
    });
  });

  /** The security pass blocked and the author's fix-review reply settled: awaiting verify. */
  const answered = (fingerprint?: string) => {
    const first = verified(verifying(pipeline(true, security, docs)));
    const second = reviews(reviewerStarts(first, codeThread), false);
    const blocked = reviews(reviewerStarts(second, securityThread), true, fingerprint);
    expect(blocked).toMatchObject({ stage: "repair", rounds: { fix: 0, review: 1 } });
    expect(request(blocked)).toMatchObject({ type: "send_repair_turn", kind: "fix-review" });
    return authorFixes(blocked);
  };

  it("runs every pass again after a repair, the answered one as a follow-up", () => {
    const again = verified(answered());
    expect(again.reviewResponse?.answers).toBe(2);
    expect(again).toMatchObject({ stage: "review", reviewRound: 3 });
    expect(again.reviewPass).toBeUndefined();
    expect(request(again)).toEqual(launch());

    const followUp = reviews(reviewerStarts(again, ThreadId.make("thread-code-2")), false);
    expect(request(followUp)).toEqual({
      type: "send_review_follow_up_turn",
      threadId: securityThread,
      round: 4,
    });
    // Its submission comes from the reviewer's latest thread.
    expect(followUp.threads.reviewer).toBe(securityThread);

    const last = reviews(reviewerStarts(followUp, securityThread), false);
    expect(request(last)).toEqual(launch("docs"));
    const done = reviews(reviewerStarts(last, ThreadId.make("thread-docs-2")), false);
    expect(request(done)).toEqual({ type: "record_approval" });
  });

  it("takes a failure as repeated only from the reviewer that reported it before", () => {
    // The author changed no code, so every blocking review of the tree has one fingerprint.
    const tree = "fp-tree";
    const followUp = reviewerStarts(
      reviews(reviewerStarts(verified(answered(tree)), ThreadId.make("thread-code-2")), false),
      securityThread,
    );

    const other = reviews(reviewerStarts(reviews(followUp, false), docsThread), true, tree);
    expect(other).toMatchObject({ stage: "repair", rounds: { fix: 0, review: 2 } });
    expect(request(other)).toMatchObject({ type: "send_repair_turn", kind: "fix-review" });

    expect(reviews(followUp, true, tree)).toMatchObject({
      status: "blocked",
      block: { reason: "repeated_failure", stage: "review" },
    });
  });

  it("sends the follow-up to the pass the reply answers, not the last reviewer", () => {
    const first = verified(verifying(pipeline(true, security, docs)));
    const blocked = reviews(reviewerStarts(first, codeThread), true);
    const again = verified(authorFixes(blocked));
    expect(request(again)).toEqual({
      type: "send_review_follow_up_turn",
      threadId: codeThread,
      round: 2,
    });
  });

  it("holds a resume only on the deleted thread of the pass the reply answers", () => {
    // No fix round: the verify after the reply fails and blocks.
    const failed = verified(answered(), 1);
    expect(failed).toMatchObject({ status: "blocked", block: { reason: "verify_failed" } });
    const check = (deleted: ThreadId): FactoryResumeCheck => ({
      deletedThreads: [deleted],
      unrecordedAuthorRunEnded: false,
      worktree: {
        settle: { status: "settled" },
        commit: { headSha: head, tree: "c".repeat(40) },
        approvedSha: null,
      },
    });
    expect(fold(failed, { type: "resume", check: check(securityThread) })).toMatchObject({
      status: "blocked",
      block: { reason: "thread_deleted", threadId: securityThread },
    });
    const resumed = fold(failed, { type: "resume", check: check(codeThread) });
    expect(resumed).toMatchObject({ status: "running", stage: "verify" });
  });

  it("blocks when the answered pass's thread is deleted while an earlier pass runs", () => {
    const running = reviewerStarts(verified(answered()), ThreadId.make("thread-code-2"));
    expect(fold(running, { type: "thread.deleted", threadId: codeThread })).toBe(running);
    expect(fold(running, { type: "thread.deleted", threadId: securityThread }).block).toEqual({
      reason: "thread_deleted",
      threadId: securityThread,
    });
  });
});
