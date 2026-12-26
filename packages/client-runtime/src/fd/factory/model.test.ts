import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryReviewSummary,
  type FactoryVerifyReceiptSummary,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { mSource, type M, type Msg } from "gt-i18n";

import {
  currentDelivery,
  factoryCapacityNote,
  factoryLimitWaitNote,
  factoryRunsOnAnotherModel,
  factoryControls,
  factoryEnded,
  factoryItemFacts,
  factoryNeedsYou,
  factoryBlockedByReview,
  factoryBlockedAction,
  factoryBlockedLine,
  factoryBlockedNextStep,
  factoryBlockedOnVerifyText,
  factoryNextAction,
  factoryVerifyBlockCard,
  factoryReviewNotes,
  factoryStatusPresentation,
  factoryStepLabel,
  FACTORY_STAGE_STEP_KEYS,
  factoryTimeline,
  type FactoryStatus,
  serverFactorySupport,
} from "./model.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const itemRef = { sourceId, itemId: WorkItemId.make("fd-7k3qa2") };
const sha = (digit: string) => digit.repeat(40);
const at = (minute: number) => `2026-10-21T09:${String(minute).padStart(2, "0")}:00.000Z`;

const delivery = (overrides: Partial<FactoryDelivery> = {}): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make("d1"),
  projectId: ProjectId.make("p1"),
  itemRef,
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: at(0),
  updatedAt: at(0),
  ...overrides,
});

const receipt = (minute: number, code: number, number?: number): FactoryVerifyReceiptSummary => ({
  headSha: sha("a"),
  tree: sha("b"),
  startedAt: at(minute - 1),
  finishedAt: at(minute),
  code,
  timedOut: false,
  durationMs: 60_000,
  ...(number === undefined ? {} : { number }),
});

const review = (minute: number, number?: number): FactoryReviewSummary => ({
  headSha: sha("a"),
  verdict: "pass",
  blocking: false,
  findings: { high: 0, medium: 0, low: 1 },
  reviewedAt: at(minute),
  ...(number === undefined ? {} : { number }),
});

const STATUSES: ReadonlyArray<FactoryStatus> = [
  "queued",
  "running",
  "waiting",
  "blocked",
  "stopping",
  "stopped",
  "approved",
  "pr_open",
  "done",
  "cancelled",
  "unknown",
];

describe("factoryCapacityNote while a usage limit holds its stage", () => {
  const limitWait = { resetAt: "2026-12-12T15:30:00.000Z", instanceId: "claude", model: "m1" };
  const at = (iso: string) => `<${iso}>`;

  it("says it waits for the model's usage limit and when it resumes", () => {
    expect(factoryCapacityNote({ status: "running", limitWait }, undefined, at)).toBe(
      "Waiting for the model's usage limit · resumes <2026-12-12T15:30:00.000Z>",
    );
    expect(factoryLimitWaitNote(limitWait.resetAt, undefined, at)).toBe(
      "Waiting for the model's usage limit · resumes <2026-12-12T15:30:00.000Z>",
    );
  });

  it("says nothing of a limit once the delivery ended", () => {
    expect(factoryCapacityNote({ status: "cancelled", limitWait }, undefined, at)).toBeUndefined();
  });

  it("words its status as waiting, in an idle tone that does not ask for the owner", () => {
    expect(factoryStatusPresentation({ status: "running", limitWait })).toEqual({
      word: "Waiting for usage limit",
      tone: "idle",
      yours: false,
    });
  });

  it("offers Run on another model only while its stage waits on the limit", () => {
    expect(factoryRunsOnAnotherModel({ status: "running", limitWait })).toBe(true);
    expect(factoryRunsOnAnotherModel({ status: "running" })).toBe(false);
    expect(factoryRunsOnAnotherModel({ status: "cancelled", limitWait })).toBe(false);
  });
});

describe("factoryCapacityNote", () => {
  it("says a delivery waits for a slot only while the server says so", () => {
    expect(factoryCapacityNote({ capacityWait: true })).toBe(
      "Waiting for a project assistant slot",
    );
    expect(factoryCapacityNote({ capacityWait: false })).toBeUndefined();
    expect(factoryCapacityNote({})).toBeUndefined();
  });

  it("shows the server's note on a delivery when nothing waits", () => {
    const note = "The credential lacks the `workflow` scope.";
    expect(factoryCapacityNote({ note })).toBe(note);
    expect(factoryCapacityNote({ capacityWait: true, note })).toBe(
      "Waiting for a project assistant slot",
    );
  });

  it("does not make a delivery need its owner, or change its controls", () => {
    const waiting = delivery({ capacityWait: true });
    expect(factoryNeedsYou(waiting)).toBeUndefined();
    expect(factoryControls(waiting)).toEqual(factoryControls(delivery()));
  });
});

