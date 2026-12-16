import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import type * as FactoryEntry from "@t3tools/contracts/fd/factory";
import {
  FactoryDelivery,
  FactoryDeliveryId,
  FactoryDeliveryStartInput,
  FactoryDeliveryStatus,
  FactoryPlan,
  FactoryPlanTask,
  FactoryProjectSettings,
  FactoryReview,
  FactoryReviewedExecution,
  FactoryStageKind,
  FactoryStageName,
  FactoryTaskId,
  FactoryVerifyReceipt,
  FactoryVerifyReceiptSummary,
  factoryDeliveryItem,
  factoryDeliveryItemSummary,
} from "./index.ts";

// Typechecks only while the package's `./fd/factory` subpath export resolves to this entry.
const statusViaSubpath: typeof FactoryEntry.FactoryDeliveryStatus = FactoryDeliveryStatus;

const uuid = "7e2aa85e-9347-44ce-b019-cb8dfd365b20";
const headSha = "a".repeat(40);

describe("Factory entry", () => {
  it("lists the delivery statuses, stage names and stage kinds of the design", () => {
    expect(statusViaSubpath.literals).toEqual([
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
    ]);
    expect(FactoryStageName.literals).toEqual([
      "plan",
      "approve_plan",
      "author",
      "verify",
      "review",
      "repair",
      "record",
      "integrate",
      "pr",
      "follow_through",
      "refresh",
    ]);
    expect(FactoryStageKind.literals).toEqual(["agent", "command", "gate", "integrate", "pr"]);
  });
});

describe("FactoryDelivery's capacity wait", () => {
  const delivery = {
    deliveryId: "d1",
    projectId: "project-a",
    itemRef: { sourceId: uuid, itemId: "fd-aaaaaa" },
    childIds: [],
    status: "running",
    rounds: { fix: 0, review: 0 },
    threads: {},
    receipts: [],
    reviews: [],
    stageRuns: [],
    createdAt: "2026-10-24T09:00:00.000Z",
    updatedAt: "2026-10-24T09:00:00.000Z",
  };
  /** The delivery as a client from before the capacity wait knows it. */
  const { capacityWait: _capacityWait, ...oldFields } = FactoryDelivery.fields;
  const decodeNew = Schema.decodeUnknownSync(FactoryDelivery);
  const encodeNew = Schema.encodeSync(FactoryDelivery);
  const decodeOld = Schema.decodeUnknownSync(Schema.Struct(oldFields));

  it("is absent from an older server's delivery", () => {
    expect(decodeNew(delivery)).not.toHaveProperty("capacityWait");
  });

  it("round-trips while it is set", () => {
    const decoded = decodeNew({ ...delivery, capacityWait: true });
    expect(decoded.capacityWait).toBe(true);
    expect(encodeNew(decoded)).toMatchObject({ capacityWait: true });
  });

  it("is dropped by an older client's copy of the schema", () => {
    const decoded = decodeOld({ ...delivery, capacityWait: true });
    expect(decoded).not.toHaveProperty("capacityWait");
    expect(decoded.status).toBe("running");
  });
});

describe("FactoryDelivery's item", () => {
  const ref = { sourceId: uuid, itemId: "fd-aaaaaa" };
  const delivery = {
    deliveryId: "d1",
    projectId: "project-a",
    itemRef: ref,
    childIds: [],
    status: "running",
    rounds: { fix: 0, review: 0 },
    threads: {},
    receipts: [],
    reviews: [],
    stageRuns: [],
    createdAt: "2026-10-24T09:00:00.000Z",
    updatedAt: "2026-10-24T09:00:00.000Z",
  };
  const summary = {
    ref,
    kind: "markdown",
    key: "fd-aaaaaa",
    title: "Format durations",
    status: "in_progress",
    nativeStatus: { id: "doing", name: "Doing" },
    nativeType: { id: "10000", name: "Epic" },
    blocked: true,
    priority: "high",
    labels: ["ui"],
    assignee: { id: "ada", label: "Ada" },
    parent: null,
    blockedBy: [],
    url: "https://example.test/fd-aaaaaa",
    updatedAt: "2026-10-24T09:00:00.000Z",
    revision: "r1",
    invalid: null,
  } as unknown as Parameters<typeof factoryDeliveryItem>[0];
  const decode = Schema.decodeUnknownSync(FactoryDelivery);
  const encode = Schema.encodeSync(FactoryDelivery);

  it("is absent from an older server's delivery", () => {
    expect(decode(delivery)).not.toHaveProperty("item");
  });

  it("carries the fields a Work row reads and edits, and reads back as that row's item", () => {
    const decoded = decode(encode(decode({ ...delivery, item: factoryDeliveryItem(summary) })));
    expect(decoded.item).toBeDefined();
    const { blocked: _blocked, url: _url, ...shown } = summary;
    expect(factoryDeliveryItemSummary(decoded.itemRef, decoded.item!)).toEqual({
      ...shown,
      blocked: false,
      url: null,
    });
  });
});

