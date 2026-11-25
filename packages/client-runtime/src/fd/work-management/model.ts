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
  type WorkManagementSupport,
  type WorkSource,
  workItemRefString,
  workItemScopeChanged,
  workManagementSupport,
  type WorkThreadLink,
} from "@t3tools/contracts/fd/work-management";
import * as Schema from "effect/Schema";

import { scopedProjectKey, scopeProjectRef } from "../../environment/scoped.ts";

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
  working: "Working",
  "needs-input": "Needs input",
  idle: "Idle",
  settled: "Settled",
  archived: "Archived",
  missing: "Unavailable",
};

const isOpen = (state: WorkRunState) =>
  state === "working" || state === "needs-input" || state === "idle";

export type WorkView = "ready" | "active" | "all" | "done";

export const WORK_VIEWS: ReadonlyArray<{ readonly value: WorkView; readonly label: string }> = [
  { value: "ready", label: "Ready" },
  { value: "active", label: "Active" },
  { value: "all", label: "All" },
  { value: "done", label: "Done" },
];

/**
 * Which views an item belongs to. Ready is an unblocked todo nobody is working on; Active has an
 * open linked thread; Done is finished or cancelled.
 */
export const itemInView = (
  view: WorkView,
  item: Pick<WorkItemSummary, "status" | "blocked">,
  states: ReadonlyArray<WorkRunState>,
): boolean => {
  const active = states.some(isOpen);
  switch (view) {
    case "all":
      return true;
    case "done":
      return item.status === "done" || item.status === "cancelled";
    case "active":
      return active;
    case "ready":
      return item.status === "todo" && !item.blocked && !active;
  }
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
  return `Work item ${item.key}: ${item.title}${where === undefined || where === null ? "" : ` (${where})`}. Read it with work_read ${workItemRefString(item.ref)}`;
};

/**
 * Whether the requirements changed since the thread was started from the item, as every surface
 * and agent reads it: Factory's progress comments and a status change are not requirements.
 */
export const changedSinceLink = (
  link: Pick<WorkThreadLink, "snapshot">,
  item: Pick<WorkItemDetail, "scopeFingerprint">,
): boolean => workItemScopeChanged(link, item);

/**
 * The reverse prompts a linked item offers. "Back to todo?" undoes an automatic start whose run
 * failed or stopped; "Mark done?" follows a run that completed while the item is still open.
 * A Factory link offers neither: Factory moves the item's status itself.
 */
export const linkPrompts = (
  link: Pick<WorkThreadLink, "snapshot" | "run" | "origin">,
  item: Pick<WorkItemSummary, "status">,
): { readonly backToTodo: boolean; readonly markDone: boolean } => {
  if (link.origin === "factory") return { backToTodo: false, markDone: false };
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

/** What an empty Work list says, and the one way out of it that it offers. */
export interface WorkEmptyState {
  readonly title: string;
  readonly detail: string;
  readonly action: "clear-search" | "clear-filters" | "show-all" | null;
}

const VIEW_MEANINGS: Record<WorkView, string> = {
  ready: "Ready shows unblocked to-do items that nobody is working on.",
  active: "Active shows items with an open linked thread.",
  done: "Done shows finished and cancelled items.",
  all: "Items from this project's Work sources appear here.",
};

const shortened = (text: string) => (text.length > 48 ? `${text.slice(0, 48)}…` : text);

/**
 * Why a list is empty, by what narrowed it: a label or assignee filter is named before the view, so
 * an owner is never sent to another view for items their own filter is hiding.
 */
export const workEmptyState = (input: {
  readonly view: WorkView;
  readonly term?: string | undefined;
  readonly labels: ReadonlyArray<string>;
  readonly assignedToMe: boolean;
}): WorkEmptyState => {
  const term = input.term?.trim() ?? "";
  const viewLabel = WORK_VIEWS.find((entry) => entry.value === input.view)?.label ?? input.view;
  if (input.labels.length > 0 || input.assignedToMe) {
    const narrowed = [
      ...(term === "" ? [] : [`matching “${shortened(term)}”`]),
      ...(input.labels.length === 0 ? [] : [`labelled ${input.labels.join(" and ")}`]),
      ...(input.assignedToMe ? ["assigned to you"] : []),
    ].join(", ");
    return {
      title: "No items match these filters",
      detail: `Nothing ${narrowed} is in ${viewLabel}.`,
      action: "clear-filters",
    };
  }
  if (term !== "") {
    return {
      title: `Nothing matches “${shortened(term)}”`,
      detail: "Try fewer words, or search by key or label.",
      action: "clear-search",
    };
  }
  return input.view === "all"
    ? { title: "No items", detail: VIEW_MEANINGS.all, action: null }
    : {
        title: `Nothing in ${viewLabel}`,
        detail: VIEW_MEANINGS[input.view],
        action: "show-all",
      };
};

/** Free-text Markdown assignees have no authenticated "me" identity. */
export const workFilterSources = <Source extends Pick<WorkSource, "capabilities">>(
  sources: ReadonlyArray<Source>,
  assignedToMe: boolean,
): ReadonlyArray<Source> =>
  assignedToMe ? sources.filter((source) => source.capabilities.people) : sources;

/** List controls a client remembers between visits. */
export const WorkListPreferences = Schema.Struct({
  view: Schema.Literals(["ready", "active", "all", "done"]),
  assignedToMe: Schema.Boolean,
});
export type WorkListPreferences = typeof WorkListPreferences.Type;

const DEFAULT_WORK_LIST_PREFERENCES: WorkListPreferences = {
  view: "ready",
  assignedToMe: false,
};

const decodePreferences = Schema.decodeUnknownOption(Schema.fromJsonString(WorkListPreferences));

export const readWorkListPreferences = (stored: string | null): WorkListPreferences => {
  if (stored === null) return DEFAULT_WORK_LIST_PREFERENCES;
  const decoded = decodePreferences(stored);
  return decoded._tag === "Some" ? decoded.value : DEFAULT_WORK_LIST_PREFERENCES;
};

export const writeWorkListPreferences = (preferences: WorkListPreferences): string =>
  JSON.stringify(preferences);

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
const counted = (count: number, noun: string) =>
  `${compactCount.format(count)} ${noun}${count === 1 ? "" : "s"}`;

/**
 * What Sentry counts for an issue, on one line: `error · 1.2K events · 34 users · checkout in
 * submit`, with the day it was first seen where `firstSeen` asks. Null for any other item.
 */
export const workSentryFactsText = (
  item: Pick<WorkItemSummary, "sentry">,
  options: { readonly firstSeen?: boolean } = {},
): string | null =>
  item.sentry === undefined
    ? null
    : [
        item.sentry.level,
        counted(item.sentry.events, "event"),
        counted(item.sentry.users, "user"),
        item.sentry.culprit,
        options.firstSeen === true && item.sentry.firstSeen !== null
          ? `first seen ${item.sentry.firstSeen.slice(0, 10)}`
          : null,
      ]
        .filter((part) => part !== null && part.length > 0)
        .join(" · ");

/** The branch name a worktree start uses, mirrored from the server for the dialog's preview. */
export const workBranchPreview = (
  item: Pick<WorkItemSummary, "kind" | "ref" | "title">,
): string => {
  const slug = item.title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const key = item.kind === "github" ? `gh-${item.ref.itemId}` : item.ref.itemId;
  return slug.length === 0 ? `work/${key}` : `work/${key}-${slug}`;
};
