import { describe, expect, it } from "@effect/vitest";
import { mFallback } from "gt-i18n";
import { slugWithoutAiNames } from "@t3tools/shared/fd/publishedNames";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  WorkItemId,
  WorkSourceId,
  WorkSourceSaveInput,
  type WorkListFilter,
  type WorkThreadLink,
} from "@t3tools/contracts/fd/work-management";
import * as Schema from "effect/Schema";

import {
  workItemKeyLabel,
  changedSinceLink,
  compareWorkItems,
  holdWorkOrder,
  defaultWorkWorkspace,
  itemInView,
  linkPrompts,
  factoryOwnsThread,
  linksByThread,
  readWorkListPreferences,
  runStateOf,
  selectWorkProject,
  WORK_DEFAULT_MARKDOWN_SOURCE,
  type WorkThreadShell,
  workBranchPreview,
  workCloseOnMerge,
  workCloseOnMergeSave,
  workItemTemplateDraft,
  workItemTemplateSave,
  workNewItemBody,
  workCommentDisplayText,
  workCommentDeliveryReference,
  workCommentRuns,
  workEmptyState,
  workFilterSources,
  workSourceListFilters,
  workListPhase,
  workItemLinkTarget,
  workItemOwningProject,
  workItemReferenceText,
  workItemSignal,
  workItemSignalCancelled,
  workItemSignalLabel,
  workListGroup,
  workListGroupCount,
  workListGroups,
  workRowAction,
  workRowMeta,
  workRowShowsStatus,
  workShownLabels,
  workViewGrouped,
  workRunStatusLabel,
  workSearchFirst,
  workSearchMention,
  workSentryFactsText,
  workAssigneeSuggestions,
  workWaitingLink,
  workWaitsOnLabel,
  writeWorkListPreferences,
} from "./model.ts";
import { workViewStatuses } from "./paging.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const ref = { sourceId, itemId: WorkItemId.make("fd-7k3qa2") };
const shell = (overrides: Partial<WorkThreadShell> = {}): WorkThreadShell => ({
  id: ThreadId.make("t1"),
  title: "Thread",
  latestRun: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  settledAt: null,
  archivedAt: null,
  ...overrides,
});
const link = (overrides: Partial<WorkThreadLink> = {}): WorkThreadLink => ({
  ref,
  threadId: ThreadId.make("t1"),
  source: "started",
  linkedAt: "2026-10-21T09:00:00.000Z",
  snapshot: {
    key: "fd-7k3qa2",
    title: "T",
    status: "todo",
    url: null,
    revision: "r1",
    autoStarted: true,
  },
  run: null,
  ...overrides,
});

describe("runStateOf", () => {
  it("reads what a linked thread is doing", () => {
    expect(runStateOf(null)).toBe("missing");
    expect(runStateOf(shell())).toBe("idle");
    expect(runStateOf(shell({ latestRun: { status: "running" } }))).toBe("working");
    expect(runStateOf(shell({ latestRun: { status: "completed" } }))).toBe("idle");
    expect(runStateOf(shell({ latestRun: { status: "running" }, hasPendingUserInput: true }))).toBe(
      "needs-input",
    );
    expect(runStateOf(shell({ settledAt: "x" }))).toBe("settled");
    expect(runStateOf(shell({ archivedAt: "x" }))).toBe("archived");
  });
});

describe("compareWorkItems and holdWorkOrder", () => {
  type Sortable = {
    readonly key: string;
    readonly updatedAt: string | null;
    readonly createdAt?: string;
    readonly priority: "high" | "medium" | "low" | null;
  };
  const at = (day: number) => `2026-12-0${day}T00:00:00.000Z`;
  const sortable = (key: string, patch: Partial<Omit<Sortable, "key">> = {}): Sortable => ({
    key,
    updatedAt: at(1),
    priority: null,
    ...patch,
  });
  const keysOf = (entries: ReadonlyArray<Sortable>) => entries.map((entry) => entry.key);
  const items = [
    sortable("old-high", { updatedAt: at(1), createdAt: at(5), priority: "high" }),
    sortable("new-none", { updatedAt: at(4), createdAt: at(2) }),
    sortable("mid-low", { updatedAt: at(3), priority: "low" }),
    sortable("mid-medium", { updatedAt: at(2), createdAt: at(5), priority: "medium" }),
    sortable("stale-none", { updatedAt: null }),
  ];

  it("orders Updated newest first", () => {
    expect(keysOf(items.toSorted(compareWorkItems("updated")))).toEqual([
      "new-none",
      "mid-low",
      "mid-medium",
      "old-high",
      "stale-none",
    ]);
  });

  it("orders Created newest first, then items with no creation time, ties by Updated", () => {
    expect(keysOf(items.toSorted(compareWorkItems("created")))).toEqual([
      "mid-medium",
      "old-high",
      "new-none",
      "mid-low",
      "stale-none",
    ]);
  });

  it("orders Priority high, medium, low, then none, ties by Updated", () => {
    expect(keysOf(items.toSorted(compareWorkItems("priority")))).toEqual([
      "old-high",
      "mid-medium",
      "mid-low",
      "new-none",
      "stale-none",
    ]);
  });

  const hold = (held: ReadonlyArray<string>, sorted: ReadonlyArray<Sortable>) =>
    keysOf(holdWorkOrder(held, sorted, (entry) => entry.key));

  it("keeps an edited item in place when a refetch sorts it first", () => {
    const sorted = [sortable("b", { updatedAt: at(5) }), sortable("a", { updatedAt: at(3) })];
    expect(hold(["a", "b"], sorted)).toEqual(["a", "b"]);
  });

  it("puts a new item where the sort says, around the held ones", () => {
    const sorted = [sortable("c"), sortable("b"), sortable("new"), sortable("a")];
    expect(hold(["a", "b", "c"], sorted)).toEqual(["a", "b", "new", "c"]);
  });

  it("appends a later page after what was shown, and drops what is gone", () => {
    const sorted = [sortable("b"), sortable("a"), sortable("p2-x"), sortable("p2-y")];
    expect(hold(["a", "gone", "b"], sorted)).toEqual(["a", "b", "p2-x", "p2-y"]);
  });

  it("is the sort order when nothing is held", () => {
    expect(hold([], items.toSorted(compareWorkItems("priority")))).toEqual([
      "old-high",
      "mid-medium",
      "mid-low",
      "new-none",
      "stale-none",
    ]);
  });
});