describe("Factory ids", () => {
  const decodeDeliveryId = Schema.decodeUnknownSync(FactoryDeliveryId);
  const decodeTaskId = Schema.decodeUnknownSync(FactoryTaskId);

  it.each(["factory-contracts", uuid, "T1", "task_2.b", "x".repeat(64)])("accepts %j", (id) => {
    expect(decodeDeliveryId(id)).toBe(id);
    expect(decodeTaskId(id)).toBe(id);
  });

  it.each(["", "..", "../task", "a/b", ".hidden", "-flag", "has space", "x".repeat(65), 7, null])(
    "rejects %j, which is unsafe as an evidence file name",
    (id) => {
      expect(() => decodeDeliveryId(id)).toThrow();
      expect(() => decodeTaskId(id)).toThrow();
    },
  );
});

describe("FactoryProjectSettings", () => {
  const decode = Schema.decodeUnknownSync(FactoryProjectSettings);
  const verifyCommand = { executable: "vp", args: ["test", "run"] };
  const pipelineReviewer = {
    id: "security",
    name: "Security",
    instructions: "Check auth.",
    model: null,
  };
  const reviewers = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ ...pipelineReviewer, id: `reviewer-${index}` }));

  it("fills the design defaults around a verify command", () => {
    expect(decode({ verifyCommand })).toEqual({
      verifyCommand,
      setupCommand: null,
      mainCheckCommand: null,
      roles: { planner: null, author: null, reviewer: null },
      limits: {
        maxFixRounds: 2,
        maxReviewRounds: 2,
        maxFollowThroughRounds: 3,
        verifyTimeoutMinutes: 30,
        maxActiveDeliveries: null,
      },
      blockingSeverities: ["high"],
      highRiskEffort: "xhigh",
      pipelineId: "standard",
      pipeline: {
        start: "automatic",
        codeReview: true,
        planApproval: "owner",
        reviewers: [],
        merge: "owner",
      },
      branches: {
        topLevelStart: "default",
        parentBranchPattern: "release/{key}",
        parentPullRequestDraft: false,
      },
      cleanup: {
        deleteRemoteAfterMerge: true,
        deleteLocalAfterMerge: true,
        removeWorktree: true,
        onCancel: "keep_local",
        proposeAfterDays: null,
      },
      intake: "owner",
      repositoryMergeOrder: [],
    });
  });

  it("decodes stored settings saved before branches existed to the branch defaults", () => {
    const stored = { verifyCommand, pipeline: { merge: "automatic" } };
    expect(decode(stored).branches).toEqual({
      topLevelStart: "default",
      parentBranchPattern: "release/{key}",
      parentPullRequestDraft: false,
    });
    expect(decode({ branches: { topLevelStart: "checkout" } }).branches).toEqual({
      topLevelStart: "checkout",
      parentBranchPattern: "release/{key}",
      parentPullRequestDraft: false,
    });
  });

  it("keeps a parent branch pattern with {key} and refuses one without it", () => {
    const pattern = "epic/{key}-{slug}";
    expect(
      decode({ branches: { parentBranchPattern: pattern } }).branches.parentBranchPattern,
    ).toBe(pattern);
    expect(() => decode({ branches: { parentBranchPattern: "release/{slug}" } })).toThrow(
      /needs \{key\}/,
    );
    expect(() => decode({ branches: { parentBranchPattern: "   " } })).toThrow();
    expect(() => decode({ branches: { topLevelStart: "upstream" } })).toThrow();
  });

  it("starts queued items automatically unless a stored start says otherwise", () => {
    expect(decode({}).pipeline.start).toBe("automatic");
    expect(decode({ pipeline: {} }).pipeline.start).toBe("automatic");
    expect(decode({ pipeline: { start: "owner" } }).pipeline.start).toBe("owner");
    expect(decode({ pipeline: { start: "automatic" } }).pipeline.start).toBe("automatic");
  });

  it("leaves the verify command unset until the owner sets one", () => {
    expect(decode({}).verifyCommand).toBeNull();
  });

  it("keeps a setup command, a main check, a role model and partial limits", () => {
    const setupCommand = { executable: "vp", args: ["i"] };
    const mainCheckCommand = { executable: "vp", args: ["test", "run"] };
    const reviewer = { instanceId: "codex", model: "gpt-6-astra" };
    const settings = decode({
      verifyCommand,
      setupCommand,
      mainCheckCommand,
      roles: { reviewer },
      limits: { maxReviewRounds: 4, maxActiveDeliveries: 3 },
      pipeline: { reviewers: reviewers(5) },
    });
    expect(settings.pipeline.reviewers).toEqual(reviewers(5));
    expect(settings.setupCommand).toEqual(setupCommand);
    expect(settings.mainCheckCommand).toEqual(mainCheckCommand);
    expect(settings.roles).toEqual({ planner: null, author: null, reviewer });
    expect(settings.limits).toEqual({
      maxFixRounds: 2,
      maxReviewRounds: 4,
      maxFollowThroughRounds: 3,
      verifyTimeoutMinutes: 30,
      maxActiveDeliveries: 3,
    });
  });

  it.each([
    ["an empty executable", { verifyCommand: { executable: "", args: [] } }],
    ["a blank executable", { verifyCommand: { executable: "  ", args: ["run"] } }],
    ["args that are not an array", { verifyCommand: { executable: "vp", args: "test run" } }],
    ["a shell line instead of a command", { verifyCommand: "vp test run" }],
    ["setup args that are not an array", { setupCommand: { executable: "vp", args: { 0: "i" } } }],
    ["a blank main check executable", { mainCheckCommand: { executable: " ", args: [] } }],
    ["an unknown blocking severity", { verifyCommand, blockingSeverities: ["critical"] }],
    ["a negative round limit", { verifyCommand, limits: { maxFixRounds: -1 } }],
    ["a zero verify timeout", { verifyCommand, limits: { verifyTimeoutMinutes: 0 } }],
    ["zero deliveries at once", { verifyCommand, limits: { maxActiveDeliveries: 0 } }],
    ["a fractional delivery limit", { verifyCommand, limits: { maxActiveDeliveries: 1.5 } }],
    ["a sixth reviewer", { pipeline: { reviewers: reviewers(6) } }],
    [
      "a reviewer with a blank name",
      { pipeline: { reviewers: [{ ...pipelineReviewer, name: " " }] } },
    ],
  ])("rejects %s", (_label, input) => {
    expect(() => decode(input)).toThrow();
  });
});

