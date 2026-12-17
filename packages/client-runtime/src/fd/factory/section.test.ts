import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  FactoryDeliveryId,
  FactoryProjectSettings,
  type FactoryReviewSummary,
  type FactoryStageRunSummary,
  type FactoryVerifyReceiptSummary,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

import { factoryPendingActionDestination, factoryPendingActionTarget } from "./model.ts";
import {
  cancelConfirmationTarget,
  type FactoryControlPermissions,
  factoryDeliveryTook,
  factoryDeliveryView,
  factoryDetailsFold,
  factoryDeliveryInProgress,
  factoryExecutionView,
  factoryNoteFolds,
  type FactoryPullRequestThread,
  factoryQueueState,
  factoryStageStrip,
  type FactoryStageStep,
  type FactoryStageStripDelivery,
} from "./section.ts";

const environmentId = EnvironmentId.make("env-1");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const itemRef = { sourceId, itemId: WorkItemId.make("fd-7k3qa2") };
const otherRef = { sourceId, itemId: WorkItemId.make("fd-9x1zz0") };
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const author = ThreadId.make("thread-author");
const reviewer = ThreadId.make("thread-reviewer");

const delivery = (id: string, overrides: Partial<FactoryDelivery> = {}): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make(id),
  projectId: ProjectId.make("p1"),
  itemRef,
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-10-21T09:00:00.000Z",
  updatedAt: "2026-10-21T09:00:00.000Z",
  ...overrides,
});

const ALLOWED: FactoryControlPermissions = { stop: true, resume: true, cancel: true };
const NONE = { stop: false, resume: false, cancel: false };

const view = (overrides: Partial<Parameters<typeof factoryDeliveryView>[0]> = {}) =>
  factoryDeliveryView({
    environmentId,
    itemRef,
    supported: true,
    connected: true,
    deliveries: [],
    permitted: ALLOWED,
    ...overrides,
  });

const receipt = (
  finishedAt: string,
  code: number | null,
  number?: number,
): FactoryVerifyReceiptSummary => ({
  headSha: HEAD,
  tree: HEAD,
  startedAt: finishedAt,
  finishedAt,
  code,
  timedOut: false,
  durationMs: 65_000,
  ...(number === undefined ? {} : { number }),
});

const review = (overrides: Partial<FactoryReviewSummary> = {}): FactoryReviewSummary => ({
  headSha: HEAD,
  verdict: "changes-required",
  blocking: true,
  findings: { high: 1, medium: 2, low: 0 },
  reviewedAt: "2026-10-21T09:30:00.000Z",
  number: 1,
  ...overrides,
});

