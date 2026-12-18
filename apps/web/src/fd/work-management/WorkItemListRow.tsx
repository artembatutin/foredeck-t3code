import {
  WORK_STATUS_LABELS,
  type WorkRowMetaPart,
  workItemKeyLabel,
  workItemStatus,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  WorkItemSummary,
  WorkPerson,
  WorkPriorityOption,
  WorkSource,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import { useMessages } from "gt-react";
import { type KeyboardEvent, type ReactNode, useRef } from "react";

import { cn } from "../../lib/utils";
import {
  FD_LIST_COLUMNS,
  FD_TONE_MARK,
  type FdListColumn,
  FdListRow,
  FdRelativeTime,
  type FdTone,
  useFdListTable,
} from "../list-rows";
import { WorkStatusBadge, WorkStatusMark } from "./shared";
import {
  useWorkItemQuickEdit,
  type WorkItemMenuStatus,
  type WorkQuickUpdate,
} from "./WorkQuickEdit";
import { WorkRowAssignee, WorkRowDetails, WorkRowPlace, WorkRowPriority } from "./WorkRowMeta";

/** What a screen lets an item's row change, read from the item's source and this connection. */
export interface WorkItemRowEdit {
  /** Null while the item's source is unread; nothing is changed then. */
  readonly source: WorkSource | null;
  /** Whether this connection may write Work; the row changes only what its source can write. */
  readonly canWrite: boolean;
  /** The source's own priorities, which place a name Work does not know. */
  readonly priorities: ReadonlyArray<WorkPriorityOption> | null;
  readonly update: WorkQuickUpdate;
  /** Read only while a picker or the menu is open. */
  readonly suggestions: () => ReadonlyArray<WorkPerson>;
  /** The menu's Status, read only while it is open; null where the status cannot be set here. */
  readonly status: (() => WorkItemMenuStatus) | null;
  /** The labels the label picker offers with their counts, read only while it is open. */
  readonly labels?: (() => ReadonlyMap<string, number>) | undefined;
}

const rowButton = (listItem: Element | null) =>
  listItem?.querySelector<HTMLButtonElement>("button") ?? null;

/**
 * One item's row on the fd lists, Work's and Factory's alike: its edits in place (priority,
 * assignee, title) and its menu, the same from a right-click and its "⋯" button, with the
 * screen's own actions last. Spread `listItemProps` on the row's list item and place `menu` in it.
 */
export function useWorkItemListRow({
  environmentId,
  item,
  edit,
  holdOpen,
  menuItems,
}: {
  environmentId: EnvironmentId;
  item: WorkItemSummary;
  edit: WorkItemRowEdit;
  /** Read at a title's click: whether opening the item would hide or move the title. */
  holdOpen?: (() => boolean) | undefined;
  /** The screen's own actions, menu items, drawn only while the menu is open. */
  menuItems?: (() => ReactNode) | null | undefined;
}) {
  const listItem = useRef<HTMLDivElement>(null);
  const edits = useWorkItemQuickEdit({
    environmentId,
    source: edit.source,
    item,
    canWrite: edit.canWrite,
    priorities: edit.priorities,
    suggestions: edit.suggestions,
    update: edit.update,
    focusTarget: () => rowButton(listItem.current),
    status: edit.status,
    labelCounts: edit.labels,
    holdOpen: () => holdOpen?.() === true,
    menuItems,
  });
  return {
    edits,
    listItemProps: {
      ref: listItem,
      onContextMenu: edits.onContextMenu,
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => edits.onKeyDown(event, true),
    },
    menu: edits.menu,
  };
}

/**
 * The item's status as its mark, which names the status on hover, with a delivery's state as a
 * small dot in its tone at its corner; the state's word is in the row's meta, so the dot only
 * marks it.
 */
export function WorkItemGlyph({
  status,
  workflow,
  tone,
}: {
  status: Parameters<typeof WorkStatusBadge>[0]["status"];
  workflow?: ReadonlyArray<WorkWorkflowStatus> | null | undefined;
  tone?: FdTone | null | undefined;
}) {
  const messages = useMessages();
  const shown = typeof status === "string" ? { status } : status;
  return (
    <span className="relative flex">
      <WorkStatusMark
        status={status}
        workflow={workflow}
        label={shown.name ?? messages(WORK_STATUS_LABELS[shown.status])}
        className="size-4"
      />
      {tone == null ? null : (
        <span
          aria-hidden
          data-row-glyph-tone={tone}
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-background",
            FD_TONE_MARK[tone].dot,
          )}
        />
      )}
    </span>
  );
}