describe("itemInView", () => {
  it("keeps Ready to unblocked todos nobody is working on", () => {
    const todo = { status: "todo", blocked: false } as const;
    expect(itemInView("ready", todo, [])).toBe(true);
    expect(itemInView("ready", { ...todo, blocked: true }, [])).toBe(false);
    expect(itemInView("ready", todo, ["working"])).toBe(false);
    expect(itemInView("ready", todo, ["settled"])).toBe(true);
    expect(itemInView("active", todo, ["needs-input"])).toBe(true);
    expect(itemInView("active", todo, ["settled"])).toBe(false);
    const started = { status: "in_progress", blocked: false } as const;
    expect(itemInView("active", started, [])).toBe(true);
    expect(itemInView("active", started, ["settled"])).toBe(true);
    expect(itemInView("ready", started, [])).toBe(false);
    expect(itemInView("done", started, [])).toBe(false);
    expect(itemInView("done", { status: "cancelled", blocked: false }, [])).toBe(true);
    expect(itemInView("all", { status: "unknown", blocked: true }, [])).toBe(true);

    const result = {
      ended: "thread",
      outcome: "finished",
      at: "2026-11-28T10:00:00.000Z",
    } as const;
    const held = { ...todo, held: result };
    expect(itemInView("ready", held, [])).toBe(false);
    expect(itemInView("ready", held, ["settled"])).toBe(false);
    expect(itemInView("active", held, [])).toBe(true);
    expect(itemInView("done", held, [])).toBe(false);
    const closed = { status: "done", blocked: false, held: result } as const;
    expect(itemInView("active", closed, [])).toBe(false);
    expect(itemInView("done", closed, [])).toBe(true);
  });

  it("keeps a done or cancelled item out of Active whatever threads it still links", () => {
    for (const status of ["done", "cancelled"] as const) {
      const closed = { status, blocked: false } as const;
      expect(itemInView("active", closed, ["idle"])).toBe(false);
      expect(itemInView("active", closed, ["needs-input"])).toBe(false);
      expect(itemInView("done", closed, ["idle"])).toBe(true);
    }
    expect(itemInView("active", { status: "todo", blocked: false }, ["idle"])).toBe(true);
  });
});

describe("workRowAction", () => {
  const todo = { status: "todo", blocked: false } as const;
  const inProgress = { status: "in_progress", blocked: false } as const;
  const blocked = { status: "in_progress", blocked: true } as const;
  const done = { status: "done", blocked: false } as const;
  const cancelled = { status: "cancelled", blocked: false } as const;

  it.each([
    [
      "a finished run the panel offers to mark done",
      inProgress,
      "finished",
      true,
      null,
      "mark-done",
    ],
    [
      "a finished todo the panel offers to mark done",
      todo,
      "finished",
      true,
      undefined,
      "mark-done",
    ],
    ["a delivery ready to merge", inProgress, null, false, "merge", "merge"],
    ["Merge over Mark done", inProgress, "finished", true, "merge", "merge"],
    ["a finished run the panel offers no Mark done for", inProgress, "finished", false, null, null],
    ["a plan waiting on approval", todo, "finished", false, "delivery", null],
    ["a delivery holding a finished run", inProgress, "finished", true, "delivery", null],
    ["a blocked finished run", blocked, "finished", true, null, null],
    ["a blocked delivery ready to merge", blocked, null, false, "merge", null],
    ["a failed run", inProgress, "failed", true, null, null],
    ["a run that needs input", inProgress, "needs-input", true, null, null],
    ["a working thread", inProgress, "working", true, null, null],
    ["an item nobody works on", inProgress, "unattended", true, null, null],
    ["nothing to say", todo, null, true, null, null],
    ["a done item", done, "finished", true, "merge", null],
    ["a cancelled item", cancelled, "finished", true, "merge", null],
  ] as const)("%s", (_name, item, signal, markDone, hint, expected) => {
    expect(workRowAction({ item, signal, markDone, hint })).toBe(expected);
  });
});

describe("workListGroup", () => {
  const at = "2026-12-05T10:00:00.000Z";
  const todo = { status: "todo" } as const;
  const inProgress = { status: "in_progress" } as const;
  const heldCancelled = {
    status: "in_progress",
    held: { ended: "delivery", outcome: "stopped", at },
  } as const;
  const heldStoppedRun = {
    status: "in_progress",
    held: { ended: "thread", outcome: "stopped", at },
  } as const;
  const done = { status: "done" } as const;
  const cancelled = { status: "cancelled" } as const;
  const othersInProgress = { status: "in_progress", assignedToOther: true } as const;
  const othersTodo = { status: "todo", assignedToOther: true } as const;
  const mineInProgress = { status: "in_progress", assignedToOther: false } as const;

  it.each([
    ["Factory says it is yours", todo, null, "yours", "needs-you"],
    ["Factory's hint over a working thread", inProgress, "working", "yours", "needs-you"],
    ["a thread needs input", inProgress, "needs-input", null, "needs-you"],
    ["the last run failed", inProgress, "failed", null, "needs-you"],
    ["the run finished", inProgress, "finished", null, "needs-you"],
    ["a thread's run stopped", heldStoppedRun, "stopped", null, "needs-you"],
    [
      "a thread's result waits over a running delivery",
      inProgress,
      "failed",
      "working",
      "needs-you",
    ],
    ["Factory is working", todo, null, "working", "in-progress"],
    ["a thread is working", inProgress, "working", null, "in-progress"],
    ["a working thread over Factory's queue", todo, "working", "queued", "in-progress"],
    ["Factory queued it", todo, null, "queued", "queued"],
    ["a cancelled delivery's held result", heldCancelled, "stopped", null, "in-progress"],
    ["a todo with nothing running", todo, null, null, "not-started"],
    ["an in-progress item no thread is on", inProgress, "unattended", undefined, "in-progress"],
    ["an in-progress item no thread ever worked on", inProgress, null, undefined, "in-progress"],
    ["someone else's in-progress item", othersInProgress, null, undefined, "in-progress"],
    [
      "someone else's item a thread asks about",
      othersInProgress,
      "needs-input",
      null,
      "in-progress",
    ],
    ["someone else's item Factory calls yours", othersTodo, null, "yours", "in-progress"],
    ["someone else's todo with nothing running", othersTodo, null, null, "not-started"],
    ["an item of yours a thread asks about", mineInProgress, "needs-input", null, "needs-you"],
    ["a done item Factory still lists", done, null, "yours", "done"],
    ["a done item with a working hint", done, "working", "working", "done"],
    ["a cancelled item", cancelled, null, "queued", "done"],
  ] as const)("%s", (_name, item, signal, hint, group) => {
    expect(workListGroup(item, signal, hint)).toBe(group);
  });

  it("groups entries in header order, keeping each group's order and leaving out empty ones", () => {
    const entries = [
      { key: "a", group: "done" },
      { key: "b", group: "needs-you" },
      { key: "c", group: "done" },
      { key: "d", group: "queued" },
      { key: "e", group: "needs-you" },
    ] as const;
    expect(
      workListGroups(entries, (entry) => entry.group).map(({ group, entries: listed }) => [
        group,
        listed.map((entry) => entry.key),
      ]),
    ).toEqual([
      ["needs-you", ["b", "e"]],
      ["queued", ["d"]],
      ["done", ["a", "c"]],
    ]);
  });

  it("keeps an unread Done header to unfold even with nothing under it", () => {
    const entries = [{ key: "a", group: "not-started" }] as const;
    expect(
      workListGroups(entries, (entry) => entry.group, ["done"]).map(
        ({ group, entries: listed }) => [group, listed.length],
      ),
    ).toEqual([
      ["not-started", 1],
      ["done", 0],
    ]);
  });

  it("counts open groups exactly unless the budget stopped them, and Done only once read", () => {
    const complete = { openMore: false, closedRead: false, closedMore: false };
    expect(workListGroupCount("not-started", 8, complete)).toEqual({ count: 8, more: false });
    expect(workListGroupCount("needs-you", 3, { ...complete, openMore: true })).toEqual({
      count: 3,
      more: true,
    });
    // Nothing done is read yet, whatever the open read found.
    expect(workListGroupCount("done", 0, { ...complete, openMore: true })).toEqual({
      count: null,
      more: false,
    });
    expect(
      workListGroupCount("done", 100, { ...complete, closedRead: true, closedMore: true }),
    ).toEqual({
      count: 100,
      more: true,
    });
    expect(workListGroupCount("done", 40, { ...complete, closedRead: true })).toEqual({
      count: 40,
      more: false,
    });
  });

  it("groups only the All and Active views", () => {
    expect(workViewGrouped("all", false)).toBe(true);
    expect(workViewGrouped("active", false)).toBe(true);
    expect(workViewGrouped("ready", false)).toBe(false);
    expect(workViewGrouped("done", false)).toBe(false);
  });

  it("gives one flat list in every view while a search or filter is on", () => {
    for (const view of ["all", "active", "ready", "done"] as const) {
      expect(workViewGrouped(view, true)).toBe(false);
    }
  });
});

