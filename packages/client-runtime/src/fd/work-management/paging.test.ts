import { describe, expect, it } from "@effect/vitest";
import {
  WorkItemId,
  type WorkItemSummary,
  type WorkListResult,
  type WorkManagementFeature,
  WorkNativeStatus,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";

import { itemInView, workListGroup, workListGroups } from "./model.ts";
import {
  collectWorkPages,
  refreshWork,
  shouldAutoLoadOpenWorkPage,
  shouldAutoLoadWorkPage,
  WORK_AUTO_PAGE_LIMIT,
  workGroupedReads,
  workItemMatchesSearch,
  workListsUnknownStatus,
  workListsUnread,
  workLocalSearch,
  workPageLimit,
  workViewStatuses,
} from "./paging.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const item = (id: string, overrides: Partial<WorkItemSummary> = {}): WorkItemSummary => ({
  ref: { sourceId, itemId: WorkItemId.make(id) },
  kind: "markdown",
  key: id,
  title: `Item ${id}`,
  status: "todo",
  nativeStatus: null,
  blocked: false,
  priority: null,
  labels: [],
  assignee: null,
  parent: null,
  blockedBy: [],
  url: null,
  updatedAt: null,
  revision: "r1",
  invalid: null,
  ...overrides,
});

/** A fake server: pages of the given items, `size` per page, cursors as offsets. */
const pagedServer = (all: ReadonlyArray<WorkItemSummary>, size: number) => {
  const requested: Array<string | undefined> = [];
  const read = (cursor: string | undefined) => {
    requested.push(cursor);
    const start = cursor === undefined ? 0 : Number(cursor);
    const value: WorkListResult = {
      items: all.slice(start, start + size),
      nextCursor: start + size < all.length ? String(start + size) : null,
      stale: false,
    };
    return AsyncResult.success(value);
  };
  return { read, requested };
};

describe("collectWorkPages", () => {
  it("follows cursors up to the requested page count and reports where to continue", () => {
    const all = Array.from({ length: 7 }, (_, index) => item(`fd-${index}`));
    const server = pagedServer(all, 3);
    const first = collectWorkPages(1, server.read);
    expect(first.items.map((entry) => entry.key)).toEqual(["fd-0", "fd-1", "fd-2"]);
    expect(first.nextCursor).toBe("3");

    const all3 = collectWorkPages(3, pagedServer(all, 3).read);
    expect(all3.items).toHaveLength(7);
    expect(all3.nextCursor).toBeNull();
    // Asking for more pages than exist stops at the end.
    const server5 = pagedServer(all, 3);
    collectWorkPages(5, server5.read);
    expect(server5.requested).toEqual([undefined, "3", "6"]);
  });

  it("stops at a page still loading and offers no cursor until it arrives", () => {
    const pages = collectWorkPages(2, (cursor) =>
      cursor === undefined
        ? AsyncResult.success({ items: [item("fd-a")], nextCursor: "1", stale: false })
        : AsyncResult.initial(true),
    );
    expect(pages.items.map((entry) => entry.key)).toEqual(["fd-a"]);
    expect(pages.waiting).toBe(true);
    expect(pages.nextCursor).toBeNull();
  });

  it("keeps an item that moved between pages once", () => {
    const pages = collectWorkPages(2, (cursor) =>
      AsyncResult.success({
        items: cursor === undefined ? [item("fd-a"), item("fd-b")] : [item("fd-b"), item("fd-c")],
        nextCursor: cursor === undefined ? "2" : null,
        stale: cursor !== undefined,
      }),
    );
    expect(pages.items.map((entry) => entry.key)).toEqual(["fd-a", "fd-b", "fd-c"]);
    expect(pages.stale).toBe(true);
  });

  it("finds Ready items that only exist on later pages", () => {
    // The first two pages hold only blocked todos, which the Ready view filters out locally.
    const all = [
      ...Array.from({ length: 100 }, (_, index) => item(`blocked-${index}`, { blocked: true })),
      ...Array.from({ length: 30 }, (_, index) => item(`ready-${index}`)),
    ];
    const server = pagedServer(all, 50);
    let pageCount = 1;
    let visible = 0;
    for (;;) {
      const pages = collectWorkPages(pageCount, server.read);
      visible = pages.items.filter((entry) => itemInView("ready", entry, [])).length;
      if (
        !shouldAutoLoadWorkPage({
          visible,
          hasMore: pages.nextCursor !== null,
          waiting: pages.waiting,
          pageCount,
        })
      ) {
        break;
      }
      pageCount += 1;
    }
    expect(pageCount).toBe(3);
    expect(visible).toBe(30);
  });

  it("stops fetching by itself after its page budget", () => {
    expect(
      shouldAutoLoadWorkPage({
        visible: 0,
        hasMore: true,
        waiting: false,
        pageCount: WORK_AUTO_PAGE_LIMIT,
      }),
    ).toBe(false);
    expect(shouldAutoLoadWorkPage({ visible: 0, hasMore: true, waiting: true, pageCount: 1 })).toBe(
      false,
    );
    expect(
      shouldAutoLoadWorkPage({ visible: 0, hasMore: false, waiting: false, pageCount: 1 }),
    ).toBe(false);
  });

  it("asks the server for todo only in Ready and sizes pages per source kind", () => {
    expect(workViewStatuses("ready", true)).toEqual(["todo"]);
    expect(workViewStatuses("all", true)).toBeUndefined();
    // Active never shows a done or cancelled item, so it reads no closed page.
    expect(workViewStatuses("active", true)).toEqual(["todo", "in_progress", "unknown"]);
    expect(workPageLimit("markdown")).toBe(100);
    expect(workPageLimit("jira")).toBe(50);
  });
});