describe("factoryBlockedLine", () => {
  const ask = "Enable GitHub Actions on the repository and add the dependency secret";
  // As the server words a reviewer's block: each question after its criterion and requirement.
  const reviewerDecision = [
    "The reviewer needs your decision to go on:",
    `- Criterion 1 (The workflow runs on push (main only)): ${ask}`,
    "- Criterion 2: Pick the release channel",
    "Answer in a comment on the item, then Resume.",
  ].join("\n");
  const blockingReview = (
    criteria: ReadonlyArray<{ ownerDecision?: string }>,
  ): FactoryReviewSummary => ({
    headSha: "0123456789abcdef0123456789abcdef01234567",
    verdict: "changes-required",
    blocking: true,
    findings: { high: 0, medium: 0, low: 0 },
    reviewedAt: "2026-12-13T00:00:00.000Z",
    details: {
      findings: [],
      criteria: criteria.map((entry, index) => ({
        criterion: index + 1,
        status: "untested" as const,
        detail: "actions/permissions returns enabled: false, so the workflow cannot run.",
        ...entry,
      })),
      missingEvidence: [],
      omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
    },
  });
  const atReview = { name: "review", kind: "agent" } as const;

  it("leads with a reviewer's first question without its criterion, never the preamble", () => {
    expect(
      factoryBlockedLine({
        status: "blocked",
        blockReason: "owner_decision",
        needsYou: reviewerDecision,
      }),
    ).toEqual({ ask: true, text: ask });
  });

  it("leads with an author's question as it was asked", () => {
    expect(
      factoryBlockedLine({
        status: "blocked",
        blockReason: "owner_decision",
        stage: { name: "author", kind: "agent" },
        needsYou:
          "The author needs your decision to go on:\n- Pick the release channel\nAnswer in a comment on the item, then Resume.",
      }),
    ).toEqual({ ask: true, text: "Pick the release channel" });
  });

  it("reads what a blocking review left to the owner, even when other criteria also failed", () => {
    expect(
      factoryBlockedLine({
        status: "blocked",
        blockReason: "repeated_failure",
        stage: atReview,
        needsYou:
          "The review blocked on the same findings after a repair, so Factory stopped repairing.",
        reviews: [blockingReview([{}, { ownerDecision: ask }])],
      }),
    ).toEqual({ ask: true, text: ask });
    expect(
      factoryBlockedLine({
        status: "blocked",
        blockReason: "owner_decision",
        stage: atReview,
        needsYou: reviewerDecision,
        reviews: [blockingReview([{ ownerDecision: "Pick the release channel" }])],
      }),
    ).toEqual({ ask: true, text: "Pick the release channel" });
  });

  it("says Factory stopped for a blocking review that left nothing to the owner", () => {
    expect(
      factoryBlockedLine({
        status: "blocked",
        blockReason: "review_changes_required",
        stage: atReview,
        needsYou:
          "The review requires changes with no review round left (1 high, 0 medium, 0 low).",
        reviews: [blockingReview([{}])],
      })?.ask,
    ).toBe(false);
  });

  it("leads with the action, then says Factory stopped, when it names no ask", () => {
    expect(
      factoryBlockedLine({
        status: "blocked",
        blockReason: "repeated_failure",
        needsYou:
          "The review blocked on the same findings after a repair, so Factory stopped repairing.",
      }),
    ).toEqual({
      ask: false,
      text: "Resume to start again from verify",
      reason:
        "Factory stopped: The review blocked on the same findings after a repair, so Factory stopped repairing.",
    });
    // A question-shaped line from another block is not an ask.
    expect(
      factoryBlockedLine({ status: "blocked", blockReason: "effect_failed", needsYou: "- x" }),
    ).toEqual({ ask: false, text: "Resume to try again", reason: "Factory stopped: - x" });
    expect(factoryBlockedLine({ status: "blocked" })).toEqual({
      ask: false,
      text: "Fix what it names, then Resume or cancel it",
      reason: "Factory stopped.",
    });
  });

  it("leads a token-scope block with the whole command to run, then why", () => {
    const command = "gh auth refresh -h github.com -s workflow";
    const line = factoryBlockedLine({
      status: "blocked",
      blockReason: "credential_scope",
      blockCommand: command,
      needsYou:
        "Factory could not open the pull request: github.com refused the push because the credential lacks the `workflow` scope, which .github/workflows/ci.yml needs. Run `gh auth refresh -h github.com -s workflow` on the machine that runs this project, then Resume.",
    });
    expect(line).toEqual({
      ask: false,
      text: `Run \`${command}\`, then Resume`,
      reason:
        "Factory stopped: Factory could not open the pull request: github.com refused the push because the credential lacks the `workflow` scope, which .github/workflows/ci.yml needs. Run `gh auth refresh -h github.com -s workflow` on the machine that runs this project, then Resume.",
      command,
    });
  });

  // Every reason a client knows, and the one it reads a newer server's as.
  const reasons = [
    "run_ended",
    "thread_deleted",
    "effect_failed",
    "unsettled",
    "verify_failed",
    "repeated_failure",
    "receipt_refused",
    "unsupported_stage",
    "review_changes_required",
    "code_changed",
    "invalid_submission",
    "plan_empty",
    "watch_ended",
    "follow_through_exhausted",
    "allowance_exhausted",
    "reviewed_refused",
    "record_mismatch",
    "merge_conflict",
    "done_refused",
    "credential_scope",
    "owner_decision",
    "unknown",
  ] as const satisfies ReadonlyArray<NonNullable<FactoryDelivery["blockReason"]>>;

  it.each(reasons)("leads a %s block with one short action, before its reason", (blockReason) => {
    const reason = "Something failed at the step. More words follow on why it failed.";
    const line = factoryBlockedLine({ status: "blocked", blockReason, needsYou: reason });
    expect(line?.ask).toBe(false);
    expect(line?.text).toBe(factoryBlockedAction(blockReason, undefined));
    expect(line?.text).not.toContain(reason);
    expect(line?.text.length).toBeLessThanOrEqual(60);
    expect(line?.text).not.toContain("\n");
    expect(line?.reason).toBe(`Factory stopped: ${reason}`);
  });

  it("says the action the item names for each kind of block", () => {
    expect(factoryBlockedAction("owner_decision", undefined)).toBe("Reply to answer");
    expect(factoryBlockedAction("merge_conflict", undefined)).toBe(
      "Resolve the conflicts or Resume to let the author try",
    );
    expect(factoryBlockedAction("effect_failed", undefined)).toBe("Resume to try again");
    expect(factoryBlockedAction("credential_scope", undefined)).toBe(
      "Run the command it names, then Resume",
    );
  });

  it("is undefined for a delivery that is not blocked", () => {
    expect(
      factoryBlockedLine({ status: "waiting", needsYou: "A plan awaits your approval." }),
    ).toBeUndefined();
  });
});

