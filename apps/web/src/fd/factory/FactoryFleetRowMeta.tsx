import type { FactoryStageStep } from "@t3tools/client-runtime/fd/factory";
import type { ReactNode } from "react";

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
  line,
}: {
  parts: ReadonlyArray<FactoryFleetMetaPart>;
  stages: ReadonlyArray<FactoryStageStep>;
  /** The absolute time the elapsed part counts from, shown on hovering it. */
  sinceTitle: string;
  /** In place of the parts' own line, a line that holds it with more around it. */
  line?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      {line ?? <FactoryFleetRowLine parts={parts} stages={stages} sinceTitle={sinceTitle} />}
      <FactoryFleetRowReason parts={parts} />
    </span>
  );
}

/** A fleet row's delivery parts on one line: project, stage marks and name, elapsed time. */
export function FactoryFleetRowLine({
  parts,
  stages,
  sinceTitle,
}: {
  parts: ReadonlyArray<FactoryFleetMetaPart>;
  stages: ReadonlyArray<FactoryStageStep>;
  sinceTitle: string;
}) {
  const line = parts.filter((part) => part.kind !== "reason" && part.kind !== "reply");
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {line.map((part, index) => {
        const separator = index === 0 ? "" : "· ";
        if (part.kind === "elapsed") {
          return (
            <span key={part.kind} className="shrink-0 whitespace-nowrap tabular-nums">
              {separator}
              <Tooltip>
                <TooltipTrigger render={<time dateTime={part.since} />}>{part.text}</TooltipTrigger>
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
  );
}

/**
 * Why a fleet row's delivery waits, as quiet lines (a block's action, then its reason), whole on
 * hover, and under it, for a row whose move is Answer, that a reply in its thread answers it;
 * nothing when it does not wait.
 */
export function FactoryFleetRowReason({ parts }: { parts: ReadonlyArray<FactoryFleetMetaPart> }) {
  const reason = parts.find((part) => part.kind === "reason");
  const reply = parts.find((part) => part.kind === "reply");
  if (reply !== undefined) {
    return (
      <span className="flex min-w-0 flex-col gap-0.5">
        <FactoryFleetRowReason parts={parts.filter((part) => part.kind !== "reply")} />
        <span data-fd-row-reply="" className="min-w-0 truncate opacity-80">
          {reply.text}
        </span>
      </span>
    );
  }
  return (
    <>
      {reason === undefined ? null : (
        <Tooltip>
          <TooltipTrigger
            render={<span data-fd-row-reason="" className="flex min-w-0 flex-col opacity-80" />}
          >
            {/* A blocked delivery's action, then why it stopped, each on a line of its own. */}
            {reason.text.split("\n", 2).map((text) => (
              <span key={text} className="truncate">
                {text}
              </span>
            ))}
          </TooltipTrigger>
          <TooltipPopup>
            <span className="whitespace-pre-line">{reason.text}</span>
          </TooltipPopup>
        </Tooltip>
      )}
    </>
  );
}
