import {
  FACTORY_CANCEL_TEXT,
  factoryBlockedLine,
  type FactoryDeliveryView,
  type FactoryVerifyBlockCard,
} from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  type FactoryDelivery,
  FactoryDelivery as FactoryDeliverySchema,
  FactoryDeliveryId,
  FactoryError,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  factoryCommandError,
  mobileBlockedLead,
  type MobileFactoryDestination,
  mobileCancelTarget,
  mobileFactorySection,
  mobileNextActionLead,
  mobilePendingActionRows,
} from "./itemSection";

const environmentId = EnvironmentId.make("env-1");
const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const decodeDelivery = Schema.decodeUnknownSync(FactoryDeliverySchema);
const ALLOWED = { stop: true, resume: true, cancel: true };
const NONE = { stop: false, resume: false, cancel: false };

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

const section = (overrides: Partial<MobileFactoryDestination> = {}) =>
  mobileFactorySection({
    environmentId,
    itemRef,
    supported: true,
    connectionState: "connected",
    deliveries: [delivery("d1")],
    permitted: ALLOWED,
    ...overrides,
  });

describe("mobileBlockedLead", () => {
  const ownerDecision = delivery("d1", {
    status: "blocked",
    blockReason: "owner_decision",
    needsYou:
      "The author asked:\n- Keep the old endpoint for a release?\n- Which region should it default to?",
  });

  it("leads a card blocked on an owner decision with the Work row's line, the questions under it", () => {
    const detail = "The author asked: … Answer in its thread.";
    expect(mobileBlockedLead(ownerDecision, detail)).toEqual({
      text: factoryBlockedLine(ownerDecision)?.text,
      detail,
    });
    expect(mobileBlockedLead(ownerDecision, detail)?.text).toBe(
      "Keep the old endpoint for a release?",
    );
  });

  it("gives a delivery that is not blocked no lead", () => {
    expect(mobileBlockedLead(delivery("d1"), "Working on it.")).toBeNull();
    expect(mobileBlockedLead(undefined, undefined)).toBeNull();
  });

  it("does not repeat a one-line reason the lead already says", () => {
    const stopped = delivery("d1", {
      status: "blocked",
      blockReason: "effect_failed",
      needsYou: "The worktree could not be created.",
    });
    expect(
      mobileBlockedLead(stopped, "The worktree could not be created. Resume to retry."),
    ).toEqual({
      text: "Factory stopped: The worktree could not be created.",
      detail: "Resume to retry.",
    });
    expect(
      mobileBlockedLead(stopped, "The worktree could not be created.")?.detail,
    ).toBeUndefined();
  });
});