const task = {
  id: "factory-contracts",
  title: "Add Factory contracts",
  kind: "feature",
  summary: "Ids, statuses, settings, plan, review, receipt and delivery schemas.",
  acceptance: ["Settings decode with the design defaults.", "Newer snapshots still decode."],
  testPlan: [
    {
      criterion: 1,
      check: "Decode a minimal settings input and assert every default.",
      paths: ["packages/contracts/src/fd/factory/schemas.test.ts"],
    },
    { criterion: 2, check: "Decode a snapshot with unknown values.", paths: [] },
  ],
  likelyPaths: ["packages/contracts/src/fd/factory/schemas.ts", "packages/contracts/package.json"],
  risk: "normal",
};

describe("FactoryPlanTask and FactoryPlan", () => {
  const decodeTask = Schema.decodeUnknownSync(FactoryPlanTask);
  const decodePlan = Schema.decodeUnknownSync(FactoryPlan);

  it("decodes a valid task and plan", () => {
    expect(decodeTask(task)).toEqual(task);
    expect(decodePlan({ tasks: [task] })).toEqual({ tasks: [task] });
  });

  it("accepts an empty plan that explains itself", () => {
    const plan = { tasks: [], note: "Main already satisfies the goal." };
    expect(decodePlan(plan)).toEqual(plan);
  });

  it.each([
    ["an unknown kind", { ...task, kind: "spike" }],
    ["an unknown risk", { ...task, risk: "medium" }],
    ["empty acceptance", { ...task, acceptance: [] }],
    ["a blank criterion", { ...task, acceptance: ["  "] }],
    ["criterion 0", { ...task, testPlan: [{ criterion: 0, check: "Run it.", paths: [] }] }],
    ["a fractional criterion", { ...task, testPlan: [{ criterion: 1.5, check: "x", paths: [] }] }],
    ["a path outside the repository", { ...task, likelyPaths: ["../outside.ts"] }],
    ["an absolute path", { ...task, likelyPaths: ["/etc/hosts"] }],
    ["a Windows path", { ...task, likelyPaths: ["src\\index.ts"] }],
    ["an id unsafe as a file name", { ...task, id: "../task" }],
    ["a multi-line title", { ...task, title: "Add\ncontracts" }],
  ])("rejects a task with %s", (_label, input) => {
    expect(() => decodeTask(input)).toThrow();
  });
});