describe("factoryDeliveryView", () => {
  it("shows nothing without Factory, before deliveries load, or for an item with no delivery", () => {
    const blocked = [delivery("d1", { status: "blocked" })];
    expect(view({ supported: false, deliveries: blocked })).toBeNull();
    expect(view({ deliveries: null })).toBeNull();
    expect(view()).toBeNull();
    // Another item's delivery is not this item's.
    expect(view({ deliveries: [delivery("d1", { itemRef: otherRef })] })).toBeNull();
  });

  it("reads an open delivery's label, needs-you reason, stage, branch and rounds", () => {
    expect(
      view({
        deliveries: [
          delivery("d1", {
            status: "blocked",
            needsYou: "Verify failed twice on the same tree.",
            stage: { name: "verify", kind: "command" },
            branch: "fd-7k3qa2-ship",
            rounds: { fix: 2, review: 0 },
          }),
        ],
      }),
    ).toMatchObject({
      deliveryId: "d1",
      label: "Blocked",
      needsYou: "Verify failed twice on the same tree.",
      stage: "Verify",
      branch: "fd-7k3qa2-ship",
      rounds: { fix: 2, review: 0 },
      controls: { stop: false, resume: true, cancel: true },
      ended: false,
      nextAction: { titleRestatesStatus: true },
    });
    expect(view({ deliveries: [delivery("d1")] })).toMatchObject({
      ended: false,
      nextAction: { titleRestatesStatus: false },
    });
    expect(view({ deliveries: [delivery("d1", { status: "blocked" })] })?.needsYou).toBe(
      "Factory blocked this delivery.",
    );
    expect(view({ deliveries: [delivery("d1")] })?.needsYou).toBeUndefined();
  });

  it("shows a slot wait beside the status, which is not a reason it needs you", () => {
    const waiting = view({
      deliveries: [
        delivery("d1", { capacityWait: true, stage: { name: "verify", kind: "command" } }),
      ],
    });
    expect(waiting).toMatchObject({
      label: "Waiting for a slot",
      presentation: { word: "Waiting for a slot", tone: "idle", yours: false },
      capacityNote: "Waiting for a project assistant slot",
      needsYou: undefined,
      controls: { stop: true, resume: false, cancel: true },
    });
    expect(waiting?.facts.find((fact) => fact.key === "delivery")?.value).toBe(
      "Waiting for a slot · Verify",
    );
    expect(view({ deliveries: [delivery("d1")] })?.capacityNote).toBeUndefined();
  });

  it("shows the newest of a terminal history, with nothing to control", () => {
    const history = view({
      deliveries: [
        delivery("d1", { status: "done", createdAt: "2026-10-21T09:00:00.000Z" }),
        delivery("d2", {
          status: "cancelled",
          stage: { name: "review", kind: "agent" },
          createdAt: "2026-10-22T09:00:00.000Z",
        }),
      ],
    });
    expect(history).toMatchObject({
      deliveryId: "d2",
      label: "Cancelled",
      controls: NONE,
      ended: true,
      // It is at no stage any more, on the badge's line and among its facts.
      stage: undefined,
      nextAction: { detail: undefined },
      endedWhen: "Review",
    });
    expect(history?.facts.find((fact) => fact.key === "delivery")?.value).toBe("Cancelled");
    // An open delivery wins over a newer terminal one.
    expect(
      view({
        deliveries: [
          delivery("d2", { status: "running", createdAt: "2026-10-21T08:00:00.000Z" }),
          delivery("d1", { status: "cancelled", createdAt: "2026-10-21T10:00:00.000Z" }),
        ],
      })?.deliveryId,
    ).toBe("d2");
  });

  it("shows a just-started delivery before any attempt", () => {
    expect(view({ deliveries: [delivery("d3", { status: "queued" })] })).toMatchObject({
      deliveryId: "d3",
      family: "single",
      label: "Queued",
      needsYou: undefined,
      stage: undefined,
      rounds: { fix: 0, review: 0 },
      branch: undefined,
      controls: { stop: false, resume: false, cancel: true },
      timeline: [],
      receipts: [],
      reviews: [],
    });
  });

  it("lists attempts with rounds, receipts, reviews and each thread on the delivery's environment", () => {
    const current = view({
      deliveries: [
        delivery("d1", {
          stageRuns: [
            {
              stage: "author",
              attempt: 1,
              outcome: "passed",
              threadId: author,
              startedAt: "2026-10-21T09:00:00.000Z",
              finishedAt: "2026-10-21T09:10:00.000Z",
            },
            {
              stage: "verify",
              attempt: 1,
              outcome: "failed",
              startedAt: "2026-10-21T09:11:00.000Z",
              finishedAt: "2026-10-21T09:13:00.000Z",
              receiptNumber: 1,
            },
            {
              stage: "verify",
              attempt: 2,
              outcome: "passed",
              startedAt: "2026-10-21T09:21:00.000Z",
              finishedAt: "2026-10-21T09:23:00.000Z",
              receiptNumber: 2,
            },
            {
              stage: "review",
              attempt: 1,
              outcome: "failed",
              threadId: reviewer,
              startedAt: "2026-10-21T09:24:00.000Z",
              finishedAt: "2026-10-21T09:31:00.000Z",
              reviewNumber: 1,
            },
            // Record asks nothing of the owner, so a passed attempt is not a row of its own.
            {
              stage: "record",
              attempt: 1,
              outcome: "passed",
              startedAt: "2026-10-21T09:31:00.000Z",
              finishedAt: "2026-10-21T09:32:00.000Z",
              receiptNumber: 3,
            },
            {
              stage: "record",
              attempt: 2,
              outcome: "blocked",
              startedAt: "2026-10-21T09:33:00.000Z",
              finishedAt: "2026-10-21T09:32:00.000Z",
            },
            {
              stage: "review",
              attempt: 2,
              outcome: null,
              threadId: reviewer,
              startedAt: "2026-10-21T09:40:00.000Z",
            },
          ],
          receipts: [
            receipt("2026-10-21T09:12:00.000Z", 1, 1),
            receipt("2026-10-21T09:22:00.000Z", 0, 2),
            receipt("2026-10-21T09:32:00.000Z", 0, 3),
          ],
          reviews: [
            review(),
            // Accepted while its attempt is still active, so no attempt names it yet.
            review({
              verdict: "pass",
              blocking: false,
              findings: { high: 0, medium: 0, low: 1 },
              reviewedAt: "2026-10-21T09:45:00.000Z",
              number: 2,
              reviewer: { id: "security", name: "Security" },
            }),
          ],
        }),
      ],
    });
    expect(
      current?.timeline.map(({ key: _key, ...row }) => ({
        ...row,
        receipts: row.receipts.map((line) => line.text),
        reviews: row.reviews.map((line) => line.text),
      })),
    ).toEqual([
      {
        stage: "Author",
        round: 1,
        outcome: "Passed",
        outcomeTone: "success",
        startedAt: "2026-10-21T09:00:00.000Z",
        duration: "10m 0s",
        receipts: [],
        reviews: [],
        thread: { environmentId, threadId: author },
      },
      {
        stage: "Verify",
        round: 1,
        outcome: "Failed",
        outcomeTone: "error",
        startedAt: "2026-10-21T09:11:00.000Z",
        duration: "2m 0s",
        receipts: ["Failed with exit code 1 on 0123456 in 1m 5s"],
        reviews: [],
        thread: null,
      },
      {
        stage: "Verify",
        round: 2,
        outcome: "Passed",
        outcomeTone: "success",
        startedAt: "2026-10-21T09:21:00.000Z",
        duration: "2m 0s",
        receipts: ["Passed on 0123456 in 1m 5s"],
        reviews: [],
        thread: null,
      },
      {
        stage: "Review",
        round: 1,
        outcome: "Failed",
        outcomeTone: "error",
        startedAt: "2026-10-21T09:24:00.000Z",
        duration: "7m 0s",
        receipts: [],
        reviews: ["Changes required, blocking on 0123456: 1 high, 2 medium"],
        thread: { environmentId, threadId: reviewer },
      },
      {
        stage: "Record",
        round: 2,
        outcome: "Blocked",
        outcomeTone: "warning",
        startedAt: "2026-10-21T09:33:00.000Z",
        // It ends before it starts, so it has no duration.
        duration: undefined,
        receipts: [],
        reviews: [],
        thread: null,
      },
      {
        stage: "Review",
        round: 2,
        outcome: "In progress",
        outcomeTone: "active",
        startedAt: "2026-10-21T09:40:00.000Z",
        duration: undefined,
        receipts: [],
        reviews: [],
        thread: { environmentId, threadId: reviewer },
      },
    ]);
    expect(current?.receipts.map((line) => line.text)).toEqual(["Passed on 0123456 in 1m 5s"]);
    expect(current?.reviews.map((line) => line.text)).toEqual(["Security: Pass on 0123456: 1 low"]);
    const keys = current?.timeline.map((row) => row.key) ?? [];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("reads a snapshot without attempts as its current stage holding every receipt", () => {
    expect(
      view({
        deliveries: [
          delivery("d1", {
            stage: { name: "verify", kind: "command" },
            receipts: [{ ...receipt("2026-10-21T09:12:00.000Z", null), timedOut: true }],
          }),
        ],
      })?.timeline,
    ).toMatchObject([
      {
        stage: "Verify",
        round: null,
        outcome: "Current stage",
        outcomeTone: "active",
        receipts: [{ text: "Timed out on 0123456 in 1m 5s" }],
        thread: null,
      },
    ]);
    expect(
      view({
        deliveries: [delivery("d1", { receipts: [receipt("2026-10-21T09:12:00.000Z", null)] })],
      })?.receipts.map((line) => line.text),
    ).toEqual(["Ended without an exit code on 0123456 in 1m 5s"]);
  });

  it("lists what a review raised as plain finding lines, with what the server left out", () => {
    const lines = view({
      deliveries: [
        delivery("d1", {
          reviews: [
            review({
              details: {
                findings: [
                  {
                    id: "no-header",
                    severity: "high",
                    required: true,
                    blocking: true,
                    file: "src/export.ts",
                    line: 12,
                    detail: "The export writes no header row.",
                  },
                  {
                    id: "slow-join",
                    severity: "medium",
                    required: false,
                    blocking: false,
                    file: "src/query.ts",
                    line: null,
                    detail: "<b>joins</b> every row",
                  },
                ],
                criteria: [{ criterion: 2, status: "failed", detail: "A comma splits the row." }],
                missingEvidence: ["No test exports an empty table."],
                omitted: { findings: 4, criteria: 0, missingEvidence: 1 },
              },
            }),
          ],
        }),
      ],
    })?.reviews;
    expect(lines).toEqual([
      {
        key: `2026-10-21T09:30:00.000Z:${HEAD}`,
        text: "Changes required, blocking on 0123456: 1 high, 2 medium",
        notes: [
          {
            key: "finding:no-header",
            label: "High",
            required: true,
            blocking: true,
            location: "src/export.ts:12",
            detail: "The export writes no header row.",
          },
          {
            key: "finding:slow-join",
            label: "Medium",
            required: false,
            blocking: false,
            location: "src/query.ts",
            detail: "<b>joins</b> every row",
          },
          {
            key: "criterion:2",
            label: "Criterion 2 failed",
            required: false,
            blocking: true,
            location: undefined,
            detail: "A comma splits the row.",
          },
          {
            key: "missing:0",
            label: "Missing evidence",
            required: false,
            blocking: true,
            location: undefined,
            detail: "No test exports an empty table.",
          },
        ],
        omitted: "Not shown: 4 more findings and 1 more missing evidence entry.",
      },
    ]);
  });
});

describe("the stage history", () => {
  let minute = 0;
  const run = (
    stage: FactoryStageRunSummary["stage"],
    attempt: number,
    outcome: FactoryStageRunSummary["outcome"],
    extra: Partial<FactoryStageRunSummary> = {},
  ): FactoryStageRunSummary => {
    const start = minute;
    minute += 10;
    const at = (offset: number) =>
      `2026-10-21T${String(9 + Math.floor(offset / 60)).padStart(2, "0")}:${String(offset % 60).padStart(2, "0")}:00.000Z`;
    return {
      stage,
      attempt,
      outcome,
      startedAt: at(start),
      ...(outcome === null ? {} : { finishedAt: at(start + 5) }),
      ...extra,
    };
  };
  const finding = (id: string, detail: string) => ({
    id,
    severity: "high" as const,
    required: true,
    blocking: true,
    file: "src/a.ts",
    line: 3,
    detail,
  });
  const noted = (number: number, detail: string): FactoryReviewSummary =>
    review({
      number,
      details: {
        findings: [finding(`f${number}`, detail)],
        criteria: [],
        missingEvidence: [],
        omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
      },
    });
  const historyOf = (overrides: Partial<FactoryDelivery>) =>
    view({ deliveries: [delivery("d1", overrides)] })?.history ?? [];

  it("says in the owner's words that a refresh brought the base in and verified again", () => {
    minute = 0;
    const history = historyOf({
      stageRuns: [
        run("author", 1, "passed"),
        run("verify", 1, "passed"),
        run("review", 1, "passed"),
        run("pr", 1, "passed"),
        run("refresh", 1, "failed"),
        run("repair", 1, "passed"),
        run("verify", 2, "passed"),
        run("review", 2, "passed"),
        run("pr", 2, "passed"),
        run("refresh", 2, "passed"),
      ],
    });
    expect(
      history
        .filter(({ title }) => title === "Base update")
        .map(({ outcome, detail }) => [outcome, detail]),
    ).toEqual([
      ["Failed", "Brought in the base branch's latest changes, and verify failed on them"],
      ["Passed", "Brought in the base branch's latest changes and verified again"],
    ]);
  });

  it("lists three reviews as three lines with their verdicts, only the last one's notes open", () => {
    minute = 0;
    const history = historyOf({
      stageRuns: [
        run("author", 1, "passed"),
        run("verify", 1, "passed"),
        run("review", 1, "failed", { reviewNumber: 1, threadId: reviewer }),
        run("repair", 1, "passed", { threadId: author }),
        run("verify", 2, "passed"),
        run("review", 2, "failed", { reviewNumber: 2 }),
        run("repair", 2, "passed"),
        run("verify", 3, "passed"),
        run("review", 3, "passed", { reviewNumber: 3 }),
      ],
      reviews: [
        noted(1, "First."),
        noted(2, "Second."),
        review({
          number: 3,
          verdict: "pass",
          blocking: false,
          findings: { high: 0, medium: 0, low: 1 },
          details: {
            findings: [{ ...finding("f3", "Third."), severity: "low", blocking: false }],
            criteria: [],
            missingEvidence: [],
            omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
          },
        }),
      ],
    });
    // A repair that answers a review is its own line: it is no verification fix.
    expect(
      history.map(({ kind, title, outcome, detail }) => [kind, title, outcome, detail]),
    ).toEqual([
      ["stage", "Author", "Passed", undefined],
      ["verify", "Verify", "Passed", undefined],
      ["review", "Review 1", "Changes requested", "on 0123456 · 1 high, 2 medium"],
      ["stage", "Repair", "Passed", undefined],
      ["verify", "Verify", "Passed", undefined],
      ["review", "Review 2", "Changes requested", "on 0123456 · 1 high, 2 medium"],
      ["stage", "Repair", "Passed", undefined],
      ["verify", "Verify", "Passed", undefined],
      ["review", "Review 3", "Approved", "on 0123456 · 1 low"],
    ]);
    expect(history[3]?.thread).toEqual({ environmentId, threadId: author });
    const reviews = history.filter((row) => row.kind === "review");
    expect(
      reviews.map(({ title, outcome, outcomeTone, detail, notesOpen, notes }) => ({
        title,
        outcome,
        outcomeTone,
        detail,
        notesOpen,
        notes: notes.map((note) => note.detail),
      })),
    ).toEqual([
      {
        title: "Review 1",
        outcome: "Changes requested",
        outcomeTone: "warning",
        detail: "on 0123456 · 1 high, 2 medium",
        notesOpen: false,
        notes: ["First."],
      },
      {
        title: "Review 2",
        outcome: "Changes requested",
        outcomeTone: "warning",
        detail: "on 0123456 · 1 high, 2 medium",
        notesOpen: false,
        notes: ["Second."],
      },
      {
        title: "Review 3",
        outcome: "Approved",
        outcomeTone: "success",
        detail: "on 0123456 · 1 low",
        notesOpen: true,
        notes: ["Third."],
      },
    ]);
    expect(reviews[0]?.thread).toEqual({ environmentId, threadId: reviewer });
    expect(reviews[0]?.duration).toBe("5m 0s");
  });

  it("calls a review a later one superseded replaced, and one under way in progress", () => {
    minute = 0;
    const history = historyOf({
      stageRuns: [
        run("review", 1, "passed", { reviewNumber: 1 }),
        run("review", 2, "cancelled"),
        run("review", 3, null),
      ],
      reviews: [review({ number: 1, verdict: "pass", blocking: false })],
    });
    expect(history.map(({ title, outcome }) => [title, outcome])).toEqual([
      ["Review 1", "Replaced"],
      ["Review 2", "Replaced"],
      ["Review 3", "In progress"],
    ]);
    // The last review raised nothing, so nothing starts open.
    expect(history.some((row) => row.notesOpen)).toBe(false);
  });

  it("folds verify attempts and the repairs between them into one line that opens to each", () => {
    minute = 0;
    const history = historyOf({
      stageRuns: [
        run("author", 1, "passed", { threadId: author }),
        run("verify", 1, "failed", { receiptNumber: 1 }),
        run("repair", 1, "passed"),
        run("verify", 2, "failed", { receiptNumber: 2 }),
        run("repair", 2, "passed"),
        run("verify", 3, "passed", { receiptNumber: 3 }),
        run("review", 1, "passed", { reviewNumber: 1 }),
      ],
      receipts: [
        receipt("2026-10-21T09:15:00.000Z", 1, 1),
        receipt("2026-10-21T09:35:00.000Z", 1, 2),
        receipt("2026-10-21T09:55:00.000Z", 0, 3),
      ],
      reviews: [review({ number: 1, verdict: "pass", blocking: false })],
    });
    expect(history.map(({ kind, title }) => [kind, title])).toEqual([
      ["stage", "Author"],
      ["verify", "Verify"],
      ["review", "Review 1"],
    ]);
    const verify = history[1];
    expect(verify).toMatchObject({
      outcome: "Failed twice, then passed",
      outcomeTone: "success",
      detail: "2 fixes",
      duration: "25m 0s",
      thread: null,
    });
    expect(
      verify?.attempts.map(({ stage, round, outcome, receipts }) => [
        stage,
        round,
        outcome,
        receipts.length,
      ]),
    ).toEqual([
      ["Verify", 1, "Failed", 1],
      ["Repair", 1, "Passed", 0],
      ["Verify", 2, "Failed", 1],
      ["Repair", 2, "Passed", 0],
      ["Verify", 3, "Passed", 1],
    ]);
  });

  it("reads a verify line that passed first time, one that failed, and one under way", () => {
    const outcomeOf = (stageRuns: ReadonlyArray<FactoryStageRunSummary>) => {
      const [line] = historyOf({ stageRuns: [...stageRuns] });
      return [line?.outcome, line?.detail];
    };
    minute = 0;
    expect(outcomeOf([run("verify", 1, "passed")])).toEqual(["Passed", undefined]);
    expect(outcomeOf([run("verify", 1, "failed"), run("repair", 1, "passed")])).toEqual([
      "Passed",
      "1 fix",
    ]);
    expect(
      outcomeOf([
        run("verify", 1, "failed"),
        run("repair", 1, "passed"),
        run("verify", 2, "failed"),
      ]),
    ).toEqual(["Failed", "1 fix"]);
    expect(outcomeOf([run("verify", 1, "failed"), run("repair", 1, null)])).toEqual([
      "In progress",
      "1 fix",
    ]);
  });

  it("cuts a note longer than three lines, by its line breaks or its length", () => {
    expect(factoryNoteFolds("Short.")).toBe(false);
    expect(factoryNoteFolds("one\ntwo\nthree")).toBe(false);
    expect(factoryNoteFolds("one\ntwo\nthree\nfour")).toBe(true);
    expect(factoryNoteFolds("x".repeat(200))).toBe(false);
    expect(factoryNoteFolds("x".repeat(201))).toBe(true);
  });

  it("lists a server's stage without attempts as one line holding all its evidence", () => {
    const history = historyOf({
      stage: { name: "review", kind: "agent" },
      reviews: [noted(1, "First."), noted(2, "Second.")],
    });
    expect(history.map(({ kind, title, outcome }) => [kind, title, outcome])).toEqual([
      ["stage", "Review", "Current stage"],
    ]);
    expect(history[0]?.reviews.map(({ notes }) => notes.map(({ detail }) => detail))).toEqual([
      ["First."],
      ["Second."],
    ]);
  });

  it("leaves the record stage out and shows Follow-through as Merge", () => {
    minute = 0;
    const history = historyOf({
      stageRuns: [
        run("author", 1, "passed"),
        run("record", 1, "passed"),
        run("record", 2, "failed"),
        run("pr", 1, "passed"),
        run("follow_through", 1, null),
      ],
    });
    expect(history.map(({ title, outcome }) => [title, outcome])).toEqual([
      ["Author", "Passed"],
      ["Pull request", "Passed"],
      ["Merge", "In progress"],
    ]);
  });
});

describe("the next action", () => {
  const url = "https://github.com/acme/alpha/pull/7";
  const opened = { number: 7, url, threadId: author };
  const nextOf = (overrides: Partial<FactoryDelivery>) =>
    view({ deliveries: [delivery("d1", overrides)] })?.nextAction;

  // The card's title; undefined where the badge and the strip's current step already say it.
  it.each<[string, Partial<FactoryDelivery>, string | undefined, boolean, boolean]>([
    ["queued", { status: "queued" }, undefined, false, false],
    ["running", { status: "running" }, undefined, false, false],
    ["stopping", { status: "stopping" }, undefined, false, false],
    ["stopped", { status: "stopped" }, "Stopped", true, true],
    ["blocked", { status: "blocked" }, "Blocked", true, true],
    ["waiting", { status: "waiting" }, "Waiting for your decision", true, true],
    ["opening its pull request", { status: "approved", proceeding: true }, undefined, false, false],
    [
      "approved before pull requests existed",
      { status: "approved", proceeding: false },
      "Approved, with no pull request",
      true,
      false,
    ],
    ["approved, from a server that cannot say", { status: "approved" }, undefined, false, true],
    [
      "an approved child, whose parent carries its work",
      { status: "approved", parentId: FactoryDeliveryId.make("parent"), proceeding: false },
      undefined,
      false,
      true,
    ],
    [
      "running a round of its pull request's feedback",
      { status: "running", pullRequest: opened, stage: { name: "follow_through", kind: "agent" } },
      undefined,
      false,
      false,
    ],
    [
      "approved again in a round, about to push it",
      { status: "approved", pullRequest: opened, proceeding: true },
      undefined,
      false,
      false,
    ],
    [
      "pr_open idle",
      { status: "pr_open", pullRequest: opened, proceeding: false },
      undefined,
      true,
      false,
    ],
    [
      "pr_open following up",
      { status: "pr_open", pullRequest: opened, proceeding: true },
      "Following up on the pull request",
      false,
      false,
    ],
    [
      "pr_open with its merge closing out",
      { status: "pr_open", pullRequest: { ...opened, outcome: "merged" }, proceeding: true },
      "Merged, finishing up",
      false,
      false,
    ],
    [
      "done",
      { status: "done", pullRequest: { ...opened, outcome: "merged" } },
      undefined,
      false,
      true,
    ],
    ["cancelled", { status: "cancelled" }, undefined, false, true],
    ["of a status this build cannot read", { status: "unknown" }, "Unknown status", false, true],
  ])("reads a delivery %s", (_name, overrides, title, forYou, titleRestatesStatus) => {
    const next = nextOf(overrides);
    expect(next).toMatchObject({ forYou, titleRestatesStatus });
    expect(next?.title).toBe(title);
  });

  it.each<[string, Partial<FactoryDelivery>]>([
    ["queued", { status: "queued" }],
    ["running", { status: "running" }],
    ["stopping", { status: "stopping" }],
    ["stopped", { status: "stopped" }],
    ["opening its pull request", { status: "approved", proceeding: true }],
    ["approved", { status: "approved" }],
    ["running its pull request's feedback", { status: "running", pullRequest: opened }],
    ["ready for review", { status: "pr_open", pullRequest: opened, proceeding: false }],
    ["done", { status: "done", pullRequest: { ...opened, outcome: "merged" } }],
    ["cancelled", { status: "cancelled" }],
  ])("says no detail sentence for a delivery %s", (_name, overrides) => {
    expect(nextOf(overrides)?.detail).toBeUndefined();
  });

  it("keeps the sentence that says what only it can: a reason, a block, a decision", () => {
    expect(nextOf({ status: "waiting", needsYou: "Review the plan." })?.detail).toBe(
      "Review the plan.",
    );
    expect(nextOf({ status: "blocked", needsYou: "Verify failed." })?.detail).toMatch(
      /^Verify failed\./,
    );
    expect(nextOf({ status: "approved", proceeding: false })?.detail).toMatch(/Cancel it/);
  });

  it("moves what stopping, resuming and cancelling come to under Details, one line each", () => {
    expect(view({ deliveries: [delivery("d1", { status: "stopped" })] })?.detailsNotes).toEqual([
      "Resume when you want it to go on, or cancel it.",
    ]);
    expect(view({ deliveries: [delivery("d1", { status: "stopping" })] })?.detailsNotes).toEqual([
      "The step under way finishes first. Resume takes the stop back.",
    ]);
    expect(view({ deliveries: [delivery("d1", { status: "queued" })] })?.detailsNotes).toEqual([
      "It has not started, so there is nothing to stop yet. Cancel ends it.",
    ]);
    expect(view({ deliveries: [delivery("d1", { status: "cancelled" })] })?.detailsNotes).toEqual([
      "The project's Factory settings say whether its branch and worktree stay; commits that were never pushed always do.",
      "A cancelled delivery does not reopen. Delivering the item again starts a new one on its own branch.",
    ]);
    expect(view({ deliveries: [delivery("d1", { status: "running" })] })?.detailsNotes).toEqual([]);
  });

  it("never reads an open pull request as completed", () => {
    const shown = view({
      deliveries: [delivery("d1", { status: "pr_open", pullRequest: opened, proceeding: false })],
    });
    expect(shown?.label).toBe("PR open");
    expect(shown?.nextAction).toMatchObject({ readyForReview: true });
    expect(shown?.summary).toBe("PR #7");
    expect(`${shown?.nextAction.title} ${shown?.summary}`).not.toMatch(/complete|done/i);
  });

  it("reads ready only with nothing else under way", () => {
    const following = view({
      deliveries: [
        delivery("d1", {
          status: "pr_open",
          pullRequest: opened,
          proceeding: true,
          receipts: [receipt("2026-10-21T09:22:00.000Z", 0, 1)],
        }),
      ],
    });
    const moving = following?.nextAction;
    expect(moving?.readyForReview).toBe(false);
    expect(moving?.reviewThread).toBeNull();
    expect(following?.summary).toBeUndefined();
    // Following up, the link stays on hand, without asking the owner to judge a moving branch.
    expect(moving?.pullRequestUrl).toBe(url);
  });

  it("offers the pull request and its changes while ready", () => {
    expect(nextOf({ status: "pr_open", pullRequest: opened, proceeding: false })).toMatchObject({
      pullRequestUrl: url,
      reviewThread: { environmentId, threadId: author },
    });
  });

  it("reads a delivery from an older server, with no evidence or pull request, honestly", () => {
    const shown = view({ deliveries: [delivery("d1", { status: "pr_open" })] });
    expect(shown?.nextAction).toMatchObject({
      readyForReview: true,
      pullRequestUrl: null,
      reviewThread: null,
    });
    expect(shown?.summary).toBeUndefined();
  });

  it("links only a pull request a browser should open, whatever else is recorded", () => {
    const linked = (candidate: string) =>
      nextOf({
        status: "pr_open",
        proceeding: false,
        pullRequest: { number: 7, url: candidate, threadId: author },
      })?.pullRequestUrl;
    expect(linked(url)).toBe(url);
    expect(linked("javascript:alert(1)")).toBeNull();
    expect(linked("not a url")).toBeNull();
  });

  it("carries the block's reason, with what to do about it", () => {
    expect(nextOf({ status: "blocked", needsYou: "Verify failed." })?.detail).toBe(
      "Verify failed. Fix what it names if needed, then resume or cancel it.",
    );
    expect(
      nextOf({
        status: "blocked",
        needsYou: "The planner found nothing to plan.",
        blockReason: "plan_empty",
      })?.detail,
    ).toBe(
      "The planner found nothing to plan. Resume asks the planner for a plan again; cancel it if the item needs no work.",
    );
  });

  const movedOf = (overrides: Partial<FactoryDelivery>) =>
    view({ deliveries: [delivery("d1", overrides)] })?.detailsNotes[0];

  it("says how a pull request closed without merging ended it", () => {
    expect(
      movedOf({ status: "cancelled", pullRequest: { ...opened, outcome: "closed" } }),
    ).toContain("closed without merging");
    expect(movedOf({ status: "cancelled" })).not.toContain("closed without merging");
  });

  it("points at the settings for what a cancelled delivery leaves, closed pull request or not", () => {
    const closed = movedOf({ status: "cancelled", pullRequest: { ...opened, outcome: "closed" } });
    expect(closed).toBe(
      "Its pull request closed without merging. The project's Factory settings say whether its branch and worktree stay; commits that were never pushed always do.",
    );
    for (const detail of [closed, movedOf({ status: "cancelled" })]) {
      expect(detail).toContain("settings say whether its branch and worktree stay");
    }
  });
});

describe("what a delivery changed", () => {
  const OTHER = "f".repeat(40);
  const opened = { number: 7, url: "https://github.com/acme/alpha/pull/7", threadId: author };
  const sized = (
    sizes: { changedFiles?: number; additions?: number; deletions?: number },
    number = 7,
    url = opened.url,
  ) => ({
    pullRequests: [
      {
        number,
        url,
        snapshot: {
          state: "merged" as const,
          title: "Ship it",
          headBranch: "fd-7k3qa2-ship",
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-10-21T10:00:00.000Z",
          ...sizes,
        },
      },
    ],
  });
  const FULL = sized({ changedFiles: 12, additions: 340, deletions: 25 });
  const allowance = (verify: number, reviewAttempts: number) => ({
    counted: "whole_delivery" as const,
    verificationFixes: null,
    reviewFollowUps: null,
    fixCommitTurns: { used: 0, limit: 2, remaining: 2 },
    attempts: { verify, review: reviewAttempts },
  });
  const reviewed = (
    headSha: string,
    blocking: boolean,
    findings: FactoryReviewSummary["findings"],
    reviewerId?: string,
  ) =>
    review({
      headSha,
      verdict: blocking ? "changes-required" : "pass",
      blocking,
      findings,
      ...(reviewerId === undefined ? {} : { reviewer: { id: reviewerId, name: reviewerId } }),
    });

  const run = (
    stage: FactoryStageRunSummary["stage"],
    attempt: number,
    outcome: FactoryStageRunSummary["outcome"],
  ): FactoryStageRunSummary => ({
    stage,
    attempt,
    outcome,
    startedAt: "2026-10-21T09:10:00.000Z",
    finishedAt: "2026-10-21T09:11:00.000Z",
  });
  const ready = { status: "pr_open", proceeding: false, pullRequest: opened } as const;
  const passed = [receipt("2026-10-21T09:22:00.000Z", 0, 1)];

  it.each<[string, Partial<FactoryDelivery>, FactoryPullRequestThread | null, string | undefined]>([
    [
      "ready for review after a clean review",
      {
        ...ready,
        allowance: allowance(1, 1),
        receipts: passed,
        reviews: [reviewed(HEAD, false, { high: 0, medium: 0, low: 0 })],
      },
      FULL,
      "PR #7 · 12 files, +340 −25 · verify passed · review: no findings",
    ],
    [
      "ready for review with findings",
      {
        ...ready,
        receipts: passed,
        reviews: [
          reviewed(OTHER, true, { high: 1, medium: 2, low: 0 }),
          reviewed(HEAD, false, { high: 0, medium: 1, low: 2 }),
        ],
      },
      FULL,
      "PR #7 · 12 files, +340 −25 · verify passed · review: 1 medium, 2 low",
    ],
    [
      "ready for review after a verify that needed fixes",
      {
        ...ready,
        receipts: [{ ...receipt("2026-10-21T09:12:00.000Z", 1, 1), headSha: OTHER }, ...passed],
        stageRuns: [
          run("author", 1, "passed"),
          run("verify", 1, "failed"),
          run("repair", 1, "passed"),
          run("verify", 2, "failed"),
          run("repair", 2, "passed"),
          run("verify", 3, "passed"),
          run("review", 1, "passed"),
        ],
        reviews: [reviewed(HEAD, false, { high: 0, medium: 0, low: 0 })],
      },
      null,
      "PR #7 · verify passed after 2 fixes · review: no findings",
    ],
    [
      "ready for review with several reviewers in its last round",
      {
        ...ready,
        reviews: [
          reviewed(OTHER, true, { high: 1, medium: 0, low: 0 }, "security"),
          reviewed(HEAD, false, { high: 0, medium: 1, low: 0 }, "security"),
          reviewed(HEAD, false, { high: 0, medium: 0, low: 2 }, "style"),
        ],
      },
      null,
      "PR #7 · review: 1 medium, 2 low",
    ],
    [
      "ready for review, reviewed again on an unchanged commit",
      {
        ...ready,
        reviews: [
          reviewed(HEAD, true, { high: 1, medium: 0, low: 0 }),
          reviewed(HEAD, false, { high: 0, medium: 0, low: 1 }),
        ],
      },
      null,
      "PR #7 · review: 1 low",
    ],
    [
      "ready for review, with a snapshot of the same number in another repository",
      ready,
      sized(
        { changedFiles: 12, additions: 340, deletions: 25 },
        7,
        "https://github.com/acme/beta/pull/7",
      ),
      "PR #7",
    ],
    [
      "ready for review, with a stale snapshot missing its sizes",
      ready,
      sized({ changedFiles: 1 }),
      "PR #7",
    ],
    [
      "done, with a merged pull request and its size",
      {
        status: "done",
        pullRequest: { ...opened, outcome: "merged" },
        updatedAt: "2026-10-21T10:00:00.000Z",
        receipts: passed,
        reviews: [reviewed(HEAD, false, { high: 0, medium: 1, low: 2 })],
      },
      FULL,
      "PR #7 merged 8m ago · 12 files, +340 −25",
    ],
    [
      "done, without the shell's snapshot",
      { status: "done", pullRequest: { ...opened, outcome: "merged" } },
      { pullRequests: [{ number: 7, url: opened.url, snapshot: null }] },
      "PR #7 merged 1h ago",
    ],
    [
      "following up on its pull request",
      { ...ready, proceeding: true, receipts: passed },
      FULL,
      undefined,
    ],
    ["running, which says nothing yet", { status: "running", receipts: passed }, FULL, undefined],
    [
      "cancelled, its pull request closed",
      { status: "cancelled", pullRequest: { ...opened, outcome: "closed" }, receipts: passed },
      null,
      undefined,
    ],
    ["done before it opened a pull request", { status: "done", receipts: passed }, null, undefined],
  ])("reads a delivery %s in one line", (_name, overrides, pullRequestThread, summary) => {
    expect(
      view({
        deliveries: [delivery("d1", overrides)],
        pullRequestThread,
        nowMs: Date.parse("2026-10-21T10:08:00.000Z"),
      })?.summary,
    ).toBe(summary);
  });

  it("leaves out how long ago it merged without the time", () => {
    const done = delivery("d1", { status: "done", pullRequest: { ...opened, outcome: "merged" } });
    expect(view({ deliveries: [done] })?.summary).toBe("PR #7 merged");
  });

  it("names the pull request with its URL among the line's parts", () => {
    expect(view({ deliveries: [delivery("d1", ready)] })?.summaryParts).toEqual([
      { text: "PR #7", pullRequest: { text: "PR #7", url: opened.url } },
    ]);
  });

  it("gives a pull request whose URL should not be linked a part with no URL", () => {
    const done = delivery("d1", {
      status: "done",
      pullRequest: { ...opened, url: "javascript:alert(1)", outcome: "merged" },
    });
    expect(view({ deliveries: [done] })?.summaryParts).toEqual([
      { text: "PR #7 merged", pullRequest: { text: "PR #7", url: null } },
    ]);
  });

  it("says a pull request that merges by itself merges once the host allows it, and nothing else", () => {
    for (const proceeding of [true, false]) {
      const shown = view({
        deliveries: [delivery("d1", { ...ready, proceeding, receipts: passed })],
        pullRequestThread: FULL,
        merge: "automatic",
      });
      expect(shown?.mergesAutomatically).toBe(true);
      expect(shown?.nextAction.title).toBeUndefined();
      expect(shown?.nextAction.detail).toBe("Merges by itself once the host allows it.");
      expect(shown?.summary).toBeUndefined();
    }
    const yours = view({ deliveries: [delivery("d1", ready)], merge: "owner" });
    expect(yours?.mergesAutomatically).toBe(false);
    expect(yours?.nextAction.detail).toBeUndefined();
  });

  it("leaves each pull request of a workspace of several repositories to its owner to merge", () => {
    const web = { number: 8, url: "https://github.com/acme/web/pull/8", threadId: author };
    const workspace = delivery("d1", {
      ...ready,
      receipts: passed,
      pullRequest: web,
      repositories: [
        {
          path: "api",
          name: "api",
          submodule: false,
          baseBranch: "main",
          changed: true,
          pullRequest: {
            number: 7,
            url: "https://github.com/acme/api/pull/7",
            threadId: author,
            outcome: "merged",
          },
        },
        {
          path: "web",
          name: "web",
          submodule: false,
          baseBranch: "main",
          changed: true,
          pullRequest: web,
        },
      ],
    });
    const shown = view({ deliveries: [workspace], pullRequestThread: FULL, merge: "automatic" });
    const owners = view({ deliveries: [workspace], pullRequestThread: FULL, merge: "owner" });
    expect(shown?.mergesAutomatically).toBe(false);
    expect(shown?.nextAction.detail).not.toBe("Merges by itself once the host allows it.");
    expect(shown?.nextAction).toEqual(owners?.nextAction);
    expect(shown?.summary).toBe(owners?.summary);
    expect(shown?.summary).toBeDefined();
  });

  it("says when and where a cancelled delivery stopped, beside its badge", () => {
    const cancelled = delivery("d1", {
      status: "cancelled",
      stage: { name: "author", kind: "agent" },
      updatedAt: "2026-10-21T10:00:00.000Z",
    });
    expect(
      view({ deliveries: [cancelled], nowMs: Date.parse("2026-10-21T10:08:00.000Z") })?.endedWhen,
    ).toBe("8m ago, in Author");
    expect(view({ deliveries: [cancelled] })?.endedWhen).toBe("Author");
  });

  it("names the stage a cancelled delivery stopped in by its strip's step", () => {
    const cancelled = delivery("d1", {
      status: "cancelled",
      stage: { name: "repair", kind: "agent" },
      stageRuns: [
        { stage: "author", attempt: 1, outcome: "passed", startedAt: "2026-10-21T09:00:00.000Z" },
        { stage: "verify", attempt: 1, outcome: "failed", startedAt: "2026-10-21T09:05:00.000Z" },
        { stage: "repair", attempt: 1, outcome: null, startedAt: "2026-10-21T09:10:00.000Z" },
      ],
      updatedAt: "2026-10-21T10:00:00.000Z",
    });
    expect(
      view({ deliveries: [cancelled], nowMs: Date.parse("2026-10-21T10:08:00.000Z") })?.endedWhen,
    ).toBe("8m ago, in Verify");
  });

  it("names a running repair after a review by the strip's Review step, in its header and facts", () => {
    const shown = view({
      deliveries: [
        delivery("d1", {
          stage: { name: "repair", kind: "agent" },
          stageRuns: [
            {
              stage: "author",
              attempt: 1,
              outcome: "passed",
              startedAt: "2026-10-21T09:00:00.000Z",
            },
            {
              stage: "verify",
              attempt: 1,
              outcome: "passed",
              startedAt: "2026-10-21T09:05:00.000Z",
            },
            {
              stage: "review",
              attempt: 1,
              outcome: "failed",
              startedAt: "2026-10-21T09:10:00.000Z",
            },
            { stage: "repair", attempt: 1, outcome: null, startedAt: "2026-10-21T09:15:00.000Z" },
          ],
        }),
      ],
    });
    expect(shown?.stage).toBe("Review");
    expect(shown?.facts.find((fact) => fact.key === "delivery")?.value).toBe("Running · Review");
  });

  it("names an open pull request by the strip's Merge step, which it waits on", () => {
    const open = delivery("d1", {
      status: "pr_open",
      proceeding: false,
      stage: { name: "pr", kind: "pr" },
      pullRequest: { number: 7, url: "https://github.com/acme/alpha/pull/7", threadId: author },
      stageRuns: [
        { stage: "author", attempt: 1, outcome: "passed", startedAt: "2026-10-21T09:00:00.000Z" },
        { stage: "verify", attempt: 1, outcome: "passed", startedAt: "2026-10-21T09:05:00.000Z" },
        { stage: "review", attempt: 1, outcome: "passed", startedAt: "2026-10-21T09:10:00.000Z" },
        { stage: "pr", attempt: 1, outcome: "passed", startedAt: "2026-10-21T09:15:00.000Z" },
      ],
    });
    const shown = view({ deliveries: [open] });
    expect(factoryStageStrip(open).find((step) => step.state === "current")?.label).toBe("Merge");
    expect(shown?.stage).toBe("Merge");
    expect(shown?.facts.find((fact) => fact.key === "delivery")?.value).toBe("PR open · Merge");
  });
});

describe("the item's facts", () => {
  const value = (facts: ReadonlyArray<{ key: string; label: string; value: string }>) =>
    Object.fromEntries(facts.map((fact) => [fact.label, fact.value]));

  it("keeps a To do item, its queue rank and its open pull request as separate facts", () => {
    const shown = view({
      deliveries: [
        delivery("d1", {
          status: "pr_open",
          stage: { name: "pr", kind: "pr" },
          queuePriority: 1,
          source: {
            key: "fd-7k3qa2",
            title: "Ship",
            status: "todo",
            statusName: null,
            assignee: null,
          },
        }),
      ],
    });
    expect(value(shown?.facts ?? [])).toEqual({
      "Work status": "To do",
      "Queue priority": "P1",
      "Human assignee": "Unassigned",
      "Factory delivery": "PR open · Pull request",
    });
  });

  it.each(["done", "cancelled"] as const)(
    "keeps the rank of a %s delivery, which Work goes on showing",
    (status) => {
      const facts = (queuePriority: number | null) =>
        value(
          view({
            deliveries: [delivery("d1", { status, queuePriority })],
            item: { status: "done", nativeStatus: null, assignee: null },
          })?.facts ?? [],
        );
      expect(facts(1)["Queue priority"]).toBe("P1");
      expect(facts(null)).not.toHaveProperty("Queue priority");
    },
  );

  it("prefers the item the surface read over the listing's, in the source's own words", () => {
    const shown = view({
      deliveries: [delivery("d1")],
      item: {
        status: "in_progress",
        nativeStatus: { id: "3", name: "In review" },
        assignee: { id: "a", label: "Sam" },
      },
    });
    expect(value(shown?.facts ?? [])).toMatchObject({
      "Work status": "In review",
      "Human assignee": "Sam",
    });
  });

  it("says a source that was not read is unavailable, never unassigned", () => {
    expect(value(view({ deliveries: [delivery("d1")] })?.facts ?? [])).toEqual({
      "Work status": "Not available",
      "Human assignee": "Not available",
      "Factory delivery": "Running",
    });
  });
});

describe("the counts", () => {
  const counts = (fix: number, followUps: number) => ({
    verificationFixes: { used: fix, limit: 2, remaining: 2 - fix },
    reviewFollowUps: { used: followUps, limit: 2, remaining: 2 - followUps },
    fixCommitTurns: { used: 0, limit: 1, remaining: 1 },
  });

  it("names one repair and two review attempts for what each counts", () => {
    const shown = view({
      deliveries: [
        delivery("d1", {
          rounds: { fix: 0, review: 1 },
          allowance: {
            counted: "whole_delivery",
            ...counts(0, 1),
            attempts: { verify: 2, review: 2 },
          },
        }),
      ],
    })?.counters;
    expect(shown).toEqual({
      lines: [{ key: "review", label: "Review rounds", text: "1 used, 1 left of 2" }],
      attempts: "2 verify attempts · 2 review attempts",
      scope: "Approved in your review for the whole delivery. A resume adds none.",
    });
  });

  it("says a delivery without a review counts since its last resume only after one", () => {
    const shown = (stageRuns: ReadonlyArray<FactoryStageRunSummary>) =>
      view({
        deliveries: [
          delivery("d1", {
            stageRuns: [...stageRuns],
            allowance: {
              counted: "since_resume",
              ...counts(1, 0),
              attempts: { verify: 1, review: 0 },
            },
          }),
        ],
      })?.counters;
    const attempt = (
      stage: FactoryStageRunSummary["stage"],
      outcome: FactoryStageRunSummary["outcome"],
    ): FactoryStageRunSummary => ({
      stage,
      attempt: 1,
      outcome,
      startedAt: "2026-10-21T09:10:00.000Z",
    });
    expect(
      shown([attempt("author", "passed"), attempt("verify", "failed")])?.scope,
    ).toBeUndefined();
    // Blocked, then resumed into a new attempt.
    const resumed = shown([attempt("verify", "blocked"), attempt("verify", null)]);
    expect(resumed?.scope).toBe("Counted since the last resume, which starts them over.");
    expect(resumed?.attempts).toBe("1 verify attempt · 0 review attempts");
  });

  it("renders no counts block for a delivery that used none", () => {
    expect(
      view({
        deliveries: [
          delivery("d1", {
            allowance: {
              counted: "whole_delivery",
              ...counts(0, 0),
              attempts: { verify: 1, review: 1 },
            },
          }),
        ],
      })?.counters,
    ).toBeNull();
    expect(view({ deliveries: [delivery("d1")] })?.counters).toBeNull();
  });

  it("leaves out the repair counts a parent does not have", () => {
    const lines = view({
      deliveries: [
        delivery("d1", {
          allowance: {
            counted: "since_resume",
            verificationFixes: null,
            reviewFollowUps: null,
            fixCommitTurns: { used: 1, limit: 1, remaining: 0 },
            attempts: { verify: 1, review: 1 },
          },
        }),
      ],
    })?.counters?.lines;
    expect(lines?.map((line) => line.label)).toEqual(["Fix-commit turns"]);
  });

  it("shows an older server's rounds as what they are", () => {
    expect(
      view({ deliveries: [delivery("d1", { rounds: { fix: 0, review: 2 } })] })?.counters,
    ).toEqual({
      lines: [{ key: "review", label: "Review rounds", text: "2" }],
      attempts: undefined,
      scope: undefined,
    });
  });
});

describe("gated controls", () => {
  const controlsOf = (
    status: FactoryDelivery["status"],
    overrides: Partial<Parameters<typeof factoryDeliveryView>[0]> = {},
  ) => view({ deliveries: [delivery("d1", { status })], ...overrides })?.controls;

  it.each([
    ["running", { stop: true, resume: false, cancel: true }],
    ["stopping", { stop: false, resume: true, cancel: true }],
    ["stopped", { stop: false, resume: true, cancel: true }],
    ["blocked", { stop: false, resume: true, cancel: true }],
    ["queued", { stop: false, resume: false, cancel: true }],
    ["waiting", { stop: false, resume: false, cancel: true }],
    ["approved", { stop: false, resume: false, cancel: true }],
    ["pr_open", { stop: false, resume: false, cancel: true }],
    ["done", NONE],
    ["cancelled", NONE],
    ["unknown", NONE],
  ] as const)("a %s delivery offers %o", (status, expected) => {
    expect(controlsOf(status)).toEqual(expected);
  });

  it("offers a control only with its grant and a live connection", () => {
    expect(controlsOf("running", { permitted: { ...ALLOWED, stop: false } })).toEqual({
      stop: false,
      resume: false,
      cancel: true,
    });
    expect(controlsOf("blocked", { permitted: { ...ALLOWED, resume: false } })).toEqual({
      stop: false,
      resume: false,
      cancel: true,
    });
    expect(controlsOf("stopped", { permitted: { ...ALLOWED, cancel: false } })).toEqual({
      stop: false,
      resume: true,
      cancel: false,
    });
    expect(controlsOf("blocked", { connected: false })).toEqual(NONE);
  });

  describe("what stands in for a control", () => {
    const noteOf = (
      status: FactoryDelivery["status"],
      overrides: Partial<Parameters<typeof factoryDeliveryView>[0]> = {},
      delivered: Partial<FactoryDelivery> = {},
    ) =>
      view({ deliveries: [delivery("d1", { status, ...delivered })], ...overrides })?.controlsNote;

    it.each<[FactoryDelivery["status"], string | undefined]>([
      ["running", undefined],
      ["stopping", undefined],
      ["stopped", undefined],
      ["blocked", undefined],
      ["queued", "nothing to stop yet"],
      ["waiting", "nothing to stop or resume"],
      ["approved", "nothing to stop or resume"],
      ["pr_open", "Merge or close the pull request"],
      ["done", "does not reopen"],
      ["cancelled", "does not reopen"],
      ["unknown", "Update the app"],
    ])("a %s delivery explains %s", (status, text) => {
      const note = noteOf(status, {}, status === "pr_open" ? { proceeding: false } : {});
      if (text === undefined) expect(note).toBeUndefined();
      else expect(note).toContain(text);
    });

    it("gives the way out of an ended delivery, since none is offered", () => {
      expect(controlsOf("done")).toEqual(NONE);
      expect(noteOf("done")).toContain("Delivering the item again");
      expect(controlsOf("cancelled")).toEqual(NONE);
      expect(noteOf("cancelled")).toContain("Delivering the item again");
    });

    it("says a disconnected session can do nothing until it reconnects", () => {
      expect(noteOf("running", { connected: false })).toBe(
        "Reconnect to stop or cancel this delivery.",
      );
      expect(noteOf("blocked", { connected: false })).toBe(
        "Reconnect to resume or cancel this delivery.",
      );
      expect(noteOf("queued", { connected: false })).toBe("Reconnect to cancel this delivery.");
    });

    it("names what an unpermitted session cannot do, and only that", () => {
      expect(noteOf("running", { permitted: NONE })).toBe(
        "This connection is not allowed to stop or cancel this delivery.",
      );
      expect(noteOf("blocked", { permitted: { ...ALLOWED, resume: false } })).toBe(
        "This connection is not allowed to resume this delivery.",
      );
      expect(noteOf("running", { permitted: { ...ALLOWED, resume: false } })).toBeUndefined();
    });

    it("says nothing of connections about a delivery that has none to offer", () => {
      expect(noteOf("done", { connected: false })).toContain("does not reopen");
      expect(noteOf("cancelled", { permitted: NONE })).toContain("does not reopen");
    });

    it("explains an open pull request finishing on its own apart from one awaiting review", () => {
      expect(noteOf("pr_open", {}, { proceeding: true })).toContain("finishing on its own");
    });
  });

  it("offers nothing at a current stage this build cannot read", () => {
    const at = (stage: NonNullable<FactoryDelivery["stage"]>) =>
      view({ deliveries: [delivery("d1", { stage })] })?.controls;
    expect(at({ name: "verify", kind: "command" })).toEqual({
      stop: true,
      resume: false,
      cancel: true,
    });
    expect(at({ name: "unknown", kind: "command" })).toEqual(NONE);
    expect(at({ name: "verify", kind: "unknown" })).toEqual(NONE);
  });
});

describe("factoryDetailsFold", () => {
  const blocked = view({ deliveries: [delivery("d1", { status: "blocked" })] })!;
  const waiting = view({ deliveries: [delivery("d1", { status: "waiting" })] })!;
  const ready = view({
    deliveries: [delivery("d1", { status: "pr_open", proceeding: false })],
  })!;
  const running = view({ deliveries: [delivery("d1")] })!;
  const done = view({ deliveries: [delivery("d1", { status: "done" })] })!;

  it("starts folded in every state, the ones that need their owner included", () => {
    for (const shown of [blocked, waiting, ready, running, done]) {
      expect(factoryDetailsFold(shown, null)).toEqual({
        deliveryId: shown.deliveryId,
        open: false,
        byPerson: false,
      });
    }
    // Moving on keeps the same fold, so it never shuts on a reader.
    const folded = factoryDetailsFold(running, null);
    expect(factoryDetailsFold(blocked, folded)).toBe(folded);
  });

  it("keeps the person's own open or close until the delivery changes", () => {
    const closed = { deliveryId: blocked.deliveryId, open: false, byPerson: true };
    const open = { ...closed, open: true };
    expect(factoryDetailsFold(blocked, closed)).toBe(closed);
    expect(factoryDetailsFold(running, open)).toBe(open);
    expect(factoryDetailsFold(done, open)).toBe(open);
    // A new delivery of the item starts folded, whatever the last one was left at.
    const again = view({ deliveries: [delivery("d2", { status: "blocked" })] })!;
    expect(factoryDetailsFold(again, open)).toMatchObject({ open: false, byPerson: false });
  });
});

describe("cancelConfirmationTarget", () => {
  const a = FactoryDeliveryId.make("delivery-a");

  it("cancels the delivery it was opened for while that is current and cancellable", () => {
    const current = view({ deliveries: [delivery("delivery-a")] });
    expect(cancelConfirmationTarget(current, a)).toBe(a);
    expect(cancelConfirmationTarget(current, null)).toBeNull();
  });

  it("cancels nothing once the delivery was replaced, ended, or the grant or connection went", () => {
    const replaced = view({
      deliveries: [
        delivery("delivery-b", { createdAt: "2026-10-21T10:00:00.000Z" }),
        delivery("delivery-a", { status: "cancelled" }),
      ],
    });
    expect(replaced?.controls.cancel).toBe(true);
    expect(cancelConfirmationTarget(replaced, a)).toBeNull();
    expect(
      cancelConfirmationTarget(
        view({ deliveries: [delivery("delivery-a", { status: "done" })] }),
        a,
      ),
    ).toBeNull();
    expect(
      cancelConfirmationTarget(
        view({ deliveries: [delivery("delivery-a")], permitted: { ...ALLOWED, cancel: false } }),
        a,
      ),
    ).toBeNull();
    expect(
      cancelConfirmationTarget(view({ deliveries: [delivery("delivery-a")], connected: false }), a),
    ).toBeNull();
    expect(cancelConfirmationTarget(null, a)).toBeNull();
  });
});

describe("factoryDeliveryView pending actions", () => {
  const pendingView = (pendingActions: FactoryDelivery["pendingActions"]) =>
    view({ deliveries: [delivery("d1", pendingActions === undefined ? {} : { pendingActions })] })
      ?.pendingActions;
  const projectId = ProjectId.make("project-1");
  const action = {
    kind: "file-change",
    runClass: "factory",
    runtimeMode: "auto-accept-edits",
    threadId: ThreadId.make("author"),
    projectId,
    requestId: "request-1",
    capability: "live",
  } as const;

  it("shows none while nothing waits, and no note", () => {
    expect(pendingView(undefined)).toEqual({ rows: [], note: undefined });
  });

  it("says what each row is, why, who asks and where it is decided", () => {
    expect(pendingView({ items: [action], omitted: 0, complete: true })?.rows).toEqual([
      {
        key: "file-change:author:request-1",
        label: "Provider or session permission",
        reason: expect.stringContaining("did not cover this file change"),
        provenance: "Factory's own agent",
        projectId,
        threadId: ThreadId.make("author"),
        item: null,
      },
    ]);
  });

  it("decides a plan on the delivery, where no thread is asking", () => {
    const row = pendingView({
      items: [
        {
          kind: "plan_gate",
          runClass: null,
          runtimeMode: null,
          threadId: null,
          projectId,
          requestId: null,
          capability: "live",
        },
      ],
      omitted: 0,
      complete: true,
    })?.rows[0];
    expect(row?.label).toBe("Foredeck authorization");
    expect(row?.threadId).toBeNull();
  });

  it("leaves out the item's own plan gate, which is decided on screen, and keeps the rest", () => {
    const ownGate = {
      kind: "plan_gate",
      runClass: null,
      runtimeMode: null,
      threadId: null,
      projectId,
      requestId: null,
      capability: "live",
      item: itemRef,
    } as const;
    expect(pendingView({ items: [ownGate], omitted: 0, complete: true })?.rows).toEqual([]);
    const childGate = { ...ownGate, item: otherRef };
    expect(
      pendingView({ items: [ownGate, action, childGate], omitted: 0, complete: true })?.rows.map(
        (row) => row.key,
      ),
    ).toEqual(["file-change:author:request-1", expect.stringMatching(/^plan_gate:/)]);
    expect(
      pendingView({ items: [ownGate, action, childGate], omitted: 0, complete: true })?.rows[1]
        ?.item,
    ).toEqual(otherRef);
  });

  it("reads a kind this build does not know as unknown, never as a permission", () => {
    const row = pendingView({
      items: [{ ...action, kind: "new-kind" }],
      omitted: 0,
      complete: true,
    })?.rows[0];
    expect(row?.label).toBe("Unknown");
    expect(row?.reason).toContain("gave no reason");
  });

  it("words a provider's own reason, and never works out why from the kind", () => {
    const row = (reason?: string) =>
      pendingView({
        items: [{ ...action, ...(reason === undefined ? {} : { reason }) }],
        omitted: 0,
        complete: true,
      })?.rows[0]?.reason;
    expect(row()).toBe(
      "Auto-accept edits did not cover this file change. The provider gave no reason.",
    );
    expect(row("Writes outside the workspace.")).toContain(
      "The provider says: Writes outside the workspace.",
    );
  });

  it("sends a child's refused launch on a parent to the child, and keeps its own here", () => {
    const shown = itemRef;
    const childItem = otherRef;
    const refused = {
      ...action,
      kind: "host_policy",
      threadId: null,
      requestId: null,
      runClass: null,
    };
    expect(factoryPendingActionDestination({ threadId: null, item: childItem }, shown)).toEqual({
      type: "item",
      item: childItem,
    });
    expect(factoryPendingActionDestination({ threadId: null, item: shown }, shown)).toEqual({
      type: "here",
    });
    expect(factoryPendingActionDestination({ threadId: null, item: null }, shown)).toEqual({
      type: "here",
    });
    // On a surface showing no item, such as the assistant's list, it always links.
    expect(factoryPendingActionDestination({ threadId: null, item: shown }, null)).toEqual({
      type: "item",
      item: shown,
    });
    expect(
      pendingView({ items: [{ ...refused, item: childItem }], omitted: 0, complete: true })?.rows[0]
        ?.item,
    ).toEqual(childItem);
  });

  it("sends what a thread asks to that thread, whatever item it belongs to", () => {
    expect(
      factoryPendingActionDestination(
        { threadId: ThreadId.make("author"), item: itemRef },
        itemRef,
      ),
    ).toEqual({ type: "thread", threadId: ThreadId.make("author") });
  });

  it("names a row's project and thread, or their ids where it knows no name", () => {
    const row = { projectId, threadId: ThreadId.make("author") };
    expect(
      factoryPendingActionTarget(row, { project: () => "Alpha", thread: () => "Author" }),
    ).toBe("Project: Alpha · Thread: Author");
    expect(
      factoryPendingActionTarget(row, { project: () => undefined, thread: () => undefined }),
    ).toBe("Project: project-1 · Thread: author");
    expect(
      factoryPendingActionTarget(
        { projectId, threadId: null },
        { project: () => "Alpha", thread: () => undefined },
      ),
    ).toBe("Project: Alpha");
  });

  it("says how many it left out and when its read failed", () => {
    const note = pendingView({ items: [action], omitted: 3, complete: false })?.note;
    expect(note).toContain("3 more are not listed here.");
    expect(note).toContain("could not all be read");
  });
});

describe("what each role runs on", () => {
  const instanceId = ProviderInstanceId.make("codex");
  const requested = {
    instanceId,
    model: "gpt-6-sol",
    options: [
      { id: "reasoningEffort", value: "high" },
      { id: "serviceTier", value: "priority" },
      { id: "fastMode", value: false },
    ],
  };

  it("shows nothing until a read of the delivery brought them, or on an older server", () => {
    expect(factoryExecutionView(delivery("d"))).toBeNull();
    expect(factoryExecutionView({ execution: { roles: [] } })).toBeNull();
  });

  it("marks a reviewed role as reviewed, saying what that holds it to", () => {
    const view = factoryExecutionView({
      execution: {
        roles: [{ role: "author", selection: requested, binding: "reviewed", reviewed: requested }],
      },
    });
    const text =
      "codex · gpt-6-sol · reasoningEffort: high · serviceTier: priority · fastMode: off";
    expect(view?.roles).toEqual([
      {
        key: "author",
        label: "Author",
        requested: text,
        binding: "Reviewed",
        reviewed: text,
        acknowledged: "Not reported",
      },
    ]);
    expect(view?.note).toContain("stay what you reviewed");
  });

  it("shows an escalated request apart from what was reviewed, and says why they differ", () => {
    const view = factoryExecutionView({
      execution: {
        roles: [
          {
            role: "author",
            binding: "reviewed",
            reviewed: { instanceId, model: "m", options: [{ id: "effort", value: "low" }] },
            selection: { instanceId, model: "m", options: [{ id: "effort", value: "high" }] },
          },
        ],
      },
    });
    expect(view?.roles[0]?.reviewed).toBe("codex · m · effort: low");
    expect(view?.roles[0]?.requested).toBe("codex · m · effort: high");
    expect(view?.note).toContain("can ask for the high-risk effort you reviewed");
    expect(view?.note).toContain("a fix-commit turn asks for medium for that turn alone");
  });

  it("names no reviewed value for a role without a review", () => {
    const view = factoryExecutionView({
      execution: { roles: [{ role: "author", selection: requested, binding: "read_now" }] },
    });
    expect(view?.roles[0]?.reviewed).toBeUndefined();
  });

  it("marks a role without a review as read now, never as frozen", () => {
    const view = factoryExecutionView({
      execution: {
        roles: [
          { role: "planner", selection: { instanceId, model: "m" }, binding: "read_now" },
          { role: "reviewer", selection: requested, binding: "read_now" },
        ],
      },
    });
    expect(view?.roles.map(({ label, binding }) => [label, binding])).toEqual([
      ["Planner", "Read now"],
      ["Reviewer", "Read now"],
    ]);
    expect(view?.roles[0]?.requested).toBe("codex · m · provider defaults");
    expect(view?.note).toContain("started without a review");
    expect(view?.note).toContain("a settings change can change its next step");
    expect(view?.note).not.toContain("stay what you reviewed");
  });

  it("reads Not reported where no provider said, however clear the request is", () => {
    const [role] =
      factoryExecutionView({
        execution: { roles: [{ role: "author", selection: requested, binding: "reviewed" }] },
      })?.roles ?? [];
    expect(role?.acknowledged).toBe("Not reported");
    expect(role?.acknowledged).not.toBe(role?.requested);
  });

  it("shows what a provider reported as it reported it, even where it differs", () => {
    const [role] =
      factoryExecutionView({
        execution: {
          roles: [
            {
              role: "reviewer",
              selection: requested,
              binding: "reviewed",
              acknowledged: {
                instanceId,
                model: "gpt-6-sol",
                options: [{ id: "reasoningEffort", value: "medium" }],
              },
            },
          ],
        },
      })?.roles ?? [];
    expect(role?.acknowledged).toBe("codex · gpt-6-sol · reasoningEffort: medium");
    expect(role?.requested).toContain("reasoningEffort: high");
  });

  it("promises nothing about billing or priority", () => {
    for (const binding of ["reviewed", "read_now"] as const) {
      const view = factoryExecutionView({
        execution: { roles: [{ role: "author", selection: requested, binding }] },
      });
      expect(view?.note).toContain("These are requests");
      expect(view?.note).toContain("the provider decides what it runs and how it bills");
      expect(view?.note.toLowerCase()).not.toContain("guarantee");
    }
  });

  it("reads a role or binding from a newer server without guessing", () => {
    const [role] =
      factoryExecutionView({
        execution: { roles: [{ role: "unknown", selection: requested, binding: "unknown" }] },
      })?.roles ?? [];
    expect(role?.label).toBe("Role");
    expect(role?.binding).toBe("Unknown");
  });
});

describe("factoryQueueState", () => {
  const settings = Schema.decodeUnknownSync(FactoryProjectSettings);
  const automatic = settings({ pipeline: { start: "automatic" } });
  const byOwner = settings({ pipeline: { start: "owner" } });
  const todo = { status: "todo" as const, labels: ["backend"] };
  const queued = { ...todo, labels: ["backend", FACTORY_AUTOPILOT_LABEL] };
  const state = (
    item: Parameters<typeof factoryQueueState>[0]["item"],
    overrides: Partial<Parameters<typeof factoryQueueState>[0]> = {},
  ) => factoryQueueState({ item, settings: automatic, deliveryInProgress: false, ...overrides });

  it("offers to queue a todo item without the label, and shows one with it as queued", () => {
    expect(state(todo)).toBe("can_queue");
    expect(state(queued)).toBe("queued");
  });

  it("leaves out a todo item outside its source's pickup status", () => {
    expect(state({ ...queued, outsidePickup: true })).toBe("none");
    expect(state({ ...todo, outsidePickup: true })).toBe("none");
  });

  it("offers to queue a todo item in a project with no stored settings", () => {
    expect(state(todo, { settings: settings({}) })).toBe("can_queue");
    expect(state(queued, { settings: settings({}) })).toBe("queued");
  });

  it("says a queued item will not start while the owner starts the project's deliveries", () => {
    expect(state(queued, { settings: byOwner })).toBe("off");
  });

  it("offers no queue while the owner starts the project's deliveries", () => {
    expect(state(todo, { settings: byOwner })).toBe("none");
  });

  it("shows nothing before settings load", () => {
    expect(state(todo, { settings: null })).toBe("none");
    expect(state(queued, { settings: undefined })).toBe("none");
  });

  it("shows nothing with automatic start off for an item that could not be queued anyway", () => {
    const at = "2026-12-05T09:00:00.000Z";
    const off = { settings: byOwner };
    expect(state({ ...todo, status: "in_progress" }, off)).toBe("none");
    expect(state(queued, { ...off, deliveryInProgress: true })).toBe("none");
    expect(state({ ...todo, held: { ended: "delivery", outcome: "finished", at } }, off)).toBe(
      "none",
    );
  });

  it("shows nothing for an item that is not todo", () => {
    expect(state({ ...queued, status: "done" })).toBe("none");
    expect(state({ ...todo, status: "in_progress" })).toBe("none");
  });

  it("shows nothing for an item with a delivery in progress", () => {
    expect(state(todo, { deliveryInProgress: true })).toBe("none");
    expect(state(queued, { deliveryInProgress: true })).toBe("none");
  });

  it("shows nothing for an item whose result waits on its owner", () => {
    const at = "2026-12-05T09:00:00.000Z";
    expect(state({ ...todo, held: { ended: "delivery", outcome: "finished", at } })).toBe("none");
    expect(state({ ...queued, held: { ended: "thread", outcome: "failed", at } })).toBe("none");
  });

  it("finds the item's current delivery in progress until it is done or cancelled", () => {
    expect(factoryDeliveryInProgress(null, itemRef)).toBeNull();
    expect(factoryDeliveryInProgress([], itemRef)).toBe(false);
    expect(factoryDeliveryInProgress([delivery("d1", { itemRef: otherRef })], itemRef)).toBe(false);
    expect(factoryDeliveryInProgress([delivery("d1", { status: "blocked" })], itemRef)).toBe(true);
    expect(factoryDeliveryInProgress([delivery("d1", { status: "cancelled" })], itemRef)).toBe(
      false,
    );
  });
});

const stripDelivery = (overrides: Partial<FactoryDelivery> = {}): FactoryDelivery => ({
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
  createdAt: "2026-12-05T10:00:00.000Z",
  updatedAt: "2026-12-05T10:00:00.000Z",
  ...overrides,
});

const stripAt = (minute: number, second = 0) =>
  `2026-12-05T10:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;

const stripRun = (
  stage: FactoryStageRunSummary["stage"],
  attempt: number,
  started: string,
  finished?: string,
  outcome: FactoryStageRunSummary["outcome"] = finished === undefined ? null : "passed",
): FactoryStageRunSummary => ({
  stage,
  attempt,
  outcome,
  startedAt: started,
  ...(finished === undefined ? {} : { finishedAt: finished }),
});

const stripPipeline = (
  merge: "owner" | "automatic",
  planApproval: "owner" | "automatic" = "owner",
) => ({
  codeReview: true,
  reviewers: [],
  planApproval,
  merge,
});

/** In review after a verify that failed once and was repaired by the author. */
const inReviewAfterOneFix = stripDelivery({
  stage: { name: "review", kind: "agent" },
  stageRuns: [
    stripRun("author", 1, stripAt(0), stripAt(2)),
    stripRun("verify", 1, stripAt(2), stripAt(3), "failed"),
    stripRun("repair", 1, stripAt(3), stripAt(4)),
    stripRun("verify", 2, stripAt(4), stripAt(5)),
    stripRun("review", 1, stripAt(5)),
  ],
});

const stripStep = (
  label: string,
  state: FactoryStageStep["state"],
  note?: string,
): Pick<FactoryStageStep, "label" | "state" | "note"> => ({ label, state, note });

const strip = (input: FactoryStageStripDelivery) =>
  factoryStageStrip(input).map(({ label, state, note }) => ({ label, state, note }));

describe("factoryStageStrip", () => {
  it.each<{
    readonly name: string;
    readonly delivery: FactoryStageStripDelivery;
    readonly steps: ReadonlyArray<ReturnType<typeof stripStep>>;
  }>([
    {
      name: "a delivery in review after one repaired verify, waiting for its owner's merge",
      delivery: { ...inReviewAfterOneFix, pipeline: stripPipeline("owner") },
      steps: [
        stripStep("Author", "done", "2m 0s"),
        stripStep("Verify", "done", "3m 0s · after 1 fix"),
        stripStep("Review", "current"),
        stripStep("Pull request", "pending"),
        stripStep("Merge", "pending", "you"),
      ],
    },
    {
      name: "the same delivery merging automatically",
      delivery: { ...inReviewAfterOneFix, pipeline: stripPipeline("automatic") },
      steps: [
        stripStep("Author", "done", "2m 0s"),
        stripStep("Verify", "done", "3m 0s · after 1 fix"),
        stripStep("Review", "current"),
        stripStep("Pull request", "pending"),
        stripStep("Merge", "pending", "automatic"),
      ],
    },
    {
      name: "the same delivery from a server that does not send its pipeline",
      delivery: inReviewAfterOneFix,
      steps: [
        stripStep("Author", "done", "2m 0s"),
        stripStep("Verify", "done", "3m 0s · after 1 fix"),
        stripStep("Review", "current"),
        stripStep("Pull request", "pending"),
        stripStep("Merge", "pending"),
      ],
    },
    {
      name: "a parent waiting at its plan gate",
      delivery: {
        ...stripDelivery({
          status: "waiting",
          stage: { name: "approve_plan", kind: "gate" },
          stageRuns: [
            stripRun("plan", 1, stripAt(0), stripAt(1, 30)),
            stripRun("approve_plan", 1, stripAt(1, 30)),
          ],
        }),
        pipeline: stripPipeline("owner"),
      },
      steps: [
        stripStep("Plan", "done", "1m 30s"),
        stripStep("Plan approval", "current", "you"),
        stripStep("Author", "pending"),
        stripStep("Verify", "pending"),
        stripStep("Review", "pending"),
        stripStep("Pull request", "pending"),
        stripStep("Merge", "pending", "you"),
      ],
    },
    {
      name: "a delivery without code review, blocked on a failed verify",
      delivery: {
        ...stripDelivery({
          status: "blocked",
          stage: { name: "verify", kind: "command" },
          stageRuns: [
            stripRun("author", 1, stripAt(0), stripAt(1)),
            stripRun("verify", 1, stripAt(1), stripAt(2), "failed"),
          ],
        }),
        pipeline: { ...stripPipeline("owner"), codeReview: false },
      },
      steps: [
        stripStep("Author", "done", "1m 0s"),
        stripStep("Verify", "failed"),
        stripStep("Pull request", "pending"),
        stripStep("Merge", "pending", "you"),
      ],
    },
    {
      name: "a pull request waiting for its owner's merge",
      delivery: {
        ...stripDelivery({
          status: "pr_open",
          stage: { name: "follow_through", kind: "pr" },
          pullRequest: { number: 135, url: "https://example.test/pull/135" },
          stageRuns: [
            stripRun("author", 1, stripAt(0), stripAt(1)),
            stripRun("verify", 1, stripAt(1), stripAt(2)),
            stripRun("review", 1, stripAt(2), stripAt(3)),
            stripRun("record", 1, stripAt(3), stripAt(3)),
            stripRun("pr", 1, stripAt(3), stripAt(4)),
            stripRun("follow_through", 1, stripAt(4)),
          ],
        }),
        pipeline: stripPipeline("owner"),
      },
      steps: [
        stripStep("Author", "done", "1m 0s"),
        stripStep("Verify", "done", "1m 0s"),
        stripStep("Review", "done", "1m 0s"),
        stripStep("Pull request", "done", "#135"),
        stripStep("Merge", "current", "you"),
      ],
    },
    {
      name: "a merge that brings its moved base in and verifies it again",
      delivery: {
        ...stripDelivery({
          status: "running",
          stage: { name: "refresh", kind: "command" },
          pullRequest: { number: 135, url: "https://example.test/pull/135" },
          stageRuns: [
            stripRun("author", 1, stripAt(0), stripAt(1)),
            stripRun("verify", 1, stripAt(1), stripAt(2)),
            stripRun("review", 1, stripAt(2), stripAt(3)),
            stripRun("pr", 1, stripAt(3), stripAt(4)),
            stripRun("refresh", 1, stripAt(4)),
          ],
        }),
        pipeline: stripPipeline("automatic"),
      },
      steps: [
        stripStep("Author", "done", "1m 0s"),
        stripStep("Verify", "done", "1m 0s"),
        stripStep("Review", "done", "1m 0s"),
        stripStep("Pull request", "done", "#135"),
        stripStep("Merge", "current", "automatic"),
      ],
    },
    {
      name: "the same delivery once its refresh passed, publishing the merge commit",
      delivery: {
        ...stripDelivery({
          status: "running",
          stage: { name: "record", kind: "gate" },
          pullRequest: { number: 135, url: "https://example.test/pull/135" },
          stageRuns: [
            stripRun("author", 1, stripAt(0), stripAt(1)),
            stripRun("verify", 1, stripAt(1), stripAt(2)),
            stripRun("review", 1, stripAt(2), stripAt(3)),
            stripRun("pr", 1, stripAt(3), stripAt(4)),
            stripRun("refresh", 1, stripAt(4), stripAt(5)),
            stripRun("record", 1, stripAt(5)),
          ],
        }),
        pipeline: stripPipeline("automatic"),
      },
      steps: [
        stripStep("Author", "done", "1m 0s"),
        stripStep("Verify", "done", "1m 0s"),
        stripStep("Review", "done", "1m 0s"),
        stripStep("Pull request", "done", "#135"),
        stripStep("Merge", "current", "automatic · brought in the latest base and verified again"),
      ],
    },
    {
      name: "a pull request that merges by itself, its last attempt the one that opened it",
      delivery: {
        ...stripDelivery({
          status: "pr_open",
          stage: { name: "pr", kind: "pr" },
          pullRequest: { number: 135, url: "https://example.test/pull/135" },
          stageRuns: [
            stripRun("author", 1, stripAt(0), stripAt(1)),
            stripRun("verify", 1, stripAt(1), stripAt(2)),
            stripRun("review", 1, stripAt(2), stripAt(3)),
            stripRun("pr", 1, stripAt(3), stripAt(4)),
          ],
        }),
        pipeline: stripPipeline("automatic"),
      },
      steps: [
        stripStep("Author", "done", "1m 0s"),
        stripStep("Verify", "done", "1m 0s"),
        stripStep("Review", "done", "1m 0s"),
        stripStep("Pull request", "done", "#135"),
        stripStep("Merge", "current", "automatic"),
      ],
    },
    {
      name: "a child, whose parent opens the pull request",
      delivery: stripDelivery({
        parentId: FactoryDeliveryId.make("parent"),
        stage: { name: "author", kind: "agent" },
        stageRuns: [stripRun("author", 1, stripAt(0))],
      }),
      steps: [
        stripStep("Author", "current"),
        stripStep("Verify", "pending"),
        stripStep("Review", "pending"),
      ],
    },
    {
      name: "a queued delivery, with nothing started",
      delivery: stripDelivery({ status: "queued" }),
      steps: [
        stripStep("Author", "pending"),
        stripStep("Verify", "pending"),
        stripStep("Review", "pending"),
        stripStep("Pull request", "pending"),
        stripStep("Merge", "pending"),
      ],
    },
  ])("$name", ({ delivery: input, steps }) => {
    expect(strip(input)).toEqual(steps);
  });

  it("counts every repair of verify, and a repair after review belongs to review", () => {
    const steps = strip(
      stripDelivery({
        stage: { name: "repair", kind: "agent" },
        stageRuns: [
          stripRun("author", 1, stripAt(0), stripAt(1)),
          stripRun("verify", 1, stripAt(1), stripAt(2), "failed"),
          stripRun("repair", 1, stripAt(2), stripAt(3)),
          stripRun("verify", 2, stripAt(3), stripAt(4), "failed"),
          stripRun("repair", 2, stripAt(4), stripAt(5)),
          stripRun("verify", 3, stripAt(5), stripAt(6)),
          stripRun("review", 1, stripAt(6), stripAt(7), "failed"),
          stripRun("repair", 3, stripAt(7)),
        ],
      }),
    );
    expect(steps[1]).toEqual(stripStep("Verify", "done", "5m 0s · after 2 fixes"));
    expect(steps[2]).toEqual(stripStep("Review", "current"));
  });
});

describe("factoryDeliveryTook", () => {
  const opened = stripDelivery({
    status: "pr_open",
    pullRequest: { number: 135, url: "https://example.test/pull/135" },
    stageRuns: [
      stripRun("author", 1, stripAt(0), stripAt(1)),
      stripRun("pr", 1, stripAt(3), stripAt(4, 10)),
    ],
  });

  it("says how long the delivery took from its start to its pull request", () => {
    expect(factoryDeliveryTook(opened)).toBe("took 4m 10s");
  });

  it("says nothing before the pull request opens or without the attempt that opened it", () => {
    expect(factoryDeliveryTook({ ...opened, pullRequest: undefined })).toBeUndefined();
    expect(factoryDeliveryTook({ ...opened, stageRuns: [] })).toBeUndefined();
  });
});