describe("mobileFactorySection", () => {
  it("shows the shared slot wait, which is not a reason the delivery needs you", () => {
    const view = section({ deliveries: [delivery("d1", { capacityWait: true })] });
    expect(view?.capacityNote).toBe("Waiting for a project assistant slot");
    expect(view?.needsYou).toBeUndefined();
    expect(section()?.capacityNote).toBeUndefined();
  });

  it.each([
    ["running", { stop: true, resume: false, cancel: true }],
    ["stopping", { stop: false, resume: true, cancel: true }],
    ["stopped", { stop: false, resume: true, cancel: true }],
    ["blocked", { stop: false, resume: true, cancel: true }],
    ["waiting", { stop: false, resume: false, cancel: true }],
    ["pr_open", { stop: false, resume: false, cancel: true }],
    ["done", NONE],
    ["cancelled", NONE],
  ] as const)("connected with every grant, a %s delivery offers %o", (status, controls) => {
    expect(section({ deliveries: [delivery("d1", { status })] })?.controls).toEqual(controls);
  });

  it.each(["reconnecting", "connecting", "offline", "error", undefined] as const)(
    "shows the deliveries read before but offers nothing while %s",
    (connectionState) => {
      const deliveries = [
        delivery("d1", { status: "blocked", needsYou: "Review found a high finding." }),
      ];
      expect(section({ deliveries })?.controls).toEqual({
        stop: false,
        resume: true,
        cancel: true,
      });
      expect(section({ deliveries, connectionState })).toMatchObject({
        deliveryId: "d1",
        label: "Blocked",
        needsYou: "Review found a high finding.",
        controls: NONE,
      });
    },
  );

  it("offers stop only with the stop grant", () => {
    expect(section({ permitted: { ...ALLOWED, stop: false } })?.controls).toEqual({
      stop: false,
      resume: false,
      cancel: true,
    });
  });

  it("offers nothing for an unknown status, stage name or stage kind", () => {
    expect(section({ deliveries: [delivery("d1", { status: "unknown" })] })).toMatchObject({
      label: "Unknown",
      controls: NONE,
    });
    expect(
      section({ deliveries: [delivery("d1", { stage: { name: "unknown", kind: "agent" } })] })
        ?.controls,
    ).toEqual(NONE);
    expect(
      section({ deliveries: [delivery("d1", { stage: { name: "author", kind: "unknown" } })] })
        ?.controls,
    ).toEqual(NONE);
  });

  it("shows nothing on a server without Factory", () => {
    expect(section({ supported: false })).toBeNull();
  });

  it("targets each row's thread on the delivery's own environment", () => {
    const author = ThreadId.make("thread-author");
    const rows = section({
      environmentId: EnvironmentId.make("env-2"),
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
              outcome: null,
              startedAt: "2026-10-21T09:11:00.000Z",
            },
          ],
        }),
      ],
    })?.timeline;
    expect(rows?.map((row) => row.thread)).toEqual([
      { environmentId: EnvironmentId.make("env-2"), threadId: author },
      null,
    ]);
  });
});

describe("stage usage on mobile", () => {
  const authorRun = {
    stage: "author" as const,
    attempt: 1,
    outcome: "passed" as const,
    startedAt: "2026-10-21T09:00:00.000Z",
    finishedAt: "2026-10-21T09:02:00.000Z",
  };
  const reviewRun = {
    stage: "review" as const,
    attempt: 1,
    outcome: "passed" as const,
    startedAt: "2026-10-21T09:02:00.000Z",
    finishedAt: "2026-10-21T09:03:00.000Z",
  };
  const usage = {
    inputTokens: 6_000_000,
    cachedInputTokens: 5_880_000,
    outputTokens: 23_000,
    peakContextTokens: 230_000,
  };

  it("puts the usage the delivery's own read carries on its stage line and in Details", () => {
    const view = section({
      // The listing carries no usage; the delivery's own read does.
      deliveries: [delivery("d1", { stageRuns: [authorRun, reviewRun] })],
      record: delivery("d1", { stageRuns: [{ ...authorRun, usage }, reviewRun] }),
    });
    expect(view?.history.map(({ title, usage: line }) => [title, line])).toEqual([
      ["Author", "6.0M in · 98% cached · 23k out"],
      ["Review 1", undefined],
    ]);
    expect(view?.usage).toEqual({ line: "6.0M in · 98% cached · 23k out", peakContext: "230k" });
  });
});