describe("workItemSignal", () => {
  const t2 = ThreadId.make("t2");
  const shells = (entries: ReadonlyArray<WorkThreadShell>) => {
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    return (threadId: ThreadId) => byId.get(threadId);
  };
  const completed = link({ run: { status: "completed", at: "x" } });
  const failed = link({ threadId: t2, run: { status: "failed", at: "x" } });
  const inProgress = { status: "in_progress" } as const;

  it("reads one value per item from its links and the live shells", () => {
    const idle = shells([shell(), shell({ id: t2 })]);
    expect(workItemSignal(inProgress, [completed], idle)).toBe("finished");
    expect(workItemSignal(inProgress, [completed, failed], idle)).toBe("failed");
    const running = shells([shell(), shell({ id: t2, latestRun: { status: "running" } })]);
    expect(workItemSignal(inProgress, [completed, failed], running)).toBe("working");
    expect(
      workItemSignal(inProgress, [completed], shells([shell({ hasPendingApprovals: true })])),
    ).toBe("needs-input");
    expect(workItemSignal(inProgress, [completed], shells([shell({ settledAt: "x" })]))).toBe(
      "unattended",
    );
    // An item moved to in progress by hand, with no thread or delivery ever on it, waits on nothing.
    expect(workItemSignal(inProgress, undefined, idle)).toBeNull();
    expect(workItemSignal(inProgress, [], idle)).toBeNull();
    // Its thread settled, so its link is not listed, but the item says a thread worked on it.
    expect(workItemSignal({ ...inProgress, worked: true }, undefined, idle)).toBe("unattended");
    expect(workItemSignal({ status: "done" }, [completed], idle)).toBeNull();
    // A Factory thread still shows as working, but Factory says what its deliveries wait on.
    const factory = link({ origin: "factory", run: { status: "failed", at: "x" } });
    expect(workItemSignal(inProgress, [factory], idle)).toBeNull();
    expect(
      workItemSignal(inProgress, [factory], shells([shell({ latestRun: { status: "running" } })])),
    ).toBe("working");
  });

  it("labels a cancelled delivery's held result Cancelled, and a stopped thread run Stopped", () => {
    const at = "2026-12-05T10:00:00.000Z";
    const cancelled = {
      status: "in_progress",
      held: { ended: "delivery", outcome: "stopped", at },
    } as const;
    const stoppedRun = {
      status: "in_progress",
      held: { ended: "thread", outcome: "stopped", at },
    } as const;
    const idle = shells([]);
    const label = (...args: Parameters<typeof workItemSignalLabel>) =>
      mFallback(workItemSignalLabel(...args));
    expect(workItemSignal(cancelled, [], idle)).toBe("stopped");
    expect(label("stopped", cancelled)).toBe("Cancelled");
    expect(workItemSignalCancelled("stopped", cancelled)).toBe(true);
    expect(workItemSignal(stoppedRun, [], idle)).toBe("stopped");
    expect(label("stopped", stoppedRun)).toBe("Stopped");
    expect(workItemSignalCancelled("stopped", stoppedRun)).toBe(false);
    const stoppedLink = link({ run: { status: "cancelled", at: "x" } });
    expect(workItemSignal(inProgress, [stoppedLink], shells([shell()]))).toBe("stopped");
    expect(label("stopped", {})).toBe("Stopped");
    expect(label("failed", cancelled)).toBe("Failed");
  });

  it("claims nothing while the links or shells are still loading", () => {
    expect(workItemSignal(inProgress, null, shells([]))).toBeNull();
  });

  it("names the thread a wait is about, and none for an unattended item", () => {
    const idle = shells([shell(), shell({ id: t2 })]);
    expect(workWaitingLink("failed", [completed, failed], idle)).toBe(failed);
    expect(workWaitingLink("finished", [completed, failed], idle)).toBe(completed);
    expect(workWaitingLink("unattended", [completed], idle)).toBeUndefined();
    expect(workWaitingLink("working", [completed], idle)).toBeUndefined();
  });

  it("labels every run status, spacing one this build does not know", () => {
    expect(workRunStatusLabel("completed")).toBe("completed");
    expect(workRunStatusLabel("rolled_back")).toBe("rolled back");
    expect(workRunStatusLabel("timed_out")).toBe("timed out");
    expect(workRunStatusLabel("constructor")).toBe("constructor");
  });
});

