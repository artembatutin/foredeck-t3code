import { FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import type { WorkSource, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  type WorkPagedListInput,
  type WorkPagedSource,
  type WorkSourcePages,
  workListsUnread,
} from "../work-management/index.ts";

import type { FactoryUpNextProject } from "./upNextList.ts";

/** What the open items of projects with nothing running or queued wait for. */
export interface FactoryIdleCounts {
  readonly open: number;
  /** A source has a further page, so more items are open than counted. */
  readonly more: boolean;
  /** Held by an open blocker. */
  readonly waitOnItem: number;
  /** Not blocked, and labelled for its owner to act on. */
  readonly waitOnOwner: number;
}

/** Counted from each source's first page; the open count is the source's total where it gives one. */
export const factoryIdleCounts = (
  pages: ReadonlyArray<Pick<WorkSourcePages, "items" | "nextCursor" | "total">>,
): FactoryIdleCounts => {
  let open = 0;
  let more = false;
  let waitOnItem = 0;
  let waitOnOwner = 0;
  for (const page of pages) {
    open += page.total ?? page.items.length;
    more = more || (page.total === null && page.nextCursor !== null);
    for (const item of page.items) {
      if (item.blocked) waitOnItem += 1;
      else if (item.labels.includes(FACTORY_NEEDS_OWNER_LABEL)) waitOnOwner += 1;
    }
  }
  return { open, more, waitOnItem, waitOnOwner };
};

/**
 * Why nothing runs, after "Nothing running.": `11 open, none queued: 5 wait on another item.`,
 * leaving out a reason that counts none; null when nothing is open or the counts are unread.
 */
export const factoryIdleReason = (
  counts: FactoryIdleCounts | null,
  resolve: M = mSource,
): string | null => {
  if (counts === null || counts.open === 0) return null;
  const { waitOnItem, waitOnOwner } = counts;
  const reasons: Array<string> = [];
  if (waitOnItem > 0) {
    reasons.push(
      resolve(
        msg({
          context: "open work items held by another open item",
        })`${plural({ count: waitOnItem }, { one: part`${{ waitOnItem }} waits on another item`, other: part`${{ waitOnItem }} wait on another item` })}`,
      ),
    );
  }
  if (waitOnOwner > 0) {
    reasons.push(
      resolve(
        msg({
          context: "open work items waiting for the owner to act",
        })`${plural({ count: waitOnOwner }, { one: part`${{ waitOnOwner }} waits on you`, other: part`${{ waitOnOwner }} wait on you` })}`,
      ),
    );
  }
  const open = counts.more ? `${counts.open}+` : String(counts.open);
  return reasons.length === 0
    ? resolve(msg({ context: "work items; Factory runs none" })`${{ open }} open, none queued.`)
    : resolve(
        msg({
          context: "work items; Factory runs none, then why",
        })`${{ open }} open, none queued: ${{ reasons: reasons.join(", ") }}.`,
      );
};

/** What the idle counts read; each client passes its Work atoms. */
interface FactoryIdleSources {
  readonly sources: (query: {
    readonly environmentId: FactoryUpNextProject["environmentId"];
    readonly input: {
      readonly projectId: FactoryUpNextProject["projectId"];
      readonly includeDisconnected: boolean;
    };
  }) => Atom.Atom<
    AsyncResult.AsyncResult<{ readonly sources: ReadonlyArray<WorkSource> }, unknown>
  >;
  readonly pagedList: (input: WorkPagedListInput) => Atom.Atom<ReadonlyArray<WorkPagedSource>>;
}

/**
 * The given projects' open items counted by what they wait for, from the first page of each
 * source the Work list reads; null while a read is pending or failed, so nothing half-counted
 * shows. Read it only while nothing runs or is queued.
 */
export const createFactoryIdleAtoms = (read: FactoryIdleSources) => {
  const family = Atom.family((key: string) => {
    const projects = JSON.parse(key) as ReadonlyArray<FactoryUpNextProject>;
    return Atom.make((get): FactoryIdleCounts | null => {
      if (projects.length === 0) return null;
      const pages: Array<WorkSourcePages> = [];
      for (const { environmentId, projectId } of projects) {
        const sourceList = AsyncResult.value(
          get(read.sources({ environmentId, input: { projectId, includeDisconnected: false } })),
        );
        if (Option.isNone(sourceList)) return null;
        const sources = sourceList.value.sources.map(
          ({ sourceId, kind }): { sourceId: WorkSourceId; kind: WorkSource["kind"] } => ({
            sourceId,
            kind,
          }),
        );
        if (sources.length === 0) continue;
        const lists = get(
          read.pagedList({
            environmentId,
            sources,
            statuses: ["todo", "in_progress"],
            pageCount: 1,
          }),
        );
        if (workListsUnread(lists) || lists.some(({ pages }) => pages.failed)) return null;
        pages.push(...lists.map((list) => list.pages));
      }
      return factoryIdleCounts(pages);
    }).pipe(Atom.withLabel("factory:idle-counts"));
  });
  return (projects: ReadonlyArray<FactoryUpNextProject>) =>
    family(
      JSON.stringify(
        projects.map(({ environmentId, projectId }) => ({ environmentId, projectId })),
      ),
    );
};
