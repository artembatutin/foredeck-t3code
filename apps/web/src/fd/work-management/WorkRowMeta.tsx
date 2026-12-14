import type {
  WorkRowMetaPart,
  WorkShownPriority,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkPerson, WorkPriorityOption } from "@t3tools/contracts/fd/work-management";
import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { WorkPriorityMark } from "./shared";
import {
  WorkAssigneePicker,
  type WorkFieldItem,
  type WorkFieldUpdate,
  workPriorityLabel,
  WorkPriorityMenu,
} from "./WorkItemFields";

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

/**
 * The item's own priority, as quiet meta text: a property of the item, not something waiting on
 * you. It leads the line in a slot one width down the list, so whatever follows starts in place.
 */
function WorkRowPriority({
  priority,
  scheme,
  edit,
}: {
  priority: WorkShownPriority | null;
  scheme: ReadonlyArray<WorkPriorityOption> | null;
  /** Where given, the priority opens the panel's priority menu. */
  edit: WorkRowMetaEdit | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const shown =
    priority === null ? null : (
      <>
        <WorkPriorityMark priority={priority} scheme={scheme} className="size-3 shrink-0" />
        <span className="truncate">{workPriorityLabel(priority, messages)}</span>
      </>
    );
  return (
    <span
      className="flex w-[4.5rem] shrink-0 items-center gap-1"
      onPointerDown={edit === null || priority === null ? undefined : stopPointer}
    >
      {edit === null || priority === null ? (
        shown
      ) : (
        <WorkPriorityMenu
          item={edit.item}
          priorities={scheme}
          update={edit.update}
          trigger={
            <button
              type="button"
              data-row-control="priority"
              className={CONTROL}
              aria-label={gt`Priority: ${{ priority: workPriorityLabel(priority, messages) }}`}
            />
          }
        >
          {shown}
        </WorkPriorityMenu>
      )}
    </span>
  );
}

const TRUNCATED_META = new Set(["mention", "labels", "versions", "sentry"]);

/**
 * A Work item's meta line, the same on its list row and its board card; labels truncate first.
 * Priority and assignee each sit in a slot one width down the list; `prioritySlot` and
 * `assigneeSlot` keep a slot where a row has nothing for it, for a list where others do.
 */
export function WorkRowMeta({
  parts,
  priorityScheme,
  prioritySlot = false,
  assigneeSlot = false,
  className,
  edit,
  only,
  separated = false,
}: {
  parts: ReadonlyArray<WorkRowMetaPart>;
  priorityScheme: ReadonlyArray<WorkPriorityOption> | null;
  prioritySlot?: boolean;
  assigneeSlot?: boolean;
  className?: string;
  /** Where given, the priority and assignee open their menus. */
  edit?: WorkRowMetaEdit | null | undefined;
  /** Only the lead (priority, assignee) or the rest, for a row that puts something between. */
  only?: "lead" | "rest" | undefined;
  /** Something sits between, so the rest starts after a separator. */
  separated?: boolean;
}) {
  const gt = useGT();
  const priority = parts.find((part) => part.kind === "priority");
  const assignee = parts.flatMap((part) => (part.kind === "assignee" ? [part] : []))[0];
  const rest = parts.flatMap((part) =>
    part.kind === "priority" || part.kind === "assignee" ? [] : [part],
  );
  const any = priority !== undefined || assignee !== undefined || rest.length > 0;
  const showPriority = priority !== undefined || (prioritySlot && any);
  const showAssignee = assignee !== undefined || (assigneeSlot && any);
  const picker = edit?.assignee ?? null;
  // A quiet row stays quiet: with no one assigned, Unassigned shows only while it is hovered.
  const unassigned = edit != null && picker !== null && edit.item.assignee === null;
  if (!any && !unassigned) return null;
  const assigneePicker = (content: ReactNode, quiet: boolean) =>
    edit == null || picker === null ? null : (
      <WorkAssigneePicker
        environmentId={edit.environmentId}
        item={edit.item}
        searchable={picker.searchable}
        assignToMe={picker.assignToMe}
        update={edit.update}
        suggestions={picker.suggestions}
        open={picker.open}
        onOpenChange={picker.onOpenChange}
        trigger={
          <button
            type="button"
            data-row-control="assignee"
            className={cn(CONTROL, quiet && "text-muted-foreground/70")}
          />
        }
        triggerContent={content}
      />
    );
  const unassignedTarget = (separator: boolean) => (
    <span
      key="unassigned"
      data-row-unassigned
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-1 opacity-0 transition-opacity",
        "group-hover/work-item:opacity-100 group-focus-within/work-item:opacity-100 has-[[data-popup-open]]:opacity-100",
      )}
      onPointerDown={stopPointer}
    >
      {separator ? "·" : null}
      {assigneePicker(gt`Unassigned`, true)}
    </span>
  );
  // Unassigned takes the assignee's slot where the list keeps one, and otherwise trails the line.
  const unassignedInSlot = unassigned && showAssignee && assignee === undefined;
  const lead = only !== "rest";
  const trailing = only !== "lead";
  const trailingUnassigned = trailing && unassigned && !unassignedInSlot;
  if (!lead && rest.length === 0 && !trailingUnassigned) return null;
  if (!trailing && !showPriority && !showAssignee) return null;
  return (
    <span
      className={cn("flex min-w-0 items-center gap-1.5", className)}
      {...(only === "lead" ? { "data-row-meta-lead": true } : { "data-row-meta": true })}
    >
      {lead && showPriority ? (
        <WorkRowPriority
          priority={
            priority === undefined ? null : { level: priority.priority, name: priority.name }
          }
          scheme={priorityScheme}
          edit={edit?.priority === true ? edit : null}
        />
      ) : null}
      {lead && showAssignee ? (
        assignee !== undefined && picker !== null ? (
          <span
            className="flex w-24 min-w-0 shrink-0 items-center gap-1"
            data-row-meta-assignee
            onPointerDown={stopPointer}
          >
            {showPriority ? "·" : null}
            {assigneePicker(<span className="truncate">{assignee.text}</span>, false)}
          </span>
        ) : unassignedInSlot ? (
          <span className="flex w-24 min-w-0 shrink-0" data-row-meta-assignee>
            {unassignedTarget(showPriority)}
          </span>
        ) : (
          <span className="w-24 shrink-0 truncate" data-row-meta-assignee>
            {assignee === undefined ? null : (
              <>
                {showPriority ? "· " : null}
                {assignee.text}
              </>
            )}
          </span>
        )
      ) : null}
      {(trailing ? rest : []).map((part, index) => {
        const text = (
          <>
            {index === 0 && !showPriority && !showAssignee && !separated ? null : "· "}
            {part.text}
          </>
        );
        const className = cn(
          TRUNCATED_META.has(part.kind) ? "truncate" : "shrink-0",
          part.kind === "place" && "tabular-nums font-medium text-foreground",
        );
        return part.title === undefined ? (
          <span key={part.kind} className={className}>
            {text}
          </span>
        ) : (
          <Tooltip key={part.kind}>
            {/* An editable row's or card's meta lets the pointer through to its opener; its
                tooltip still needs the hover. */}
            <TooltipTrigger render={<span className={cn(className, "pointer-events-auto")} />}>
              {text}
            </TooltipTrigger>
            <TooltipPopup>{part.title}</TooltipPopup>
          </Tooltip>
        );
      })}
      {trailingUnassigned ? unassignedTarget(showPriority || rest.length > 0 || separated) : null}
    </span>
  );
}