describe("the next action on mobile", () => {
  const opened = {
    number: 7,
    url: "https://github.com/acme/alpha/pull/7",
    threadId: ThreadId.make("thread-author"),
  };

  // The card's title; undefined where the badge and the stage already say it.
  it.each<[string, Partial<FactoryDelivery>, string | undefined]>([
    ["queued", { status: "queued" }, undefined],
    ["running", { status: "running" }, undefined],
    ["stopping", { status: "stopping" }, undefined],
    ["stopped", { status: "stopped" }, "Stopped"],
    ["blocked", { status: "blocked" }, "Blocked"],
    ["waiting", { status: "waiting" }, "Waiting for your decision"],
    ["approved", { status: "approved", proceeding: true }, undefined],
    ["pr_open idle", { status: "pr_open", proceeding: false, pullRequest: opened }, undefined],
    [
      "pr_open following up",
      { status: "pr_open", proceeding: true, pullRequest: opened },
      "Following up on the pull request",
    ],
    ["done", { status: "done" }, undefined],
    ["cancelled", { status: "cancelled" }, undefined],
    ["a receipt-less legacy delivery", { status: "pr_open" }, undefined],
  ])("reads %s the same as every surface", (_name, overrides, title) => {
    expect(section({ deliveries: [delivery("d1", overrides)] })?.nextAction.title).toBe(title);
  });

  it("offers the pull request and its changes on the delivery's own environment", () => {
    const next = section({
      environmentId: EnvironmentId.make("env-2"),
      deliveries: [delivery("d1", { status: "pr_open", proceeding: false, pullRequest: opened })],
    })?.nextAction;
    expect(next?.pullRequestUrl).toBe(opened.url);
    expect(next?.reviewThread).toEqual({
      environmentId: EnvironmentId.make("env-2"),
      threadId: opened.threadId,
    });
  });

  it("explains a control a reconnecting device cannot offer", () => {
    expect(
      section({ deliveries: [delivery("d1", { status: "blocked" })], connectionState: "offline" })
        ?.controlsNote,
    ).toBe("Reconnect to resume or cancel this delivery.");
  });
});

describe("the cancel confirmation's family", () => {
  const PARENT = FactoryDeliveryId.make("parent-1");
  const familyOf = (deliveries: ReadonlyArray<FactoryDelivery>) => section({ deliveries })?.family;

  it("says a parent's cancel ends its unapproved children", () => {
    const family = familyOf([
      delivery("parent-1", { childIds: [FactoryDeliveryId.make("child-1")] }),
    ]);
    expect(family).toBe("parent");
    expect(FACTORY_CANCEL_TEXT[family!]).toContain(
      "and so does each of its child deliveries not yet approved",
    );
  });

  it("says a child's cancel ends its parent and unapproved siblings", () => {
    const family = familyOf([delivery("child-1", { parentId: PARENT })]);
    expect(family).toBe("child");
    expect(FACTORY_CANCEL_TEXT[family!]).toContain("its parent");
  });

  it("keeps the single wording for a delivery on its own", () => {
    expect(familyOf([delivery("d1")])).toBe("single");
    // A parent still at its plan gate has no children yet, so its cancel ends it alone.
    expect(
      familyOf([
        delivery("d1", { status: "waiting", stage: { name: "approve_plan", kind: "gate" } }),
      ]),
    ).toBe("single");
  });

  it("keeps the single wording for a delivery from a server before planning", () => {
    const older = decodeDelivery({
      deliveryId: "d1",
      projectId: "p1",
      itemRef,
      // No parent, stage runs or plan: what a server from before planning sends.
      childIds: [],
      status: "running",
      rounds: { fix: 0, review: 0 },
      threads: {},
      receipts: [],
      reviews: [],
      createdAt: "2026-10-21T09:00:00.000Z",
      updatedAt: "2026-10-21T09:00:00.000Z",
    });
    expect(familyOf([older])).toBe("single");
  });
});