describe("workItemLinkTarget", () => {
  const target = (environmentId: string) =>
    workItemLinkTarget({
      environmentId: EnvironmentId.make(environmentId),
      projectId: ProjectId.make("project-a"),
      ref,
    });

  it("names the exact project of each environment, the item and the All view", () => {
    expect(target("env-a")).toEqual({
      to: "/work",
      search: {
        project: "env-a:project-a",
        item: `${sourceId}:fd-7k3qa2`,
        view: "all",
      },
    });
    expect(target("env-b")).toEqual({
      to: "/work",
      search: {
        project: "env-b:project-a",
        item: `${sourceId}:fd-7k3qa2`,
        view: "all",
      },
    });
  });

  it("opens a view that shows what Ready hides, and asks the server for every status", () => {
    const { view } = target("env-a").search;
    const active = { status: "todo", blocked: false } as const;
    const inProgress = { status: "in_progress", blocked: false } as const;
    const done = { status: "done", blocked: false } as const;
    const cancelled = { status: "cancelled", blocked: false } as const;
    const captured = { status: "todo", blocked: false } as const;

    expect(itemInView("ready", active, ["working"])).toBe(false);
    expect(itemInView("ready", inProgress, [])).toBe(false);
    expect(itemInView("ready", done, [])).toBe(false);

    expect(itemInView(view, active, ["working"])).toBe(true);
    expect(itemInView(view, inProgress, [])).toBe(true);
    expect(itemInView(view, done, [])).toBe(true);
    expect(itemInView(view, cancelled, [])).toBe(true);
    expect(itemInView(view, captured, [])).toBe(true);
    expect(workViewStatuses(view, true)).toBeUndefined();
  });
});

describe("workItemOwningProject", () => {
  const owner = ProjectId.make("item-project");
  const elsewhere = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");

  it("reads the project from the item's source, whichever others are listed", () => {
    expect(
      workItemOwningProject(
        [
          { sourceId: elsewhere, projectId: ProjectId.make("thread-project") },
          { sourceId, projectId: owner },
        ],
        ref,
      ),
    ).toBe(owner);
  });

  it("names no project for a source it does not hold, rather than guess", () => {
    expect(workItemOwningProject([], ref)).toBeUndefined();
    expect(workItemOwningProject([{ sourceId: elsewhere, projectId: owner }], ref)).toBeUndefined();
  });
});

describe("changedSinceLink", () => {
  const baselined = (scopeFingerprint: string) =>
    link({
      snapshot: {
        key: "fd-7k3qa2",
        title: "T",
        status: "todo",
        url: null,
        revision: "r1",
        autoStarted: false,
        scopeFingerprint,
      },
    });

  it("reads what the item says, not its revision, which every comment and status moves", () => {
    expect(changedSinceLink(baselined("scope"), { scopeFingerprint: "scope" })).toBe(false);
    expect(changedSinceLink(baselined("scope"), { scopeFingerprint: "edited" })).toBe(true);
  });

  it("never claims a change for a link stored without a baseline", () => {
    expect(changedSinceLink(link(), { scopeFingerprint: "edited" })).toBe(false);
  });

  it("claims none from an older server that sends no fingerprint", () => {
    expect(changedSinceLink(baselined("scope"), {})).toBe(false);
  });

  it("claims none for a link its thread's settlement ended", () => {
    const settled = { ...baselined("scope"), settledAt: "2026-12-06T10:00:00.000Z" };
    expect(changedSinceLink(settled, { scopeFingerprint: "edited" })).toBe(false);
  });
});

describe("workAssigneeSuggestions", () => {
  const otherSource = WorkSourceId.make("0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");
  const assigned = (id: string, label: string, source = sourceId) => ({
    ref: { sourceId: source, itemId: WorkItemId.make(`fd-${id}`) },
    assignee: { id, label },
  });
  const unassigned = { ref, assignee: null };

  it("lists each assignee of the source once, sorted by label, skipping unassigned items", () => {
    expect(
      workAssigneeSuggestions(
        [
          assigned("zoe", "Zoe"),
          unassigned,
          assigned("amy", "Amy"),
          assigned("zoe", "Zoe"),
          assigned("bob", "Bob", otherSource),
        ],
        sourceId,
      ),
    ).toEqual([
      { id: "amy", label: "Amy" },
      { id: "zoe", label: "Zoe" },
    ]);
  });

  it("stops at 20 people", () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      assigned(`p${index}`, `Person ${String(index).padStart(2, "0")}`),
    );
    const suggestions = workAssigneeSuggestions(many, sourceId);
    expect(suggestions).toHaveLength(20);
    expect(suggestions[0]).toEqual({ id: "p0", label: "Person 00" });
    expect(suggestions[19]).toEqual({ id: "p19", label: "Person 19" });
  });
});

describe("linkPrompts", () => {
  it("offers nothing on a link its thread's settlement ended", () => {
    const settled = link({
      run: { status: "failed", at: "x" },
      settledAt: "2026-12-06T10:00:00.000Z",
    });
    expect(linkPrompts(settled, { status: "in_progress" })).toEqual({
      backToTodo: false,
      markDone: false,
    });
    expect(
      linkPrompts({ ...settled, run: { status: "completed", at: "x" } }, { status: "todo" }),
    ).toEqual({ backToTodo: false, markDone: false });
  });

  it("offers Back to todo only for a failed automatic start", () => {
    expect(
      linkPrompts(link({ run: { status: "failed", at: "x" } }), { status: "in_progress" }),
    ).toEqual({
      backToTodo: true,
      markDone: false,
    });
    expect(
      linkPrompts(
        link({
          run: { status: "failed", at: "x" },
          snapshot: { ...link().snapshot, autoStarted: false },
        }),
        { status: "in_progress" },
      ).backToTodo,
    ).toBe(false);
    expect(
      linkPrompts(link({ run: { status: "completed", at: "x" } }), { status: "in_progress" }),
    ).toEqual({
      backToTodo: false,
      markDone: true,
    });
    expect(
      linkPrompts(link({ run: { status: "completed", at: "x" } }), { status: "done" }).markDone,
    ).toBe(false);
  });

  it("never offers done after a Scope or Plan run, and lets an older auto-start go back", () => {
    for (const mode of ["scope", "plan"] as const) {
      const planned = (status: string, autoStarted: boolean) =>
        link({
          run: { status, at: "x" },
          snapshot: { ...link().snapshot, mode, autoStarted },
        });
      expect(linkPrompts(planned("completed", false), { status: "todo" })).toEqual({
        backToTodo: false,
        markDone: false,
      });
      // Made before Scope and Plan stopped moving the item: the owner still has a way back.
      expect(linkPrompts(planned("completed", true), { status: "in_progress" })).toEqual({
        backToTodo: true,
        markDone: false,
      });
      expect(linkPrompts(planned("failed", true), { status: "in_progress" }).backToTodo).toBe(true);
      expect(
        linkPrompts(
          link({ run: null, snapshot: { ...link().snapshot, mode, autoStarted: true } }),
          { status: "in_progress" },
        ).backToTodo,
      ).toBe(false);
    }
    // An Implement run still offers done.
    expect(
      linkPrompts(
        link({
          run: { status: "completed", at: "x" },
          snapshot: { ...link().snapshot, mode: "implement" },
        }),
        { status: "in_progress" },
      ).markDone,
    ).toBe(true);
  });

  it("offers nothing on a Factory link, whatever its run did", () => {
    const none = { backToTodo: false, markDone: false };
    expect(
      linkPrompts(link({ origin: "factory", run: { status: "failed", at: "x" } }), {
        status: "in_progress",
      }),
    ).toEqual(none);
    expect(
      linkPrompts(link({ origin: "factory", run: { status: "completed", at: "x" } }), {
        status: "todo",
      }),
    ).toEqual(none);
    // The same links without an origin still prompt.
    expect(
      linkPrompts(link({ run: { status: "completed", at: "x" } }), { status: "todo" }).markDone,
    ).toBe(true);
  });
});

