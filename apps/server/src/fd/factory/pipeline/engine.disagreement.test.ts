import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { describe, expect, it } from "vite-plus/test";

import { needsYou } from "../snapshot.ts";
import { advance } from "./engine.ts";
import { queuedDeliveryState } from "./state.ts";
import type { FactoryAdvance, FactoryEffect, FactoryEvent, FactoryResumeCheck } from "./state.ts";

const author = ThreadId.make("thread-author");
const reviewer = ThreadId.make("thread-reviewer");
const worktreePath = "/worktrees/item-9";
const baseline = "b".repeat(40);

let runs = 0;
const nextRun = () => RunId.make(`run-${(runs += 1)}`);

const head = (n: number) => String(n).repeat(40).slice(0, 40);
const tree = (n: number) => `${n}`.padStart(40, "t");

const receiptOf = (headSha: string, treeId: string): FactoryVerifyReceipt => ({
  version: 1,
  headSha,
  tree: treeId,
  startedAt: "2026-12-15T10:00:00.000Z",
  finishedAt: "2026-12-15T10:01:00.000Z",
  code: 0,
  timedOut: false,
  durationMs: 60_000,
  command: { executable: "npm", args: ["run", "verify"] },
  settingsHash: "settings-1",
  platform: "darwin-arm64",
  logPath: "/t3/userdata/fd-factory/delivery-1/verify.log",
  outputHash: "output-1",
});

const effectOf = (step: FactoryAdvance): FactoryEffect => {
  const [effect, ...rest] = step.effects;
  if (effect === undefined || rest.length > 0) {
    throw new Error(`expected one effect, got ${step.effects.length}`);
  }
  return effect;
};

const feed = (step: FactoryAdvance, ...events: FactoryEvent[]): FactoryAdvance =>
  events.reduce<FactoryAdvance>((last, event) => advance(last.delivery, event), step);

const atVerify = () => {
  const runId = nextRun();
  return feed(
    {
      delivery: queuedDeliveryState({
        branch: "fd/item-9",
        baseRef: "main",
        limits: { maxFixRounds: 2, maxReviewRounds: 2 },
      }),
      effects: [],
    },
    { type: "start" },
    { type: "thread.launched", effectId: 1, threadId: author, runId, worktreePath, baseline },
    { type: "run.finished", threadId: author, runId, status: "completed" },
    { type: "settle.checked", effectId: 2, result: { status: "settled" } },
  );
};

const verified = (step: FactoryAdvance, headSha: string, treeId: string) => {
  const effect = effectOf(step);
  expect(effect.type).toBe("run_command");
  return feed(step, {
    type: "command.finished",
    effectId: effect.id,
    outcome: { type: "receipt", receipt: receiptOf(headSha, treeId) },
  });
};

const EMPTY_TABLE = "An empty table exports no header row, so the CSV cannot be re-imported.";

/** A review that blocks on the `empty-table` finding, with the author's reply when one is read. */
const reviewed = (
  step: FactoryAdvance,
  facts: {
    readonly headSha: string;
    readonly tree: string;
    readonly blocking: boolean;
    readonly authorReply?: string;
    readonly detail?: string;
  },
) => {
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
            verdict: facts.blocking ? "changes-required" : "pass",
            blocking: facts.blocking,
            findings: { high: facts.blocking ? 1 : 0, medium: 0, low: 0 },
            reviewedAt: "2026-12-15T10:05:00.000Z",
          },
          evidencePath: "/t3/userdata/fd-factory/delivery-1/review.json",
          ...(facts.blocking ? { fingerprint: `failure:${facts.tree}` } : {}),
          details: {
            findings: facts.blocking
              ? [
                  {
                    id: "empty-table",
                    severity: "high" as const,
                    required: true,
                    blocking: true,
                    file: "src/export.ts",
                    line: 12,
                    detail: facts.detail ?? EMPTY_TABLE,
                  },
                ]
              : [],
            criteria: [],
            missingEvidence: [],
            omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
          },
          threadId: reviewer,
          ...(facts.authorReply === undefined ? {} : { authorReply: facts.authorReply }),
        },
      },
    },
    { type: "run.finished", threadId: reviewer, runId, status: "completed" },
  );
};