/**
 * The item row both lists draw: the item's status as its mark, the key (after a place, as Up next
 * numbers it), the title and signals on a line of their own; then a table's line of the page's
 * columns: the item's status, priority and assignee, what the screen says of its delivery, when
 * it last changed and its labels. Its one move and its "⋯" menu sit in the aside columns.
 */
export function WorkItemListRowView({
  edits,
  item,
  tone,
  place,
  signals,
  statusWorkflow,
  metaParts,
  priorityScheme,
  delivery,
  deliveryBelow,
  deliveryText = false,
  move,
  selected = false,
  onOpen,
}: {
  edits: ReturnType<typeof useWorkItemListRow>["edits"];
  item: WorkItemSummary;
  /** A delivery's state, as a dot on the glyph. */
  tone?: FdTone | null | undefined;
  /** Before the key: the item's place in an order, as Up next numbers it. */
  place?: ReactNode;
  signals?: ReactNode;
  /** The source's own statuses, which place an in-progress status's mark. */
  statusWorkflow?: ReadonlyArray<WorkWorkflowStatus> | null;
  metaParts: ReadonlyArray<WorkRowMetaPart>;
  priorityScheme: ReadonlyArray<WorkPriorityOption> | null;
  /** What the screen says of the item's delivery; without it, the item's place in the queue. */
  delivery?: ReactNode;
  /** A line under the cells, such as why the item's delivery waits. */
  deliveryBelow?: ReactNode;
  /** Whether `delivery` and `deliveryBelow` are plain text, which the row's button may hold. */
  deliveryText?: boolean;
  move?: ReactNode;
  selected?: boolean;
  onOpen: () => void;
}) {
  const table = useFdListTable();
  const edit = edits.metaEdit;
  const content: Record<FdListColumn, ReactNode> = {
    status: edits.statusControl(
      <WorkStatusBadge status={workItemStatus(item)} workflow={statusWorkflow} />,
    ),
    priority: <WorkRowPriority parts={metaParts} scheme={priorityScheme} edit={edit} />,
    assignee: <WorkRowAssignee parts={metaParts} edit={edit} />,
    labels: <WorkRowDetails parts={metaParts} labels={item.labels} edit={edit} />,
    delivery:
      delivery == null ? (
        <WorkRowPlace parts={metaParts} />
      ) : (
        <span data-row-delivery="" className="flex min-w-0 flex-1 items-center gap-1.5">
          {delivery}
        </span>
      ),
    updated: item.updatedAt ? <FdRelativeTime at={item.updatedAt} /> : null,
  };
  const cells = (table?.columns ?? FD_LIST_COLUMNS).map((column) => ({
    id: column,
    content: content[column],
  }));
  return (
    <FdListRow
      glyph={<WorkItemGlyph status={workItemStatus(item)} workflow={statusWorkflow} tone={tone} />}
      reference={
        place == null ? (
          workItemKeyLabel(item)
        ) : (
          <>
            <span data-row-place="" className="mr-1.5 font-medium text-foreground">
              {place}
            </span>
            {workItemKeyLabel(item)}
          </>
        )
      }
      title={
        // Muted while it waits on an open item, so the rows that can start read first.
        item.blocked ? <span className="text-muted-foreground">{item.title}</span> : item.title
      }
      signals={signals}
      // A button cannot hold the meta's controls or the title's field, so the title is the button.
      linkedMeta={
        edits.metaEdit !== null ||
        edits.renaming ||
        (!deliveryText && (delivery != null || deliveryBelow != null))
      }
      titleEditor={edits.titleEditor}
      cells={cells}
      metaBelow={deliveryBelow}
      selected={selected}
      onSelect={edits.select(onOpen)}
      onSelectPress={edits.press}
      aside={{ move, menu: edits.menuButton }}
    />
  );
}