const finding = {
  id: "F1",
  severity: "high",
  required: true,
  file: "packages/contracts/src/fd/factory/schemas.ts",
  line: 42,
  detail: "An unknown status fails the snapshot, so an older client loses the whole delivery.",
};

const review = {
  verdict: "changes-required",
  findings: [
    finding,
    {
      id: "F2",
      severity: "low",
      required: false,
      file: "docs/internals/factory.md",
      line: null,
      detail: "The ledger trap is undocumented, so a maintainer may add a core migration.",
    },
  ],
  acceptance: [
    {
      criterion: 1,
      status: "verified",
      evidence: "schemas.test.ts decodes a minimal input and asserts every default.",
      paths: ["packages/contracts/src/fd/factory/schemas.test.ts"],
    },
    { criterion: 2, status: "failed", evidence: "Unknown statuses throw.", paths: [] },
    { criterion: 3, status: "untested", evidence: "No test omits optional fields.", paths: [] },
  ],
  missing_evidence: ["No test decodes a snapshot without its optional fields."],
};

describe("FactoryReview", () => {
  const decode = Schema.decodeUnknownSync(FactoryReview);

  it("decodes a valid review", () => {
    expect(decode(review)).toEqual(review);
  });

  it.each([
    ["an unknown verdict", { ...review, verdict: "approve" }],
    ["an unknown severity", { ...review, findings: [{ ...finding, severity: "critical" }] }],
    ["a finding at line 0", { ...review, findings: [{ ...finding, line: 0 }] }],
    ["a finding outside the repository", { ...review, findings: [{ ...finding, file: "/tmp/x" }] }],
    [
      "an unknown acceptance status",
      {
        ...review,
        acceptance: [{ criterion: 1, status: "skipped", evidence: "Not run.", paths: [] }],
      },
    ],
    ["missing evidence that is not a list", { ...review, missing_evidence: "none" }],
  ])("rejects a review with %s", (_label, input) => {
    expect(() => decode(input)).toThrow();
  });
});

const receiptSummary = {
  headSha,
  tree: "b".repeat(40),
  startedAt: "2026-10-23T09:00:00.000Z",
  finishedAt: "2026-10-23T09:01:30.000Z",
  code: 0,
  timedOut: false,
  durationMs: 90_000,
};

const receipt = {
  version: 1,
  ...receiptSummary,
  command: { executable: "vp", args: ["test", "run"] },
  settingsHash: "c".repeat(64),
  platform: "darwin-arm64",
  logPath: "/home/owner/.t3/userdata/fd-factory/d-1/verify-1.log",
  outputHash: "d".repeat(64),
};

