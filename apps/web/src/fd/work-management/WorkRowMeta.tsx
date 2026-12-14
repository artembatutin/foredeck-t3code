import type {
  WorkRowMetaPart,
  WorkShownPriority,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkPerson, WorkPriorityOption } from "@t3tools/contracts/fd/work-management";
import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { WorkPriorityMark } from "./shared";
import {
  WorkAssigneePicker,
  type WorkFieldItem,
  type WorkFieldUpdate,
  workPriorityLabel,
  WorkPriorityMenu,
} from "./WorkItemFields";

/** The item's own priority, as quiet meta text: a property of the item, not something waiting on you. */
function WorkRowPriority({
  priority,
  scheme,
}: {
  priority: WorkShownPriority;
  scheme: ReadonlyArray<WorkPriorityOption> | null;
}) {
  const messages = useMessages();
  return (
    <>
      <WorkPriorityMark priority={priority} scheme={scheme} className="size-3" />
      {workPriorityLabel(priority, messages)}
    </>
  );
}

/**
 * What a row's or card's meta may change in place, each only where the item's source can write it:
 * its priority through the panel's priority menu, its assignee through the panel's picker.
 */
export interface WorkRowMetaEdit {
  readonly environmentId: EnvironmentId;
  readonly item: WorkFieldItem;
  readonly priority: boolean;
  readonly assignee: {
    readonly searchable: boolean;
    readonly assignToMe: boolean;
    readonly suggestions: ReadonlyArray<WorkPerson>;
    /** Opened from elsewhere, such as the right-click menu's Find a person. */
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  } | null;
  readonly update: WorkFieldUpdate;
}

/**
 * A meta field that opens its menu: text like the rest of the line until hovered or focused. Its
 * pointer never reaches the row or card under it, so it neither opens the item nor drags the card.
 */
const CONTROL =
  "pointer-events-auto relative z-10 inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm decoration-dotted underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:text-foreground";

const stopPointer = (event: { stopPropagation: () => void }) => event.stopPropagation();

const TRUNCATED_META = new Set(["line", "mention", "labels", "versions", "sentry"]);

/** A Work item's meta line, the same on its list row and its board card; labels truncate first. */
export function WorkRowMeta({
  parts,
  priorityScheme,
  className,
  edit,
}: {
  parts: ReadonlyArray<WorkRowMetaPart>;
  priorityScheme: ReadonlyArray<WorkPriorityOption> | null;
  className?: string;
  /** Where given, the priority and assignee open their menus. */
  edit?: WorkRowMetaEdit | null | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const assignee = edit?.assignee ?? null;
  // A quiet row stays quiet: with no one assigned, Unassigned shows only while it is hovered.
  const unassigned = edit != null && assignee !== null && edit.item.assignee === null;
  if (parts.length === 0 && !unassigned) return null;
  const separatorOf = (index: number) => (index === 0 ? null : "· ");
  const field = (key: string, separator: ReactNode, control: ReactNode) => (
    <span key={key} className="flex min-w-0 shrink-0 items-center" onPointerDown={stopPointer}>
      {separator}
      {control}
    </span>
  );
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5", className)} data-row-meta>
      {parts.map((part, index) => {
        if (part.kind === "priority") {
          const priority = { level: part.priority, name: part.name };
          if (edit?.priority === true) {
            return field(
              part.kind,
              index === 0 ? "" : "·",
              <WorkPriorityMenu
                item={edit.item}
                priorities={priorityScheme}
                update={edit.update}
                trigger={
                  <button
                    type="button"
                    data-row-control="priority"
                    className={cn(CONTROL, index > 0 && "ms-1")}
                    aria-label={gt`Priority: ${{ priority: workPriorityLabel(priority, messages) }}`}
                  />
                }
              >
                <WorkRowPriority priority={priority} scheme={priorityScheme} />
              </WorkPriorityMenu>,
            );
          }
          return (
            <span key={part.kind} className="flex shrink-0 items-center gap-1">
              {index === 0 ? "" : "·"}
              <WorkRowPriority priority={priority} scheme={priorityScheme} />
            </span>
          );
        }
        if (part.kind === "assignee" && edit != null && assignee !== null) {
          return field(
            part.kind,
            separatorOf(index),
            <WorkAssigneePicker
              environmentId={edit.environmentId}
              item={edit.item}
              searchable={assignee.searchable}
              assignToMe={assignee.assignToMe}
              update={edit.update}
              suggestions={assignee.suggestions}
              open={assignee.open}
              onOpenChange={assignee.onOpenChange}
              trigger={
                <button type="button" data-row-control="assignee" className={cn(CONTROL, "ms-1")} />
              }
              triggerContent={<span className="truncate">{part.text}</span>}
            />,
          );
        }
        return (
          <span
            key={part.kind}
            className={cn(
              TRUNCATED_META.has(part.kind) ? "truncate" : "shrink-0",
              part.kind === "place" && "tabular-nums font-medium text-foreground",
            )}
          >
            {separatorOf(index)}
            {part.text}
          </span>
        );
      })}
      {unassigned && edit != null && assignee !== null ? (
        <span
          key="unassigned"
          data-row-unassigned
          className={cn(
            "flex shrink-0 items-center opacity-0 transition-opacity",
            "group-hover/work-item:opacity-100 group-focus-within/work-item:opacity-100 has-[[data-popup-open]]:opacity-100",
          )}
          onPointerDown={stopPointer}
        >
          {parts.length === 0 ? null : "· "}
          <WorkAssigneePicker
            environmentId={edit.environmentId}
            item={edit.item}
            searchable={assignee.searchable}
            assignToMe={assignee.assignToMe}
            update={edit.update}
            suggestions={assignee.suggestions}
            open={assignee.open}
            onOpenChange={assignee.onOpenChange}
            trigger={
              <button
                type="button"
                data-row-control="assignee"
                className={cn(CONTROL, parts.length > 0 && "ms-1", "text-muted-foreground/70")}
              />
            }
            triggerContent={gt`Unassigned`}
          />
        </span>
      ) : null}
    </span>
  );
}