describe("the grouped views' two reads", () => {
  type Read = {
    readonly statuses: ReadonlyArray<string>;
    readonly search?: string | undefined;
    readonly pageCount: number;
  };
  /** A fake server honouring each read's statuses and search, newest update first. */
  const server = (all: ReadonlyArray<WorkItemSummary>, size: number) => {
    const reads: Array<{ readonly statuses: ReadonlyArray<string>; readonly cursor?: string }> = [];
    const pages = (read: Read) =>
      collectWorkPages(read.pageCount, (cursor) => {
        reads.push({ statuses: read.statuses, ...(cursor === undefined ? {} : { cursor }) });
        const matching = all.filter(
          (entry) =>
            read.statuses.includes(entry.status) &&
            (read.search === undefined || entry.title.includes(read.search)),
        );
        return pagedServer(matching, size).read(cursor);
      });
    return { pages, reads };
  };
  /** The open read paged as the list pages it: by itself, until it reaches the end or the budget. */
  const readOpen = (
    pages: (read: Read) => ReturnType<typeof collectWorkPages>,
    base: { readonly search?: string },
  ) => {
    let openPages = 1;
    for (;;) {
      const read = workGroupedReads(base, "all", {
        openPages,
        closedPages: 0,
        listsUnknown: true,
      }).open;
      const result = pages(read);
      if (
        !shouldAutoLoadOpenWorkPage({
          hasMore: result.nextCursor !== null,
          waiting: result.waiting,
          pageCount: openPages,
        })
      ) {
        return { result, openPages };
      }
      openPages += 1;
    }
  };
  // 150 done items updated after 8 open ones, on 100-item Markdown pages.
  const backlog = [
    ...Array.from({ length: 150 }, (_, index) => item(`done-${index}`, { status: "done" })),
    ...Array.from({ length: 8 }, (_, index) =>
      item(`open-${index}`, { status: index % 2 === 0 ? "todo" : "in_progress" }),
    ),
  ];

  it("lists every open item and no done one until Done is opened", () => {
    const fake = server(backlog, 100);
    const { result } = readOpen(fake.pages, {});
    expect(result.items.map((entry) => entry.key)).toEqual(
      Array.from({ length: 8 }, (_, index) => `open-${index}`),
    );
    expect(result.nextCursor).toBeNull();
    expect(fake.reads.every((read) => !read.statuses.includes("done"))).toBe(true);
    // Every open item lands under an open header.
    expect(
      workListGroups(result.items, (entry) => workListGroup(entry, null, null)).map(
        ({ group, entries }) => [group, entries.length],
      ),
    ).toEqual([
      ["in-progress", 4],
      ["not-started", 4],
    ]);

    expect(
      workGroupedReads({}, "all", { openPages: 1, closedPages: 0, listsUnknown: true }).closed,
    ).toBeNull();
    const closed = workGroupedReads({}, "all", {
      openPages: 1,
      closedPages: 1,
      listsUnknown: true,
    }).closed!;
    expect(closed.statuses).toEqual(["done", "cancelled"]);
    const done = fake.pages(closed);
    expect(done.items).toHaveLength(100);
    expect(done.items.every((entry) => entry.status === "done")).toBe(true);
    expect(done.nextCursor).not.toBeNull();
  });

  it("lists an item whose status cannot be read in the open read, never the closed one", () => {
    // An invalid task file reads as `unknown`: still open, and listed so it can be fixed.
    const fake = server([...backlog, item("broken", { status: "unknown", title: "broken" })], 100);
    const { result } = readOpen(fake.pages, {});
    expect(result.items.map((entry) => entry.key)).toContain("broken");
    expect(
      workListGroup(
        result.items.find((entry) => entry.key === "broken")!,
        null,
        null,
      ),
    ).toBe("not-started");
    const closed = workGroupedReads({}, "all", {
      openPages: 1,
      closedPages: 2,
      listsUnknown: true,
    }).closed!;
    expect(fake.pages(closed).items.map((entry) => entry.key)).not.toContain("broken");
  });

  it("names `unknown` only to a server that advertises it, which older ones would refuse", () => {
    // What a server from before the feature decodes a list's statuses with.
    const olderServer = Schema.decodeUnknownSync(Schema.Array(WorkNativeStatus));
    const older = { features: new Set<WorkManagementFeature>(["sources", "items.write"]) };
    const current = { features: new Set<WorkManagementFeature>(["items.unknown-status"]) };
    expect(workListsUnknownStatus(undefined)).toBe(false);
    expect(workListsUnknownStatus(older)).toBe(false);
    expect(workListsUnknownStatus(current)).toBe(true);

    const listsUnknown = workListsUnknownStatus(older);
    const reads = workGroupedReads({}, "all", { openPages: 1, closedPages: 1, listsUnknown });
    expect(reads.open.statuses).toEqual(["todo", "in_progress"]);
    expect(workViewStatuses("active", listsUnknown)).toEqual(["todo", "in_progress"]);
    for (const statuses of [
      reads.open.statuses,
      reads.closed!.statuses,
      workViewStatuses("active", listsUnknown),
      workViewStatuses("ready", listsUnknown),
      workViewStatuses("done", listsUnknown),
    ]) {
      expect(() => olderServer(statuses)).not.toThrow();
    }
    const newer = workGroupedReads({}, "all", {
      openPages: 1,
      closedPages: 0,
      listsUnknown: workListsUnknownStatus(current),
    });
    expect(newer.open.statuses).toEqual(["todo", "in_progress", "unknown"]);
    expect(() => olderServer(newer.open.statuses)).toThrow();
  });

  it("never reads closed pages for Active, which shows none", () => {
    const reads = workGroupedReads({}, "active", {
      openPages: 1,
      closedPages: 3,
      listsUnknown: true,
    });
    expect(reads.open.statuses).toEqual(["todo", "in_progress", "unknown"]);
    expect(reads.closed).toBeNull();
  });

  it("stops the open read at its page budget and reports that more exist", () => {
    const fake = server(
      Array.from({ length: 12 }, (_, index) => item(`open-${index}`)),
      2,
    );
    const { result, openPages } = readOpen(fake.pages, {});
    expect(openPages).toBe(WORK_AUTO_PAGE_LIMIT);
    expect(result.items).toHaveLength(10);
    expect(result.nextCursor).not.toBeNull();
  });

  it("narrows both reads by the same filter", () => {
    const fake = server(
      [
        item("done-match", { status: "done", title: "sync done" }),
        item("done-other", { status: "cancelled" }),
        item("open-match", { title: "sync open" }),
        item("open-other", { status: "in_progress" }),
      ],
      100,
    );
    const base = { search: "sync", labels: ["auth"], assignee: "me" as const };
    const reads = workGroupedReads(base, "all", {
      openPages: 1,
      closedPages: 1,
      listsUnknown: true,
    });
    expect(reads.open).toMatchObject(base);
    expect(reads.closed).toMatchObject(base);
    expect(fake.pages(reads.open).items.map((entry) => entry.key)).toEqual(["open-match"]);
    expect(fake.pages(reads.closed!).items.map((entry) => entry.key)).toEqual(["done-match"]);
  });
});

