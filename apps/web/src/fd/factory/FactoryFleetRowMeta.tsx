import type { FactoryStageStep } from "@t3tools/client-runtime/fd/factory";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { FactoryStageMarks } from "./FactoryStageStrip";
import type { FactoryFleetMetaPart } from "./fleetView";

/**
 * A fleet row's second line: its project, its stages as marks with the current one's name and
 * time beside them, and below, the reason it waits as one quiet line, whole on hover.
 */
export function FactoryFleetRowMeta({
  parts,
  stages,
  sinceTitle,
}: {
  parts: ReadonlyArray<FactoryFleetMetaPart>;
  stages: ReadonlyArray<FactoryStageStep>;
  /** The absolute time the elapsed part counts from, shown on hovering it. */
  sinceTitle: string;
}) {
  const reason = parts.find((part) => part.kind === "reason");
  const line = parts.filter((part) => part.kind !== "reason");
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="flex min-w-0 items-center gap-1.5">
        {line.map((part, index) => {
          const separator = index === 0 ? "" : "· ";
          if (part.kind === "elapsed") {
            return (
              <span key={part.kind} className="shrink-0 whitespace-nowrap tabular-nums">
                {separator}
                <Tooltip>
                  <TooltipTrigger render={<time dateTime={part.since} />}>
                    {part.text}
                  </TooltipTrigger>
                  <TooltipPopup>{sinceTitle}</TooltipPopup>
                </Tooltip>
              </span>
            );
          }
          if (part.kind === "stage") {
            return (
              <span key={part.kind} className="flex shrink-0 items-center gap-1.5">
                {separator}
                <FactoryStageMarks steps={stages} />
                {part.text}
              </span>
            );
          }
          return (
            <span key={part.kind} className="min-w-0 truncate">
              {separator}
              {part.text}
            </span>
          );
        })}
      </span>
      {reason === undefined ? null : (
        <Tooltip>
          <TooltipTrigger
            render={<span data-fd-row-reason="" className="min-w-0 truncate opacity-80" />}
          >
            {reason.text}
          </TooltipTrigger>
          <TooltipPopup>
            <span className="whitespace-pre-line">{reason.text}</span>
          </TooltipPopup>
        </Tooltip>
      )}
    </span>
  );
}
