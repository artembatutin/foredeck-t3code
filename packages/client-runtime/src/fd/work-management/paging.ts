import type {
  WorkItemSummary,
  WorkListResult,
  WorkListStatus,
  WorkSourceKind,
} from "@t3tools/contracts/fd/work-management";
import {
  type WorkManagementSupport,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import type { WorkView } from "./model.ts";

/**
 * Paging rules for Work lists, shared by web and mobile. A list is one query per page; page `n`
 * needs page `n - 1`'s cursor, so pages are read in order and the chain stops at the first page
 * that has not arrived yet.
 */

/** The page size a source serves: Markdown pages hold up to 100 items, remote pages 50. */
export const workPageLimit = (kind: WorkSourceKind): number => (kind === "markdown" ? 100 : 50);

/**
 * Whether an environment's list filter takes `unknown`. A server from before it refuses a list
 * that names the status, so only an advertised feature adds it.
 */
export const workListsUnknownStatus = (
  support: Pick<WorkManagementSupport, "features"> | undefined,
): boolean => support?.features.has("items.unknown-status") === true;

/**
 * The statuses of items still to finish, which the grouped views read first and to their end.
 * `unknown` is open too: an item whose status cannot be read stays listed so it can be fixed.
 */
const workOpenStatuses = (listsUnknown: boolean): ReadonlyArray<WorkListStatus> =>
  listsUnknown ? ["todo", "in_progress", "unknown"] : ["todo", "in_progress"];
/** The statuses under Done, read only once the owner unfolds it. */
const WORK_CLOSED_STATUSES: ReadonlyArray<WorkListStatus> = ["done", "cancelled"];

/**
 * The statuses a flat list asks the server for. Ready pushes `todo` down so a backlog of finished
 * or in-progress items cannot fill whole pages with nothing Ready; blocked and open-thread
 * filtering stay on the client because they depend on links and live thread state. Active reads
 * only the open statuses, which it alone shows; All reads every status.
 */
export const workViewStatuses = (
  view: WorkView,
  listsUnknown: boolean,
): ReadonlyArray<WorkListStatus> | undefined => {
  switch (view) {
    case "ready":
      return ["todo"];
    case "done":
      return WORK_CLOSED_STATUSES;
    case "active":
      return workOpenStatuses(listsUnknown);
    case "all":
      return undefined;
  }
};

/**
 * The two reads of a grouped view (All, Active), each carrying the same search and filters. Open
 * is read first and paged to its end, so every open group is complete however many done items
 * are newer; closed is read only for All, and only once Done is unfolded (`closedPages > 0`).
 */
export const workGroupedReads = <Base extends object>(
  base: Base,
  view: WorkView,
  paging: {
    readonly openPages: number;
    readonly closedPages: number;
    /** From `workListsUnknownStatus`. */
    readonly listsUnknown: boolean;
  },
): {
  readonly open: Base & {
    readonly statuses: ReadonlyArray<WorkListStatus>;
    readonly pageCount: number;
  };
  readonly closed:
    | (Base & { readonly statuses: ReadonlyArray<WorkListStatus>; readonly pageCount: number })
    | null;
} => ({
  open: {
    ...base,
    statuses: workOpenStatuses(paging.listsUnknown),
    pageCount: Math.max(1, paging.openPages),
  },
  closed:
    view === "all" && paging.closedPages > 0
      ? { ...base, statuses: WORK_CLOSED_STATUSES, pageCount: paging.closedPages }
      : null,
});

/** One source's pages, accumulated. */
export interface WorkSourcePages {
  readonly items: ReadonlyArray<WorkItemSummary>;
  /** Where the next page starts; null at the end or while a requested page is still loading. */
  readonly nextCursor: string | null;
  readonly waiting: boolean;
  readonly failed: boolean;
  readonly stale: boolean;
  /** When the newest loaded page last succeeded, for "Refreshed at". */
  readonly updatedAt: number;
}

/**
 * Reads up to `pageCount` pages through `readPage` and merges them. Items repeated across pages
 * (an item that moved while paging) keep their first position.
 */
export function collectWorkPages<E>(
  pageCount: number,
  readPage: (cursor: string | undefined) => AsyncResult.AsyncResult<WorkListResult, E>,
): WorkSourcePages {
  const items: Array<WorkItemSummary> = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let nextCursor: string | null = null;
  let waiting = false;
  let failed = false;
  let stale = false;
  let updatedAt = 0;
  for (let page = 0; page < Math.max(1, pageCount); page += 1) {
    const result = readPage(cursor);
    if (result._tag === "Initial" || result.waiting) waiting = true;
    if (result._tag === "Failure") failed = true;
    if (result._tag === "Success") updatedAt = Math.max(updatedAt, result.timestamp);
    const value = Option.getOrUndefined(AsyncResult.value(result));
    if (value === undefined) {
      nextCursor = null;
      break;
    }
    for (const item of value.items) {
      const key = workItemRefString(item.ref);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    stale = stale || value.stale;
    nextCursor = value.nextCursor;
    if (nextCursor === null) break;
    cursor = nextCursor;
  }
  return { items, nextCursor, waiting, failed, stale, updatedAt };
}

/** A read is out for some source, over rows already drawn or not: the refresh control turns. */
export const workListsWaiting = (lists: ReadonlyArray<{ readonly pages: WorkSourcePages }>) =>
  lists.some(({ pages }) => pages.waiting);

/** Nothing of a list is read yet: a read is out and no source has rows to draw. */
export const workListsUnread = (lists: ReadonlyArray<{ readonly pages: WorkSourcePages }>) =>
  lists.some(({ pages }) => pages.waiting) && lists.every(({ pages }) => pages.items.length === 0);

/** Whether an item's key, title or one of its labels holds a search, ignoring case. */
export const workItemMatchesSearch = (
  item: Pick<WorkItemSummary, "key" | "title" | "labels">,
  term: string | undefined,
): boolean => {
  const wanted = term?.trim().toLowerCase() ?? "";
  if (wanted === "") return true;
  const holds = (text: string) => text.toLowerCase().includes(wanted);
  return holds(item.key) || holds(item.title) || item.labels.some(holds);
};

/**
 * Rows already loaded, narrowed on the client to a new search while the server's read of it is
 * out. They read as waiting, with no further page, until the server's answer replaces them.
 */
export const workLocalSearch = <List extends { readonly pages: WorkSourcePages }>(
  lists: ReadonlyArray<List>,
  term: string | undefined,
): Array<List> =>
  lists.map((list) => ({
    ...list,
    pages: {
      ...list.pages,
      items: list.pages.items.filter((item) => workItemMatchesSearch(item, term)),
      nextCursor: null,
      waiting: true,
    },
  }));

/** How many items a filtered view tries to show before it stops fetching pages by itself. */
const WORK_WANTED_VISIBLE = 25;
/** The most pages a view fetches without being asked; past it the owner taps Load more. */
export const WORK_AUTO_PAGE_LIMIT = 5;

/**
 * Whether a view should fetch another page on its own: the client-side filter left it short,
 * more pages exist, nothing is in flight, and it has not already fetched its automatic budget.
 */
export const shouldAutoLoadWorkPage = (input: {
  readonly visible: number;
  readonly hasMore: boolean;
  readonly waiting: boolean;
  readonly pageCount: number;
}): boolean =>
  input.hasMore &&
  !input.waiting &&
  input.visible < WORK_WANTED_VISIBLE &&
  input.pageCount < WORK_AUTO_PAGE_LIMIT;

/**
 * Whether a grouped view's open read should fetch another page on its own: it reads to its end,
 * one page at a time, within the same automatic budget filtered views use.
 */
export const shouldAutoLoadOpenWorkPage = (input: {
  readonly hasMore: boolean;
  readonly waiting: boolean;
  readonly pageCount: number;
}): boolean => input.hasMore && !input.waiting && input.pageCount < WORK_AUTO_PAGE_LIMIT;

/**
 * An explicit refresh: the server drops its cached reads and every client refetches through the
 * refresh subscription; this client refetches itself only when the server could not be asked.
 * Automatic refreshes must not use this: dropping server caches refetches every list everywhere.
 * Resolves whether the server refresh worked.
 */
export async function refreshWork(input: {
  readonly requestServerRefresh: () => Promise<{ readonly _tag: "Success" | "Failure" }>;
  readonly refreshQueries: () => void;
}): Promise<boolean> {
  let refreshed = false;
  try {
    refreshed = (await input.requestServerRefresh())._tag === "Success";
  } finally {
    if (!refreshed) input.refreshQueries();
  }
  return refreshed;
}
