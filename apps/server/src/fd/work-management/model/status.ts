import {
  isWorkNativeStatus,
  type WorkListStatus,
  type WorkMarkdownStatus,
  type WorkNativeStatus,
  type WorkStatus,
  type WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";

/**
 * Status vocabulary per source kind. Each remote source is mapped through a table in both
 * directions so a status Work cannot express on that source is a visible gap here, not a
 * surprise in an adapter. Markdown stores Work's own statuses and needs no mapping.
 */

export type GitHubState = "open" | "closed";

/** The `state_reason` values GitHub issues report. `reopened` only accompanies `open`. */
export const GITHUB_STATE_REASONS = ["completed", "not_planned", "duplicate", "reopened"] as const;
export type GitHubStateReason = (typeof GITHUB_STATE_REASONS)[number];

/** How a closed issue reads by its reason. A closed issue without one was simply closed. */
const GITHUB_CLOSED_STATUS: Readonly<Record<GitHubStateReason, WorkNativeStatus>> = {
  completed: "done",
  not_planned: "cancelled",
  duplicate: "cancelled",
  reopened: "done",
};

export const fromGitHubState = (
  state: GitHubState,
  stateReason: GitHubStateReason | null | undefined,
): WorkNativeStatus => {
  if (state === "open") return "todo";
  return stateReason === null || stateReason === undefined
    ? "done"
    : GITHUB_CLOSED_STATUS[stateReason];
};

export interface GitHubStateWrite {
  readonly state: GitHubState;
  readonly stateReason: "reopened" | "completed" | "not_planned";
}

/** GitHub issues have no in-progress state, so that status cannot be written there. */
const GITHUB_STATE_WRITE: Readonly<Record<WorkNativeStatus, GitHubStateWrite | undefined>> = {
  todo: { state: "open", stateReason: "reopened" },
  in_progress: undefined,
  done: { state: "closed", stateReason: "completed" },
  cancelled: { state: "closed", stateReason: "not_planned" },
};

export const toGitHubState = (status: WorkNativeStatus): GitHubStateWrite | undefined =>
  GITHUB_STATE_WRITE[status];

export type JiraStatusCategoryKey = "new" | "indeterminate" | "done";

/** Resolution names, compared case-insensitively, that make a `done` category `cancelled`. */
export const JIRA_CANCELLED_RESOLUTIONS = [
  "Won't Do",
  "Cancelled",
  "Canceled",
  "Duplicate",
  "Won't Fix",
] as const;

const JIRA_CANCELLED_RESOLUTION_KEYS: ReadonlySet<string> = new Set(
  JIRA_CANCELLED_RESOLUTIONS.map((name) => name.toLowerCase()),
);

/**
 * Jira's own status names are free-form; only the status category is stable across
 * workflows. A category this build does not know reads as `unknown`, never as done.
 */
export const fromJiraStatusCategory = (
  categoryKey: string,
  resolutionName: string | null | undefined,
): WorkStatus => {
  switch (categoryKey) {
    case "new":
      return "todo";
    case "indeterminate":
      return "in_progress";
    case "done":
      return resolutionName !== null &&
        resolutionName !== undefined &&
        JIRA_CANCELLED_RESOLUTION_KEYS.has(resolutionName.toLowerCase())
        ? "cancelled"
        : "done";
    default:
      return "unknown";
  }
};

const JIRA_CATEGORY_FOR: Readonly<Record<WorkNativeStatus, JiraStatusCategoryKey>> = {
  todo: "new",
  in_progress: "indeterminate",
  done: "done",
  cancelled: "done",
};

/** The status category a transition must land in to realize `status`. */
export const jiraCategoryFor = (status: WorkNativeStatus): JiraStatusCategoryKey =>
  JIRA_CATEGORY_FOR[status];

/** What Sentry reports as an issue's `status`. Its API calls an archived issue `ignored`. */
const SENTRY_STATUS: Readonly<Record<string, WorkNativeStatus>> = {
  unresolved: "todo",
  resolved: "done",
  ignored: "cancelled",
};

/** A Sentry status this build does not know (`reprocessing`) reads as `unknown`, never as done. */
export const fromSentryStatus = (status: string): WorkStatus => SENTRY_STATUS[status] ?? "unknown";

/** The `status` and `statusDetails` of a Sentry issue update. */
export interface SentryStatusWrite {
  readonly status: "resolved" | "ignored" | "unresolved";
  readonly statusDetails?: { readonly inNextRelease: true };
}

/**
 * Done resolves in the next release, so a regression in a release that predates the fix does not
 * reopen the issue. Sentry issues have no in-progress state.
 */
const SENTRY_STATUS_WRITE: Readonly<Record<WorkNativeStatus, SentryStatusWrite | undefined>> = {
  todo: { status: "unresolved" },
  in_progress: undefined,
  done: { status: "resolved", statusDetails: { inNextRelease: true } },
  cancelled: { status: "ignored" },
};

export const toSentryStatus = (status: WorkNativeStatus): SentryStatusWrite | undefined =>
  SENTRY_STATUS_WRITE[status];

/** The changes Sentry offers by name; `resolve` is the one a status alone never picks. */
export const SENTRY_TRANSITIONS = [
  { id: "resolveInNextRelease", name: "Resolve in next release", write: SENTRY_STATUS_WRITE.done! },
  { id: "resolve", name: "Resolve now", write: { status: "resolved" } },
  { id: "ignore", name: "Archive", write: SENTRY_STATUS_WRITE.cancelled! },
  { id: "unresolve", name: "Unresolve", write: SENTRY_STATUS_WRITE.todo! },
] as const satisfies ReadonlyArray<{ id: string; name: string; write: SentryStatusWrite }>;

/** How SonarQube leaves an issue, as the code quality feature reads its `issueStatus`. */
export type CodeQualityIssueState = "open" | "accepted" | "false_positive" | "fixed";

/**
 * A backlog item is every issue of one rule in one file. It is open while any of them is; with
 * none open it is cancelled when one was accepted or dismissed, and done when an analysis closed
 * them all, or no longer reports any.
 */
export const fromCodeQualityStates = (
  states: ReadonlyArray<CodeQualityIssueState>,
): WorkNativeStatus => {
  if (states.includes("open")) return "todo";
  return states.some((state) => state === "accepted" || state === "false_positive")
    ? "cancelled"
    : "done";
};

/** The issue states a list reads to show items of `status`; none for a status no item has. */
const CODE_QUALITY_STATES_FOR: Readonly<
  Record<WorkNativeStatus, ReadonlyArray<CodeQualityIssueState>>
> = {
  todo: ["open"],
  in_progress: [],
  // An item with an open issue left is not done or cancelled, so open ones are read with them.
  done: ["open", "accepted", "false_positive", "fixed"],
  cancelled: ["open", "accepted", "false_positive"],
};

/** No backlog item reads as `unknown`, so asking for it adds no state. */
export const codeQualityStatesFor = (
  statuses: ReadonlyArray<WorkListStatus>,
): ReadonlyArray<CodeQualityIssueState> => [
  ...new Set(
    statuses.flatMap((status) => (status === "unknown" ? [] : CODE_QUALITY_STATES_FOR[status])),
  ),
];

/**
 * What Work writes for a status: won't do accepts the open issues, to do reopens the accepted
 * and dismissed ones. Done is never written: only an analysis that no longer finds an issue
 * closes it.
 */
const CODE_QUALITY_STATUS_WRITE: Readonly<
  Record<WorkNativeStatus, "accept" | "reopen" | undefined>
> = {
  todo: "reopen",
  in_progress: undefined,
  done: undefined,
  cancelled: "accept",
};

export const toCodeQualityWrite = (status: WorkNativeStatus): "accept" | "reopen" | undefined =>
  CODE_QUALITY_STATUS_WRITE[status];

export const MARKDOWN_WRITABLE_STATUSES: ReadonlyArray<WorkNativeStatus> = [
  "todo",
  "in_progress",
  "done",
  "cancelled",
];
export const GITHUB_WRITABLE_STATUSES: ReadonlyArray<WorkNativeStatus> = [
  "todo",
  "done",
  "cancelled",
];
export const JIRA_WRITABLE_STATUSES: ReadonlyArray<WorkNativeStatus> = [
  "todo",
  "in_progress",
  "done",
];
export const SENTRY_WRITABLE_STATUSES: ReadonlyArray<WorkNativeStatus> = [
  "todo",
  "done",
  "cancelled",
];

export const CODE_QUALITY_WRITABLE_STATUSES: ReadonlyArray<WorkNativeStatus> = [
  "todo",
  "cancelled",
];

/**
 * Whether an item still counts as open. `unknown` is open: an unrecognized status must not
 * silently release the items it blocks. `blocked` is derived from open blockers with this.
 */
export const isOpenStatus = (status: WorkStatus): boolean =>
  status !== "done" && status !== "cancelled";

/** Whether a status ends an item: nothing more is owed on it. */
export const isClosed = (status: string) => status === "done" || status === "cancelled";

/** Work's statuses in board order, each with the name a source without names of its own shows. */
const WORK_STATUS_NAMES: ReadonlyArray<readonly [WorkNativeStatus, string]> = [
  ["todo", "To do"],
  ["in_progress", "In progress"],
  ["done", "Done"],
  ["cancelled", "Cancelled"],
];

/** The workflow of a source whose items hold Work's own statuses: those it can hold, in order. */
export const workStatusWorkflow = (
  held: ReadonlyArray<WorkNativeStatus>,
): ReadonlyArray<WorkWorkflowStatus> =>
  WORK_STATUS_NAMES.filter(([status]) => held.includes(status)).map(([status, name]) => ({
    id: status,
    name,
    status,
  }));

/**
 * A Markdown source's workflow in the order its config sets, Work's own statuses under their own
 * names whatever the config calls them; Work's own four in their order where it sets none.
 */
export const markdownWorkflow = (
  statuses: ReadonlyArray<WorkMarkdownStatus> | undefined,
): ReadonlyArray<WorkWorkflowStatus> =>
  statuses === undefined
    ? workStatusWorkflow(MARKDOWN_WRITABLE_STATUSES)
    : statuses.map(({ id, name, status }) => ({
        id,
        name: isWorkNativeStatus(id)
          ? (WORK_STATUS_NAMES.find(([own]) => own === id)?.[1] ?? name)
          : name,
        status,
      }));

const WORKFLOW_RANK: Readonly<Record<WorkStatus, number>> = {
  todo: 0,
  in_progress: 1,
  done: 2,
  cancelled: 3,
  unknown: 4,
};

/** Orders statuses by the Work status they count as, keeping their own order within each. */
export const workflowOrder = (
  statuses: ReadonlyArray<WorkWorkflowStatus>,
): ReadonlyArray<WorkWorkflowStatus> =>
  statuses.toSorted((left, right) => WORKFLOW_RANK[left.status] - WORKFLOW_RANK[right.status]);
