import type { WorkStatus, WorkWorkflowStatus } from "@t3tools/contracts/fd/work-management";

import { sameStatusName } from "./writes.ts";

/** The designed set of status marks, in workflow order; every surface draws one of these. */
export const WORK_STATUS_MARKS = [
  "draft",
  "todo",
  "progress-quarter",
  "progress-half",
  "progress-three-quarters",
  "review",
  "testing",
  "blocked",
  "done",
  "cancelled",
  "unknown",
] as const;
export type WorkStatusMark = (typeof WORK_STATUS_MARKS)[number];

/** A status as an item, a column or a filter holds it: Work's kind, the tracker's name if any. */
export interface WorkShownStatus {
  readonly status: WorkStatus;
  readonly name?: string | undefined;
  /** The item has open blockers; an unfinished status then shows as blocked. */
  readonly blocked?: boolean | undefined;
}

type WorkflowStatus = Pick<WorkWorkflowStatus, "name" | "status">;

// English names, matched by word; a finished status keeps its own mark unless it names a cancel.
const CANCELLED_NAME =
  /\b(cancell?ed|won'?t (do|fix)|rejected|declined|abandoned|obsolete|duplicate)\b/;
const NAMED_UNFINISHED: ReadonlyArray<readonly [RegExp, WorkStatusMark]> = [
  [/\b(blocked|on hold|impeded)\b/, "blocked"],
  [/\b(review|reviewing)\b/, "review"],
  [/\b(qa|test|testing|verify|verification)\b/, "testing"],
  [/\b(draft|backlog)\b/, "draft"],
];

const finished = (status: WorkStatus) => status === "done" || status === "cancelled";

const namedMark = (status: WorkStatus, name: string | undefined): WorkStatusMark | undefined => {
  if (name === undefined) return undefined;
  const words = name.trim().toLowerCase().replace(/[’‘`]/g, "'");
  if (CANCELLED_NAME.test(words)) return "cancelled";
  if (finished(status)) return undefined;
  return NAMED_UNFINISHED.find(([pattern]) => pattern.test(words))?.[1];
};

const PROGRESS: ReadonlyArray<WorkStatusMark> = [
  "progress-quarter",
  "progress-half",
  "progress-three-quarters",
];

/** How far `name` sits through the workflow's in-progress statuses that draw a fill. */
const progressMark = (
  name: string | undefined,
  workflow: ReadonlyArray<WorkflowStatus> | null | undefined,
): WorkStatusMark => {
  const steps = (workflow ?? []).filter(
    (step) => step.status === "in_progress" && namedMark(step.status, step.name) === undefined,
  );
  const index =
    name === undefined ? -1 : steps.findIndex((step) => sameStatusName(step.name, name));
  if (index < 0 || steps.length < 2) return "progress-half";
  return PROGRESS[Math.round((index * (PROGRESS.length - 1)) / (steps.length - 1))]!;
};

/**
 * The mark a status draws: blocked where the item is, else by its tracker's name, else by its
 * Work status, an in-progress one filled by its place in `workflow`'s in-progress statuses.
 */
export const workStatusMark = (
  shown: WorkStatus | WorkShownStatus,
  workflow?: ReadonlyArray<WorkflowStatus> | null,
): WorkStatusMark => {
  const { status, name, blocked } = typeof shown === "string" ? { status: shown } : shown;
  const named = namedMark(status, name);
  if (named === "cancelled") return named;
  if (blocked === true && !finished(status)) return "blocked";
  if (named !== undefined) return named;
  switch (status) {
    case "in_progress":
      return progressMark(name, workflow);
    default:
      return status;
  }
};

/** An item's status as it shows: its tracker's own name where it has one, and its blockers. */
export const workItemStatus = (item: {
  readonly status: WorkStatus;
  readonly nativeStatus: { readonly name: string } | null;
  readonly blocked?: boolean | undefined;
}): WorkShownStatus => ({
  status: item.status,
  ...(item.nativeStatus?.name === undefined ? {} : { name: item.nativeStatus.name }),
  ...(item.blocked === true ? { blocked: true } : {}),
});

/** A board column's status as it shows: the tracker's name, unless it is one of Work's own. */
export const workColumnStatus = (column: {
  readonly status: WorkStatus;
  readonly name: string;
  readonly own: boolean;
}): WorkShownStatus => (column.own ? { status: column.status } : column);
