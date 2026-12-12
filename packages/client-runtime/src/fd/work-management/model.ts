import {
  AuthWorkReadScope,
  type EnvironmentId,
  type ProjectId,
  type ServerConfig,
  type ThreadId,
} from "@t3tools/contracts";
import {
  parseWorkItemRefString,
  type WorkItemDetail,
  type WorkItemRef,
  type WorkItemSummary,
  type WorkJiraMoveMoment,
  type WorkListFilter,
  type WorkManagementSupport,
  type WorkPerson,
  type WorkPriorityOption,
  type WorkSource,
  type WorkSourceKind,
  type WorkSourceSaveInput,
  type WorkStatus,
  workItemHeld,
  workItemRefString,
  workItemScopeChanged,
  workItemWaiting,
  workLinkWaiting,
  workManagementSupport,
  workSourceItemTemplate,
  type WorkHeldOutcome,
  type WorkThreadLink,
  type WorkWaitingKind,
} from "@t3tools/contracts/fd/work-management";
import * as Schema from "effect/Schema";
import { slugWithoutAiNames } from "@t3tools/shared/fd/publishedNames";
import { mFallback, msg, plural, part, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { scopedProjectKey, scopeProjectRef } from "../../environment/scoped.ts";
import { workPriorityPlace } from "./priority.ts";

/**
 * Pure Work presentation rules shared by web and mobile, so both surfaces agree on what Ready
 * means, what a linked thread is doing and how an item is handed to an agent.
 */

/** The Work an environment's server advertises, or undefined. */
export const workSupport = (
  serverConfig: Pick<ServerConfig, "environment"> | null | undefined,
): WorkManagementSupport | undefined =>
  serverConfig === null || serverConfig === undefined
    ? undefined
    : workManagementSupport(serverConfig.environment.capabilities);

/** The scope a session needs to see Work at all; without it the surfaces ask to re-pair. */
export const WORK_READ_SCOPE = AuthWorkReadScope;

/** The Markdown source the add-source forms start from and Work's empty state adds in one tap. */
export const WORK_DEFAULT_MARKDOWN_SOURCE = {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- the source's stored name, saved in English as the forms always have
  label: "Tasks",
  config: { kind: "markdown", directory: ".foredeck/work", autoStart: true },
} as const satisfies Pick<WorkSourceSaveInput, "label" | "config">;

/** The thread fields Work reads; the clients' thread shell satisfies it. */
export interface WorkThreadShell {
  readonly id: ThreadId;
  readonly title: string;
  readonly latestRun: { readonly status: string } | null;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly settledAt: string | null;
  readonly archivedAt: string | null;
}

const ACTIVE_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);

export type WorkRunState = "working" | "needs-input" | "idle" | "settled" | "archived" | "missing";

/** What a linked thread is doing now, from its live shell. */
export const runStateOf = (shell: WorkThreadShell | null | undefined): WorkRunState => {
  if (shell === null || shell === undefined) return "missing";
  if (shell.settledAt !== null) return "settled";
  if (shell.archivedAt !== null) return "archived";
  if (shell.hasPendingApprovals || shell.hasPendingUserInput) return "needs-input";
  return shell.latestRun !== null && ACTIVE_RUN_STATUSES.has(shell.latestRun.status)
    ? "working"
    : "idle";
};

export const RUN_STATE_LABELS: Record<WorkRunState, string> = {
  working: msg("Working"),
  "needs-input": msg("Needs input"),
  idle: msg("Idle"),
  settled: msg("Settled"),
  archived: msg("Archived"),
  missing: msg("Unavailable"),
};

const isOpen = (state: WorkRunState) =>
  state === "working" || state === "needs-input" || state === "idle";

export type WorkView = "ready" | "active" | "all" | "done";

export const WORK_VIEWS: ReadonlyArray<{ readonly value: WorkView; readonly label: string }> = [
  { value: "ready", label: msg("Ready") },
  { value: "active", label: msg("Active") },
  { value: "all", label: msg("All") },
  { value: "done", label: msg("Done") },
];

export type WorkSort = "updated" | "created" | "priority";

export const WORK_SORTS: ReadonlyArray<{ readonly value: WorkSort; readonly label: string }> = [
  { value: "updated", label: msg("Updated") },
  { value: "created", label: msg("Created") },
  { value: "priority", label: msg("Priority") },
];

type WorkSortFields = Pick<WorkItemSummary, "updatedAt" | "priority"> & {
  readonly createdAt?: string | undefined;
  readonly nativePriority?: WorkItemSummary["nativePriority"];
};

const byUpdated = (left: WorkSortFields, right: WorkSortFields) =>
  (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "");

/**
 * How a sort orders two items. Updated and Created put the newest first, and an item with no
 * creation time comes after those with one; Priority goes most urgent to none, in the order of the
 * item's own scheme where `schemeOf` names one. Ties fall back to Updated.
 */
export const compareWorkItems =
  <Item extends WorkSortFields>(
    sort: WorkSort,
    schemeOf?: (item: Item) => ReadonlyArray<WorkPriorityOption> | null | undefined,
  ) =>
  (left: Item, right: Item): number => {
    switch (sort) {
      case "updated":
        return byUpdated(left, right);
      case "created":
        if (left.createdAt !== right.createdAt) {
          if (left.createdAt === undefined) return 1;
          if (right.createdAt === undefined) return -1;
          return right.createdAt.localeCompare(left.createdAt);
        }
        return byUpdated(left, right);
      case "priority":
        return (
          workPriorityPlace(left, schemeOf?.(left)) - workPriorityPlace(right, schemeOf?.(right)) ||
          byUpdated(left, right)
        );
    }
  };

/**
 * A list's order held while it is open. The entries whose key is in `heldKeys` keep their held
 * order in the places they take in `sorted`; an entry not held before stays where the sort puts it.
 */
