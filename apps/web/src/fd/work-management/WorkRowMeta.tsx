import type {
  WorkRowMetaPart,
  WorkShownPriority,
} from "@t3tools/client-runtime/fd/work-management";
import type { WorkPriorityOption } from "@t3tools/contracts/fd/work-management";
import { useMessages } from "gt-react";

import { cn } from "../../lib/utils";
import { WorkPriorityMark } from "./shared";
import { workPriorityLabel } from "./WorkItemFields";

/** The item's own priority, as quiet meta text: a property of the item, not something waiting on you. */
function WorkRowPriority({
  priority,
  scheme,
  separator,
}: {
  priority: WorkShownPriority;
  scheme: ReadonlyArray<WorkPriorityOption> | null;
  separator: string;
}) {
  const messages = useMessages();
  return (
    <span className="flex shrink-0 items-center gap-1">
      {separator}
      <WorkPriorityMark priority={priority} scheme={scheme} className="size-3" />
      {workPriorityLabel(priority, messages)}
    </span>
  );
}

const TRUNCATED_META = new Set(["line", "mention", "labels", "versions", "sentry"]);

/** A Work item's meta line, the same on its list row and its board card; labels truncate first. */
export function WorkRowMeta({
  parts,
  priorityScheme,
  className,
}: {
  parts: ReadonlyArray<WorkRowMetaPart>;
  priorityScheme: ReadonlyArray<WorkPriorityOption> | null;
  className?: string;
}) {
  if (parts.length === 0) return null;
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5", className)} data-row-meta>
      {parts.map((part, index) => {
        const separator = index === 0 ? "" : "·";
        if (part.kind === "priority") {
          return (
            <WorkRowPriority
              key={part.kind}
              priority={{ level: part.priority, name: part.name }}
              scheme={priorityScheme}
              separator={separator}
            />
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
            {separator === "" ? null : `${separator} `}
            {part.text}
          </span>
        );
      })}
    </span>
  );
}
