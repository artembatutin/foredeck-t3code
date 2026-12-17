import {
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

import { FdItemRow, FdRelativeTime, FdRowState } from "../list-rows";
import { workStatusName, WorkStatusMark } from "./shared";
import {
  useWorkItemQuickEdit,
  type WorkItemMenuStatus,
  type WorkQuickUpdate,
} from "./WorkQuickEdit";
import { WorkRowAssignee, WorkRowDetails, WorkRowPriority } from "./WorkRowMeta";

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

/** The button that opens an item, in its list row or board card. */
export const workItemOpener = (listItem: Element | null | undefined) =>
  listItem?.querySelector<HTMLButtonElement>("[data-fd-row-open]") ??
  listItem?.querySelector<HTMLButtonElement>("button") ??
  null;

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
    focusTarget: () => workItemOpener(listItem.current),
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
 * The item row both lists draw. Its status is its mark, which opens the statuses; the second line
 * says what is happening with the item, then its fields, each changed in place.
 */
export function WorkItemListRowView({
  edits,
  item,
  signals,
  statusWorkflow,
  metaParts,
  priorityScheme,
  state,
  project,
  time,
  move,
  selected = false,
  onOpen,
}: {
  edits: ReturnType<typeof useWorkItemListRow>["edits"];
  item: WorkItemSummary;
  signals?: ReactNode;
  /** The source's own statuses, which place an in-progress status's mark. */
  statusWorkflow?: ReadonlyArray<WorkWorkflowStatus> | null;
  metaParts: ReadonlyArray<WorkRowMetaPart>;
  priorityScheme: ReadonlyArray<WorkPriorityOption> | null;
  /** What is happening with the item, an `FdRowState`; without it, its place in a queue. */
  state?: ReactNode;
  /** The item's project, where the page lists several. */
  project?: string | undefined;
  /** What the time column counts from; the item's last change when left out. */
  time?: string | undefined;
  move?: ReactNode;
  selected?: boolean;
  onOpen: () => void;
}) {
  const messages = useMessages();
  const edit = edits.metaEdit;
  const status = workItemStatus(item);
  const at = time ?? item.updatedAt;
  const place = metaParts.flatMap((part) => (part.kind === "place" ? [part] : []))[0];
  return (
    <FdItemRow
      glyph={edits.statusControl(
        <WorkStatusMark status={status} workflow={statusWorkflow} className="size-4" />,
        workStatusName(status, messages),
      )}
      reference={workItemKeyLabel(item)}
      title={
        // Muted while it waits on an open item, so the rows that can start read first.
        item.blocked ? <span className="text-muted-foreground">{item.title}</span> : item.title
      }
      titleEditor={edits.titleEditor}
      signals={signals}
      cells={{
        delivery:
          state ??
          (place === undefined ? null : (
            <FdRowState
              tone="neutral"
              phrase={place.text}
              detail={place.title}
              onPress={edits.select(onOpen)}
            />
          )),
        project: project === undefined ? null : <span className="truncate">{project}</span>,
        priority: <WorkRowPriority parts={metaParts} scheme={priorityScheme} edit={edit} />,
        assignee: <WorkRowAssignee parts={metaParts} edit={edit} />,
        labels: <WorkRowDetails parts={metaParts} labels={item.labels} edit={edit} />,
        updated: at ? <FdRelativeTime short at={at} className="pointer-events-auto" /> : null,
      }}
      selected={selected}
      onSelect={edits.select(onOpen)}
      onSelectPress={edits.press}
      move={move}
      menu={edits.menuButton}
    />
  );
}