export const holdWorkOrder = <Entry>(
  heldKeys: ReadonlyArray<string>,
  sorted: ReadonlyArray<Entry>,
  keyOf: (entry: Entry) => string,
): Array<Entry> => {
  const rank = new Map(heldKeys.map((key, index) => [key, index] as const));
  const held = sorted
    .filter((entry) => rank.has(keyOf(entry)))
    .sort((left, right) => rank.get(keyOf(left))! - rank.get(keyOf(right))!);
  let next = 0;
  return sorted.map((entry) => (rank.has(keyOf(entry)) ? held[next++]! : entry));
};

/**
 * Which views an item belongs to. Ready is an unblocked todo nobody is working on and with no
 * result waiting on its owner; Active is in progress, has an open linked thread or holds such a
 * result, unless it is finished or cancelled; Done is finished or cancelled.
 */
export const itemInView = (
  view: WorkView,
  item: Pick<WorkItemSummary, "status" | "blocked" | "held">,
  states: ReadonlyArray<WorkRunState>,
): boolean => {
  const open = states.some(isOpen);
  const held = workItemHeld(item);
  switch (view) {
    case "all":
      return true;
    case "done":
      return item.status === "done" || item.status === "cancelled";
    case "active":
      if (item.status === "done" || item.status === "cancelled") return false;
      return open || held || item.status === "in_progress";
    case "ready":
      return item.status === "todo" && !item.blocked && !open && !held;
  }
};

/** What a Work row says of an item: what it waits on its owner for, or that a thread is running. */
export type WorkItemSignal = WorkWaitingKind | "working";

type WorkSignalLink = Pick<WorkThreadLink, "threadId" | "origin" | "run">;
type WorkShellLookup = (threadId: ThreadId) => WorkThreadShell | null | undefined;

/**
 * One string per item for its row, from its links and the live thread shells, by the rule the
 * server's tools answer with. Pass `null` links until both the links and the shells are read, so
 * an item in progress is not called unattended while its threads are still loading; `undefined` is
 * an item with none. A string, so a row that compares it re-renders only when it changes.
 */
export const workItemSignal = (
  item: Pick<WorkItemSummary, "status" | "held" | "worked">,
  links: ReadonlyArray<WorkSignalLink> | null | undefined,
  shellOf: WorkShellLookup,
): WorkItemSignal | null => {
  if (links === null) return null;
  const waiting = workItemWaiting(item, links, (link) => runStateOf(shellOf(link.threadId)));
  if (waiting !== null || links === undefined) return waiting;
  for (const link of links) {
    if (runStateOf(shellOf(link.threadId)) === "working") return "working";
  }
  return null;
};

/** The thread an item's wait is about, for the panel's actions; none for an unattended item. */
export const workWaitingLink = <Link extends WorkSignalLink>(
  waiting: WorkItemSignal | null,
  links: ReadonlyArray<Link>,
  shellOf: WorkShellLookup,
): Link | undefined =>
  waiting === null || waiting === "working" || waiting === "unattended"
    ? undefined
    : links.find((link) => workLinkWaiting(link, runStateOf(shellOf(link.threadId))) === waiting);

/** Row labels, short enough for a badge. */
export const WORK_ITEM_SIGNAL_LABELS: Record<WorkItemSignal, string | Msg> = {
  working: RUN_STATE_LABELS.working,
  "needs-input": RUN_STATE_LABELS["needs-input"],
  failed: msg({ context: "a thread's last run" })`Failed`,
  stopped: msg({ context: "a thread's last run" })`Stopped`,
  finished: msg("Finished, review"),
  unattended: msg("No open thread"),
};

/**
 * Whether a row's stopped signal is a delivery its owner cancelled, which asks nothing new of them.
 * A thread's stopped run, and a stopped delivery still open, stay a stop.
 */
export const workItemSignalCancelled = (
  signal: WorkItemSignal,
  item: Pick<WorkItemSummary, "held">,
): boolean => signal === "stopped" && item.held?.ended === "delivery";

/**
 * A row's signal label: `WORK_ITEM_SIGNAL_LABELS`, except a delivery's held result: Cancelled once
 * cancelled, Merged once finished, since a delivery ends finished only after its pull request merged.
 */
export const workItemSignalLabel = (
  signal: WorkItemSignal,
  item: Pick<WorkItemSummary, "held">,
): string | Msg =>
  workItemSignalCancelled(signal, item)
    ? msg({ context: "delivery status" })`Cancelled`
    : signal === "finished" && item.held?.ended === "delivery" && item.held.outcome === "finished"
      ? msg({ context: "delivery status, its pull request merged" })`Merged`
      : WORK_ITEM_SIGNAL_LABELS[signal];

/** Each Work status's own name, for a source that reports no name of its own. */
export const WORK_STATUS_LABELS: Record<WorkStatus, string | Msg> = {
  todo: msg({ context: "work item status" })`To do`,
  in_progress: msg({ context: "work item status" })`In progress`,
  done: msg({ context: "work item status" })`Done`,
  cancelled: msg({ context: "work item status" })`Cancelled`,
  unknown: msg({ context: "work item status" })`Unknown`,
};

/**
 * Whether a Work row shows its status badge. Group headers (`grouped`) and the Ready and Done tabs
 * already say it, so only a flat All or Active list does, unless the source names the status
 * itself in words the default name does not.
 */
export const workRowShowsStatus = (
  input: {
    readonly view: WorkView;
    readonly grouped: boolean;
    readonly item: Pick<WorkItemSummary, "status" | "nativeStatus">;
  },
  resolve: M = mFallback,
): boolean => {
  const { item } = input;
  const native = item.nativeStatus?.name.trim().toLowerCase() ?? "";
  const defaults = [resolve, mFallback].map((read) =>
    read(WORK_STATUS_LABELS[item.status]).toLowerCase(),
  );
  if (native !== "" && !defaults.includes(native)) return true;
  return !input.grouped && (input.view === "all" || input.view === "active");
};

/** An item's key, with its tracker's own type beside it where it has one: `PROJ-12 · Epic`. */
export const workItemKeyLabel = (item: Pick<WorkItemSummary, "key" | "nativeType">): string =>
  item.nativeType === undefined ? item.key : `${item.key} · ${item.nativeType.name}`;

