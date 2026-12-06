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
      detailsOpenByDefault: true,
      nextAction: { titleRestatesStatus: true },
    });
    expect(view({ deliveries: [delivery("d1")] })).toMatchObject({
      ended: false,
      detailsOpenByDefault: false,
      nextAction: { titleRestatesStatus: false },
    });
    expect(view({ deliveries: [delivery("d1", { status: "blocked" })] })?.needsYou).toBe(
      "Factory blocked this delivery.",
    );
    expect(view({ deliveries: [delivery("d1")] })?.needsYou).toBeUndefined();
  });

  it("shows a slot wait beside the status, which is not a reason it needs you", () => {
    const waiting = view({ deliveries: [delivery("d1", { capacityWait: true })] });
    expect(waiting).toMatchObject({
      label: "Running",
      capacityNote: "Waiting for a project assistant slot",
      needsYou: undefined,
      controls: { stop: true, resume: false, cancel: true },
    });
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
      detailsOpenByDefault: false,
      // It is at no stage any more, on the badge's line and among its facts.
      stage: undefined,
      nextAction: {
        detail:
          "Its branch and commits stay. Its worktree is removed once its commits are on the remote and nothing is working in it.",
      },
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

describe("the next action", () => {
  const url = "https://github.com/acme/alpha/pull/7";
  const opened = { number: 7, url, threadId: author };
  const nextOf = (overrides: Partial<FactoryDelivery>) =>
    view({ deliveries: [delivery("d1", overrides)] })?.nextAction;

  it.each<[string, Partial<FactoryDelivery>, string, boolean, boolean]>([
    ["queued", { status: "queued" }, "Waiting to start", false, false],
    ["running", { status: "running" }, "Factory is working", false, false],
    ["stopping", { status: "stopping" }, "Stopping after this step", false, false],
    ["stopped", { status: "stopped" }, "Stopped", true, true],
    ["blocked", { status: "blocked" }, "Blocked", true, true],
    ["waiting", { status: "waiting" }, "Waiting for your decision", true, true],
    [
      "opening its pull request",
      { status: "approved", proceeding: true },
      "Opening the pull request",
      false,
      false,
    ],
    [
      "approved before pull requests existed",
      { status: "approved", proceeding: false },
      "Approved, with no pull request",
      true,
      false,
    ],
    ["approved, from a server that cannot say", { status: "approved" }, "Approved", false, true],
    [
      "an approved child, whose parent carries its work",
      { status: "approved", parentId: FactoryDeliveryId.make("parent"), proceeding: false },
      "Approved",
      false,
      true,
    ],
    [
      "running a round of its pull request's feedback",
      { status: "running", pullRequest: opened, stage: { name: "follow_through", kind: "agent" } },
      "Following up on the pull request",
      false,
      false,
    ],
    [
      "approved again in a round, about to push it",
      { status: "approved", pullRequest: opened, proceeding: true },
      "Following up on the pull request",
      false,
      false,
    ],
    [
      "pr_open idle",
      { status: "pr_open", pullRequest: opened, proceeding: false },
      "Ready for your review",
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
      "Done",
      false,
      true,
    ],
    ["cancelled", { status: "cancelled" }, "Cancelled", false, true],
    ["of a status this build cannot read", { status: "unknown" }, "Unknown status", false, true],
  ])("reads a delivery %s", (_name, overrides, title, forYou, titleRestatesStatus) => {
    expect(nextOf(overrides)).toMatchObject({ title, forYou, titleRestatesStatus });
  });

  it("never reads an open pull request as completed", () => {
    const shown = view({
      deliveries: [delivery("d1", { status: "pr_open", pullRequest: opened, proceeding: false })],
    });
    expect(shown?.label).toBe("PR open");
    expect(shown?.nextAction).toMatchObject({
      title: "Ready for your review",
      readyForReview: true,
    });
    expect(shown?.nextAction.detail).not.toContain("never merges");
    expect(shown?.nextAction.detail).toMatch(/merge/i);
    // Mobile shows the same sentence without a Merge button, so it names no place.
    expect(shown?.nextAction.detail).not.toMatch(/here|from its thread|on its host/);
    expect(`${shown?.nextAction.title} ${shown?.nextAction.detail}`).not.toMatch(/complete|done/i);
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
    expect(following?.changes).toEqual([]);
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
      title: "Ready for your review",
      pullRequestUrl: null,
      reviewThread: null,
    });
    expect(shown?.changes).toEqual([]);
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

  it("says how a pull request closed without merging ended it", () => {
    expect(
      nextOf({ status: "cancelled", pullRequest: { ...opened, outcome: "closed" } })?.detail,
    ).toContain("closed without merging");
    expect(nextOf({ status: "cancelled" })?.detail).not.toContain("closed without merging");
  });

  it("never says a cancelled delivery's worktree stays, closed pull request or not", () => {
    const closed = nextOf({ status: "cancelled", pullRequest: { ...opened, outcome: "closed" } });
    expect(closed?.detail).toBe(
      "Its pull request closed without merging; its branch and commits stay, and its worktree is removed once its commits are on the remote and nothing is working in it.",
    );
    for (const detail of [closed?.detail, nextOf({ status: "cancelled" })?.detail]) {
      expect(detail).not.toMatch(/worktree and commits stay/);
      expect(detail).toContain("worktree is removed once its commits are on the remote");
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

  it.each<[string, Partial<FactoryDelivery>, FactoryPullRequestThread | null, string[]]>([
    [
      "ended done, with a merged pull request and its size",
      {
        status: "done",
        pullRequest: { ...opened, outcome: "merged" },
        allowance: allowance(2, 2),
        receipts: [
          { ...receipt("2026-10-21T09:12:00.000Z", 1, 1), headSha: OTHER },
          receipt("2026-10-21T09:22:00.000Z", 0, 2),
        ],
        reviews: [
          reviewed(OTHER, true, { high: 1, medium: 2, low: 0 }),
          reviewed(HEAD, false, { high: 0, medium: 1, low: 2 }),
        ],
      },
      FULL,
      [
        "Verified commit 0123456 · PR #7 merged · 12 files, +340 −25",
        "2 verify runs: 1 passed, 1 failed · 2 reviews; last one: no blocking findings, 1 medium, 2 low",
      ],
    ],
    [
      "ended cancelled, its pull request closed",
      {
        status: "cancelled",
        pullRequest: { ...opened, outcome: "closed" },
        receipts: [receipt("2026-10-21T09:22:00.000Z", 0, 1)],
        reviews: [reviewed(HEAD, true, { high: 1, medium: 0, low: 0 })],
      },
      null,
      [
        "Verified commit 0123456 · PR #7 closed",
        "1 verify run: 1 passed · 1 review; last one: blocking, with 1 high",
      ],
    ],
    [
      "ready for review, with verify runs no receipt records",
      {
        status: "pr_open",
        proceeding: false,
        pullRequest: opened,
        allowance: allowance(3, 1),
        receipts: [receipt("2026-10-21T09:22:00.000Z", 0, 1)],
        reviews: [reviewed(HEAD, false, { high: 0, medium: 0, low: 0 })],
      },
      FULL,
      [
        "Verified commit 0123456 · PR #7 open · 12 files, +340 −25",
        "3 verify runs: 1 passed, 2 with no result · 1 review; last one: no findings",
      ],
    ],
    [
      "running, which says nothing yet",
      { status: "running", receipts: [receipt("2026-10-21T09:22:00.000Z", 0, 1)] },
      FULL,
      [],
    ],
    ["ended before anything ran", { status: "cancelled" }, null, []],
    [
      "ended with several reviewers in its last round",
      {
        status: "done",
        pullRequest: { ...opened, outcome: "merged" },
        reviews: [
          reviewed(OTHER, true, { high: 1, medium: 0, low: 0 }, "security"),
          reviewed(HEAD, false, { high: 0, medium: 1, low: 0 }, "security"),
          reviewed(HEAD, false, { high: 0, medium: 0, low: 2 }, "style"),
        ],
      },
      null,
      [
        "PR #7 merged",
        "3 reviews; the last 2, on one commit: no blocking findings, 1 medium, 2 low",
      ],
    ],
    [
      "reviewed again on an unchanged commit",
      {
        status: "done",
        pullRequest: { ...opened, outcome: "merged" },
        reviews: [
          reviewed(HEAD, true, { high: 1, medium: 0, low: 0 }),
          reviewed(HEAD, false, { high: 0, medium: 0, low: 1 }),
        ],
      },
      null,
      ["PR #7 merged", "2 reviews; last one: no blocking findings, 1 low"],
    ],
    [
      "with one of several reviewers reviewing an unchanged commit again",
      {
        status: "done",
        pullRequest: { ...opened, outcome: "merged" },
        reviews: [
          reviewed(HEAD, true, { high: 1, medium: 0, low: 0 }, "security"),
          reviewed(HEAD, false, { high: 0, medium: 0, low: 2 }, "style"),
          reviewed(HEAD, false, { high: 0, medium: 1, low: 0 }, "security"),
        ],
      },
      null,
      [
        "PR #7 merged",
        "3 reviews; the last 2, on one commit: no blocking findings, 1 medium, 2 low",
      ],
    ],
    [
      "with a snapshot of the same number in another repository",
      { status: "done", pullRequest: { ...opened, outcome: "merged" } },
      sized(
        { changedFiles: 12, additions: 340, deletions: 25 },
        7,
        "https://github.com/acme/beta/pull/7",
      ),
      ["PR #7 merged"],
    ],
    [
      "without the shell's snapshot",
      { status: "done", pullRequest: { ...opened, outcome: "merged" } },
      { pullRequests: [{ number: 7, url: opened.url, snapshot: null }] },
      ["PR #7 merged"],
    ],
    [
      "with a snapshot of another pull request",
      { status: "done", pullRequest: { ...opened, outcome: "merged" } },
      sized({ changedFiles: 12, additions: 340, deletions: 25 }, 8),
      ["PR #7 merged"],
    ],
    [
      "with a stale snapshot missing its sizes",
      { status: "done", pullRequest: { ...opened, outcome: "merged" } },
      sized({ changedFiles: 1 }),
      ["PR #7 merged"],
    ],
    [
      "ended cancelled, no longer following an open pull request",
      { status: "cancelled", pullRequest: opened },
      null,
      ["PR #7"],
    ],
  ])("reads a delivery %s", (_name, overrides, pullRequestThread, lines) => {
    expect(view({ deliveries: [delivery("d1", overrides)], pullRequestThread })?.changes).toEqual(
      lines,
    );
  });

  it("names the commit and the pull request with its URL in the first line's parts", () => {
    const done = delivery("d1", {
      status: "done",
      pullRequest: { ...opened, outcome: "merged" },
      receipts: [receipt("2026-10-21T09:22:00.000Z", 0, 1)],
    });
    expect(view({ deliveries: [done], pullRequestThread: null })?.changeLines[0]).toEqual([
      { text: "Verified commit 0123456", commit: "0123456" },
      { text: "PR #7 merged", pullRequest: { text: "PR #7", url: opened.url } },
    ]);
  });

  it("gives a pull request whose URL should not be linked a part with no URL", () => {
    const done = delivery("d1", {
      status: "done",
      pullRequest: { ...opened, url: "javascript:alert(1)", outcome: "merged" },
    });
    expect(view({ deliveries: [done], pullRequestThread: null })?.changeLines).toEqual([
      [{ text: "PR #7 merged", pullRequest: { text: "PR #7", url: null } }],
    ]);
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
      lines: [
        { key: "fix", label: "Verification fixes", text: "0 used, 2 left of 2" },
        { key: "review", label: "Review follow-ups", text: "1 used, 1 left of 2" },
        { key: "fix-commit", label: "Fix-commit turns", text: "0 used, 1 left of 1" },
      ],
      attempts: "2 verify attempts · 2 review attempts",
      scope: "Approved in your review for the whole delivery. A resume adds none.",
    });
  });

  it("labels a delivery without a review as counted since its last resume", () => {
    const shown = view({
      deliveries: [
        delivery("d1", {
          allowance: {
            counted: "since_resume",
            ...counts(1, 0),
            attempts: { verify: 1, review: 0 },
          },
        }),
      ],
    })?.counters;
    expect(shown?.scope).toBe("Counted since the last resume, which starts them over.");
    expect(shown?.attempts).toBe("1 verify attempt · 0 review attempts");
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
    })?.counters.lines;
    expect(lines?.map((line) => line.label)).toEqual(["Fix-commit turns"]);
  });

  it("shows an older server's rounds as what they are", () => {
    expect(
      view({ deliveries: [delivery("d1", { rounds: { fix: 1, review: 2 } })] })?.counters,
    ).toEqual({
      lines: [
        { key: "fix", label: "Fix rounds", text: "1" },
        { key: "review", label: "Review rounds", text: "2" },
      ],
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
  const running = view({ deliveries: [delivery("d1")] })!;
  const done = view({ deliveries: [delivery("d1", { status: "done" })] })!;

  it("opens for a delivery that needs its owner and stays open while it moves on", () => {
    expect(factoryDetailsFold(running, null).open).toBe(false);
    const opened = factoryDetailsFold(blocked, null);
    expect(opened.open).toBe(true);
    // Resumed, or a follow-up turn started: what the person is reading does not shut on them.
    expect(factoryDetailsFold(running, opened)).toBe(opened);
    expect(factoryDetailsFold(blocked, factoryDetailsFold(running, null)).open).toBe(true);
    expect(factoryDetailsFold(done, opened).open).toBe(false);
  });

  it("keeps the person's own open or close until the delivery changes", () => {
    const closed = { deliveryId: blocked.deliveryId, open: false, byPerson: true };
    const open = { ...closed, open: true };
    expect(factoryDetailsFold(blocked, closed)).toBe(closed);
    expect(factoryDetailsFold(running, open)).toBe(open);
    expect(factoryDetailsFold(done, open)).toBe(open);
    // A new delivery of the item starts as its own status has it, whatever the last one was left at.
    const again = view({ deliveries: [delivery("d2", { status: "blocked" })] })!;
    expect(factoryDetailsFold(again, closed)).toMatchObject({ open: true, byPerson: false });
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
  const byOwner = settings({});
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

  it("says automatic start is off while the owner starts the project's deliveries", () => {
    expect(state(todo, { settings: byOwner })).toBe("off");
    expect(state(queued, { settings: byOwner })).toBe("off");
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