describe("mobileCancelTarget", () => {
  const a = FactoryDeliveryId.make("delivery-a");
  const single = { deliveryId: a, family: "single" } as const;

  it("cancels the delivery the confirmation was opened for while it is current and cancellable", () => {
    expect(mobileCancelTarget(section({ deliveries: [delivery("delivery-a")] }), single)).toBe(a);
    const child = { deliveryId: a, family: "child" } as const;
    expect(
      mobileCancelTarget(
        section({
          deliveries: [delivery("delivery-a", { parentId: FactoryDeliveryId.make("p") })],
        }),
        child,
      ),
    ).toBe(a);
  });

  it("cancels nothing once another delivery replaced it", () => {
    const replaced = section({
      deliveries: [
        delivery("delivery-b", { createdAt: "2026-10-21T10:00:00.000Z" }),
        delivery("delivery-a", { status: "cancelled" }),
      ],
    });
    expect(replaced?.controls.cancel).toBe(true);
    expect(mobileCancelTarget(replaced, single)).toBeNull();
  });

  it("cancels nothing once its cancel would end deliveries the confirmation did not name", () => {
    // The plan was approved while the alert was open, giving the parent children.
    const approved = section({
      deliveries: [delivery("delivery-a", { childIds: [FactoryDeliveryId.make("child-1")] })],
    });
    expect(approved?.controls.cancel).toBe(true);
    expect(mobileCancelTarget(approved, single)).toBeNull();
  });

  it("cancels nothing once it ended or the grant went", () => {
    expect(
      mobileCancelTarget(
        section({ deliveries: [delivery("delivery-a", { status: "done" })] }),
        single,
      ),
    ).toBeNull();
    expect(
      mobileCancelTarget(
        section({ deliveries: [delivery("delivery-a")], permitted: { ...ALLOWED, cancel: false } }),
        single,
      ),
    ).toBeNull();
    expect(
      mobileCancelTarget(
        section({ deliveries: [delivery("delivery-a")], connectionState: "reconnecting" }),
        single,
      ),
    ).toBeNull();
  });
});

describe("factoryCommandError", () => {
  it("shows nothing for a command that succeeded", () => {
    expect(factoryCommandError(AsyncResult.success(delivery("d1")))).toBeNull();
  });

  it("shows a refused command's Factory text", () => {
    const refused = new FactoryError({
      reason: "refused",
      message: "The delivery is not waiting at the plan gate.",
    });
    expect(factoryCommandError(AsyncResult.failure(Cause.fail(refused)))).toBe(
      "The delivery is not waiting at the plan gate.",
    );
  });

  it("falls back to fixed text for a failure without a message", () => {
    expect(factoryCommandError(AsyncResult.failure(Cause.fail({ reason: "lost" })))).toBe(
      "Factory could not complete the request. Try again.",
    );
  });
});