/** An item's labels without those another feature shows as its own (Factory's queue label). */
export const workShownLabels = (
  labels: ReadonlyArray<string>,
  owned: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  owned.length === 0 ? labels : labels.filter((label) => !owned.includes(label));

/**
 * A queued item's place in the order the feature driving it starts items: next, a number from 2,
 * or after the item blocking it, which leaves it unnumbered. `before` names the item waiting on it
 * whose priority moved it up.
 */
export type WorkQueuePlace =
  | { readonly kind: "next"; readonly before?: string }
  | { readonly kind: "number"; readonly place: number; readonly before?: string }
  | { readonly kind: "after"; readonly key: string };

/** Why a queued item starts ahead of its own priority: `before fd-x`, the item waiting on it. */
export const workQueueBeforeLabel = (key: string, resolve: M = mFallback): string =>
  resolve(
    msg({
      context: "a queued work item starts early because the item it names waits on it",
    })`before ${{ key }}`,
  );

export const workQueuePlaceLabel = (place: WorkQueuePlace, resolve: M = mFallback): string => {
  if (place.kind === "after") {
    return resolve(
      msg({
        context: "a queued work item waits for the item it names",
      })`after ${{ key: place.key }}`,
    );
  }
  const shown =
    place.kind === "next"
      ? resolve(msg({ context: "a queued work item's place: it starts next" })`Next`)
      : String(place.place);
  return place.before === undefined
    ? shown
    : `${shown} · ${workQueueBeforeLabel(place.before, resolve)}`;
};

/**
 * What a blocked item waits for: its first blocker `keyOf` names (the first by id when none is
 * named) and how many others block it; null when nothing blocks it.
 */
export const workWaitingOn = (
  item: Pick<WorkItemSummary, "ref" | "blockedBy">,
  keyOf: (ref: WorkItemRef) => string | undefined,
): { readonly ref: WorkItemRef; readonly key: string; readonly more: number } | null => {
  const refs = item.blockedBy.map((itemId) => ({ sourceId: item.ref.sourceId, itemId }));
  const named = refs.flatMap((ref) => {
    const key = keyOf(ref);
    return key === undefined ? [] : [{ ref, key }];
  })[0];
  const first =
    named ?? (refs[0] === undefined ? undefined : { ref: refs[0], key: refs[0].itemId });
  return first === undefined ? null : { ...first, more: refs.length - 1 };
};

/**
 * What a held item's row and card say of its blockers, `waits on fd-x` or `waits on fd-x and 2
 * more`; undefined while no open blocker holds it.
 */
export const workWaitsOnLabel = (
  item: Pick<WorkItemSummary, "ref" | "blocked" | "blockedBy">,
  keyOf: (ref: WorkItemRef) => string | undefined,
  resolve: M = mFallback,
): string | undefined => {
  const waiting = item.blocked ? workWaitingOn(item, keyOf) : null;
  if (waiting === null) return undefined;
  return waiting.more === 0
    ? resolve(
        msg({ context: "a work item waits for the open item it names" })`waits on ${{
          key: waiting.key,
        }}`,
      )
    : resolve(
        msg({
          context: "a work item waits for the open item it names and a count of others",
        })`waits on ${{ key: waiting.key }} and ${{ count: waiting.more }} more`,
      );
};

/** One part of a Work row's meta line, in the order shown. */
export type WorkRowMetaPart =
  | {
      readonly kind:
        | "place"
        | "line"
        | "source"
        | "mention"
        | "labels"
        | "versions"
        | "assignee"
        | "sentry";
      readonly text: string;
    }
  | {
      readonly kind: "priority";
      readonly priority: NonNullable<WorkItemSummary["priority"]>;
      /** The tracker's own name for it, such as Jira's Major. */
      readonly name?: string;
    };

/**
 * A Work row's meta line: its queue place, the line its delivery shows while it waits on the
 * owner, its source when the project lists more than one, its priority, the search it was found
 * by or else its labels without the owned ones, its fix versions, its assignee and Sentry's counts.
 */
export const workRowMeta = (
  input: {
    readonly item: Pick<
      WorkItemSummary,
      "priority" | "nativePriority" | "labels" | "fixVersions" | "assignee" | "sentry"
    >;
    readonly sourceLabel: string;
    readonly sourceCount: number;
    readonly ownedLabels: ReadonlyArray<string>;
    /** Its place in a queue, as `workQueuePlaceLabel` says it. */
    readonly place?: string | undefined;
    readonly line?: string | undefined;
    readonly mention?: string | null | undefined;
  },
  resolve: M = mFallback,
): ReadonlyArray<WorkRowMetaPart> => {
  const { item } = input;
  const parts: Array<WorkRowMetaPart> = [];
  if (input.place !== undefined) parts.push({ kind: "place", text: input.place });
  if (input.line !== undefined && input.line !== "") parts.push({ kind: "line", text: input.line });
  if (input.sourceCount > 1) parts.push({ kind: "source", text: input.sourceLabel });
  if (item.priority !== null) {
    parts.push(
      item.nativePriority === undefined
        ? { kind: "priority", priority: item.priority }
        : { kind: "priority", priority: item.priority, name: item.nativePriority.name },
    );
  }
  const labels = workShownLabels(item.labels, input.ownedLabels);
  if (input.mention !== null && input.mention !== undefined) {
    parts.push({
      kind: "mention",
      text: resolve(msg`mentions ${{ query: input.mention }}`),
    });
  } else if (labels.length > 0) {
    parts.push({ kind: "labels", text: labels.join(", ") });
  }
  if (item.fixVersions !== undefined && item.fixVersions.length > 0) {
    parts.push({ kind: "versions", text: item.fixVersions.join(", ") });
  }
  if (item.assignee) parts.push({ kind: "assignee", text: item.assignee.label });
  const sentry = workSentryFactsText(item, {}, resolve);
  if (sentry) parts.push({ kind: "sentry", text: sentry });
  return parts;
};

/** What another feature driving an item (Factory) says of whose move it is; Work never reads it. */
export type WorkListGroupHint = "yours" | "working" | "queued";

/** The headers of the All and Active lists, in the order they are shown. */
export type WorkListGroup = "needs-you" | "in-progress" | "queued" | "not-started" | "done";

export const WORK_LIST_GROUPS: ReadonlyArray<{
  readonly value: WorkListGroup;
  readonly label: string | Msg;
}> = [
  { value: "needs-you", label: msg({ context: "work list group header" })`Needs you` },
  { value: "in-progress", label: msg({ context: "work list group header" })`In progress` },
  { value: "queued", label: msg({ context: "work list group header" })`Queued` },
  { value: "not-started", label: msg({ context: "work list group header" })`Not started` },
  { value: "done", label: msg({ context: "work list group header" })`Done` },
];

/**
 * The views listed under group headers; Ready and Done stay one flat list. A search or filter
 * (`filtered`) shows every view flat, so nothing it finds sits in a folded group.
 */
export const workViewGrouped = (view: WorkView, filtered: boolean): boolean =>
  !filtered && (view === "all" || view === "active");

/** The shape of a Markdown item key, the one key a search can name across sources. */
const WORK_KEY_SEARCH = /^fd-[0-9a-hjkmnp-tv-z]{6}$/i;

/** Entries in their order, except that the one whose key equals the search comes first. */
export const workSearchFirst = <Entry>(
  entries: ReadonlyArray<Entry>,
  term: string | undefined,
  keyOf: (entry: Entry) => string,
): Array<Entry> => {
  const wanted = term?.trim().toLowerCase() ?? "";
  if (wanted === "") return [...entries];
  const named = (entry: Entry) => keyOf(entry).toLowerCase() === wanted;
  return [...entries.filter(named), ...entries.filter((entry) => !named(entry))];
};

/**
 * The key-shaped search a row was found by only through its body, for "mentions {query}" in place
 * of its labels; null when the search is not a key or the row's key, title or labels hold it.
 */
export const workSearchMention = (
  item: Pick<WorkItemSummary, "key" | "title" | "labels">,
  term: string | undefined,
): string | null => {
  const query = term?.trim() ?? "";
  if (!WORK_KEY_SEARCH.test(query)) return null;
  const lowered = query.toLowerCase();
  const holds = (text: string) => text.toLowerCase().includes(lowered);
  return item.key.toLowerCase().startsWith(lowered) || holds(item.title) || item.labels.some(holds)
    ? null
    : query;
};

/**
 * Whose move an item is: Done once closed; Needs you only for a result waiting on its owner on an
 * item not assigned to someone else; In progress for a running thread or delivery, any other wait,
 * or an item in progress with nothing waiting; then Factory's queue, then Not started.
 */
export const workListGroup = (
  item: Pick<WorkItemSummary, "status" | "held" | "assignedToOther">,
  signal: WorkItemSignal | null,
  hint: WorkListGroupHint | null | undefined,
): WorkListGroup => {
  if (item.status === "done" || item.status === "cancelled") return "done";
  const waits =
    hint === "yours" ||
    signal === "needs-input" ||
    signal === "failed" ||
    signal === "finished" ||
    (signal === "stopped" && !workItemSignalCancelled(signal, item));
  if (waits && item.assignedToOther !== true) return "needs-you";
  if (waits || hint === "working" || signal === "working" || item.status === "in_progress") {
    return "in-progress";
  }
  if (hint === "queued") return "queued";
  return "not-started";
};

/**
 * What another feature driving an item (Factory) says of its row's one action: its pull request
 * is ready and the host allows the merge, or one of its deliveries holds the item otherwise (a plan
 * to approve, a stop to resume) and the owner reads it first. Work never reads it.
 */
export type WorkRowActionHint = "merge" | "delivery";

/** The one button beside a Work row whose next move is its owner's. */
export type WorkRowAction = "mark-done" | "merge";

/**
 * A row's one action: Merge where the driving feature says its pull request can merge, else Mark
 * done where the run finished and the panel would offer it (`markDone`). A blocked row, an item a
 * delivery holds otherwise and a closed item get none.
 */
export const workRowAction = (input: {
  readonly item: Pick<WorkItemSummary, "status" | "blocked">;
  readonly signal: WorkItemSignal | null;
  readonly markDone: boolean;
  readonly hint: WorkRowActionHint | null | undefined;
}): WorkRowAction | null => {
  const { item, signal, markDone, hint } = input;
  if (item.status === "done" || item.status === "cancelled" || item.blocked) return null;
  if (hint === "merge") return "merge";
  if (hint === "delivery") return null;
  return signal === "finished" && markDone ? "mark-done" : null;
};

/**
 * Entries under their headers, each group keeping the order it was given; empty groups left out
 * except those in `keepEmpty` (Done before its first page is read, so it can be unfolded).
 */
export const workListGroups = <Entry>(
  entries: ReadonlyArray<Entry>,
  groupOf: (entry: Entry) => WorkListGroup,
  keepEmpty: ReadonlyArray<WorkListGroup> = [],
): Array<{ readonly group: WorkListGroup; readonly entries: ReadonlyArray<Entry> }> => {
  const byGroup = new Map<WorkListGroup, Array<Entry>>();
  for (const entry of entries) {
    const group = groupOf(entry);
    const list = byGroup.get(group);
    if (list === undefined) byGroup.set(group, [entry]);
    else list.push(entry);
  }
  return WORK_LIST_GROUPS.flatMap(({ value }) => {
    const list = byGroup.get(value);
    if (list !== undefined) return [{ group: value, entries: list }];
    return keepEmpty.includes(value) ? [{ group: value, entries: [] }] : [];
  });
};

/**
 * What a group header counts. Open groups come from the open read, exact once it reached its end
 * and marked `more` while its page budget stopped it. Done comes from the closed read: no number
 * until its first page is read, then its count, marked `more` while further pages exist.
 */
export const workListGroupCount = (
  group: WorkListGroup,
  loaded: number,
  reads: {
    readonly openMore: boolean;
    readonly closedRead: boolean;
    readonly closedMore: boolean;
  },
): { readonly count: number | null; readonly more: boolean } => {
  if (group !== "done") return { count: loaded, more: reads.openMore };
  return reads.closedRead
    ? { count: loaded, more: reads.closedMore }
    : { count: null, more: false };
};

/** The one line at the top of an item saying what waits on its owner. */
export const WORK_WAITING_LINES: Record<WorkWaitingKind, string> = {
  "needs-input": msg("A linked thread is waiting for your answer."),
  failed: msg("The last run failed. Open the thread to see why."),
  stopped: msg("The last run stopped before it finished."),
  finished: msg("The run finished. Review the result, then mark the item done."),
  unattended: msg("This item is in progress, but no open thread is working on it."),
};

/** The top line for a finished Scope or Plan run, whose next step is starting the work. */
export const WORK_WAITING_PLAN_READY = msg("The plan is ready. Review it, then start the work.");

/** The top line for a finished Break down run, whose result is the proposal in its thread. */
export const WORK_WAITING_PROPOSED = msg({
  context: "a thread proposed child items for the owner to review",
})`Items proposed`;

/** The top line for a finished Break down run that proposed nothing, so nothing waits for review. */
export const WORK_WAITING_UNPROPOSED = msg(
  "The run ended without proposing items. Continue it, or start another.",
);

/**
 * The top line for an ended delivery, whose result is held with no thread left to open. A
 * cancelled one has none: its Factory section says the item is out of the queue.
 */
export const WORK_HELD_DELIVERY_LINES: Record<Exclude<WorkHeldOutcome, "stopped">, string> = {
  finished: msg("The delivery finished. Review the result, then mark the item done or dismiss it."),
  failed: msg("The delivery failed. Deliver again, or dismiss the result."),
};

/** The top line for an ended run whose thread is no longer open, so there is none to open. */
export const WORK_HELD_THREAD_LINES: Record<WorkHeldOutcome, string> = {
  finished: msg("The run finished. Review the result, then mark the item done or dismiss it."),
  failed: msg("The last run failed. Start again, or dismiss the result."),
  stopped: msg("The last run stopped before it finished. Start again, or dismiss the result."),
};

/** The same for a finished run of an item its source closes itself, which takes no done here. */
export const WORK_HELD_THREAD_FINISHED_NO_DONE = msg(
  "The run finished. Review the result, then dismiss it.",
);

const RUN_STATUS_LABELS: Record<string, string | Msg> = {
  completed: msg({ context: "run outcome, after the words Last run" })`completed`,
  failed: msg({ context: "run outcome, after the words Last run" })`failed`,
  cancelled: msg({ context: "run outcome, after the words Last run" })`cancelled`,
  interrupted: msg({ context: "run outcome, after the words Last run" })`interrupted`,
  rolled_back: msg({ context: "run outcome, after the words Last run" })`rolled back`,
};

/** A run status as a person reads it; one this build does not know is shown as sent, spaced. */
export const workRunStatusLabel = (status: string, resolve: M = mFallback): string => {
  const label = Object.hasOwn(RUN_STATUS_LABELS, status) ? RUN_STATUS_LABELS[status] : undefined;
  return label === undefined ? status.replaceAll("_", " ") : resolve(label);
};

/** Links grouped by thread, for badges that look a thread up without a request per row. */
export const linksByThread = (
  links: ReadonlyArray<WorkThreadLink>,
): ReadonlyMap<ThreadId, ReadonlyArray<WorkThreadLink>> => {
  const grouped = new Map<ThreadId, Array<WorkThreadLink>>();
  for (const link of links) {
    const list = grouped.get(link.threadId);
    if (list === undefined) grouped.set(link.threadId, [link]);
    else list.push(link);
  }
  return grouped;
};

/** Links grouped by item reference string. */
export const linksByItem = (
  links: ReadonlyArray<WorkThreadLink>,
): ReadonlyMap<string, ReadonlyArray<WorkThreadLink>> => {
  const grouped = new Map<string, Array<WorkThreadLink>>();
  for (const link of links) {
    const key = workItemRefString(link.ref);
    const list = grouped.get(key);
    if (list === undefined) grouped.set(key, [link]);
    else list.push(link);
  }
  return grouped;
};

/** The text "Add to prompt" writes, naming the item for both the owner and the agent. */
export const workItemReferenceText = (
  item: Pick<WorkItemSummary, "ref" | "key" | "title" | "url"> & { readonly locator?: string },
): string => {
  const where = item.url ?? item.locator;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- composer text sent to the agent
  return `Work item ${item.key}: ${item.title}${where === undefined || where === null ? "" : ` (${where})`}. Read it with work_read ${workItemRefString(item.ref)}`;
};

/**
 * Whether the requirements changed since the thread was started from the item, as every surface
 * and agent reads it: Factory's progress comments and a status change are not requirements.
 */
export const changedSinceLink = (
  link: Pick<WorkThreadLink, "snapshot" | "settledAt">,
  item: Pick<WorkItemDetail, "scopeFingerprint">,
): boolean => link.settledAt === undefined && workItemScopeChanged(link, item);

/** Factory drives a thread it launched; git actions from its rail would move the branch under it. */
export const factoryOwnsThread = (links: ReadonlyArray<Pick<WorkThreadLink, "origin">>): boolean =>
  links.some((link) => link.origin === "factory");

/**
 * A Scope, Plan or Break down thread changes no file, so its finished run leaves the work still
 * to do and never offers done.
 */
export const workLinkPlansOnly = (link: Pick<WorkThreadLink, "snapshot">): boolean =>
  link.snapshot.mode === "scope" ||
  link.snapshot.mode === "plan" ||
  link.snapshot.mode === "breakdown";

/**
 * The reverse prompts a linked item offers. "Back to todo?" undoes an automatic start whose run
 * failed or stopped; "Mark done?" follows a run that completed while the item is still open.
 * A run that changes no file never offers done; an older auto-start can go back once it ended.
 * A Factory link (Factory moves the status itself) or a settled one offers neither.
 */
export const linkPrompts = (
  link: Pick<WorkThreadLink, "snapshot" | "run" | "origin" | "settledAt">,
  item: Pick<WorkItemSummary, "status">,
): { readonly backToTodo: boolean; readonly markDone: boolean } => {
  if (link.origin === "factory" || link.settledAt !== undefined) {
    return { backToTodo: false, markDone: false };
  }
  if (workLinkPlansOnly(link)) {
    return {
      backToTodo: link.snapshot.autoStarted && item.status === "in_progress" && link.run !== null,
      markDone: false,
    };
  }
  const runStatus = link.run?.status;
  return {
    backToTodo:
      link.snapshot.autoStarted &&
      item.status === "in_progress" &&
      (runStatus === "failed" || runStatus === "cancelled" || runStatus === "interrupted"),
    markDone:
      runStatus === "completed" && (item.status === "todo" || item.status === "in_progress"),
  };
};

/**
 * People already assigned on the loaded items of one source, offered by an assignee picker whose
 * source cannot search people. Distinct by id, sorted by label, at most 20.
 */
export const workAssigneeSuggestions = (
  items: ReadonlyArray<Pick<WorkItemSummary, "ref" | "assignee">>,
  sourceId: WorkItemRef["sourceId"],
): ReadonlyArray<WorkPerson> => {
  const people = new Map<string, WorkPerson>();
  for (const item of items) {
    const person = item.assignee;
    if (item.ref.sourceId !== sourceId || !person) continue;
    if (!people.has(person.id)) people.set(person.id, person);
  }
  return [...people.values()]
    .sort((left, right) => left.label.localeCompare(right.label))
    .slice(0, 20);
};

/**
 * The project that owns a linked item: its source's, which a source keeps for life. A link's thread
 * says nothing of this, since linking does not compare projects and the assistant's thread lives in
 * the scratch project. Undefined until the sources are read, or for a source they do not hold.
 */
export const workItemOwningProject = (
  sources: ReadonlyArray<Pick<WorkSource, "sourceId" | "projectId">>,
  ref: Pick<WorkItemRef, "sourceId">,
): ProjectId | undefined => sources.find((source) => source.sourceId === ref.sourceId)?.projectId;

/**
 * Where a link to one Work item opens on the web: its exact project and the All view, the one view
 * every item belongs to. The view travels in the URL, so the owner's saved filter stays as it was.
 */
export const workItemLinkTarget = (input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly ref: WorkItemRef;
}) => ({
  to: "/work" as const,
  search: {
    project: scopedProjectKey(scopeProjectRef(input.environmentId, input.projectId)),
    item: workItemRefString(input.ref),
    view: "all" as const,
  },
});