describe("factoryOwnsThread", () => {
  it("is true while any of the thread's links came from Factory", () => {
    expect(factoryOwnsThread([link({ source: "manual" }), link({ origin: "factory" })])).toBe(true);
  });

  it("is false for a thread the owner linked or Work started", () => {
    expect(factoryOwnsThread([link({ source: "manual" })])).toBe(false);
    expect(factoryOwnsThread([link({ source: "started" })])).toBe(false);
  });

  it("is false for a thread with no links", () => {
    expect(factoryOwnsThread([])).toBe(false);
  });
});

describe("helpers", () => {
  it("leaves out the reference that closes a Factory comment", () => {
    const sentence =
      "Factory opened pull request #7 https://github.com/acme/alpha/pull/7 for this item.";
    const reference = "Factory delivery 0b6f4a52-9c1e-4d7a-8f3b-2e5d6c7a8b9c, update 2.";
    expect(workCommentDisplayText(`${sentence} ${reference}`)).toBe(sentence);
    // Only at the very end: a mention mid-text, or a reference with text after it, stays.
    const midText = `${reference} The owner quoted it here.`;
    expect(workCommentDisplayText(midText)).toBe(midText);
    expect(workCommentDisplayText(`See ${reference} again.`)).toBe(`See ${reference} again.`);
    expect(workCommentDisplayText("Factory delivery is great.")).toBe("Factory delivery is great.");
    expect(workCommentDisplayText("Looks good to me.")).toBe("Looks good to me.");
  });

  it("reads the delivery reference a comment ends with", () => {
    const delivery = "0b6f4a52-9c1e-4d7a-8f3b-2e5d6c7a8b9c";
    expect(
      workCommentDeliveryReference(`Factory merged it. Factory delivery ${delivery}, update 3.`),
    ).toBe(delivery);
    expect(
      workCommentDeliveryReference(`Factory delivery ${delivery}, update 3. Quoted by the owner.`),
    ).toBeUndefined();
    expect(workCommentDeliveryReference("Looks good to me.")).toBeUndefined();
  });

  describe("comment runs", () => {
    const first = "0b6f4a52-9c1e-4d7a-8f3b-2e5d6c7a8b9c";
    const second = "1c7e5b63-0d2f-4e8b-9a4c-3f6e7d8b9c0d";
    const factory = (id: string, delivery: string, update: number) => ({
      id,
      body: `Factory did step ${update}. Factory delivery ${delivery}, update ${update}.`,
    });
    const ids = (runs: ReadonlyArray<ReadonlyArray<{ readonly id: string }>>) =>
      runs.map((run) => run.map((comment) => comment.id));

    it("folds three comments of one delivery into one run", () => {
      expect(
        ids(
          workCommentRuns([factory("a", first, 1), factory("b", first, 2), factory("c", first, 3)]),
        ),
      ).toEqual([["a", "b", "c"]]);
    });

    it("splits runs at an owner comment and at a different delivery", () => {
      expect(
        ids(
          workCommentRuns([
            factory("a", first, 1),
            factory("b", first, 2),
            { id: "owner", body: "Please also check the mobile list." },
            factory("c", second, 1),
            factory("d", second, 2),
          ]),
        ),
      ).toEqual([["a", "b"], ["owner"], ["c", "d"]]);
      expect(ids(workCommentRuns([factory("a", first, 1), factory("b", second, 1)]))).toEqual([
        ["a"],
        ["b"],
      ]);
    });

    it("leaves comments without a reference standing alone", () => {
      expect(
        ids(
          workCommentRuns([
            { id: "x", body: "Looks good to me." },
            { id: "y", body: "Looks good to me." },
          ]),
        ),
      ).toEqual([["x"], ["y"]]);
      expect(workCommentRuns([])).toEqual([]);
    });
  });

  it("groups links by thread", () => {
    const grouped = linksByThread([
      link(),
      link({ ref: { sourceId, itemId: WorkItemId.make("fd-2m9x4c") } }),
    ]);
    expect(grouped.get(ThreadId.make("t1"))?.length).toBe(2);
  });

  it("names an item for the owner and the agent", () => {
    expect(
      workItemReferenceText({
        ref,
        key: "fd-7k3qa2",
        title: "Add sync",
        url: null,
        locator: ".foredeck/work/a.md",
      }),
    ).toBe(
      `Work item fd-7k3qa2: Add sync (.foredeck/work/a.md). Read it with work_read ${sourceId}:fd-7k3qa2`,
    );
  });

  it("defaults to a worktree only where the project uses them and checkouts are not shared", () => {
    expect(defaultWorkWorkspace({ defaultThreadEnvMode: "worktree", sharedCheckouts: false })).toBe(
      "worktree",
    );
    expect(defaultWorkWorkspace({ defaultThreadEnvMode: "worktree", sharedCheckouts: true })).toBe(
      "root",
    );
    expect(defaultWorkWorkspace({ defaultThreadEnvMode: null, sharedCheckouts: false })).toBe(
      "root",
    );
  });

  it("previews the branch the server will create", () => {
    expect(
      workBranchPreview({
        kind: "github",
        ref: { sourceId, itemId: WorkItemId.make("12") },
        title: "Fix it!",
      }),
    ).toBe("feature/gh-12-fix-it");
    const title = "Teach Claude Code to retry the failing deploy step every Monday morning";
    const slug = slugWithoutAiNames(title, 40);
    expect(slug).not.toContain("claude");
    expect(
      workBranchPreview({
        kind: "markdown",
        ref: { sourceId, itemId: WorkItemId.make("fd-7k3qa2") },
        title,
      }),
    ).toBe(`feature/fd-7k3qa2-${slug}`);
  });

  it("writes a Sentry issue's counts on one line and nothing for other items", () => {
    const sentry = {
      culprit: "checkout in submit",
      level: "error",
      events: 1234,
      users: 1,
      firstSeen: "2026-10-01T08:00:00.000Z",
    };
    expect(workSentryFactsText({ sentry })).toBe(
      "error · 1.2K events · 1 user · checkout in submit",
    );
    expect(workSentryFactsText({ sentry: { ...sentry, culprit: null } }, { firstSeen: true })).toBe(
      "error · 1.2K events · 1 user · first seen 2026-10-01",
    );
    expect(workSentryFactsText({})).toBeNull();
  });

  it("round-trips list preferences and falls back on anything else", () => {
    expect(
      readWorkListPreferences(writeWorkListPreferences({ view: "done", assignedToMe: true })),
    ).toEqual({
      view: "done",
      assignedToMe: true,
    });
    expect(readWorkListPreferences("{bad")).toEqual({ view: "ready", assignedToMe: false });
    expect(readWorkListPreferences(null).view).toBe("ready");
  });

  it("opens on the view a client asks for until one is stored", () => {
    expect(readWorkListPreferences(null, "all")).toEqual({ view: "all", assignedToMe: false });
    expect(readWorkListPreferences("{bad", "all").view).toBe("all");
    expect(
      readWorkListPreferences(
        writeWorkListPreferences({ view: "ready", assignedToMe: false }),
        "all",
      ).view,
    ).toBe("ready");
  });

  it("remembers the picked project and still reads preferences stored without one", () => {
    const picked = { view: "active", assignedToMe: false, project: "env-b:project-a" } as const;
    expect(readWorkListPreferences(writeWorkListPreferences(picked))).toEqual(picked);
    expect(readWorkListPreferences('{"view":"done","assignedToMe":true}')).toEqual({
      view: "done",
      assignedToMe: true,
    });
  });
});

