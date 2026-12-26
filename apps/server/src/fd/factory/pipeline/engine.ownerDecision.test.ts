import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { describe, expect, it } from "vite-plus/test";

import { advance } from "./engine.ts";
import { queuedDeliveryState } from "./state.ts";
import type { FactoryAdvance, FactoryEffect, FactoryEvent, FactoryResumeCheck } from "./state.ts";

const author = ThreadId.make("thread-author");
const reviewer = ThreadId.make("thread-reviewer");
const worktreePath = "/worktrees/item-7";
const baseline = "b".repeat(40);

let runs = 0;
const nextRun = () => RunId.make(`run-${(runs += 1)}`);

const receiptOf = (headSha: string, tree: string): FactoryVerifyReceipt => ({
  version: 1,
  headSha,
  tree,
  startedAt: "2026-12-13T10:00:00.000Z",
  finishedAt: "2026-12-13T10:01:00.000Z",
  code: 0,
  timedOut: false,
  durationMs: 60_000,
  command: { executable: "npm", args: ["run", "verify"] },
  settingsHash: "settings-1",
  platform: "darwin-arm64",
  logPath: "/t3/userdata/fd-factory/delivery-1/verify.log",
  outputHash: "output-1",
});

/** The only effect a step issued. */
const effectOf = (step: FactoryAdvance): FactoryEffect => {
  const [effect, ...rest] = step.effects;
  if (effect === undefined || rest.length > 0) {
    throw new Error(`expected one effect, got ${step.effects.length}`);
  }
  return effect;
};

const feed = (step: FactoryAdvance, ...events: FactoryEvent[]): FactoryAdvance =>
  events.reduce<FactoryAdvance>((last, event) => advance(last.delivery, event), step);

/** A single item whose author ran and whose branch settled: it awaits verify. */
const atVerify = (limits = { maxFixRounds: 2, maxReviewRounds: 2 }) => {
  const runId = nextRun();
  return feed(
    {
      delivery: queuedDeliveryState({ branch: "fd/item-7", baseRef: "main", limits }),
      effects: [],
    },
    { type: "start" },
    { type: "thread.launched", effectId: 1, threadId: author, runId, worktreePath, baseline },
    { type: "run.finished", threadId: author, runId, status: "completed" },
    { type: "settle.checked", effectId: 2, result: { status: "settled" } },
  );
};

const verified = (step: FactoryAdvance, headSha: string, tree: string) => {
  const effect = effectOf(step);
  expect(effect.type).toBe("run_command");
  return feed(step, {
    type: "command.finished",
    effectId: effect.id,
    outcome: { type: "receipt", receipt: receiptOf(headSha, tree) },
  });
};

interface ReviewFacts {
  readonly headSha: string;
  readonly tree: string;
  /** The criteria the review found failed. */
  readonly unmet: ReadonlyArray<number>;
  /** Set when those are the owner's to decide (see `owner_decision`). */
  readonly ownerDecision?: ReadonlyArray<string>;
}

/** The reviewer's run for the issued launch or turn: it submits `facts` and completes. */
const reviewed = (step: FactoryAdvance, facts: ReviewFacts) => {
  const effect = effectOf(step);
  const runId = nextRun();
  const started: FactoryEvent =
    effect.type === "launch_thread"
      ? {
          type: "thread.launched",
          effectId: effect.id,
          threadId: reviewer,
          runId,
          worktreePath,
          baseline: facts.headSha,
        }
      : { type: "turn.started", effectId: effect.id, runId };
  const running = feed(step, started);
  return feed(
    running,
    {
      type: "review.submitted",
      round: running.delivery.reviewRound,
      threadId: reviewer,
      runId,
      judgment: {
        type: "accepted",
        review: {
          source: "mcp",
          summary: {
            headSha: facts.headSha,
            verdict: "pass",
            blocking: facts.unmet.length > 0,
            findings: { high: 0, medium: 0, low: 1 },
            reviewedAt: "2026-12-13T10:05:00.000Z",
          },
          evidencePath: "/t3/userdata/fd-factory/delivery-1/review.json",
          ...(facts.unmet.length === 0 ? {} : { fingerprint: `failure:${facts.tree}` }),
          details: {
            findings: [],
            criteria: facts.unmet.map((criterion) => ({
              criterion,
              status: "failed" as const,
              detail: "Screenshots are not in the repository.",
            })),
            missingEvidence: [],
            omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
          },
          ...(facts.ownerDecision === undefined ? {} : { ownerDecision: facts.ownerDecision }),
        },
      },
    },
    { type: "run.finished", threadId: reviewer, runId, status: "completed" },
  );
};