export const parseWorkItemRouteRef = (params: {
  readonly sourceId: string;
  readonly itemId: string;
}): WorkItemRef | undefined => parseWorkItemRefString(`${params.sourceId}:${params.itemId}`);

/** Canonical label filters keep equivalent queries and every page on the same cache key. */
export const normalizeWorkLabels = (labels: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...new Set(labels.map((label) => label.trim()).filter(Boolean))].sort();

export const parseWorkLabelFilter = (text: string): ReadonlyArray<string> =>
  normalizeWorkLabels(text.split(","));

const CLOSING_FACTORY_REFERENCE =
  / Factory delivery ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}), update \d+\.$/i;

/**
 * A comment's body as the clients show it: without the closing sentence Factory adds so a
 * restarted server finds a comment it already posted. The stored text keeps it.
 */
export const workCommentDisplayText = (body: string): string =>
  body.replace(CLOSING_FACTORY_REFERENCE, "");

/** The Factory delivery a comment's closing reference names, if it ends with one. */
export const workCommentDeliveryReference = (body: string): string | undefined =>
  CLOSING_FACTORY_REFERENCE.exec(body)?.[1]?.toLowerCase();

/**
 * Consecutive comments closing with the same delivery reference form one run; every other
 * comment is a run of its own.
 */