describe("refreshWork", () => {
  it("leaves the refetch to the refresh subscription once the server refreshed", async () => {
    const calls: Array<string> = [];
    const refreshed = await refreshWork({
      requestServerRefresh: async () => {
        calls.push("server");
        return { _tag: "Success" };
      },
      refreshQueries: () => calls.push("queries"),
    });
    expect(refreshed).toBe(true);
    expect(calls).toEqual(["server"]);
  });

  it("still refreshes the queries when the server refresh fails", async () => {
    const calls: Array<string> = [];
    const refreshed = await refreshWork({
      requestServerRefresh: async () => ({ _tag: "Failure" }),
      refreshQueries: () => calls.push("queries"),
    });
    expect(refreshed).toBe(false);
    expect(calls).toEqual(["queries"]);
  });
});

describe("a search narrowed on the client", () => {
  const pages = (items: ReadonlyArray<WorkItemSummary>, patch: object = {}) => ({
    sourceId,
    pages: {
      items,
      nextCursor: "next",
      waiting: false,
      failed: false,
      stale: false,
      updatedAt: 5,
      ...patch,
    },
  });

  it("matches a key, title or label, ignoring case, and everything with no search", () => {
    const entry = item("fd-abc123", { title: "Fix the Login form", labels: ["Docs"] });
    expect(workItemMatchesSearch(entry, "FD-ABC")).toBe(true);
    expect(workItemMatchesSearch(entry, "login")).toBe(true);
    expect(workItemMatchesSearch(entry, "docs")).toBe(true);
    expect(workItemMatchesSearch(entry, "board")).toBe(false);
    expect(workItemMatchesSearch(entry, undefined)).toBe(true);
    expect(workItemMatchesSearch(entry, "  ")).toBe(true);
  });

  it("keeps the matching rows, waiting, with no further page", () => {
    const [narrowed] = workLocalSearch(
      [pages([item("a", { title: "Login" }), item("b", { title: "Guide" })])],
      "login",
    );
    expect(narrowed!.pages.items.map((entry) => entry.key)).toEqual(["a"]);
    expect(narrowed!.pages).toMatchObject({ waiting: true, nextCursor: null, updatedAt: 5 });
  });

  it("is unread only while a read is out with no rows to draw", () => {
    expect(workListsUnread([pages([], { waiting: true })])).toBe(true);
    expect(workListsUnread([pages([item("a")], { waiting: true })])).toBe(false);
    expect(workListsUnread([pages([])])).toBe(false);
    expect(workListsUnread([])).toBe(false);
  });
});
