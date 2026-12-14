import {
  type WorkItemSignal,
  type WorkListGroup,
  type WorkListGroupHint,
  workListGroup,
  workListGroupCount,
  workListGroups,
} from "@t3tools/client-runtime/fd/work-management";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";

/** A group header, as a row of the list itself, so scrolling stays one recycled list. */
export interface WorkListHeader {
  readonly kind: "header";
  readonly key: string;
  readonly group: WorkListGroup;
  /** Null until the group's read has come back. */
  readonly count: number | null;
  readonly more: boolean;
  /** With `more`, every item the group's read matches, where its sources count them. */
  readonly total: number | null;
  readonly open: boolean;
}

/**
 * A line of the list that is no item: "nothing open" above the rest once the open read is in and
 * listed none, or loading under an open group whose first page is still being read.
 */
export type WorkListNote =
  | { readonly kind: "nothing-open"; readonly key: string }
  | { readonly kind: "loading"; readonly key: string };

/** A row, with the group header it sits under; no group in a flat list. */
export type WorkListEntry<Row> =
  | WorkListHeader
  | WorkListNote
  | (Row & { readonly kind: "row"; readonly group?: WorkListGroup | undefined });

/**
 * The rows of the mobile Work list: flat while a search or filter is on (`grouped` false), else
 * under web's group headers in web's order, each with its count, a folded group showing its header
 * alone, and Not started's waiting items after the rest. Done stays listed while its first page is
 * unread (`doneUnread`), so it can be unfolded.
 */
export const workListEntries = <
  Row extends {
    readonly key: string;
    readonly item: Pick<WorkItemSummary, "status" | "held" | "assignedToOther"> & {
      readonly blocked?: boolean;
    };
    readonly signal: WorkItemSignal | null;
  },
>(
  rows: ReadonlyArray<Row>,
  input: {
    readonly grouped: boolean;
    readonly hintOf: (item: Row["item"]) => WorkListGroupHint | null;
    readonly open: (group: WorkListGroup) => boolean;
    readonly doneUnread: boolean;
    readonly reads: {
      readonly openMore: boolean;
      readonly closedRead: boolean;
      readonly closedMore: boolean;
      /** Done's whole count where every source counted it, else null. */
      readonly closedTotal?: number | null;
    };
    /** The open read is in and every row listed is done. */
    readonly nothingOpen?: boolean;
  },
): Array<WorkListEntry<Row>> => {
  const lead: Array<WorkListNote> =
    input.nothingOpen === true ? [{ kind: "nothing-open", key: "\u0000nothing-open" }] : [];
  if (!input.grouped) return [...lead, ...rows.map((row) => ({ ...row, kind: "row" as const }))];
  const grouped = workListGroups(
    rows,
    (row) => workListGroup(row.item, row.signal, input.hintOf(row.item)),
    input.doneUnread ? ["done"] : [],
    (row) => row.item.blocked === true,
  ).flatMap(({ group, entries }): Array<WorkListEntry<Row>> => {
    const open = input.open(group);
    const header: WorkListHeader = {
      kind: "header",
      key: `\u0000group:${group}`,
      group,
      ...workListGroupCount(group, entries.length, input.reads),
      total: group === "done" ? (input.reads.closedTotal ?? null) : null,
      open,
    };
    const loading: Array<WorkListNote> =
      open && header.count === null ? [{ kind: "loading", key: `\u0000loading:${group}` }] : [];
    return [
      header,
      ...(open ? entries.map((row) => ({ ...row, kind: "row" as const, group })) : []),
      ...loading,
    ];
  });
  return [...lead, ...grouped];
};
