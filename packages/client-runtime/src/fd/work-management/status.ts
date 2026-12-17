import type { WorkStatus, WorkWorkflowStatus } from "@t3tools/contracts/fd/work-management";

import { sameStatusName } from "./writes.ts";

/**
 * The families a status's mark belongs to, in workflow order: each keeps one colour and one base
 * shape on every surface, and the statuses of one workflow in a family draw apart inside it.
 */
export const WORK_STATUS_FAMILIES = [
  "draft",
  "todo",
  "progress",
  "review",
  "testing",
  "blocked",
  "done",
  "cancelled",
  "unknown",
] as const;
export type WorkStatusFamily = (typeof WORK_STATUS_FAMILIES)[number];

type CountedFamily = Exclude<WorkStatusFamily, "progress">;

/**
 * How many statuses of one family in a workflow draw apart: the first plainly, the next ones with
 * one, two or three dots. Later ones of that family draw the last of these again.
 */
export const WORK_STATUS_FAMILY_MARKS = 4;

/**
 * A status's mark: its family alone, its family and which later status of it (`draft-2`), or
 * an in-progress status's fill as a fraction of its ring (`progress-2/5`).
 */
export type WorkStatusMark =
  | CountedFamily
  | `${CountedFamily}-${number}`
  | `progress-${number}/${number}`;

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
const NAMED_UNFINISHED: ReadonlyArray<readonly [RegExp, WorkStatusFamily]> = [
  [/\b(blocked|on hold|impeded)\b/, "blocked"],
  [/\b(review|reviewing)\b/, "review"],
  [/\b(qa|test|testing|verify|verification)\b/, "testing"],
  [/\b(draft|backlog)\b/, "draft"],
];

const finished = (status: WorkStatus) => status === "done" || status === "cancelled";

/** A status's family: by its tracker's name where that says one, else by its Work status. */
const familyOf = (status: WorkStatus, name: string | undefined): WorkStatusFamily => {
  if (name !== undefined) {
    const words = name.trim().toLowerCase().replace(/[’‘`]/g, "'");
    if (CANCELLED_NAME.test(words)) return "cancelled";
    const named = finished(status)
      ? undefined
      : NAMED_UNFINISHED.find(([pattern]) => pattern.test(words))?.[1];
    if (named !== undefined) return named;
  }
  return status === "in_progress" ? "progress" : status;
};

const HALF: WorkStatusMark = "progress-1/2";

/** The family a mark belongs to, which of it, and an in-progress mark's fill of its ring. */
export const workStatusMarkParts = (
  mark: WorkStatusMark,
): {
  readonly family: WorkStatusFamily;
  readonly variant: number;
  readonly fill: number | null;
} => {
  const [family, rest] = mark.split("-") as [WorkStatusFamily, string | undefined];
  if (family === "progress") {
    const [step, steps] = (rest ?? "1/2").split("/").map(Number) as [number, number];
    return { family, variant: 0, fill: step / steps };
  }
  return { family, variant: rest === undefined ? 0 : Number(rest), fill: null };
};

const workflowMarks = new WeakMap<
  ReadonlyArray<WorkflowStatus>,
  ReadonlyArray<readonly [string, WorkStatusMark]>
>();

/**
 * Every status's mark in one source's workflow, chosen once from its own order: in-progress
 * statuses fill their ring by their place among those that draw a fill, in as many steps as there
 * are, and each other family counts its statuses up to `WORK_STATUS_FAMILY_MARKS`.
 */
const marksOf = (
  workflow: ReadonlyArray<WorkflowStatus>,
): ReadonlyArray<readonly [string, WorkStatusMark]> => {
  const known = workflowMarks.get(workflow);
  if (known !== undefined) return known;
  const steps = workflow.map((step) => ({
    name: step.name,
    family: familyOf(step.status, step.name),
  }));
  const fills = steps.filter((step) => step.family === "progress").length;
  const counts = new Map<WorkStatusFamily, number>();
  const marks = steps.map(({ name, family }): readonly [string, WorkStatusMark] => {
    const index = counts.get(family) ?? 0;
    counts.set(family, index + 1);
    if (family === "progress") return [name, `progress-${index + 1}/${fills + 1}`];
    const variant = Math.min(index, WORK_STATUS_FAMILY_MARKS - 1);
    return [name, variant === 0 ? family : `${family}-${variant}`];
  });
  workflowMarks.set(workflow, marks);
  return marks;
};

/**
 * The mark a status draws: blocked where the item is, else its own mark in its source's
 * `workflow`, else its family's first. Ask with the source's workflow, in the order the source
 * lists it, so an item, a column and a filter of one status draw it alike.
 */
export const workStatusMark = (
  shown: WorkStatus | WorkShownStatus,
  workflow?: ReadonlyArray<WorkflowStatus> | null,
): WorkStatusMark => {
  const { status, name, blocked } = typeof shown === "string" ? { status: shown } : shown;
  const family = familyOf(status, name);
  if (family !== "cancelled" && blocked === true && !finished(status)) return "blocked";
  const own =
    name === undefined || workflow == null
      ? undefined
      : marksOf(workflow).find(([step]) => sameStatusName(step, name))?.[1];
  if (own !== undefined && workStatusMarkParts(own).family === family) return own;
  return family === "progress" ? HALF : family;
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