describe("factoryStepLabel", () => {
  const english = {
    plan: "Plan",
    approve_plan: "Plan approval",
    author: "Author",
    verify: "Verify",
    review: "Review",
    pr: "Pull request",
    merge: "Merge",
  } as const;

  it("passes every step name through the caller's translator", () => {
    const marked = ((message: string | Msg) => `[${mSource(message)}]`) as M;
    for (const key of FACTORY_STAGE_STEP_KEYS) {
      expect(factoryStepLabel(key, marked)).toBe(`[${english[key]}]`);
    }
  });

  it("reads in English without a translator", () => {
    for (const key of FACTORY_STAGE_STEP_KEYS) {
      expect(factoryStepLabel(key)).toBe(english[key]);
    }
  });
});

describe("serverFactorySupport", () => {
  it("reads the advertised Factory and hides it otherwise", () => {
    const config = (factory?: { version: number }) => ({
      environment: { capabilities: factory === undefined ? {} : { factory } },
    });
    // The cast narrows the environment descriptor to the capabilities support reads.
    const support = (value: ReturnType<typeof config> | null | undefined) =>
      serverFactorySupport(value as Parameters<typeof serverFactorySupport>[0]);
    // A server from before planning is still Factory, without the plan gate.
    expect(support(config({ version: 1 }))).toEqual({
      version: 1,
      planning: false,
      commandSetup: false,
      pipeline: false,
      nextStatus: false,
      finished: false,
    });
    expect(support(config({ version: 2 }))).toBeUndefined();
    expect(support(config())).toBeUndefined();
    expect(support(null)).toBeUndefined();
    expect(support(undefined)).toBeUndefined();
  });
});