export const workCommentRuns = <C extends { readonly body: string }>(
  comments: ReadonlyArray<C>,
): ReadonlyArray<ReadonlyArray<C>> => {
  const runs: Array<Array<C>> = [];
  let previous: string | undefined;
  for (const comment of comments) {
    const reference = workCommentDeliveryReference(comment.body);
    const run = runs.at(-1);
    if (run && reference !== undefined && reference === previous) run.push(comment);
    else runs.push([comment]);
    previous = reference;
  }
  return runs;
};

export type WorkListPhase = "loading" | "no-sources" | "empty" | "items";

/**
 * What the Work list area shows. Until the sources are read once (and the read has not failed) it
 * is loading, never empty: an unread source list is not a project without sources.
 */
export const workListPhase = (input: {
  readonly sourcesRead: boolean;
  readonly sourcesFailed: boolean;
  readonly sourceCount: number;
  readonly listsWaiting: boolean;
  readonly itemCount: number;
}): WorkListPhase => {
  if (!input.sourcesRead && !input.sourcesFailed) return "loading";
  if (input.sourcesRead && input.sourceCount === 0) return "no-sources";
  if (input.itemCount > 0) return "items";
  return input.listsWaiting ? "loading" : "empty";
};

/** What an empty Work list says, and the one way out of it that it offers. */
export interface WorkEmptyState {
  readonly title: string;
  readonly detail: string;
  readonly action: "clear-search" | "clear-filters" | "show-all" | null;
}

