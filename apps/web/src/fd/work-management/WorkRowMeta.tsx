import type {
  WorkRowMetaPart,
  WorkShownPriority,
} from "@t3tools/client-runtime/fd/work-management";
import type { WorkPriorityOption } from "@t3tools/contracts/fd/work-management";
import { useMessages } from "gt-react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { WorkPriorityMark } from "./shared";
import { workPriorityLabel } from "./WorkItemFields";

/**
 * The item's own priority, as quiet meta text: a property of the item, not something waiting on
 * you. It leads the line in a slot one width down the list, so whatever follows starts in place.
 */
function WorkRowPriority({
  priority,
  scheme,
}: {
  priority: WorkShownPriority | null;
  scheme: ReadonlyArray<WorkPriorityOption> | null;
}) {
  const messages = useMessages();
  return (
    <span className="flex w-[4.5rem] shrink-0 items-center gap-1">
      {priority === null ? null : (
        <>
          <WorkPriorityMark priority={priority} scheme={scheme} className="size-3 shrink-0" />
          <span className="truncate">{workPriorityLabel(priority, messages)}</span>
        </>
      )}
    </span>
  );
}

const TRUNCATED_META = new Set(["line", "mention", "labels", "versions", "sentry"]);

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
}: {
  parts: ReadonlyArray<WorkRowMetaPart>;
  priorityScheme: ReadonlyArray<WorkPriorityOption> | null;
  prioritySlot?: boolean;
  assigneeSlot?: boolean;
  className?: string;
}) {
  const priority = parts.find((part) => part.kind === "priority");
  const assignee = parts.flatMap((part) => (part.kind === "assignee" ? [part] : []))[0];
  const rest = parts.flatMap((part) =>
    part.kind === "priority" || part.kind === "assignee" ? [] : [part],
  );
  const any = priority !== undefined || assignee !== undefined || rest.length > 0;
  const showPriority = priority !== undefined || (prioritySlot && any);
  const showAssignee = assignee !== undefined || (assigneeSlot && any);
  if (!any) return null;
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5", className)} data-row-meta>
      {showPriority ? (
        <WorkRowPriority
          priority={
            priority === undefined ? null : { level: priority.priority, name: priority.name }
          }
          scheme={priorityScheme}
        />
      ) : null}
      {showAssignee ? (
        <span className="w-24 shrink-0 truncate" data-row-meta-assignee>
          {assignee === undefined ? null : (
            <>
              {showPriority ? "· " : null}
              {assignee.text}
            </>
          )}
        </span>
      ) : null}
      {rest.map((part, index) => {
        const text = (
          <>
            {index === 0 && !showPriority && !showAssignee ? null : "· "}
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
            <TooltipTrigger render={<span className={className} />}>{text}</TooltipTrigger>
            <TooltipPopup>{part.title}</TooltipPopup>
          </Tooltip>
        );
      })}
    </span>
  );
}