describe("status label and needs-you", () => {
  const word = (status: FactoryStatus) => factoryStatusPresentation({ status }).word;

  it.each(STATUSES)("labels %s", (status) => {
    expect(word(status)).toMatch(/\S/);
  });

  it("gives every status its own label", () => {
    expect(new Set(STATUSES.map(word)).size).toBe(STATUSES.length);
  });

  it.each([
    [{ status: "queued" }, "Queued", "working", false],
    [{ status: "running" }, "Running", "working", false],
    [{ status: "waiting" }, "Waiting for you", "yours", true],
    [{ status: "blocked" }, "Blocked", "yours", true],
    [{ status: "stopping" }, "Stopping", "working", false],
    [{ status: "stopped" }, "Stopped", "yours", true],
    [{ status: "approved", proceeding: true }, "Approved", "working", false],
    [{ status: "approved", proceeding: false }, "Approved", "yours", true],
    [{ status: "approved", child: true }, "Approved", "idle", false],
    [{ status: "pr_open", proceeding: false, pullRequest: {} }, "PR open", "yours", true],
    [{ status: "pr_open", proceeding: true, pullRequest: {} }, "PR open", "working", false],
    [{ status: "pr_open", pullRequest: { outcome: "merged" } }, "PR open", "working", false],
    [{ status: "done" }, "Done", "finished", false],
    [{ status: "cancelled" }, "Cancelled", "idle", false],
    [{ status: "unknown" }, "Unknown", "idle", false],
  ] as const)("presents %o as %s, %s", (input, expectedWord, tone, yours) => {
    const presentation = factoryStatusPresentation(input);
    expect(presentation).toEqual({ word: expectedWord, tone, yours });
    expect(presentation.yours).toBe(factoryNextAction(input).forYou);
  });

  it("presents a running delivery waiting for a slot as such, at rest and not yours", () => {
    expect(factoryStatusPresentation({ status: "running", capacityWait: true })).toEqual({
      word: "Waiting for a slot",
      tone: "idle",
      yours: false,
    });
    // An older server sends no flag, and the delivery reads as it did.
    expect(factoryStatusPresentation({ status: "running" })).toEqual({
      word: "Running",
      tone: "working",
      yours: false,
    });
  });

  it.each([
    ["blocked", "Blocked"],
    ["waiting", "Waiting for you"],
    ["stopping", "Stopping"],
    ["stopped", "Stopped"],
  ] as const)("keeps %s's own word while it also waits for a slot", (status, expectedWord) => {
    const plain = factoryStatusPresentation({ status });
    expect(factoryStatusPresentation({ status, capacityWait: true })).toEqual(plain);
    expect(plain.word).toBe(expectedWord);
  });

  it("words the Factory delivery fact of a slot wait with its stage", () => {
    const fact = (capacityWait?: boolean) =>
      factoryItemFacts({
        source: null,
        queuePriority: null,
        delivery: { status: "running", stage: "verify", capacityWait },
      }).find((entry) => entry.key === "delivery")?.value;
    expect(fact(true)).toBe("Waiting for a slot · Verify");
    expect(fact(undefined)).toBe("Running · Verify");
  });

  it("resolves the status word through the caller's messages", () => {
    // The cast narrows a stub resolver to the `M` the helper takes.
    const resolve = (() => "translated") as Parameters<typeof factoryStatusPresentation>[1];
    expect(factoryStatusPresentation({ status: "pr_open" }, resolve).word).toBe("translated");
  });

  const needing = new Set<FactoryStatus>(["blocked", "waiting"]);
  it.each(STATUSES)("needs you only when blocked or waiting: %s", (status) => {
    const withReason = factoryNeedsYou({
      status,
      needsYou: "Verify failed with no fix round left.",
    });
    const withoutReason = factoryNeedsYou({ status });
    const blankReason = factoryNeedsYou({ status, needsYou: "  " });
    if (needing.has(status)) {
      expect(withReason).toBe("Verify failed with no fix round left.");
      expect(withoutReason).toMatch(/\S/);
      expect(blankReason).toBe(withoutReason);
    } else {
      expect(withReason).toBeUndefined();
      expect(withoutReason).toBeUndefined();
      expect(blankReason).toBeUndefined();
    }
  });

  it("falls back to fixed text per status", () => {
    expect(factoryNeedsYou({ status: "blocked" })).toBe("Factory blocked this delivery.");
    expect(factoryNeedsYou({ status: "waiting" })).toBe("Factory is waiting for your decision.");
  });
});