const VIEW_MEANINGS: Record<WorkView, string> = {
  ready: msg(
    "Ready shows unblocked to-do items that nobody is working on and that have no result waiting on you.",
  ),
  active: msg(
    "Active shows items in progress, with an open linked thread or with a result waiting on you.",
  ),
  done: msg("Done shows finished and cancelled items."),
  all: msg("Items from this project's Work sources appear here."),
};

const shortened = (text: string) => (text.length > 48 ? `${text.slice(0, 48)}…` : text);

/**
 * Why a list is empty, by what narrowed it: a label or assignee filter is named before the view, so
 * an owner is never sent to another view for items their own filter is hiding.
 */
export const workEmptyState = (
  input: {
    readonly view: WorkView;
    readonly term?: string | undefined;
    readonly labels: ReadonlyArray<string>;
    readonly assignedToMe: boolean;
    /** A person, unassigned, type or status filter is applied; each shows as its own chip. */
    readonly narrowed?: boolean | undefined;
  },
  resolve: M = mFallback,
): WorkEmptyState => {
  const term = input.term?.trim() ?? "";
  const viewEntry = WORK_VIEWS.find((entry) => entry.value === input.view);
  const viewLabel = viewEntry === undefined ? input.view : resolve(viewEntry.label);
  if (input.narrowed === true) {
    return {
      title: resolve(msg("No items match these filters")),
      detail: resolve(msg`Nothing the applied filters match is in ${{ view: viewLabel }}.`),
      action: "clear-filters",
    };
  }
  if (input.labels.length > 0 || input.assignedToMe) {
    const narrowed = [
      ...(term === ""
        ? []
        : [resolve(msg({ context: "filter clause" })`matching “${{ term: shortened(term) }}”`)]),
      ...(input.labels.length === 0
        ? []
        : [
            resolve(
              msg({ context: "filter clause" })`labelled ${{ labels: input.labels.join(" and ") }}`,
            ),
          ]),
      ...(input.assignedToMe ? [resolve(msg({ context: "filter clause" })`assigned to you`)] : []),
    ].join(", ");
    return {
      title: resolve(msg("No items match these filters")),
      detail: resolve(
        msg({
          context: "filters are clauses such as matching a term or assigned to you",
        })`Nothing ${{ filters: narrowed }} is in ${{ view: viewLabel }}.`,
      ),
      action: "clear-filters",
    };
  }
  if (term !== "") {
    return {
      title: resolve(msg`Nothing matches “${{ term: shortened(term) }}”`),
      detail: resolve(msg("Try fewer words, or search by key or label.")),
      action: "clear-search",
    };
  }
  return input.view === "all"
    ? { title: resolve(msg("No items")), detail: resolve(VIEW_MEANINGS.all), action: null }
    : {
        title: resolve(msg`Nothing in ${{ view: viewLabel }}`),
        detail: resolve(VIEW_MEANINGS[input.view]),
        action: "show-all",
      };
};

