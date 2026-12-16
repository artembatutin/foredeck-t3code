import type { FactoryStageStep } from "@t3tools/client-runtime/fd/factory";
import type { ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { FactoryStageLine } from "./FactoryStageStrip";
import type { FactoryFleetMetaPart } from "./fleetView";

/**
 * A fleet row's second line: its project, then its pipeline with the current step's name and time,
 * and below, the reason it waits as one quiet line, whole on hover.
 */
export function FactoryFleetRowMeta({
  parts,
  line,
  ...delivery
}: Parameters<typeof FactoryFleetRowLine>[0] & {
  /** In place of the parts' own line, a line that holds it with more around it. */
  line?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      {line ?? <FactoryFleetRowLine parts={parts} {...delivery} />}
      <FactoryFleetRowReason parts={parts} />
    </span>
  );
}

/**
 * A fleet row's delivery on one line: its project where the list spans several, then its pipeline,
 * whose current step carries the state's word and time. A delivery at no step of one says its word,
 * stage and time as text.
 */
export function FactoryFleetRowLine({
  parts,
  stages,
  sinceTitle,
  word,
  waitsOnOwner = false,
  onPress,
}: {
  parts: ReadonlyArray<FactoryFleetMetaPart>;
  stages: ReadonlyArray<FactoryStageStep>;
  /** The absolute time the elapsed part counts from, shown on hovering it. */
  sinceTitle: string;
  /** The delivery's state, where neither its heading nor its stage says it. */
  word?: string | undefined;
  waitsOnOwner?: boolean;
  /** What the row's click does, for the parts that take the pointer. */
  onPress?: (() => void) | undefined;
}) {
  const places = parts.filter((part) => part.kind === "project" || part.kind === "environment");
  const stage = parts.find((part) => part.kind === "stage")?.text;
  const elapsed = parts.find((part) => part.kind === "elapsed");
  const atStep = stages.some((step) => step.state === "current" || step.state === "failed");
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {places.length === 0 ? null : (
        <span className="min-w-0 truncate">{places.map((part) => part.text).join(" · ")}</span>
      )}
      {atStep ? (
        <FactoryStageLine
          steps={stages}
          word={word}
          waitsOnOwner={waitsOnOwner}
          elapsed={elapsed}
          sinceTitle={sinceTitle}
          onPress={onPress}
        />
      ) : (
        <span className="flex min-w-0 items-center gap-1.5">
          {word === undefined ? null : (
            <span
              data-row-delivery-state=""
              className={cn(
                "shrink-0 font-medium",
                waitsOnOwner ? "text-warning-foreground" : "text-foreground",
              )}
            >
              {word}
            </span>
          )}
          {stage === undefined ? null : <span className="min-w-0 truncate">{stage}</span>}
          {elapsed === undefined ? null : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <time
                    dateTime={elapsed.since}
                    className="shrink-0 whitespace-nowrap tabular-nums"
                  />
                }
              >
                {elapsed.text}
              </TooltipTrigger>
              <TooltipPopup>{sinceTitle}</TooltipPopup>
            </Tooltip>
          )}
        </span>
      )}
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