/** The author's fix-review round, which commits nothing new: it awaits verify again. */
const repaired = (step: FactoryAdvance) => {
  const effect = effectOf(step);
  expect(effect.type).toBe("send_repair_turn");
  const runId = nextRun();
  const settling = feed(
    step,
    { type: "turn.started", effectId: effect.id, runId },
    { type: "run.finished", threadId: author, runId, status: "completed" },
  );
  return feed(settling, {
    type: "settle.checked",
    effectId: effectOf(settling).id,
    result: { status: "settled" },
  });
};

const resumeCheck = (
  commit: { readonly headSha: string; readonly tree: string },
  overrides: Partial<FactoryResumeCheck> = {},
): FactoryResumeCheck => ({
  deletedThreads: [],
  unrecordedAuthorRunEnded: false,
  worktree: { settle: { status: "settled" }, commit, approvedSha: null },
  ...overrides,
});

const head = (n: number) => String(n).repeat(40).slice(0, 40);
const tree = (n: number) => `${n}`.padStart(40, "t");

const SCREENSHOTS =
  "Criterion 1 (Screenshots for the required device sizes exist): add approved PNGs, or move the screenshots to an owner item.";

describe("a review whose only unmet criteria are the owner's", () => {
  it("blocks owner_decision after one round, with no repair round", () => {
    const step = reviewed(verified(atVerify(), head(1), tree(1)), {
      headSha: head(1),
      tree: tree(1),
      unmet: [1],
      ownerDecision: [SCREENSHOTS],
    });
    expect(step.effects).toEqual([]);
    expect(step.delivery.status).toBe("blocked");
    expect(step.delivery.block).toEqual({
      reason: "owner_decision",
      role: "reviewer",
      threadId: reviewer,
      questions: [SCREENSHOTS],
    });
    expect(step.delivery.rounds.review).toBe(0);
  });

  it("still sends a repair round when the author can meet an unmet criterion", () => {
    const step = reviewed(verified(atVerify(), head(1), tree(1)), {
      headSha: head(1),
      tree: tree(1),
      unmet: [1],
    });
    expect(effectOf(step)).toMatchObject({ type: "send_repair_turn", kind: "fix-review" });
  });
});

describe("review rounds", () => {
  /**
   * Three blocking rounds on new commits spend `maxReviewRounds` (2) repairs and block; the owner
   * resumes on the unchanged commit and the review finds the same again, as the delivery behind
   * this item did nine times.
   */
  const spent = () => {
    let step = verified(atVerify(), head(1), tree(1));
    step = reviewed(step, { headSha: head(1), tree: tree(1), unmet: [1] });
    step = verified(repaired(step), head(2), tree(2));
    step = reviewed(step, { headSha: head(2), tree: tree(2), unmet: [1] });
    step = verified(repaired(step), head(3), tree(3));
    return reviewed(step, { headSha: head(3), tree: tree(3), unmet: [1] });
  };

  it("stop at maxReviewRounds", () => {
    const step = spent();
    expect(step.delivery.block?.reason).toBe("review_changes_required");
    expect(step.delivery.rounds.review).toBe(2);
  });

  it("are not bought again by a resume on an unchanged head with the same results", () => {
    const resumed = feed(spent(), {
      type: "resume",
      check: resumeCheck({ headSha: head(3), tree: tree(3) }),
    });
    const again = reviewed(verified(resumed, head(3), tree(3)), {
      headSha: head(3),
      tree: tree(3),
      unmet: [1],
    });
    expect(again.effects).toEqual([]);
    expect(again.delivery.block).toEqual({ reason: "repeated_failure", stage: "review" });
    expect(again.delivery.rounds.review).toBe(0);
  });

  it("go on after a resume when the review finds something else on the same head", () => {
    const resumed = feed(spent(), {
      type: "resume",
      check: resumeCheck({ headSha: head(3), tree: tree(3) }),
    });
    const again = reviewed(verified(resumed, head(3), tree(3)), {
      headSha: head(3),
      tree: tree(3),
      unmet: [1, 2],
    });
    expect(effectOf(again)).toMatchObject({ type: "send_repair_turn", round: 1 });
  });

  it("block owner_decision on an unchanged head whose only unmet criterion is the owner's", () => {
    const resumed = feed(spent(), {
      type: "resume",
      check: resumeCheck({ headSha: head(3), tree: tree(3) }),
    });
    const again = reviewed(verified(resumed, head(3), tree(3)), {
      headSha: head(3),
      tree: tree(3),
      unmet: [1],
      ownerDecision: [SCREENSHOTS],
    });
    expect(again.effects).toEqual([]);
    expect(again.delivery.block?.reason).toBe("owner_decision");
  });
});

