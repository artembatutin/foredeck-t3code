import {
  isWorkNativeStatus,
  type WorkItemSummary,
  type WorkNativeStatus,
  type WorkSetStatusInput,
  type WorkSource,
  type WorkSourceId,
  type WorkStatus,
  type WorkTransition,
  type WorkWorkflowStatus,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";

import { workReadyFirst } from "./model.ts";
import {
  sameStatusName,
  type WorkCommandResult,
  workStatusInput,
  type WorkWriteOutcome,
  workWriteOutcome,
} from "./writes.ts";

/**
 * The Work board, shared by web and mobile: one column per workflow status of a project's
 * sources, where each card sits, and what dropping a card on a column does.
 */

const WORK_STATUS_RANK: Readonly<Record<WorkStatus, number>> = {
  todo: 0,
  in_progress: 1,
  done: 2,
  cancelled: 3,
  unknown: 4,
};

/** Work's own statuses as a source without names of its own lists them; the server names them so. */
const WORK_OWN_WORKFLOW: ReadonlyArray<WorkWorkflowStatus> = [
  { id: "todo", name: "To do", status: "todo" },
  { id: "in_progress", name: "In progress", status: "in_progress" },
  { id: "done", name: "Done", status: "done" },
  { id: "cancelled", name: "Cancelled", status: "cancelled" },
];

/** Whether a workflow status is one of Work's own rather than a tracker's named status. */
const workOwnWorkflowStatus = (status: WorkWorkflowStatus): boolean => status.id === status.status;

export interface WorkBoardColumn {
  readonly key: string;
  readonly name: string;
  readonly status: WorkStatus;
  /** Work's own status, which a surface names in its own words. */
  readonly own: boolean;
  /** How each source that has this column names it. A source missing here refuses the drop. */
  readonly statuses: ReadonlyMap<WorkSourceId, WorkWorkflowStatus>;
  /** Done and cancelled columns start folded and read their items only once opened. */
  readonly closed: boolean;
  /**
   * A column of the board: some source with it shows it in its settings' Board columns, or chose
   * none. A hidden one is still a status to move to.
   */
  readonly shown: boolean;
  /** The folded column at the end for items no shown column of their Work status holds. */
  readonly other?: true;
}

/** The key of the board's Other statuses column. */
export const WORK_BOARD_OTHER_KEY = "other:";

/**
 * Where a column of `rank` goes from `from` on: before the first of a higher rank, else last. A
 * Markdown workflow keeps its editor's order, so the columns need not be sorted by rank.
 */
const beforeHigherRank = (
  statuses: ReadonlyArray<WorkStatus>,
  rank: number,
  from: number,
): number => {
  const at = statuses.findIndex(
    (status, index) => index >= from && WORK_STATUS_RANK[status] > rank,
  );
  return at === -1 ? statuses.length : at;
};

const columnKey = (status: WorkWorkflowStatus) =>
  `${status.status}:${status.name.trim().toLowerCase()}`;

/**
 * A source's statuses: those its server read, else Work's own that it can hold (all four for a
 * source with transitions), for a server without workflows or a read that failed.
 */
export const workBoardWorkflow = (
  source: Pick<WorkSource, "capabilities">,
  read: ReadonlyArray<WorkWorkflowStatus> | null,
): ReadonlyArray<WorkWorkflowStatus> =>
  read ??
  WORK_OWN_WORKFLOW.filter(
    (status) =>
      source.capabilities.transitions ||
      (isWorkNativeStatus(status.status) && source.capabilities.statuses.includes(status.status)),
  );

/**
 * The board's columns in workflow order, or the order the first source that chose its columns
 * chose them in. Same-named statuses of one Work status share a column across sources.
 * `workStatusColumns` keeps all four of Work's own statuses, as a server without workflows shows.
 */
export const workBoardColumns = (
  workflows: ReadonlyArray<{
    readonly sourceId: WorkSourceId;
    readonly statuses: ReadonlyArray<WorkWorkflowStatus>;
    /** The status ids the source's settings show as columns; null or absent shows them all. */
    readonly shown?: ReadonlyArray<string> | null | undefined;
  }>,
  options: { readonly workStatusColumns?: boolean } = {},
): ReadonlyArray<WorkBoardColumn> => {
  const keys: Array<string> = [];
  const columns = new Map<
    string,
    {
      name: string;
      status: WorkStatus;
      own: boolean;
      statuses: Map<WorkSourceId, WorkWorkflowStatus>;
    }
  >();
  const place = (sourceId: WorkSourceId | null, statuses: ReadonlyArray<WorkWorkflowStatus>) => {
    let after = -1;
    for (const status of statuses) {
      const key = columnKey(status);
      const existing = columns.get(key);
      if (existing !== undefined) {
        if (sourceId !== null && !existing.statuses.has(sourceId)) {
          existing.statuses.set(sourceId, status);
        }
        after = keys.indexOf(key);
        continue;
      }
      columns.set(key, {
        name: status.name,
        status: status.status,
        own: workOwnWorkflowStatus(status),
        statuses: new Map(sourceId === null ? [] : [[sourceId, status]]),
      });
      // Right after the status it follows in this workflow where both have one rank, else after
      // it before the first column of a higher rank.
      const rank = WORK_STATUS_RANK[status.status];
      const at =
        after >= 0 && WORK_STATUS_RANK[columns.get(keys[after]!)!.status] === rank
          ? after + 1
          : beforeHigherRank(
              keys.map((other) => columns.get(other)!.status),
              rank,
              after + 1,
            );
      keys.splice(at, 0, key);
      after = at;
    }
  };
  for (const workflow of workflows) place(workflow.sourceId, workflow.statuses);
  if (options.workStatusColumns === true) place(null, WORK_OWN_WORKFLOW);
  // The first source that chose its columns orders them as it lists them, in the slots they hold.
  const ordering = workflows.find((workflow) => (workflow.shown ?? null) !== null);
  if (ordering !== undefined) {
    const rankOf = (key: string) =>
      ordering.shown!.indexOf(columns.get(key)!.statuses.get(ordering.sourceId)?.id ?? "");
    const slots = keys.flatMap((key, index) => (rankOf(key) === -1 ? [] : [index]));
    const ordered = slots.map((index) => keys[index]!).sort((a, b) => rankOf(a) - rankOf(b));
    slots.forEach((slot, index) => {
      keys[slot] = ordered[index]!;
    });
  }
  const chosen = new Map(workflows.map((workflow) => [workflow.sourceId, workflow.shown ?? null]));
  return keys.map((key) => {
    const column = columns.get(key)!;
    return {
      key,
      ...column,
      closed: column.status === "done" || column.status === "cancelled",
      // A Work status column no source has, or one a source shows or chose nothing for.
      shown:
        column.statuses.size === 0 ||
        [...column.statuses].some(([sourceId, status]) => {
          const ids = chosen.get(sourceId) ?? null;
          return ids === null || ids.includes(status.id);
        }),
    };
  });
};

/**
 * The column an item sits in: its tracker status where the source names one, else its source's
 * own column of its Work status, else its source's first column of that Work status, else any
 * column of that status. Null where no column has it.
 */
export const workBoardColumnOf = (
  columns: ReadonlyArray<WorkBoardColumn>,
  item: Pick<WorkItemSummary, "ref" | "status" | "nativeStatus">,
): WorkBoardColumn | null => {
  const sourceId = item.ref.sourceId;
  const native = item.nativeStatus;
  return (
    (native === null
      ? undefined
      : columns.find((column) => {
          const status = column.statuses.get(sourceId);
          return (
            status !== undefined &&
            !workOwnWorkflowStatus(status) &&
            (status.id === native.id || sameStatusName(status.name, native.name))
          );
        })) ??
    // Work's own status before another of the source's that counts as the same, whatever its order.
    columns.find((column) => {
      const status = column.statuses.get(sourceId);
      return status !== undefined && workOwnWorkflowStatus(status) && status.id === item.status;
    }) ??
    columns.find((column) => column.statuses.get(sourceId)?.status === item.status) ??
    columns.find((column) => column.status === item.status) ??
    null
  );
};

/** A move the board shows before its write has come back: the card stays put until it fails. */
export interface WorkBoardPendingMove {
  readonly columnKey: string;
  /** The item's revision when it was dropped; once a read brings another, the read wins. */
  readonly revision: string;
}

/** The item's own column: the one it was dropped on while that move is pending, else its status's. */
export const workBoardStatusColumn = (
  columns: ReadonlyArray<WorkBoardColumn>,
  item: Pick<WorkItemSummary, "ref" | "revision" | "status" | "nativeStatus">,
  pending: ReadonlyMap<string, WorkBoardPendingMove> = new Map(),
): WorkBoardColumn | null => {
  const move = pending.get(workItemRefString(item.ref));
  const moved =
    move !== undefined && move.revision === item.revision
      ? columns.find((column) => column.key === move.columnKey)
      : undefined;
  return moved ?? workBoardColumnOf(columns, item);
};

/**
 * The shown columns with their cards in `entries`' order, To do's waiting cards last. A moved card
 * sits where it was dropped; one whose column is hidden, in the nearest shown column of its Work
 * status, else a folded Other statuses column; one no column has, in a column of its Work status.
 */
export const workBoardLayout = <Entry>(
  columns: ReadonlyArray<WorkBoardColumn>,
  entries: ReadonlyArray<Entry>,
  itemOf: (entry: Entry) => WorkItemSummary,
  pending: ReadonlyMap<string, WorkBoardPendingMove> = new Map(),
): ReadonlyArray<{ readonly column: WorkBoardColumn; readonly entries: ReadonlyArray<Entry> }> => {
  const shown = columns.filter((column) => column.shown);
  const hiding = shown.length < columns.length;
  const byKey = new Map<string, Array<Entry>>(shown.map((column) => [column.key, []]));
  let other: WorkBoardColumn | null = null;
  for (const entry of entries) {
    const item = itemOf(entry);
    const own = workBoardStatusColumn(columns, item, pending);
    let column: WorkBoardColumn | null | undefined = own?.shown === true ? own : undefined;
    if (column === undefined && (own !== null || hiding)) {
      const from = own === null ? 0 : columns.indexOf(own);
      column = columns
        .filter((candidate) => candidate.shown && candidate.status === item.status)
        .sort(
          (left, right) =>
            Math.abs(columns.indexOf(left) - from) - Math.abs(columns.indexOf(right) - from) ||
            columns.indexOf(left) - columns.indexOf(right),
        )[0];
      if (column === undefined) {
        other ??= {
          key: WORK_BOARD_OTHER_KEY,
          name: "Other statuses",
          status: "unknown",
          own: false,
          statuses: new Map(),
          closed: true,
          shown: true,
          other: true,
        };
        column = other;
        if (!byKey.has(column.key)) byKey.set(column.key, []);
      }
    }
    if (column === null || column === undefined) {
      const own = WORK_OWN_WORKFLOW.find((status) => status.status === item.status);
      column = {
        key: `${item.status}:`,
        name: own?.name ?? "Unknown",
        status: item.status,
        own: true,
        statuses: new Map(),
        closed: item.status === "done" || item.status === "cancelled",
        shown: true,
      };
      shown.splice(
        beforeHigherRank(
          shown.map((other) => other.status),
          WORK_STATUS_RANK[item.status],
          0,
        ),
        0,
        column,
      );
      byKey.set(column.key, []);
    }
    byKey.get(column.key)!.push(entry);
  }
  return [...shown, ...(other === null ? [] : [other])].map((column) => {
    const listed = byKey.get(column.key) ?? [];
    return {
      column,
      entries:
        column.status === "todo"
          ? workReadyFirst(listed, (entry) => itemOf(entry).blocked)
          : listed,
    };
  });
};

/** Whether a card of `sourceId` may be dropped on `column`: its source has that status. */
export const workBoardAccepts = (column: WorkBoardColumn, sourceId: WorkSourceId): boolean =>
  column.statuses.has(sourceId);

/** What a transition list offers for a move to `target`. */
type WorkBoardTransitionChoice =
  | { readonly _tag: "transition"; readonly transition: WorkTransition }
  | { readonly _tag: "choose"; readonly candidates: ReadonlyArray<WorkTransition> }
  | { readonly _tag: "no-transition" }
  | { readonly _tag: "needs-fields"; readonly transition: WorkTransition };

/**
 * The item's transition that leads to `target`: by name for a tracker's status, by Work status for
 * one of Work's own. Several are left to the owner; one that needs fields Work cannot fill is
 * refused, as the panel's menu refuses it.
 */
export const workBoardTransition = (
  target: WorkWorkflowStatus,
  transitions: ReadonlyArray<WorkTransition>,
): WorkBoardTransitionChoice => {
  const named = transitions.filter((transition) => sameStatusName(transition.toName, target.name));
  let leading = named;
  if (workOwnWorkflowStatus(target)) {
    const reaching = transitions.filter((transition) => transition.to === target.status);
    // A source with statuses of its own beside Work's names Work's own too; the name picks it.
    const exact = reaching.filter((transition) => named.includes(transition));
    leading = exact.length > 0 ? exact : reaching;
  }
  const [only] = leading;
  if (only === undefined) return { _tag: "no-transition" };
  if (leading.length > 1) return { _tag: "choose", candidates: leading };
  return only.requiresFields
    ? { _tag: "needs-fields", transition: only }
    : { _tag: "transition", transition: only };
};

/** Whether `transitions` hold none that leads to `column`, so a move there is refused unsent. */
export const workBoardUnreachable = (
  column: WorkBoardColumn,
  sourceId: WorkSourceId,
  transitions: ReadonlyArray<WorkTransition>,
): boolean => {
  const target = column.statuses.get(sourceId);
  return target !== undefined && workBoardTransition(target, transitions)._tag === "no-transition";
};

/**
 * The columns other than `from` that an item of `sourceId` reaches by one of `transitions` that
 * Work can make, in board order.
 */
export const workBoardReachable = (
  columns: ReadonlyArray<WorkBoardColumn>,
  sourceId: WorkSourceId,
  transitions: ReadonlyArray<WorkTransition>,
  from: WorkBoardColumn | null,
): ReadonlyArray<WorkBoardColumn> =>
  columns.filter((column) => {
    const target = column.statuses.get(sourceId);
    if (target === undefined || column.key === from?.key) return false;
    const choice = workBoardTransition(target, transitions);
    return (
      choice._tag === "transition" ||
      (choice._tag === "choose" && choice.candidates.some((one) => !one.requiresFields))
    );
  });

/** What a drop did, for the board to show: nothing, why not, a choice, or the write's outcome. */
export type WorkBoardMoveOutcome<A> =
  | { readonly _tag: "stay" }
  | { readonly _tag: "refused"; readonly reason: "not-in-workflow" }
  /** `transitions` are the item's, as read for the drop, to say where it can go instead. */
  | {
      readonly _tag: "refused";
      readonly reason: "no-transition";
      readonly transitions: ReadonlyArray<WorkTransition>;
    }
  | {
      readonly _tag: "refused";
      readonly reason: "needs-fields";
      readonly transition: WorkTransition;
    }
  | { readonly _tag: "choose"; readonly candidates: ReadonlyArray<WorkTransition> }
  /** The item's transitions could not be read; `message` is the read's own, where it had one. */
  | { readonly _tag: "unread"; readonly message: string | null }
  | {
      readonly _tag: "written";
      readonly change: { readonly status: WorkNativeStatus } | { readonly transitionId: string };
      readonly outcome: WorkWriteOutcome<A>;
    };

/**
 * Runs a drop of `item` on `column`. A source with transitions moves by the item's transition
 * that leads there, read when the card is dropped; other sources take the column's Work status.
 * Nothing is written unless exactly one usable way leads there.
 */
export const runWorkBoardMove = async <A>(input: {
  readonly item: Pick<WorkItemSummary, "ref" | "revision" | "status" | "nativeStatus">;
  readonly source: Pick<WorkSource, "capabilities">;
  readonly from: WorkBoardColumn | null;
  readonly column: WorkBoardColumn;
  readonly releaseId: string;
  readonly loadTransitions: () => Promise<WorkCommandResult<ReadonlyArray<WorkTransition>>>;
  readonly setStatus: (input: WorkSetStatusInput) => Promise<WorkCommandResult<A>>;
}): Promise<WorkBoardMoveOutcome<A>> => {
  if (input.from?.key === input.column.key) return { _tag: "stay" };
  const target = input.column.statuses.get(input.item.ref.sourceId);
  if (target === undefined) return { _tag: "refused", reason: "not-in-workflow" };
  let change: { readonly status: WorkNativeStatus } | { readonly transitionId: string };
  if (input.source.capabilities.transitions) {
    const loaded = workWriteOutcome(await input.loadTransitions());
    if (loaded._tag !== "success") {
      return { _tag: "unread", message: loaded._tag === "failed" ? loaded.message : null };
    }
    const choice = workBoardTransition(target, loaded.value);
    switch (choice._tag) {
      case "no-transition":
        return { _tag: "refused", reason: "no-transition", transitions: loaded.value };
      case "needs-fields":
        return { _tag: "refused", reason: "needs-fields", transition: choice.transition };
      case "choose":
        return { _tag: "choose", candidates: choice.candidates };
      case "transition":
        change = { transitionId: choice.transition.id };
    }
  } else {
    if (!isWorkNativeStatus(target.status)) return { _tag: "refused", reason: "not-in-workflow" };
    change = { status: target.status };
  }
  const outcome = workWriteOutcome(
    await input.setStatus(workStatusInput(input.item, change, { releaseId: input.releaseId })),
  );
  return { _tag: "written", change, outcome };
};

/**
 * Whether a refused move can be sent again with a comment: its transition's only required field is
 * a comment, or the tracker's refusal asks for one, as a workflow validator does ("Reason is
 * Required in the Comments").
 */
export const workMoveWantsComment = (
  refusal:
    | { readonly _tag: "needs-fields"; readonly transition: WorkTransition }
    | { readonly _tag: "failed"; readonly message: string },
): boolean =>
  refusal._tag === "needs-fields"
    ? refusal.transition.needsComment === true
    : /\bcomments?\b/i.test(refusal.message);