describe("a blocked delivery's next step", () => {
  const GENERAL = "Fix what it names if needed, then resume or cancel it.";
  // What the server said, then only what Resume does for that reason in the server's engine.
  const NEXT_STEPS: Record<NonNullable<FactoryDelivery["blockReason"]>, string | null> = {
    run_ended:
      "Open that thread to see why. Resume picks the delivery up from the work it has so far, or cancel it.",
    thread_deleted:
      "Resume goes on without it where it can, such as with a fresh reviewer; if it blocks again on this thread, cancel it and deliver the item again.",
    effect_failed: "If that names no next step, resume to try again, or cancel it.",
    unsettled:
      "Resume checks the branch again and, if a new commit can fix it and a turn is left for that, asks for one more; it blocks again if the branch still does not settle. Open the delivery's thread to see why, or cancel it.",
    verify_failed:
      "Resume runs verify again on the branch as it is now with the verify command saved now. Check its last verify receipt for what failed, or cancel it.",
    repeated_failure:
      "Resume forgets the repeat and starts again from verify on the branch as it is now with the verify command saved now. It keeps the reviewers and round limits it started with; to use changed ones, cancel it and deliver the item again.",
    receipt_refused:
      "Commit or discard anything uncommitted in the worktree and leave it alone while verify runs. Resume then verifies again; with changes still uncommitted it first asks its thread to commit them, where a turn is left for that. Or cancel it.",
    unsupported_stage:
      "Resume reaches that stage and blocks again. Cancel it; delivering the item again needs a server that runs this stage.",
    review_changes_required:
      "Resume starts again from verify, then reviews the branch as it is now. It keeps the reviewers and round limits it started with; to use changed ones, cancel it and deliver the item again.",
    code_changed:
      "Commit or discard anything uncommitted in the worktree and leave it alone while it is reviewed. Resume then verifies and reviews again; with changes still uncommitted it first asks its thread to commit them, where a turn is left for that. Or cancel it.",
    invalid_submission:
      "Resume asks for a new one, after verifying the branch again where it must, or cancel it.",
    plan_empty: "Resume asks the planner for a plan again; cancel it if the item needs no work.",
    follow_through_exhausted:
      "Resume allows as many follow-through rounds again, or cancel it. A new comment from a person on the pull request still starts a round.",
    watch_ended:
      "Resume has Factory follow the pull request again, verifying and reviewing the branch first where it must, or cancel it.",
    pull_request_closed:
      "Resume verifies and reviews the workspace again, then opens a pull request again in each repository whose pull request closed. Or finish the rest yourself and cancel it.",
    // The server's sentence ends in its own instruction.
    allowance_exhausted: null,
    owner_decision: null,
    reviewed_refused: "Resume once that is fixed (a new review resumes it for you), or cancel it.",
    record_mismatch:
      "Commit or discard anything uncommitted in the worktree. Resume then starts again from verify unless the branch holds the verified, reviewed commit again; with changes still uncommitted it first asks its thread to commit them, where a turn is left for that. Or cancel it.",
    merge_conflict:
      "Resume allows as many follow-through rounds again: the pull request's thread merges its base and resolves the conflicts, and Factory verifies and reviews the branch before it merges. Or merge it yourself, or cancel it.",
    done_refused:
      "Resume verifies and reviews the author's already-done report again; if the review refuses it, the author gets a round to do the work. Or cancel it.",
    credential_scope:
      "Run the command it names to add the scope, then Resume. Resume checks the scope first and pushes only once it is there; while it is still missing, the delivery stays blocked. Or cancel it.",
    // A newer server's reason.
    unknown: GENERAL,
  };
  const needsYou = "What the server said.";

  it.each(Object.entries(NEXT_STEPS) as ReadonlyArray<[keyof typeof NEXT_STEPS, string | null]>)(
    "says what to do about %s",
    (blockReason, nextStep) => {
      const next = factoryNextAction({ status: "blocked", needsYou, blockReason });
      expect(next).toMatchObject({
        forYou: true,
        detail: nextStep === null ? needsYou : `${needsYou} ${nextStep}`,
      });
      expect(next.step).toBe(nextStep ?? undefined);
      expect(factoryBlockedNextStep(blockReason)).toBe(nextStep);
    },
  );

  it.each(["review_changes_required", "repeated_failure"] as const)(
    "does not send the reader to find a review's findings for %s, which its card shows",
    (blockReason) => {
      const next = factoryNextAction({ status: "blocked", needsYou, blockReason });
      expect(next.detail).not.toContain("Read the findings");
      expect(factoryBlockedNextStep(blockReason)).not.toContain("Read the findings");
    },
  );

  it("says what to do once when a failed effect's reason ends in its own instruction", () => {
    const reason =
      "The pull request could not be merged: checks failed. Merge it yourself, or Resume to try again.";
    const next = factoryNextAction({
      status: "blocked",
      needsYou: reason,
      blockReason: "effect_failed",
    });
    expect(next.detail).toBe(reason);
    expect(next.step).toBeUndefined();
  });

  it("still gives a failed effect that only names its error the general next step", () => {
    const reason = "git push failed: exit code 128.";
    const next = factoryNextAction({
      status: "blocked",
      needsYou: reason,
      blockReason: "effect_failed",
    });
    expect(next.step).toBe(NEXT_STEPS.effect_failed);
    expect(next.detail).toBe(`${reason} ${NEXT_STEPS.effect_failed}`);
  });

  it("keeps the general step for a server that names no reason", () => {
    expect(factoryNextAction({ status: "blocked", needsYou }).detail).toBe(
      `${needsYou} ${GENERAL}`,
    );
    expect(factoryNextAction({ status: "blocked", blockReason: "unsettled" })).toMatchObject({
      detail: `Factory blocked this delivery. ${GENERAL}`,
      step: GENERAL,
    });
  });
});

describe("factoryBlockedByReview", () => {
  it("holds for a review that required changes and a repeated failure at review", () => {
    expect(
      factoryBlockedByReview({ status: "blocked", blockReason: "review_changes_required" }),
    ).toBe(true);
    expect(factoryBlockedByReview({ status: "blocked", blockReason: "done_refused" })).toBe(true);
    expect(
      factoryBlockedByReview({
        status: "blocked",
        blockReason: "repeated_failure",
        stage: { name: "review", kind: "agent" },
      }),
    ).toBe(true);
    // A reviewer's question to the owner keeps its review's notes as the evidence.
    expect(
      factoryBlockedByReview({
        status: "blocked",
        blockReason: "owner_decision",
        stage: { name: "review", kind: "agent" },
      }),
    ).toBe(true);
    expect(
      factoryBlockedByReview({
        status: "blocked",
        blockReason: "owner_decision",
        stage: { name: "author", kind: "agent" },
      }),
    ).toBe(false);
  });

  it("does not hold for other blocks or a delivery no longer blocked", () => {
    expect(factoryBlockedByReview({ status: "blocked", blockReason: "verify_failed" })).toBe(false);
    expect(
      factoryBlockedByReview({
        status: "blocked",
        blockReason: "repeated_failure",
        stage: { name: "verify", kind: "command" },
      }),
    ).toBe(false);
    expect(
      factoryBlockedByReview({ status: "running", blockReason: "review_changes_required" }),
    ).toBe(false);
  });
});

