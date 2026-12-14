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
  WorkSourceKind,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import { type KeyboardEvent, type ReactNode, useRef } from "react";

import { cn } from "../../lib/utils";
import { FD_TONE_MARK, FdListRow, type FdTone } from "../list-rows";
import { WorkSourceGlyph, WorkStatusBadge } from "./shared";
import {
  useWorkItemQuickEdit,
  type WorkItemMenuStatus,
  type WorkQuickUpdate,
} from "./WorkQuickEdit";
import { WorkRowMeta } from "./WorkRowMeta";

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
 * The item's source glyph, with a delivery's state as a small dot in its tone at its corner; the
 * state's word is in the row's meta, so the dot only marks it.
 */
export function WorkItemGlyph({
  kind,
  tone,
}: {
  kind: WorkSourceKind;
  tone?: FdTone | null | undefined;
}) {
  return (
    <span className="relative flex">
      <WorkSourceGlyph kind={kind} className="size-4" />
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
 * The item row both lists draw: the source glyph; then the key (after a place, as Up next numbers
 * it), the title, signals and the item's own status at the right; then the item's meta as Work
 * shows it, with what the screen adds of it after a separator, and the updated time. Its one move
 * and its "⋯" menu sit in the aside columns.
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
  prioritySlot = false,
  assigneeSlot = false,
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
  prioritySlot?: boolean;
  assigneeSlot?: boolean;
  /** What the screen says of the item's delivery, after the item's own meta. */
  delivery?: ReactNode;
  /** A line under the meta, such as why the item's delivery waits. */
  deliveryBelow?: ReactNode;
  /** Whether `delivery` and `deliveryBelow` are plain text, which the row's button may hold. */
  deliveryText?: boolean;
  move?: ReactNode;
  selected?: boolean;
  onOpen: () => void;
}) {
  const own = (
    <WorkRowMeta
      priorityScheme={priorityScheme}
      edit={edits.metaEdit}
      prioritySlot={prioritySlot}
      assigneeSlot={assigneeSlot}
      parts={metaParts}
    />
  );
  return (
    <FdListRow
      glyph={<WorkItemGlyph kind={item.kind} tone={tone} />}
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
      status={<WorkStatusBadge status={workItemStatus(item)} workflow={statusWorkflow} />}
      // A button cannot hold the meta's controls or the title's field, so the title is the button.
      linkedMeta={
        edits.metaEdit !== null ||
        edits.renaming ||
        (!deliveryText && (delivery != null || deliveryBelow != null))
      }
      titleEditor={edits.titleEditor}
      meta={
        delivery == null && deliveryBelow == null ? (
          own
        ) : (
          <span className="flex min-w-0 flex-col gap-0.5">
            {/* A narrow row moves the delivery under the item's own meta rather than clip it. */}
            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
              {metaParts.length > 0 ? (
                <span className="flex min-w-0 shrink items-center">{own}</span>
              ) : null}
              {delivery == null ? null : (
                <span data-row-delivery="" className="flex min-w-0 items-center gap-1.5">
                  {metaParts.length > 0 ? <span aria-hidden>·</span> : null}
                  {delivery}
                </span>
              )}
            </span>
            {deliveryBelow}
          </span>
        )
      }
      updatedAt={item.updatedAt}
      selected={selected}
      onSelect={edits.select(onOpen)}
      onSelectPress={edits.press}
      aside={{ move, menu: edits.menuButton }}
    />
  );
}