/** The author's fix-review round, whose run ends with the branch settled: verify runs again. */
const repaired = (step: FactoryAdvance) => {
  const effect = effectOf(step);
  expect(effect).toMatchObject({ type: "send_repair_turn", kind: "fix-review" });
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

const REPLY = [
  "Went through the findings.",
  "empty-table: no change. The item asks for the visible rows only, and an empty table has none, so an empty file is what the importer expects.",
  "Committed nothing new.",
].join("\n\n");

/** The first review blocks, the author's repair leaves the commit as it was, and verify passes it. */
const afterUnchangedRepair = (repairedHead = head(1), repairedTree = tree(1), detail?: string) => {
  const first = reviewed(verified(atVerify(), head(1), tree(1)), {
    headSha: head(1),
    tree: tree(1),
    blocking: true,
    ...(detail === undefined ? {} : { detail }),
  });
  return verified(repaired(first), repairedHead, repairedTree);
};

const disagreed = () =>
  reviewed(afterUnchangedRepair(), {
    headSha: head(1),
    tree: tree(1),
    blocking: true,
    authorReply: REPLY,
  });

describe("a review that repeats on the commit the author's repair left unchanged", () => {
  it("blocks owner_decision asked by the reviewer, quoting the finding and the author's reply", () => {
    const step = disagreed();
    expect(step.effects).toEqual([]);
    expect(step.delivery.status).toBe("blocked");
    expect(step.delivery.block).toMatchObject({
      reason: "owner_decision",
      role: "reviewer",
      threadId: reviewer,
      disagreement: true,
    });
    const block = step.delivery.block;
    if (block?.reason !== "owner_decision") throw new Error("expected owner_decision");
    expect(block.questions).toHaveLength(1);
    const [question = ""] = block.questions;
    expect(question).toContain("`empty-table` (src/export.ts:12)");
    expect(question).toContain(`The reviewer requires: ${EMPTY_TABLE}`);
    // The author's own reason for that finding, not the rest of its reply.
    expect(question).toContain(
      "empty-table: no change. The item asks for the visible rows only, and an empty table has none",
    );
    expect(question).not.toContain("Committed nothing new.");
  });

  it("gives the reviewer a new round on the same verified commit with the owner's answer", () => {
    const blocked = disagreed();
    const block = blocked.delivery.block;
    if (block?.reason !== "owner_decision") throw new Error("expected owner_decision");
    const answer = "The author is right: an empty table exports an empty file.";
    const step = feed(blocked, {
      type: "resume",
      check: resumeCheck({ headSha: head(1), tree: tree(1) }, { ownerAnswer: answer }),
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
    expect(step.delivery.ownerAnswer).toEqual({ questions: block.questions, answer });

    const passed = reviewed(step, { headSha: head(1), tree: tree(1), blocking: false });
    expect(effectOf(passed).type).toBe("record_approval");
  });

  it("awaits the run the owner's reply in the reviewer's thread started", () => {
    const answerRun = nextRun();
    const step = feed(disagreed(), {
      type: "resume",
      check: resumeCheck(
        { headSha: head(1), tree: tree(1) },
        { ownerAnswer: "Add the header row.", answerRun },
      ),
    });
    expect(step.effects).toEqual([]);
    expect(step.delivery.awaiting).toEqual({ type: "run", threadId: reviewer, runId: answerRun });
  });

  it("sends the author a repair round when the reviewer still blocks after the owner's answer", () => {
    const answered = feed(disagreed(), {
      type: "resume",
      check: resumeCheck({ headSha: head(1), tree: tree(1) }, { ownerAnswer: "Add the header." }),
    });
    const step = reviewed(answered, {
      headSha: head(1),
      tree: tree(1),
      blocking: true,
      authorReply: REPLY,
    });
    expect(effectOf(step)).toMatchObject({ type: "send_repair_turn", kind: "fix-review" });
  });

  it("resumes with no answer as a repeated_failure block does", () => {
    const blocked = disagreed();
    const check = resumeCheck({ headSha: head(1), tree: tree(1) });
    const step = feed(blocked, { type: "resume", check });
    const asRepeated = advance(
      { ...blocked.delivery, block: { reason: "repeated_failure", stage: "review" } },
      { type: "resume", check },
    );
    expect(step).toEqual(asRepeated);
    expect(effectOf(step)).toMatchObject({ type: "run_command", stage: "verify" });
    expect(step.delivery.ownerAnswer).toBeUndefined();
  });
});

describe("a disagreement on a long finding, as the owner sees it", () => {
  // A causal finding as reviewers write them, near the 500-character detail bound.
  const LONG =
    `${EMPTY_TABLE} ${"The importer in src/import.ts reads the first row as the header and rejects a file without one, so a round trip of an empty export fails with a missing-columns error. ".repeat(3)}`.trim();

  it("shows the author's reason and the question's end in needsYou", () => {
    const step = reviewed(afterUnchangedRepair(head(1), tree(1), LONG), {
      headSha: head(1),
      tree: tree(1),
      blocking: true,
      authorReply: REPLY,
      detail: LONG,
    });
    expect(step.delivery.block?.reason).toBe("owner_decision");
    const shown = needsYou(step.delivery) ?? "";
    const [line = ""] = shown.split("\n").filter((candidate) => candidate.startsWith("- "));
    expect(line).toContain("`empty-table` (src/export.ts:12)");
    expect(line).toContain("The reviewer requires: An empty table exports no header row");
    expect(line).toContain("The author left it unchanged: empty-table: no change.");
    expect(line.endsWith("Which stands?")).toBe(true);
  });
});

describe("a review that repeats after a repair that changed the commit", () => {
  it("still blocks repeated_failure when the repair added a commit with the same tree", () => {
    const step = reviewed(afterUnchangedRepair(head(2), tree(1)), {
      headSha: head(2),
      tree: tree(1),
      blocking: true,
      authorReply: REPLY,
    });
    expect(step.effects).toEqual([]);
    expect(step.delivery.block).toEqual({ reason: "repeated_failure", stage: "review" });
  });
});