describe("FactoryVerifyReceipt", () => {
  const decode = Schema.decodeUnknownSync(FactoryVerifyReceipt);
  const encode = Schema.encodeSync(FactoryVerifyReceipt);

  it("round-trips a full receipt", () => {
    const decoded = decode(receipt);
    expect(decoded).toEqual(receipt);
    expect(encode(decoded)).toEqual(receipt);
  });

  it("records a timed-out run without an exit code", () => {
    expect(decode({ ...receipt, code: null, timedOut: true })).toMatchObject({
      code: null,
      timedOut: true,
    });
  });

  it.each([
    ["an abbreviated commit", { ...receipt, headSha: "abc1234" }],
    ["an uppercase tree id", { ...receipt, tree: "B".repeat(40) }],
    ["a shell-line command", { ...receipt, command: "vp test run" }],
    ["a negative duration", { ...receipt, durationMs: -1 }],
    ["no log path", { ...receipt, logPath: "" }],
  ])("rejects a receipt with %s", (_label, input) => {
    expect(() => decode(input)).toThrow();
  });
});

describe("FactoryVerifyReceiptSummary", () => {
  const decode = Schema.decodeUnknownSync(FactoryVerifyReceiptSummary);
  // Exactly these keys: adding the log, its path or the command line fails typecheck here.
  const summaryKeys: Record<keyof FactoryVerifyReceiptSummary, true> = {
    headSha: true,
    tree: true,
    startedAt: true,
    finishedAt: true,
    code: true,
    timedOut: true,
    durationMs: true,
    number: true,
    repositories: true,
  };

  it("keeps a receipt's outcome and drops its log path and command", () => {
    const repositories = [{ path: "", headSha }];
    const summary = decode({ ...receipt, number: 4, repositories });
    expect(Object.keys(summary).sort()).toEqual(Object.keys(summaryKeys).sort());
    expect(summary).toEqual({ ...receiptSummary, number: 4, repositories });
  });
});

const reviewSummary = {
  headSha,
  verdict: "changes-required",
  blocking: true,
  findings: { high: 1, medium: 0, low: 1 },
  reviewedAt: "2026-10-23T09:05:00.000Z",
};

const snapshot = {
  deliveryId: "d-1",
  projectId: "project-1",
  itemRef: { sourceId: uuid, itemId: "fd-7k3qa2" },
  parentId: "d-0",
  childIds: [],
  status: "blocked",
  stage: { name: "review", kind: "agent" },
  rounds: { fix: 1, review: 2 },
  branch: "fd/fd-7k3qa2",
  worktreePath: "/home/owner/worktrees/fd-7k3qa2",
  threads: { author: "thread-author", reviewer: "thread-reviewer" },
  receipts: [receiptSummary],
  reviews: [reviewSummary],
  stageRuns: [
    {
      stage: "verify",
      attempt: 1,
      outcome: "passed",
      startedAt: "2026-10-23T09:00:00.000Z",
      finishedAt: "2026-10-23T09:01:00.000Z",
    },
    {
      stage: "review",
      attempt: 2,
      outcome: null,
      threadId: "thread-reviewer",
      startedAt: "2026-10-23T09:02:00.000Z",
    },
  ],
  needsYou: "Review found the same high finding twice on an unchanged tree.",
  createdAt: "2026-10-23T08:59:00.000Z",
  updatedAt: "2026-10-23T09:05:00.000Z",
};

