import type { FactoryRowStateTone, FactoryStageStep } from "@t3tools/client-runtime/fd/factory";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

/**
 * A step's state, its current one apart when it waits on the owner rather than runs, and when the
 * delivery ended there.
 */
export type StageLook = FactoryStageStep["state"] | "waiting" | "stopped";

const lookOf = (step: FactoryStageStep, waitsOnOwner: boolean): StageLook =>
  step.state === "current" && waitsOnOwner ? "waiting" : step.state;

const isAt = (step: FactoryStageStep) => step.state === "current" || step.state === "failed";

const HALO = (
  <>
    <circle cx="8" cy="8" r="7" fillOpacity="0.25" />
    <circle cx="8" cy="8" r="3.5" />
  </>
);

/** Each state has its own shape, so a pipeline reads without its colours. */
const STAGE_MARK: Record<StageLook, { readonly shape: ReactNode; readonly className: string }> = {
  done: {
    shape: (
      <path
        fillRule="evenodd"
        d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13ZM4.6 8.3l1-1 1.7 1.7 3.2-3.2 1 1-4.2 4.2Z"
      />
    ),
    className: "text-muted-foreground",
  },
  current: { shape: HALO, className: "text-info-foreground" },
  waiting: { shape: HALO, className: "text-warning-foreground" },
  pending: {
    shape: <circle cx="8" cy="8" r="4.75" fill="none" stroke="currentColor" strokeWidth="1.5" />,
    className: "text-muted-foreground/60",
  },
  stopped: {
    shape: (
      <path fillRule="evenodd" d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13ZM5 7.2h6v1.6H5Z" />
    ),
    className: "text-muted-foreground",
  },
  failed: {
    shape: (
      <path
        fillRule="evenodd"
        d="M8 1a7 7 0 1 0 0 14A7 7 0 1 0 8 1ZM7.1 4.2h1.8v4.9H7.1Zm0 5.9h1.8v1.8H7.1Z"
      />
    ),
    className: "text-destructive",
  },
};

export const STAGE_TEXT_CLASS: Record<StageLook, string> = {
  done: "text-muted-foreground",
  current: "font-medium text-foreground",
  waiting: "font-medium text-warning-foreground",
  pending: "text-muted-foreground",
  stopped: "font-medium text-foreground",
  failed: "font-medium text-destructive",
};

export function StageMark({ look }: { look: StageLook }) {
  const { shape, className } = STAGE_MARK[look];
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      fill="currentColor"
      data-stage-state={look === "waiting" ? "current" : look}
      className={cn("size-3.5 shrink-0", className)}
    >
      {shape}
    </svg>
  );
}

/** The line into a step: solid once the delivery has reached it. */
export const lineClass = (reached: boolean) =>
  reached ? "bg-muted-foreground/70" : "bg-muted-foreground/25";

const DOT: Record<FactoryRowStateTone, string> = {
  yours: "bg-warning",
  failed: "bg-destructive",
  working: "bg-foreground",
  idle: "bg-muted-foreground",
};

/** A delivery's pipeline on a list row: a dot a step, the one it is at in its state's colour. */
export function FactoryStageDots({
  steps,
  tone,
}: {
  steps: ReadonlyArray<FactoryStageStep>;
  tone: FactoryRowStateTone;
}) {
  if (steps.length === 0) return null;
  return (
    <span aria-hidden data-stage-dots="" className="flex shrink-0 items-center gap-0.75">
      {steps.map((step) => (
        <span
          key={step.key}
          data-stage-state={step.state}
          className={cn(
            "size-1.5 rounded-full",
            isAt(step)
              ? DOT[tone]
              : step.state === "done"
                ? "bg-muted-foreground"
                : "ring-1 ring-muted-foreground/60 ring-inset",
          )}
        />
      ))}
    </span>
  );
}

/** What hovering a row's state shows: why it waits, then every step with its time. */
export function FactoryStageTooltip({
  steps,
  waitsOnOwner,
  lines,
}: {
  steps: ReadonlyArray<FactoryStageStep>;
  waitsOnOwner: boolean;
  lines: ReadonlyArray<string>;
}) {
  return (
    <span className="flex max-w-80 flex-col gap-1.5 py-0.5">
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
      {steps.length === 0 ? null : (
        <span className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1">
          {steps.map((step) => {
            const look = lookOf(step, waitsOnOwner);
            return (
              <span key={step.key} className="col-span-full grid grid-cols-subgrid items-center">
                <StageMark look={look} />
                <span className={STAGE_TEXT_CLASS[look]}>{step.label}</span>
                <span className="text-muted-foreground tabular-nums">{step.note}</span>
              </span>
            );
          })}
        </span>
      )}
    </span>
  );
}