/** The author's run asks its owner questions and ends with no commit of its own. */
const authorAsks = (questions: ReadonlyArray<string>) => {
  const runId = nextRun();
  const asking = feed(
    { delivery: queuedDeliveryState({ branch: "fd/item-5", baseRef: "main" }), effects: [] },
    { type: "start" },
    { type: "thread.launched", effectId: 1, threadId: author, runId, worktreePath, baseline },
    { type: "owner.asked", threadId: author, runId, questions },
  );
  return { asking, runId };
};

const QUESTIONS = [
  "Which crash reporter should the app use: Sentry or Bugsnag?",
  "May the privacy declarations change to name it?",
];

describe("an author run that ends with questions for the owner", () => {
  it("blocks owner_decision with the questions, and sends no fix round for the missing commit", () => {
    const { asking, runId } = authorAsks(QUESTIONS);
    const step = feed(asking, {
      type: "run.finished",
      threadId: author,
      runId,
      status: "completed",
    });
    expect(step.effects).toEqual([]);
    expect(step.delivery.status).toBe("blocked");
    expect(step.delivery.block).toEqual({
      reason: "owner_decision",
      role: "author",
      threadId: author,
      questions: QUESTIONS,
    });
    expect(step.delivery.fixCommitTurns).toBe(0);
    expect(step.delivery.ownerQuestions).toBeUndefined();
  });

  it("takes questions only from the awaited author run", () => {
    const { asking } = authorAsks(QUESTIONS);
    const stale = advance(asking.delivery, {
      type: "owner.asked",
      threadId: author,
      runId: RunId.make("run-elsewhere"),
      questions: ["Another?"],
    });
    expect(stale.delivery).toBe(asking.delivery);
  });
});

describe("an author run that asked the owner and is continued", () => {
  it("blocks owner_decision with the questions when the continuation finishes", () => {
    const { asking, runId } = authorAsks(QUESTIONS);
    const continuation = nextRun();
    const step = feed(
      asking,
      { type: "run.continued", threadId: author, runId: continuation, continues: runId },
      { type: "run.finished", threadId: author, runId: continuation, status: "completed" },
    );
    expect(step.effects).toEqual([]);
    expect(step.delivery.status).toBe("blocked");
    expect(step.delivery.block).toEqual({
      reason: "owner_decision",
      role: "author",
      threadId: author,
      questions: QUESTIONS,
    });
  });

  it("keeps the run id of questions asked from another run", () => {
    const { asking, runId } = authorAsks(QUESTIONS);
    const earlier = RunId.make("run-earlier");
    const askedEarlier = { threadId: author, runId: earlier, questions: QUESTIONS };
    const continuation = nextRun();
    const step = advance(
      { ...asking.delivery, ownerQuestions: askedEarlier },
      { type: "run.continued", threadId: author, runId: continuation, continues: runId },
    );
    expect(step.delivery.awaiting).toMatchObject({ type: "run", runId: continuation });
    expect(step.delivery.ownerQuestions).toEqual(askedEarlier);
  });
});