describe("FactoryDelivery", () => {
  const decode = Schema.decodeUnknownSync(FactoryDelivery);

  it("decodes a current snapshot", () => {
    expect(decode(snapshot)).toEqual(snapshot);
  });

  it("reads a status, stage and stage kind from a newer server as unknown", () => {
    const decoded = decode({
      ...snapshot,
      status: "future_status",
      stage: { name: "deploy", kind: "release" },
    });
    expect(decoded.status).toBe("unknown");
    expect(decoded.stage).toEqual({ name: "unknown", kind: "unknown" });
  });

  it("keeps a known stage name when only its kind is new", () => {
    const decoded = decode({ ...snapshot, stage: { name: "verify", kind: "container" } });
    expect(decoded.stage).toEqual({ name: "verify", kind: "unknown" });
  });

  it("drops fields this build does not know, including any receipt log", () => {
    const decoded = decode({
      ...snapshot,
      budget: { tokens: 5 },
      threads: { ...snapshot.threads, integrator: "thread-integrator" },
      receipts: [{ ...receiptSummary, logPath: receipt.logPath, log: "FAIL schemas.test.ts" }],
    });
    expect(decoded).toEqual(snapshot);
    expect(decoded.receipts[0]).not.toHaveProperty("log");
  });

  it("leaves out a receipt or review summary it cannot read instead of failing", () => {
    const decoded = decode({
      ...snapshot,
      receipts: [{ ...receiptSummary, headSha: "abc1234" }, receiptSummary],
      reviews: [{ ...reviewSummary, verdict: "abstain" }],
    });
    expect(decoded.receipts).toEqual([receiptSummary]);
    expect(decoded.reviews).toEqual([]);
  });

  it("decodes a snapshot without its optional fields", () => {
    const minimal = {
      deliveryId: "d-2",
      projectId: "project-1",
      itemRef: snapshot.itemRef,
      childIds: [],
      status: "queued",
      rounds: { fix: 0, review: 0 },
      threads: {},
      receipts: [],
      reviews: [],
      createdAt: snapshot.createdAt,
      updatedAt: snapshot.createdAt,
    };
    const decoded = decode(minimal);
    expect(decoded).toEqual({ ...minimal, stageRuns: [] });
    expect(decoded.stage).toBeUndefined();
    expect(decoded.needsYou).toBeUndefined();
  });

  it("still rejects a snapshot that does not name its delivery or item", () => {
    expect(() => decode({ ...snapshot, deliveryId: undefined })).toThrow();
    expect(() => decode({ ...snapshot, itemRef: { sourceId: uuid } })).toThrow();
  });
});

describe("what a delivery reports beyond its status", () => {
  const decode = Schema.decodeUnknownSync(FactoryDelivery);
  const older = {
    deliveryId: "delivery-1",
    projectId: "project-1",
    itemRef: { sourceId: uuid, itemId: "fd-aaaaaa" },
    childIds: [],
    status: "pr_open",
    rounds: { fix: 0, review: 1 },
    threads: {},
    receipts: [],
    reviews: [],
    createdAt: "2026-10-24T09:00:00.000Z",
    updatedAt: "2026-10-24T09:00:00.000Z",
  };
  const allowance = {
    counted: "whole_delivery",
    verificationFixes: { used: 0, limit: 2, remaining: 2 },
    reviewFollowUps: { used: 1, limit: 2, remaining: 1 },
    fixCommitTurns: { used: 0, limit: 1, remaining: 1 },
    attempts: { verify: 2, review: 2 },
  };

  it("reads an older server's delivery, which reports none of it", () => {
    const decoded = decode(older);
    for (const key of [
      "allowance",
      "pullRequest",
      "proceeding",
      "source",
      "queuePriority",
      "blockReason",
    ]) {
      expect(decoded).not.toHaveProperty(key);
    }
  });

  it("reads it from a server that does", () => {
    const decoded = decode({
      ...older,
      allowance,
      pullRequest: { number: 7, url: "https://github.com/a/b/pull/7", outcome: "merged" },
      proceeding: true,
      source: { key: "#7", title: "Ship", status: "todo", statusName: null, assignee: "Sam" },
      queuePriority: 1,
      blockReason: "unsettled",
    });
    expect(decoded.blockReason).toBe("unsettled");
    expect(decoded.allowance?.counted).toBe("whole_delivery");
    expect(decoded.pullRequest?.outcome).toBe("merged");
    expect(decoded.source?.assignee).toBe("Sam");
    expect(decoded.queuePriority).toBe(1);
  });

  it("reads a newer server's words as unknown, keeping the rest", () => {
    const decoded = decode({
      ...older,
      allowance: { ...allowance, counted: "per_task" },
      pullRequest: { number: 7, url: "https://github.com/a/b/pull/7", outcome: "reverted" },
      source: { key: "#7", title: "Ship", status: "triage", statusName: null, assignee: null },
      blockReason: "quota_spent",
    });
    expect(decoded.blockReason).toBe("unknown");
    expect(decoded.allowance?.counted).toBe("unknown");
    expect(decoded.pullRequest?.outcome).toBe("unknown");
    expect(decoded.source?.status).toBe("unknown");
  });

  it("leaves out what it cannot read, rather than fail the delivery", () => {
    const decoded = decode({ ...older, allowance: { counted: 1 }, pullRequest: { number: "x" } });
    expect(decoded.status).toBe("pr_open");
    expect(decoded.allowance).toBeUndefined();
    expect(decoded.pullRequest).toBeUndefined();
  });
});