/**
 * The sources a filtered list reads: free-text Markdown assignees have no authenticated "me"
 * identity, and a source that cannot apply a filter would refuse the list.
 */
export const workFilterSources = <Source extends Pick<WorkSource, "capabilities">>(
  sources: ReadonlyArray<Source>,
  assignedToMe: boolean,
  filters: ReadonlyArray<WorkListFilter> = [],
): ReadonlyArray<Source> =>
  sources.filter(
    (source) =>
      (!assignedToMe || source.capabilities.people) &&
      filters.every((filter) => source.capabilities.filters?.includes(filter) === true),
  );

/**
 * The list filters a source applies, as its capabilities name them; none on a server without the
 * feature, which would ignore them rather than refuse.
 */
export const workSourceListFilters = (
  support: Pick<WorkManagementSupport, "features"> | undefined,
  source: Pick<WorkSource, "capabilities">,
): ReadonlyArray<WorkListFilter> =>
  support?.features.has("items.filters") === true ? (source.capabilities.filters ?? []) : [];

/** How the Work page lays a project's items out. */
export const WORK_LAYOUTS = ["list", "board"] as const;
export type WorkLayout = (typeof WORK_LAYOUTS)[number];

/** List controls a client remembers between visits. */
export const WorkListPreferences = Schema.Struct({
  view: Schema.Literals(["ready", "active", "all", "done"]),
  assignedToMe: Schema.Boolean,
  /** The scoped key of the project last picked, `<environmentId>:<projectId>`. */
  project: Schema.optionalKey(Schema.String),
  /** List or board; absent where none was picked, which shows the list. */
  layout: Schema.optionalKey(Schema.Literals(WORK_LAYOUTS)),
});
export type WorkListPreferences = typeof WorkListPreferences.Type;

const decodePreferences = Schema.decodeUnknownOption(Schema.fromJsonString(WorkListPreferences));

/** Stored preferences, else `view` with no assignee filter. */
export const readWorkListPreferences = (
  stored: string | null,
  view: WorkListPreferences["view"] = "ready",
): WorkListPreferences => {
  const decoded = stored === null ? undefined : decodePreferences(stored);
  return decoded?._tag === "Some" ? decoded.value : { view, assignedToMe: false };
};

export const writeWorkListPreferences = (preferences: WorkListPreferences): string =>
  JSON.stringify(preferences);

/**
 * The project a Work list shows: the one requested (a link or a pick) in that exact environment,
 * else the remembered one while it still resolves, else the first. A requested project this
 * client cannot read selects nothing, so a link never shows another project's list or an item
 * under the wrong project; a remembered one that is gone falls back quietly.
 */
export const selectWorkProject = <
  Project extends { readonly environmentId: EnvironmentId; readonly id: ProjectId },
>(
  projects: ReadonlyArray<Project>,
  requested: string | undefined,
  remembered: string | undefined,
): { readonly project: Project | undefined; readonly unavailable: boolean } => {
  const find = (key: string) =>
    projects.find(
      (entry) => scopedProjectKey(scopeProjectRef(entry.environmentId, entry.id)) === key,
    );
  if (requested !== undefined) {
    const project = find(requested);
    return { project, unavailable: project === undefined };
  }
  return {
    project: (remembered === undefined ? undefined : find(remembered)) ?? projects[0],
    unavailable: false,
  };
};

/**
 * The workspace a thread started from an item uses unless the owner picks: a worktree where the
 * project starts threads in worktrees and its checkouts are not shared, else the project root.
 * The server resolves the same default again at launch.
 */
export const defaultWorkWorkspace = (input: {
  readonly defaultThreadEnvMode: "local" | "worktree" | null | undefined;
  readonly sharedCheckouts: boolean;
}): "root" | "worktree" =>
  !input.sharedCheckouts && input.defaultThreadEnvMode === "worktree" ? "worktree" : "root";

