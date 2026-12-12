import type {
  WorkNativePriority,
  WorkPriority,
  WorkPriorityOption,
} from "@t3tools/contracts/fd/work-management";

/** The designed set of priority marks, most urgent first; every surface draws one of these. */
export const WORK_PRIORITY_MARKS = [
  "blocker",
  "critical",
  "high",
  "medium",
  "low",
  "lowest",
  "none",
] as const;
export type WorkPriorityMark = (typeof WORK_PRIORITY_MARKS)[number];

const MARK_BY_NAME: Readonly<Record<string, WorkPriorityMark>> = {
  blocker: "blocker",
  critical: "critical",
  highest: "critical",
  high: "high",
  major: "high",
  medium: "medium",
  normal: "medium",
  low: "low",
  minor: "low",
  lowest: "lowest",
  trivial: "lowest",
};

// An unknown name's place in its scheme picks among these; a stop sign is only ever named.
const MARK_BY_RANK: ReadonlyArray<WorkPriorityMark> = [
  "critical",
  "high",
  "medium",
  "low",
  "lowest",
];

/** A priority as an item or a picker holds it: Work's level, and the tracker's own name if any. */
export interface WorkShownPriority {
  readonly level: WorkPriority | null;
  readonly name?: string | undefined;
}

/**
 * The mark a priority draws: by its name, else by its place in its source's scheme, else by its
 * Work level. No priority draws `none`.
 */
export const workPriorityMark = (
  priority: WorkShownPriority,
  scheme?: ReadonlyArray<Pick<WorkPriorityOption, "name">> | null,
): WorkPriorityMark => {
  if (priority.name !== undefined) {
    const named = MARK_BY_NAME[priority.name.trim().toLowerCase()];
    if (named !== undefined) return named;
    const index = scheme?.findIndex((option) => option.name === priority.name) ?? -1;
    if (scheme && index >= 0) {
      return MARK_BY_RANK[Math.floor((index * MARK_BY_RANK.length) / scheme.length)] ?? "medium";
    }
  }
  return priority.level ?? "none";
};

/** An item's priority as it shows: its tracker's own name where it has one. */
export const workItemPriority = (item: {
  readonly priority: WorkPriority | null;
  readonly nativePriority?: WorkNativePriority | undefined;
}): WorkShownPriority =>
  item.nativePriority === undefined
    ? { level: item.priority }
    : { level: item.priority, name: item.nativePriority.name };

const LEVEL_PLACE: Readonly<Record<WorkPriority, number>> = {
  high: 1 / 6,
  medium: 3 / 6,
  low: 5 / 6,
};

/**
 * Where an item sorts by priority, 0 the most urgent: its place in its source's scheme, or the
 * middle of its level's third where it has none in a scheme read. No priority sorts last.
 */
export const workPriorityPlace = (
  item: {
    readonly priority: WorkPriority | null;
    readonly nativePriority?: WorkNativePriority | undefined;
  },
  scheme?: ReadonlyArray<Pick<WorkPriorityOption, "id">> | null,
): number => {
  const native = item.nativePriority;
  const index =
    native === undefined || !scheme ? -1 : scheme.findIndex((option) => option.id === native.id);
  if (scheme && index >= 0) return (index + 0.5) / scheme.length;
  return item.priority === null ? 2 : LEVEL_PLACE[item.priority];
};