describe("factoryBlockedOnVerifyText", () => {
  const onVerify = { status: "blocked", blockReason: "verify_failed" } as const;

  it("says nothing while no delivery is blocked on verify", () => {
    expect(factoryBlockedOnVerifyText(null)).toBeNull();
    expect(factoryBlockedOnVerifyText([])).toBeNull();
    expect(
      factoryBlockedOnVerifyText([
        { status: "blocked", blockReason: "review_changes_required" },
        { status: "running", blockReason: "verify_failed" },
        { status: "blocked" },
      ]),
    ).toBeNull();
  });

  it("counts only deliveries blocked on verify, in the singular and the plural", () => {
    expect(
      factoryBlockedOnVerifyText([onVerify, { status: "blocked", blockReason: "run_ended" }]),
    ).toBe("1 delivery is blocked on verify; Resume will run the new command.");
    expect(factoryBlockedOnVerifyText([onVerify, onVerify])).toBe(
      "2 deliveries are blocked on verify; Resume will run the new command.",
    );
  });

  it("counts a repeated failure at verify, and not one at review", () => {
    const verifyStage = { name: "verify", kind: "command" } as const;
    const reviewStage = { name: "review", kind: "agent" } as const;
    expect(
      factoryBlockedOnVerifyText([
        { status: "blocked", blockReason: "repeated_failure", stage: verifyStage },
        { status: "blocked", blockReason: "repeated_failure", stage: reviewStage },
      ]),
    ).toBe("1 delivery is blocked on verify; Resume will run the new command.");
  });
});

describe("factoryVerifyBlockCard", () => {
  const blockedAtVerify = (verifyBlock: FactoryDelivery["verifyBlock"]) =>
    delivery({
      status: "blocked",
      blockReason: "repeated_failure",
      stage: { name: "verify", kind: "command" },
      ...(verifyBlock === undefined ? {} : { verifyBlock }),
    });
  const savedAt = at(10);
  const saved = {
    verifyCommand: { executable: "npm", args: ["test"] },
    nowMs: Date.parse(at(15)),
  };

  it("leads with the settings, and says Resume would change nothing, on the same command and commit", () => {
    expect(
      factoryVerifyBlockCard(
        blockedAtVerify({ sameHead: true, commandChanged: false, savedAt }),
        saved,
      ),
    ).toEqual({
      lead: "settings",
      line: "Resume would run the same command on the same commit.",
    });
  });

  it("leads with the settings and adds nothing when the commit changed", () => {
    expect(
      factoryVerifyBlockCard(
        blockedAtVerify({ sameHead: false, commandChanged: false, savedAt }),
        saved,
      ),
    ).toEqual({ lead: "settings", line: null });
  });

  it("leads with Resume and names the saved command once it changed", () => {
    for (const sameHead of [true, false]) {
      expect(
        factoryVerifyBlockCard(blockedAtVerify({ sameHead, commandChanged: true, savedAt }), saved),
      ).toEqual({
        lead: "resume",
        line: "The verify command changed 5m ago. Resume runs npm test.",
      });
    }
  });

  it("leads with Resume without a line until the settings load", () => {
    expect(
      factoryVerifyBlockCard(blockedAtVerify({ sameHead: true, commandChanged: true, savedAt }), {
        ...saved,
        verifyCommand: undefined,
      }),
    ).toEqual({ lead: "resume", line: null });
  });

  it("says nothing without the server's facts, or for a block at review", () => {
    expect(factoryVerifyBlockCard(blockedAtVerify(undefined), saved)).toBeNull();
    expect(
      factoryVerifyBlockCard(
        delivery({
          status: "blocked",
          blockReason: "repeated_failure",
          stage: { name: "review", kind: "agent" },
          verifyBlock: { sameHead: true, commandChanged: false },
        }),
        saved,
      ),
    ).toBeNull();
  });
});

describe("factoryControls", () => {
  const expected: Record<FactoryStatus, [stop: boolean, resume: boolean, cancel: boolean]> = {
    queued: [false, false, true],
    running: [true, false, true],
    waiting: [false, false, true],
    blocked: [false, true, true],
    stopping: [false, true, true],
    stopped: [false, true, true],
    approved: [false, false, true],
    pr_open: [false, false, true],
    done: [false, false, false],
    cancelled: [false, false, false],
    unknown: [false, false, false],
  };
  it.each(STATUSES)("follows the engine for %s", (status) => {
    const [stop, resume, cancel] = expected[status];
    expect(factoryControls({ status })).toEqual({ stop, resume, cancel });
    expect(factoryControls({ status, stage: { name: "verify", kind: "command" } })).toEqual({
      stop,
      resume,
      cancel,
    });
  });

  it.each(STATUSES)(
    "offers nothing for a %s delivery at a stage this build cannot read",
    (status) => {
      const none = { stop: false, resume: false, cancel: false };
      expect(factoryControls({ status, stage: { name: "unknown", kind: "agent" } })).toEqual(none);
      expect(factoryControls({ status, stage: { name: "review", kind: "unknown" } })).toEqual(none);
    },
  );
});