describe("selectWorkProject", () => {
  const projectId = ProjectId.make("project-a");
  const first = { environmentId: EnvironmentId.make("env-a"), id: projectId, title: "First" };
  const second = { environmentId: EnvironmentId.make("env-b"), id: projectId, title: "Second" };
  const projects = [first, second];

  it("shows the first project when nothing is requested or remembered", () => {
    expect(selectWorkProject(projects, undefined, undefined)).toEqual({
      project: first,
      unavailable: false,
    });
    expect(selectWorkProject([], undefined, undefined)).toEqual({
      project: undefined,
      unavailable: false,
    });
  });

  it("selects by environment as well as project", () => {
    expect(selectWorkProject(projects, "env-a:project-a", undefined).project).toBe(first);
    expect(selectWorkProject(projects, "env-b:project-a", undefined).project).toBe(second);
    expect(selectWorkProject(projects, undefined, "env-b:project-a").project).toBe(second);
  });

  it("prefers the requested project over the remembered one", () => {
    expect(selectWorkProject(projects, "env-a:project-a", "env-b:project-a")).toEqual({
      project: first,
      unavailable: false,
    });
  });

  it("selects nothing for a requested project it does not have, whatever is remembered", () => {
    expect(selectWorkProject(projects, "env-c:project-a", "env-b:project-a")).toEqual({
      project: undefined,
      unavailable: true,
    });
    expect(selectWorkProject([], "env-a:project-a", undefined).unavailable).toBe(true);
  });

  it("reopens on the remembered project when nothing is requested", () => {
    expect(selectWorkProject(projects, undefined, "env-b:project-a")).toEqual({
      project: second,
      unavailable: false,
    });
  });

  it("falls back to the first project when the remembered one is gone", () => {
    expect(selectWorkProject(projects, undefined, "env-c:project-a")).toEqual({
      project: first,
      unavailable: false,
    });
  });
});

describe("closing on merge", () => {
  it("offers the switch only where the server says the adapter can close", () => {
    const kinds = new Set(["github", "markdown"] as const);
    const can = { capabilities: { closeOnMerge: true } };
    const cannot = { capabilities: {} };
    expect(workCloseOnMerge({ kind: "github", kinds })?.offered).toBe(true);
    expect(workCloseOnMerge({ kind: "jira", kinds })).toBeNull();
    expect(workCloseOnMerge({ kind: "jira", kinds, source: can })?.offered).toBe(true);
    expect(workCloseOnMerge({ kind: "github", kinds, source: cannot })).toBeNull();
    expect(workCloseOnMerge({ kind: "code-quality", kinds, source: can })).toMatchObject({
      offered: false,
    });
    expect(workCloseOnMerge({ kind: "code-quality", kinds })?.text).toContain("next analysis");
    // A server that does not know the setting shows nothing, SonarQube's reason included.
    expect(workCloseOnMerge({ kind: "code-quality", kinds: new Set() })).toBeNull();
    expect(workCloseOnMerge({ kind: "github", kinds: new Set(), source: can })).toBeNull();
  });

  it("saves the switch without dropping what the source stores", () => {
    const source = {
      sourceId,
      projectId: ProjectId.make("p1"),
      label: "Sentry",
      version: 4,
      config: {
        kind: "sentry",
        baseUrl: "https://de.sentry.io",
        organization: "acme",
        projects: ["web"],
        query: "is:unresolved level:error",
        stripPathPrefix: "/app",
      },
    } as const;
    expect(workCloseOnMergeSave(source, true)).toEqual({
      sourceId,
      projectId: source.projectId,
      label: "Sentry",
      config: { ...source.config, closeOnMerge: true },
      expectedVersion: 4,
    });
    expect(
      workCloseOnMergeSave({ ...source, config: { ...source.config, closeOnMerge: true } }, false)
        ?.config,
    ).toEqual({ ...source.config, closeOnMerge: false });
    expect(
      workCloseOnMergeSave(
        {
          ...source,
          config: { kind: "code-quality", severities: [], softwareQualities: [], ruleKeys: [] },
        },
        true,
      ),
    ).toBeNull();
  });
});

describe("item template", () => {
  const source = {
    sourceId,
    projectId: ProjectId.make("p1"),
    label: "Board",
    version: 2,
    config: {
      kind: "jira",
      siteUrl: "https://acme.atlassian.net",
      projectKey: "ONE",
      email: "me@acme.test",
      label: "repo-a",
    },
  } as const;
  const templated = { ...source, config: { ...source.config, itemTemplate: "## Steps" } };

  it("saves a typed template, keeping the rest, and clears it with a blank one", () => {
    expect(workItemTemplateDraft(source)).toBe("");
    expect(workItemTemplateSave(source, "## Steps")).toEqual({
      sourceId,
      projectId: source.projectId,
      label: "Board",
      config: { ...source.config, itemTemplate: "## Steps" },
      expectedVersion: 2,
    });
    expect(workItemTemplateSave(templated, "## Steps")).toBeNull();
    expect(workItemTemplateSave(source, "  ")).toBeNull();
    expect(workItemTemplateSave(templated, " \n")?.config).toEqual({
      ...source.config,
      itemTemplate: "",
    });
  });

  it("has no template for a Sentry source", () => {
    const sentry = {
      ...source,
      config: {
        kind: "sentry",
        baseUrl: "https://sentry.io",
        organization: "a",
        projects: ["w"],
        query: "is:unresolved",
      },
    } as const;
    expect(workItemTemplateDraft(sentry)).toBeNull();
    expect(workItemTemplateSave(sentry, "## Steps")).toBeNull();
  });

  it("starts a new item's description as the template until the owner types", () => {
    expect(workNewItemBody(null, templated)).toBe("## Steps");
    expect(workNewItemBody(null, source)).toBe("");
    expect(workNewItemBody(null, undefined)).toBe("");
    expect(workNewItemBody("Mine", templated)).toBe("Mine");
    expect(workNewItemBody("", templated)).toBe("");
  });
});