describe("resume after the owner answers in a comment", () => {
  const blockedOnAuthor = () => {
    const { asking, runId } = authorAsks(QUESTIONS);
    return feed(asking, { type: "run.finished", threadId: author, runId, status: "completed" });
  };

  it("passes the comment to the author in a turn on its thread", () => {
    const step = feed(blockedOnAuthor(), {
      type: "resume",
      check: resumeCheck(
        { headSha: baseline, tree: tree(0) },
        { ownerAnswer: "Use Sentry. Yes, update the privacy declarations." },
      ),
    });
    expect(effectOf(step)).toEqual({
      id: step.delivery.effectsIssued,
      type: "send_owner_answer_turn",
      threadId: author,
      role: "author",
      round: 1,
    });
    expect(step.delivery.status).toBe("running");
    expect(step.delivery.stage).toBe("author");
    expect(step.delivery.ownerAnswer).toEqual({
      questions: QUESTIONS,
      answer: "Use Sentry. Yes, update the privacy declarations.",
    });
  });

  it("goes on from the author's answer run to the settle check, as any author run", () => {
    const answering = feed(blockedOnAuthor(), {
      type: "resume",
      check: resumeCheck({ headSha: baseline, tree: tree(0) }, { ownerAnswer: "Use Sentry." }),
    });
    const runId = nextRun();
    const step = feed(
      answering,
      { type: "turn.started", effectId: effectOf(answering).id, runId },
      { type: "run.finished", threadId: author, runId, status: "completed" },
    );
    expect(effectOf(step)).toMatchObject({ type: "check_settle", threadId: author, runId });
  });

  const blockedOnReviewer = () =>
    reviewed(verified(atVerify(), head(1), tree(1)), {
      headSha: head(1),
      tree: tree(1),
      unmet: [1],
      ownerDecision: [SCREENSHOTS],
    });

  it("sends the reviewer the comment as a new review round, without verifying again", () => {
    const blocked = blockedOnReviewer();
    const step = feed(blocked, {
      type: "resume",
      check: resumeCheck(
        { headSha: head(1), tree: tree(1) },
        { ownerAnswer: "Screenshots are out of scope; I moved them to their own item." },
      ),
    });
    expect(effectOf(step)).toEqual({
      id: step.delivery.effectsIssued,
      type: "send_owner_answer_turn",
      threadId: reviewer,
      role: "reviewer",
      round: blocked.delivery.reviewRound + 1,
    });
    expect(step.delivery.stage).toBe("review");
    expect(step.delivery.receipts).toEqual(blocked.delivery.receipts);
    expect(step.delivery.ownerAnswer?.answer).toBe(
      "Screenshots are out of scope; I moved them to their own item.",
    );

    // The reviewer's passing review of that round records the commit, and the answer is spent.
    const done = reviewed(step, { headSha: head(1), tree: tree(1), unmet: [] });
    expect(effectOf(done).type).toBe("record_approval");
    expect(done.delivery.ownerAnswer).toBeUndefined();
  });

  it("verifies first when the owner committed, keeping the answer for the next review", () => {
    const step = feed(blockedOnReviewer(), {
      type: "resume",
      check: resumeCheck({ headSha: head(2), tree: tree(2) }, { ownerAnswer: "Added the PNGs." }),
    });
    expect(effectOf(step)).toMatchObject({ type: "run_command", stage: "verify" });
    expect(step.delivery.ownerAnswer).toEqual({
      questions: [SCREENSHOTS],
      answer: "Added the PNGs.",
    });
  });

  it("asks the author again with no answer when the owner left no comment", () => {
    const step = feed(blockedOnAuthor(), {
      type: "resume",
      check: resumeCheck({ headSha: baseline, tree: tree(0) }),
    });
    expect(effectOf(step).type).toBe("send_owner_answer_turn");
    expect(step.delivery.ownerAnswer).toEqual({ questions: QUESTIONS, answer: null });
  });
});