describe("a delivery's record", () => {
  const ended: Record<FactoryStatus, boolean> = {
    queued: false,
    running: false,
    waiting: false,
    blocked: false,
    stopping: false,
    stopped: false,
    approved: false,
    pr_open: false,
    done: true,
    cancelled: true,
    unknown: false,
  };
  it.each(STATUSES)("reads %s as ended only once done or cancelled", (status) => {
    expect(factoryEnded(status)).toBe(ended[status]);
  });

  it("reads a pull request as ready for review only while nothing follows it up", () => {
    const next = (proceeding: boolean) => factoryNextAction({ status: "pr_open", proceeding });
    expect([true, false].map((proceeding) => next(proceeding).readyForReview)).toEqual([
      false,
      true,
    ]);
  });

  it("asks for a merge of a pull request ready for review without naming where", () => {
    expect(factoryNextAction({ status: "pr_open", proceeding: false })).toMatchObject({
      title: "Ready for your review",
      detail:
        "Its pull request is open and nothing else is running. Merge it when you are satisfied.",
      readyForReview: true,
    });
  });
});

describe("currentDelivery", () => {
  const otherItem = { sourceId, itemId: WorkItemId.make("fd-other") };

  it("prefers the active delivery over newer terminal ones", () => {
    const active = delivery({ deliveryId: FactoryDeliveryId.make("active"), createdAt: at(10) });
    const deliveries = [
      delivery({
        deliveryId: FactoryDeliveryId.make("other"),
        itemRef: otherItem,
        createdAt: at(30),
      }),
      delivery({
        deliveryId: FactoryDeliveryId.make("newer-cancelled"),
        status: "cancelled",
        createdAt: at(20),
      }),
      active,
      delivery({
        deliveryId: FactoryDeliveryId.make("old-done"),
        status: "done",
        createdAt: at(1),
      }),
    ];
    expect(currentDelivery(deliveries, itemRef)?.deliveryId).toBe("active");
    expect(currentDelivery(deliveries.toReversed(), itemRef)?.deliveryId).toBe("active");
  });

  it("falls back to the newest when every delivery ended", () => {
    const deliveries = [
      delivery({ deliveryId: FactoryDeliveryId.make("first"), status: "done", createdAt: at(1) }),
      delivery({
        deliveryId: FactoryDeliveryId.make("newest"),
        status: "cancelled",
        createdAt: at(9),
      }),
      delivery({
        deliveryId: FactoryDeliveryId.make("middle"),
        status: "cancelled",
        createdAt: at(5),
      }),
    ];
    expect(currentDelivery(deliveries, itemRef)?.deliveryId).toBe("newest");
  });

  it("has none without the item's deliveries", () => {
    expect(currentDelivery([], itemRef)).toBeUndefined();
    expect(currentDelivery([delivery({ itemRef: otherItem })], itemRef)).toBeUndefined();
  });
});

describe("factoryTimeline", () => {
  const author = ThreadId.make("author");
  const reviewer = ThreadId.make("reviewer");

  it("places each receipt and review on the attempt that produced it", () => {
    const older = receipt(0, 0, 1);
    const olderReview = review(0, 1);
    const failed = receipt(12, 1, 2);
    const passed = receipt(22, 0, 3);
    const accepted = review(27, 2);
    const { entries: timeline, ...unattached } = factoryTimeline(
      delivery({
        // An older receipt and review than the snapshot's attempts belong to no attempt.
        receipts: [older, failed, passed],
        reviews: [olderReview, accepted],
        stageRuns: [
          // Out of order on purpose: the timeline follows start times.
          {
            stage: "verify",
            attempt: 2,
            outcome: "passed",
            startedAt: at(20),
            finishedAt: at(23),
            receiptNumber: 3,
          },
          {
            stage: "author",
            attempt: 1,
            outcome: "passed",
            threadId: author,
            startedAt: at(1),
            finishedAt: at(10),
          },
          {
            stage: "verify",
            attempt: 1,
            outcome: "failed",
            startedAt: at(10),
            finishedAt: at(13),
            receiptNumber: 2,
          },
          {
            stage: "repair",
            attempt: 1,
            outcome: "passed",
            threadId: author,
            startedAt: at(13),
            finishedAt: at(20),
          },
          {
            stage: "review",
            attempt: 1,
            outcome: "passed",
            threadId: reviewer,
            startedAt: at(23),
            finishedAt: at(29),
            reviewNumber: 2,
          },
          { stage: "record", attempt: 1, outcome: null, startedAt: at(29) },
        ],
      }),
    );
    expect(
      timeline.map(({ stage, round, outcome, threadId, receipts, reviews }) => ({
        stage,
        round,
        outcome,
        threadId,
        receipts,
        reviews,
      })),
    ).toEqual([
      {
        stage: "author",
        round: 1,
        outcome: "passed",
        threadId: author,
        receipts: [],
        reviews: [],
      },
      {
        stage: "verify",
        round: 1,
        outcome: "failed",
        threadId: undefined,
        receipts: [failed],
        reviews: [],
      },
      {
        stage: "repair",
        round: 1,
        outcome: "passed",
        threadId: author,
        receipts: [],
        reviews: [],
      },
      {
        stage: "verify",
        round: 2,
        outcome: "passed",
        threadId: undefined,
        receipts: [passed],
        reviews: [],
      },
      {
        stage: "review",
        round: 1,
        outcome: "passed",
        threadId: reviewer,
        receipts: [],
        reviews: [accepted],
      },
      {
        stage: "record",
        round: 1,
        outcome: null,
        threadId: undefined,
        receipts: [],
        reviews: [],
      },
    ]);
    expect(timeline.at(-1)?.finishedAt).toBeUndefined();
    expect(unattached).toEqual({ receipts: [older], reviews: [olderReview] });
  });

  it("lists a review accepted while its attempt is active for the delivery", () => {
    // The server names an attempt's review once the attempt ends.
    const submitted = review(31, 1);
    const { entries, reviews } = factoryTimeline(
      delivery({
        reviews: [submitted],
        stageRuns: [
          { stage: "review", attempt: 2, outcome: null, threadId: reviewer, startedAt: at(30) },
        ],
      }),
    );
    expect(entries).toMatchObject([{ stage: "review", round: 2, outcome: null, reviews: [] }]);
    expect(reviews).toEqual([submitted]);
  });

  it("reads an old server's snapshot as its current stage with every receipt and review", () => {
    const receipts = [receipt(12, 1), receipt(22, 0)];
    const reviews = [review(27)];
    expect(
      factoryTimeline(delivery({ stage: { name: "review", kind: "agent" }, receipts, reviews })),
    ).toEqual({
      entries: [
        {
          stage: "review",
          round: null,
          outcome: null,
          threadId: undefined,
          startedAt: undefined,
          finishedAt: undefined,
          receipts,
          reviews,
        },
      ],
      receipts: [],
      reviews: [],
    });
    expect(factoryTimeline(delivery({ status: "queued" }))).toEqual({
      entries: [],
      receipts: [],
      reviews: [],
    });
  });
});