describe("workListPhase", () => {
  const settled = { sourcesFailed: false, listsWaiting: false, itemCount: 0 };

  it("is loading while the sources are unread, never empty or without sources", () => {
    expect(workListPhase({ ...settled, sourcesRead: false, sourceCount: 0 })).toBe("loading");
  });

  it("says no sources once the read answers with none", () => {
    expect(workListPhase({ ...settled, sourcesRead: true, sourceCount: 0 })).toBe("no-sources");
  });

  it("is empty once the sources are read and their lists settle with no items", () => {
    expect(workListPhase({ ...settled, sourcesRead: true, sourceCount: 2 })).toBe("empty");
  });

  it("is loading while the lists are read, and lists items as soon as there are some", () => {
    const read = { ...settled, sourcesRead: true, sourceCount: 1 };
    expect(workListPhase({ ...read, listsWaiting: true })).toBe("loading");
    expect(workListPhase({ ...read, listsWaiting: true, itemCount: 3 })).toBe("items");
  });

  it("leaves a failed sources read to the list area rather than loading forever", () => {
    expect(
      workListPhase({ ...settled, sourcesRead: false, sourcesFailed: true, sourceCount: 0 }),
    ).toBe("empty");
  });
});

describe("workFilterSources", () => {
  const source = (label: string, people: boolean, filters?: ReadonlyArray<WorkListFilter>) => ({
    label,
    capabilities: { people, ...(filters === undefined ? {} : { filters }) } as never,
  });
  const jira = source("jira", true, ["assignee", "type", "status"]);
  const github = source("github", true, ["assignee"]);
  const markdown = source("markdown", false, ["assignee"]);
  const sentry = source("sentry", true);
  const all = [jira, github, markdown, sentry];
  const labels = (sources: ReadonlyArray<{ readonly label: string }>) =>
    sources.map((entry) => entry.label);

  it("keeps only the sources that apply every filter asked for", () => {
    expect(labels(workFilterSources(all, false))).toEqual(["jira", "github", "markdown", "sentry"]);
    expect(labels(workFilterSources(all, true))).toEqual(["jira", "github", "sentry"]);
    expect(labels(workFilterSources(all, false, ["assignee"]))).toEqual([
      "jira",
      "github",
      "markdown",
    ]);
    expect(labels(workFilterSources(all, false, ["assignee", "type"]))).toEqual(["jira"]);
  });

  it("offers a source's filters only on a server that serves them", () => {
    expect(workSourceListFilters({ features: new Set(["items.filters"]) }, jira)).toEqual([
      "assignee",
      "type",
      "status",
    ]);
    expect(workSourceListFilters({ features: new Set() }, jira)).toEqual([]);
    expect(workSourceListFilters({ features: new Set(["items.filters"]) }, sentry)).toEqual([]);
  });
});

describe("workEmptyState", () => {
  it("names no clause for a person, type or status filter, whose chips say what is applied", () => {
    expect(
      workEmptyState({ view: "ready", labels: [], assignedToMe: false, narrowed: true }),
    ).toEqual({
      title: "No items match these filters",
      detail: "Nothing the applied filters match is in Ready.",
      action: "clear-filters",
    });
  });

  const none = { labels: [], assignedToMe: false };

  it("names a label or assignee filter before the view, and offers to clear it", () => {
    expect(
      workEmptyState({ view: "ready", labels: ["auth", "urgent"], assignedToMe: true, term: "x" }),
    ).toEqual({
      title: "No items match these filters",
      detail: "Nothing matching “x”, labelled auth and urgent, assigned to you is in Ready.",
      action: "clear-filters",
    });
    expect(workEmptyState({ view: "all", labels: [], assignedToMe: true }).action).toBe(
      "clear-filters",
    );
  });

  it("offers to clear a search that is the only thing narrowing the list", () => {
    const state = workEmptyState({ ...none, view: "ready", term: `  ${"long ".repeat(20)}` });
    expect(state.action).toBe("clear-search");
    expect(state.title.length).toBeLessThan(80);
  });

  it("says what a view holds, and leads out of every view but All", () => {
    expect(workEmptyState({ ...none, view: "ready" })).toEqual({
      title: "Nothing in Ready",
      detail:
        "Ready shows unblocked to-do items that nobody is working on and that have no result waiting on you.",
      action: "show-all",
    });
    expect(workEmptyState({ ...none, view: "all", term: " " })).toMatchObject({
      title: "No items",
      action: null,
    });
  });
});

describe("workSearchFirst", () => {
  const entries = [{ key: "fd-w6r3hd" }, { key: "fd-aaaaaa" }, { key: "fd-g4t9wr" }];
  const keyOf = (entry: { readonly key: string }) => entry.key;

  it("puts the item whose key the search names first, in any case, and keeps the rest in order", () => {
    expect(workSearchFirst(entries, " FD-G4T9WR ", keyOf).map(keyOf)).toEqual([
      "fd-g4t9wr",
      "fd-w6r3hd",
      "fd-aaaaaa",
    ]);
  });

  it("keeps the order when no key equals the search", () => {
    expect(workSearchFirst(entries, "fd-g4t", keyOf).map(keyOf)).toEqual(entries.map(keyOf));
    expect(workSearchFirst(entries, undefined, keyOf).map(keyOf)).toEqual(entries.map(keyOf));
  });
});

describe("workSearchMention", () => {
  const item = { key: "fd-w6r3hd", title: "Newer", labels: ["work"] };

  it("names a key-shaped search the row was found by only through its body", () => {
    expect(workSearchMention(item, "fd-g4t9wr")).toBe("fd-g4t9wr");
    expect(workSearchMention(item, " FD-G4T9WR ")).toBe("FD-G4T9WR");
  });

  it("names nothing when the key, title or a label matches, or the search is not a key", () => {
    expect(workSearchMention(item, "FD-W6R3HD")).toBeNull();
    expect(workSearchMention({ ...item, title: "After fd-g4t9wr" }, "fd-g4t9wr")).toBeNull();
    expect(workSearchMention({ ...item, labels: ["fd-g4t9wr"] }, "fd-g4t9wr")).toBeNull();
    expect(workSearchMention(item, "fd-g4t")).toBeNull();
    expect(workSearchMention(item, "review threads")).toBeNull();
    expect(workSearchMention(item, undefined)).toBeNull();
  });
});