describe("what the section lists as pending", () => {
  it("words a delivery's pending actions with the logic every client shares", () => {
    const threadId = ThreadId.make("thread-author");
    const view = section({
      deliveries: [
        delivery("d1", {
          pendingActions: {
            items: [
              {
                kind: "command",
                runClass: "factory",
                runtimeMode: "auto-accept-edits",
                threadId,
                projectId: ProjectId.make("p1"),
                requestId: "request-1",
                capability: "live",
              },
            ],
            omitted: 1,
            complete: true,
          },
        }),
      ],
    });
    expect(view?.pendingActions.rows[0]).toMatchObject({
      label: "Provider or session permission",
      provenance: "Factory's own agent",
      threadId,
    });
    expect(view?.pendingActions.note).toContain("1 more is not listed here.");
  });

  const projectOne = ProjectId.make("p1");
  const approval = (id: string) =>
    ({
      kind: "command",
      runClass: "factory",
      runtimeMode: "auto-accept-edits",
      threadId: ThreadId.make(id),
      projectId: projectOne,
      requestId: `request-${id}`,
      capability: "live",
    }) as const;

  it("tells a family's approvals apart by their target before any is opened", () => {
    const view = section({
      deliveries: [
        delivery("d1", {
          pendingActions: {
            items: [approval("author"), approval("delegated")],
            omitted: 0,
            complete: true,
          },
        }),
      ],
    });
    if (view === null) return expect.unreachable("The section shows the delivery.");
    const rows = mobilePendingActionRows({
      environmentId,
      view,
      shownItem: itemRef,
      projects: [{ id: "p1", environmentId, title: "Alpha" }],
      threads: [
        { id: "author", environmentId, title: "Author of the export" },
        { id: "delegated", environmentId, title: "Delegated check" },
      ],
    });
    expect(rows.map(({ target }) => target)).toEqual([
      "Project: Alpha · Thread: Author of the export",
      "Project: Alpha · Thread: Delegated check",
    ]);
    expect(rows.map(({ destination }) => destination)).toEqual([
      { type: "thread", threadId: ThreadId.make("author") },
      { type: "thread", threadId: ThreadId.make("delegated") },
    ]);
  });

  it("shows an id rather than a name from another environment", () => {
    const view = section({
      deliveries: [
        delivery("d1", {
          pendingActions: { items: [approval("author")], omitted: 0, complete: true },
        }),
      ],
    });
    if (view === null) return expect.unreachable("The section shows the delivery.");
    const elsewhere = EnvironmentId.make("env-2");
    const [row] = mobilePendingActionRows({
      environmentId,
      view,
      shownItem: itemRef,
      projects: [{ id: "p1", environmentId: elsewhere, title: "Other" }],
      threads: [{ id: "author", environmentId: elsewhere, title: "Other thread" }],
    });
    expect(row?.target).toBe("Project: p1 · Thread: author");
  });

  it("sends a child's refused launch on a parent to the child's item", () => {
    const childItem = { sourceId: itemRef.sourceId, itemId: WorkItemId.make("fd-child1") };
    const view = section({
      deliveries: [
        delivery("d1", {
          pendingActions: {
            items: [
              {
                kind: "host_policy",
                runClass: null,
                runtimeMode: "approval-required",
                threadId: null,
                projectId: projectOne,
                requestId: null,
                capability: "live",
                item: childItem,
              },
            ],
            omitted: 0,
            complete: true,
          },
        }),
      ],
    });
    if (view === null) return expect.unreachable("The section shows the delivery.");
    const [row] = mobilePendingActionRows({
      environmentId,
      view,
      shownItem: itemRef,
      projects: [],
      threads: [],
    });
    expect(row?.destination).toEqual({ type: "item", item: childItem });
    expect(row?.target).toBe("Project: p1");
  });
});

describe("mobileNextActionLead", () => {
  const view = (
    overrides: { forYou?: boolean; pullRequestUrl?: string | null; resume?: boolean } = {},
  ) => ({
    nextAction: {
      forYou: overrides.forYou ?? true,
      pullRequestUrl: overrides.pullRequestUrl ?? null,
    } as FactoryDeliveryView["nextAction"],
    controls: { stop: false, resume: overrides.resume ?? true, cancel: true },
  });
  const lead = (
    blockReason: FactoryDelivery["blockReason"],
    verifyCard: FactoryVerifyBlockCard | null = null,
    overrides: Parameters<typeof view>[0] = {},
  ) => mobileNextActionLead({ view: view(overrides), verifyCard, delivery: { blockReason } });

  it.each(["unsupported_stage", "allowance_exhausted"] as const)(
    "does not lead with Resume on a delivery blocked by %s, which Resume cannot move",
    (blockReason) => {
      expect(lead(blockReason)).toBeNull();
    },
  );

  it.each(["run_ended", "review_changes_required", undefined] as const)(
    "leads with Resume on a delivery blocked by %s, as before",
    (blockReason) => {
      expect(lead(blockReason)).toBe("resume");
    },
  );

  it("leads with the verify settings while Resume would run the same verify", () => {
    expect(lead("verify_failed", { lead: "settings", line: null })).toBe("settings");
    expect(lead("verify_failed", { lead: "resume", line: null })).toBe("resume");
  });

  it("leads with the pull request once there is one, and with nothing that waits on no one", () => {
    expect(lead("run_ended", null, { pullRequestUrl: "https://example.com/pr/1" })).toBe(
      "pull_request",
    );
    expect(lead("run_ended", null, { forYou: false })).toBeNull();
    expect(lead("run_ended", null, { resume: false })).toBeNull();
  });
});