describe("factoryReviewNotes", () => {
  it("lists criteria left to the pull request or the owner as notes that do not block", () => {
    const review: FactoryReviewSummary = {
      headSha: sha("a"),
      verdict: "pass",
      blocking: false,
      findings: { high: 0, medium: 0, low: 0 },
      reviewedAt: at(1),
      details: {
        findings: [],
        criteria: [
          { criterion: 1, status: "untested", detail: "No test covers it." },
          {
            criterion: 2,
            status: "untested",
            detail: "The author reports a real web client pass.",
            leftFor: "owner",
          },
          {
            criterion: 3,
            status: "untested",
            detail: "Mobile is not covered.",
            leftFor: "pull_request",
          },
        ],
        missingEvidence: [],
        omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
      },
    };
    expect(
      factoryReviewNotes(review).notes.map(({ label, blocking }) => ({ label, blocking })),
    ).toEqual([
      { label: "Criterion 1 untested", blocking: true },
      { label: "Criterion 2 left for you to check", blocking: false },
      { label: "Criterion 3 checked in the pull request", blocking: false },
    ]);
  });

  it("shows a finding that blocked the commit as Blocking whatever its severity", () => {
    const finding = (id: string, severity: "high" | "medium" | "low", blocking: boolean) => ({
      id,
      severity,
      required: false,
      blocking,
      file: "src/a.ts",
      line: 1,
      detail: "It breaks.",
    });
    const review: FactoryReviewSummary = {
      headSha: sha("a"),
      verdict: "changes-required",
      blocking: true,
      findings: { high: 0, medium: 1, low: 2 },
      reviewedAt: at(1),
      details: {
        findings: [
          finding("blocked-low", "low", true),
          finding("medium", "medium", false),
          finding("low", "low", false),
        ],
        criteria: [{ criterion: 1, status: "failed", detail: "No test." }],
        missingEvidence: [],
        omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
      },
    };
    expect(factoryReviewNotes(review).notes.map(({ key, severity }) => [key, severity])).toEqual([
      ["finding:blocked-low", "blocking"],
      ["finding:medium", "should-fix"],
      ["finding:low", "nit"],
      ["criterion:1", undefined],
    ]);
  });

  it("names a finding's repository in its location when the workspace has several", () => {
    const finding = (repository: string | undefined, file: string, line: number | null) => ({
      id: `${repository ?? "single"}-${file}`,
      severity: "medium" as const,
      required: false,
      blocking: false,
      ...(repository === undefined ? {} : { repository }),
      file,
      line,
      detail: "It breaks.",
    });
    const review: FactoryReviewSummary = {
      headSha: sha("a"),
      verdict: "changes-required",
      blocking: false,
      findings: { high: 0, medium: 3, low: 0 },
      reviewedAt: at(1),
      details: {
        findings: [
          finding("web", "src/app.ts", 12),
          finding("", "package.json", null),
          finding(undefined, "src/index.ts", 3),
        ],
        criteria: [],
        missingEvidence: [],
        omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
      },
    };
    expect(factoryReviewNotes(review).notes.map(({ location }) => location)).toEqual([
      "web: src/app.ts:12",
      "project folder: package.json",
      "src/index.ts:3",
    ]);
  });
});
