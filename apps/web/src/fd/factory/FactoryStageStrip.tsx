import type { FactoryStageStep } from "@t3tools/client-runtime/fd/factory";
import { useGT } from "gt-react";

import { cn } from "../../lib/utils";

const STAGE_TEXT_CLASS: Record<FactoryStageStep["state"], string> = {
  done: "text-foreground",
  current: "font-semibold text-foreground",
  pending: "text-muted-foreground",
  failed: "font-semibold text-destructive",
};

/** Each state has its own shape, so the strip reads without its colours: dot, bar, ring, diamond. */
const STAGE_MARK_CLASS: Record<FactoryStageStep["state"], string> = {
  done: "size-1.5 rounded-full bg-muted-foreground",
  current: "h-1.5 w-3 rounded-full bg-foreground",
  pending: "size-1.5 rounded-full border border-muted-foreground",
  failed: "size-1.5 rotate-45 bg-destructive",
};

function StageMark({ state }: { state: FactoryStageStep["state"] }) {
  return (
    <span
      aria-hidden
      data-stage-state={state}
      className={cn("inline-block shrink-0", STAGE_MARK_CLASS[state])}
    />
  );
}

/** A delivery's stages in one line, each named; state reads from the text's weight and the mark. */
export function FactoryStageStrip({ steps }: { steps: ReadonlyArray<FactoryStageStep> }) {
  const gt = useGT();
  if (steps.length === 0) return null;
  return (
    <ol aria-label={gt`Delivery stages`} className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
      {steps.map((step) => (
        <li
          key={step.key}
          aria-current={step.state === "current" ? "step" : undefined}
          className={cn("flex items-center gap-1", STAGE_TEXT_CLASS[step.state])}
        >
          <StageMark state={step.state} />
          {step.label}
          {step.note === undefined ? null : (
            <span className="font-normal text-muted-foreground tabular-nums">· {step.note}</span>
          )}
        </li>
      ))}
    </ol>
  );
}

/**
 * The same stages as marks alone, for a list row; spans, since a row is a button. Each mark keeps
 * its stage's name for a screen reader; the row writes the current one's beside the strip.
 */
export function FactoryStageMarks({ steps }: { steps: ReadonlyArray<FactoryStageStep> }) {
  const gt = useGT();
  if (steps.length === 0) return null;
  return (
    <span role="list" aria-label={gt`Delivery stages`} className="flex shrink-0 items-center gap-1">
      {steps.map((step) => (
        <span
          key={step.key}
          role="listitem"
          aria-current={step.state === "current" ? "step" : undefined}
          className="flex items-center"
        >
          <StageMark state={step.state} />
          <span className="sr-only">{step.label}</span>
        </span>
      ))}
    </span>
  );
}
