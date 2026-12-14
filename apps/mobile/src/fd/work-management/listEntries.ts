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
  readonly open: boolean;
}

/** A row, with the group header it sits under; no group in a flat list. */
export type WorkListEntry<Row> =
  | WorkListHeader
  | (Row & { readonly kind: "row"; readonly group?: WorkListGroup | undefined });

/**
 * The rows of the mobile Work list: flat while a search or filter is on (`grouped` false), else
 * under web's group headers in web's order, each with its count, a folded group showing its header
 * alone. Done stays listed while its first page is unread (`doneUnread`), so it can be unfolded.
 */
export const workListEntries = <
  Row extends {
    readonly key: string;
    readonly item: Pick<WorkItemSummary, "status" | "held" | "assignedToOther">;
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
    };
  },
): Array<WorkListEntry<Row>> => {
  if (!input.grouped) return rows.map((row) => ({ ...row, kind: "row" as const }));
  return workListGroups(
    rows,
    (row) => workListGroup(row.item, row.signal, input.hintOf(row.item)),
    input.doneUnread ? ["done"] : [],
  ).flatMap(({ group, entries }) => {
    const open = input.open(group);
    const header: WorkListHeader = {
      kind: "header",
      key: `\u0000group:${group}`,
      group,
      ...workListGroupCount(group, entries.length, input.reads),
      open,
    };
    return [
      header,
      ...(open ? entries.map((row) => ({ ...row, kind: "row" as const, group })) : []),
    ];
  });
};