const compactCount = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
/**
 * What Sentry counts for an issue, on one line: `error · 1.2K events · 34 users · checkout in
 * submit`, with the day it was first seen where `firstSeen` asks. Null for any other item.
 */
export const workSentryFactsText = (
  item: Pick<WorkItemSummary, "sentry">,
  options: { readonly firstSeen?: boolean } = {},
  resolve: M = mFallback,
): string | null =>
  item.sentry === undefined
    ? null
    : [
        item.sentry.level,
        resolve(
          msg`${plural({ count: item.sentry.events }, { one: part`${{ compact: compactCount.format(item.sentry.events) }} event`, other: part`${{ compact: compactCount.format(item.sentry.events) }} events` })}`,
        ),
        resolve(
          msg`${plural({ count: item.sentry.users }, { one: part`${{ compact: compactCount.format(item.sentry.users) }} user`, other: part`${{ compact: compactCount.format(item.sentry.users) }} users` })}`,
        ),
        item.sentry.culprit,
        options.firstSeen === true && item.sentry.firstSeen !== null
          ? resolve(msg`first seen ${{ day: item.sentry.firstSeen.slice(0, 10) }}`)
          : null,
      ]
        .filter((part) => part !== null && part.length > 0)
        .join(" · ");

/** The branch a worktree start creates, by the server's own slug rule, for the dialog's preview. */
export const workBranchPreview = (
  item: Pick<WorkItemSummary, "kind" | "ref" | "title">,
): string => {
  const slug = slugWithoutAiNames(item.title, 40);
  const key = item.kind === "github" ? `gh-${item.ref.itemId}` : item.ref.itemId;
  return slug.length === 0 ? `feature/${key}` : `feature/${key}-${slug}`;
};

const CLOSE_ON_MERGE_TEXT: Record<WorkSourceKind, string> = {
  markdown: msg(
    "Sets the item's status to done in its task file when a pull request of its thread or delivery merges.",
  ),
  github: msg(
    "Closes the issue as completed when a pull request of its thread or delivery merges.",
  ),
  jira: msg(
    "Moves the issue to Done when a pull request of its thread or delivery merges, and only when exactly one transition leads to Done.",
  ),
  sentry: msg("Resolves the issue when a pull request of its thread or delivery merges."),
  "code-quality": msg(
    "SonarQube closes an issue on its next analysis, so nothing is closed from here.",
  ),
};

/** The switch's label, the same on every source that has one. */
export const WORK_CLOSE_ON_MERGE_LABEL = msg("Close the item when its pull request merges");

/** What each status a Jira source names is for, under the close-on-merge setting. */
export const WORK_JIRA_MOVE_LABELS: Record<WorkJiraMoveMoment, string | Msg> = {
  startStatus: msg("Status when work starts"),
  pullRequestStatus: msg("Status when a pull request opens"),
  mergeStatus: msg("Status when it merges, instead of Done"),
};

/** The action that drops a held result, the same on every surface. */
export const WORK_DISMISS_LABEL = msg({
  context: "drops a finished run's result from a work item",
})`Dismiss`;

/**
 * What closing on merge means for a kind of source, and whether to offer the switch. A saved
 * source answers with its own adapter's capability; one not saved yet with the environment's
 * kinds. A SonarQube backlog gets its reason and no switch. Null says nothing at all, which is
 * every kind on a server that does not know the setting.
 */
export const workCloseOnMerge = (
  input: {
    readonly kind: WorkSourceKind;
    readonly kinds: ReadonlySet<WorkSourceKind>;
    readonly source?:
      | { readonly capabilities: Pick<WorkSource["capabilities"], "closeOnMerge"> }
      | undefined;
  },
  resolve: M = mFallback,
): { readonly offered: boolean; readonly text: string } | null => {
  const { kind, kinds, source } = input;
  if (kinds.size === 0) return null;
  const canClose =
    source === undefined ? kinds.has(kind) : source.capabilities.closeOnMerge === true;
  const offered = canClose && kind !== "code-quality";
  return offered || kind === "code-quality"
    ? { offered, text: resolve(CLOSE_ON_MERGE_TEXT[kind]) }
    : null;
};

/** What a source's item template field starts as; null for a kind without one. */
export const workItemTemplateDraft = (source: Pick<WorkSource, "config">): string | null =>
  source.config.kind === "markdown" ||
  source.config.kind === "github" ||
  source.config.kind === "jira"
    ? (source.config.itemTemplate ?? "")
    : null;

/**
 * The save for the item template typed on a stored source; an empty one clears it. Null for a
 * kind without one or a template that did not change.
 */
export const workItemTemplateSave = (
  source: Pick<WorkSource, "sourceId" | "projectId" | "label" | "config" | "version">,
  typed: string,
): WorkSourceSaveInput | null => {
  const { config } = source;
  if (config.kind !== "markdown" && config.kind !== "github" && config.kind !== "jira") return null;
  const itemTemplate = typed.trim().length === 0 ? "" : typed;
  if (itemTemplate === (config.itemTemplate ?? "")) return null;
  return {
    sourceId: source.sourceId,
    projectId: source.projectId,
    label: source.label,
    config: { ...config, itemTemplate },
    expectedVersion: source.version,
  };
};

/**
 * A new item's description: what the owner typed, or while untouched (null) the chosen source's
 * item template, so switching source swaps only a template nobody edited.
 */
export const workNewItemBody = (
  typed: string | null,
  source: Pick<WorkSource, "config"> | null | undefined,
): string => typed ?? (source ? (workSourceItemTemplate(source.config) ?? "") : "");

/**
 * The save that turns closing on merge on or off for a source, keeping the rest of what it stores.
 * Null for a SonarQube backlog, which has no such setting.
 */
export const workCloseOnMergeSave = (
  source: Pick<WorkSource, "sourceId" | "projectId" | "label" | "config" | "version">,
  closeOnMerge: boolean,
): WorkSourceSaveInput | null =>
  source.config.kind === "code-quality"
    ? null
    : {
        sourceId: source.sourceId,
        projectId: source.projectId,
        label: source.label,
        config: { ...source.config, closeOnMerge },
        expectedVersion: source.version,
      };