describe("a Work row's one badge", () => {
  const at = "2026-12-05T10:00:00.000Z";

  it("reads a merged delivery's held result as Merged, a thread's finished result as before", () => {
    const label = (...args: Parameters<typeof workItemSignalLabel>) =>
      mFallback(workItemSignalLabel(...args));
    expect(label("finished", { held: { ended: "delivery", outcome: "finished", at } })).toBe(
      "Merged",
    );
    expect(label("finished", { held: { ended: "thread", outcome: "finished", at } })).toBe(
      "Finished, review",
    );
    expect(label("finished", {})).toBe("Finished, review");
  });

  const item = (status: "todo" | "in_progress" | "done", nativeStatus: string | null = null) => ({
    status,
    nativeStatus: nativeStatus === null ? null : { id: "s", name: nativeStatus },
  });

  it("leaves the status badge to the group headers and the Ready and Done tabs", () => {
    for (const view of ["all", "active"] as const) {
      expect(workRowShowsStatus({ view, grouped: true, item: item("in_progress") })).toBe(false);
      expect(workRowShowsStatus({ view, grouped: false, item: item("in_progress") })).toBe(true);
    }
    expect(workRowShowsStatus({ view: "ready", grouped: false, item: item("todo") })).toBe(false);
    expect(workRowShowsStatus({ view: "done", grouped: false, item: item("done") })).toBe(false);
  });

  it("shows a status the source names in its own words, and not one it names as the default", () => {
    const grouped = { view: "all", grouped: true } as const;
    expect(workRowShowsStatus({ ...grouped, item: item("todo", "Backlog") })).toBe(true);
    expect(
      workRowShowsStatus({ view: "ready", grouped: false, item: item("todo", "Triage") }),
    ).toBe(true);
    expect(workRowShowsStatus({ ...grouped, item: item("in_progress", "In Progress") })).toBe(
      false,
    );
    expect(workRowShowsStatus({ ...grouped, item: item("done", "  done ") })).toBe(false);
  });
});

describe("workRowMeta", () => {
  const item = {
    priority: "high",
    labels: ["Tasks", "autopilot", "ui"],
    assignee: null,
  } as const;
  const text = (parts: ReturnType<typeof workRowMeta>) =>
    parts.map((part) => (part.kind === "priority" ? `priority:${part.priority}` : part.text));

  it("names the source only when the project lists more than one", () => {
    const meta = (sourceCount: number) =>
      text(workRowMeta({ item, sourceLabel: "Tasks", sourceCount, ownedLabels: [] }));
    expect(meta(1)).toEqual(["priority:high", "Tasks, autopilot, ui"]);
    expect(meta(2)).toEqual(["Tasks", "priority:high", "Tasks, autopilot, ui"]);
  });

  it("leaves out the label another feature owns", () => {
    expect(workShownLabels(item.labels, ["autopilot"])).toEqual(["Tasks", "ui"]);
    expect(workShownLabels(["autopilot"], ["autopilot"])).toEqual([]);
    expect(
      text(
        workRowMeta({
          item: { ...item, labels: ["autopilot"] },
          sourceLabel: "Tasks",
          sourceCount: 1,
          ownedLabels: ["autopilot"],
        }),
      ),
    ).toEqual(["priority:high"]);
  });

  it("leads with the queue place, then the line of a delivery waiting on the owner", () => {
    expect(
      text(
        workRowMeta({
          item: { ...item, priority: null, assignee: { id: "a", label: "Ann" } },
          sourceLabel: "Tasks",
          sourceCount: 2,
          ownedLabels: ["autopilot"],
          place: "Next",
          line: "PR #12 · checks passed",
        }),
      ),
    ).toEqual(["Next", "PR #12 · checks passed", "Tasks", "Tasks, ui", "Ann"]);
  });

  it("shows the search a row was found by in place of its labels", () => {
    expect(
      text(
        workRowMeta({
          item,
          sourceLabel: "Tasks",
          sourceCount: 1,
          ownedLabels: ["autopilot"],
          mention: "fd-abc123",
        }),
      ),
    ).toEqual(["priority:high", "mentions fd-abc123"]);
  });

  it("shows an item's fix versions after its labels", () => {
    expect(
      text(
        workRowMeta({
          item: { ...item, fixVersions: ["1.4", "1.5"], assignee: { id: "a", label: "Ann" } },
          sourceLabel: "PROJ",
          sourceCount: 1,
          ownedLabels: ["autopilot"],
        }),
      ),
    ).toEqual(["priority:high", "Tasks, ui", "1.4, 1.5", "Ann"]);
  });
});

const decodeSaveInput = Schema.decodeSync(WorkSourceSaveInput);

describe("WORK_DEFAULT_MARKDOWN_SOURCE", () => {
  it("saves the .foredeck/work folder as Tasks, marking items in progress on start", () => {
    const input = decodeSaveInput({
      projectId: ProjectId.make("project-a"),
      ...WORK_DEFAULT_MARKDOWN_SOURCE,
    });
    expect(input).toEqual({
      projectId: "project-a",
      label: "Tasks",
      config: { kind: "markdown", directory: ".foredeck/work", autoStart: true },
    });
  });
});

describe("workItemKeyLabel", () => {
  it("shows a tracker's own type beside the key, and the key alone without one", () => {
    expect(workItemKeyLabel({ key: "PROJ-12", nativeType: { id: "10000", name: "Epic" } })).toBe(
      "PROJ-12 · Epic",
    );
    expect(workItemKeyLabel({ key: "fd-7k3qa2" })).toBe("fd-7k3qa2");
  });
});

describe("workWaitsOnLabel", () => {
  const keyOf = (blocker: { readonly itemId: string }) =>
    ({ "id-b": "fd-b", "id-c": "fd-c" })[blocker.itemId];
  const held = (blockers: ReadonlyArray<string>, blocked = true) => ({
    ref,
    blocked,
    blockedBy: blockers.map((id) => WorkItemId.make(id)),
  });

  it("names the one blocker by its key", () => {
    expect(workWaitsOnLabel(held(["id-b"]), keyOf)).toBe("waits on fd-b");
  });

  it("names the first blocker it can name and counts the others", () => {
    expect(workWaitsOnLabel(held(["id-a", "id-b", "id-c"]), keyOf)).toBe(
      "waits on fd-b and 2 more",
    );
  });

  it("falls back to a blocker's id when no key is known for it", () => {
    expect(workWaitsOnLabel(held(["id-z"]), keyOf)).toBe("waits on id-z");
  });

  it("says nothing of an item no open blocker holds", () => {
    expect(workWaitsOnLabel(held(["id-b"], false), keyOf)).toBeUndefined();
    expect(workWaitsOnLabel(held([]), keyOf)).toBeUndefined();
  });
});