describe("the reviewed execution contract", () => {
  const reviewed = {
    receiptId: "receipt-1",
    reviewVersion: 1,
    roles: {
      planner: { instanceId: "codex", model: "plan-model" },
      author: { instanceId: "codex", model: "author-model" },
      reviewer: { instanceId: "codex", model: "review-model" },
    },
    verifyCommand: { executable: "vp", args: ["test"] },
    setupCommand: null,
    limits: { maxFixRounds: 2, maxReviewRounds: 2, maxFixCommitTurns: 1, verifyTimeoutMinutes: 30 },
    blockingSeverities: ["high"],
    highRiskEffort: "xhigh",
    pipelineId: "standard",
    repository: {
      projectId: "project-1",
      workspaceRoot: "/repo",
      publication: {
        push: [],
        head: [],
        provider: "unknown",
        repository: null,
        remoteConfig: "reviewed-config",
      },
    },
    runtimeCeiling: "auto-accept-edits",
    promptOverrides: {
      plan: "absent",
      author: "absent",
      review: "a".repeat(64),
      "fix-verify": "absent",
      "fix-review": "absent",
      "fix-commit": "absent",
      integrate: "absent",
    },
  };
  const decode = Schema.decodeUnknownSync(FactoryReviewedExecution);

  it("holds per-command timeouts and count limits, and no aggregate time budget", () => {
    expect(Object.keys(FactoryReviewedExecution.fields.limits.fields).toSorted()).toEqual([
      "maxFixCommitTurns",
      "maxFixRounds",
      "maxReviewRounds",
      "verifyTimeoutMinutes",
    ]);
    expect(Object.keys(FactoryReviewedExecution.fields).toSorted()).toEqual([
      "blockingSeverities",
      "highRiskEffort",
      "limits",
      "pipeline",
      "pipelineId",
      "promptOverrides",
      "receiptId",
      "repository",
      "reviewVersion",
      "roles",
      "runtimeCeiling",
      "setupCommand",
      "verifyCommand",
    ]);
  });

  it("takes a complete review, keeping what its role options say", () => {
    const withOptions = {
      ...reviewed,
      roles: {
        ...reviewed.roles,
        author: {
          instanceId: "codex",
          model: "author-model",
          options: [{ id: "effort", value: "high" }],
        },
      },
    };
    expect(decode(withOptions).roles.author.options).toEqual([{ id: "effort", value: "high" }]);
  });

  it.each(Object.keys(reviewed))("refuses a review without %s", (field) => {
    const { [field as keyof typeof reviewed]: _, ...partial } = reviewed;
    expect(() => decode(partial)).toThrow();
  });

  it("refuses a role that did not resolve, or a prompt without a hash or absent marker", () => {
    expect(() => decode({ ...reviewed, roles: { ...reviewed.roles, author: null } })).toThrow();
    expect(() =>
      decode({
        ...reviewed,
        promptOverrides: { ...reviewed.promptOverrides, plan: "text of the prompt" },
      }),
    ).toThrow();
  });

  it("is no part of a client's start", () => {
    expect(Object.keys(FactoryDeliveryStartInput.fields).toSorted()).toEqual(["itemRef", "kind"]);
  });
});
