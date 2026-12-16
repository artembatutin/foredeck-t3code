import type { FactoryStageStep } from "@t3tools/client-runtime/fd/factory";
import { useGT } from "gt-react";
import type { CSSProperties, ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";

/** A step's state, its current one apart when it waits on the owner rather than runs. */
type StageLook = FactoryStageStep["state"] | "waiting";

const lookOf = (step: FactoryStageStep, waitsOnOwner: boolean): StageLook =>
  step.state === "current" && waitsOnOwner ? "waiting" : step.state;

const isAt = (step: FactoryStageStep) => step.state === "current" || step.state === "failed";

/** A pipeline this long names only the step it is at on a row, whose column could not hold them all. */
const NAMED_STEPS = 5;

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

const STAGE_TEXT_CLASS: Record<StageLook, string> = {
  done: "text-muted-foreground",
  current: "font-medium text-foreground",
  waiting: "font-medium text-warning-foreground",
  pending: "text-muted-foreground",
  failed: "font-medium text-destructive",
};

function StageMark({ look }: { look: StageLook }) {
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
const lineClass = (reached: boolean) =>
  reached ? "bg-muted-foreground/70" : "bg-muted-foreground/25";

/**
 * A delivery's pipeline in its item's panel: its steps on one line from first to last, each named
 * under its mark with how long it took or who decides it.
 */
export function FactoryStageStrip({
  steps,
  waitsOnOwner = false,
}: {
  steps: ReadonlyArray<FactoryStageStep>;
  waitsOnOwner?: boolean;
}) {
  const gt = useGT();
  if (steps.length === 0) return null;
  return (
    <ol aria-label={gt`Delivery stages`} className="flex py-1 text-2xs">
      {steps.map((step, index) => {
        const look = lookOf(step, waitsOnOwner);
        const next = steps[index + 1];
        return (
          <li
            key={step.key}
            aria-current={step.state === "current" ? "step" : undefined}
            className="flex min-w-0 flex-1 flex-col items-center gap-1 text-center"
          >
            <span className="flex w-full items-center gap-1">
              <span
                className={cn("h-px flex-1", index > 0 && lineClass(step.state !== "pending"))}
              />
              <StageMark look={look} />
              <span
                className={cn(
                  "h-px flex-1",
                  next !== undefined && lineClass(next.state !== "pending"),
                )}
              />
            </span>
            <span className={cn("max-w-full px-0.5 leading-tight", STAGE_TEXT_CLASS[look])}>
              {step.label}
            </span>
            {step.note === undefined ? null : (
              <span className="max-w-full px-0.5 text-muted-foreground leading-tight tabular-nums">
                {step.note}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The same pipeline on one line of a list row, spans since a row is a button: the step the delivery
 * is at says its name, or `word` where its state says more, and its time. The other steps are named
 * too where the column has room; hovering lists every step with its time.
 */
export function FactoryStageLine({
  steps,
  word,
  waitsOnOwner = false,
  elapsed,
  sinceTitle,
  onPress,
}: {
  steps: ReadonlyArray<FactoryStageStep>;
  /** What the delivery waits for, in place of the step's name, such as Ready to merge. */
  word?: string | undefined;
  waitsOnOwner?: boolean;
  elapsed?: { readonly text: string; readonly since: string } | undefined;
  /** The absolute time `elapsed` counts from. */
  sinceTitle: string;
  /** A click on the pipeline, which takes the pointer for its tooltip: what the row's click does. */
  onPress?: (() => void) | undefined;
}) {
  const gt = useGT();
  if (steps.length === 0) return null;
  const named = steps.length <= NAMED_STEPS;
  // Room for the marks, their lines and the one name every width shows.
  const style = { minWidth: `${steps.length * 1.5 + 5}rem` } satisfies CSSProperties;
  return (
    <span data-fd-cell-fill="" className="@container/stages flex flex-1" style={style}>
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              role="list"
              aria-label={gt`Delivery stages`}
              className={cn("flex min-w-0 items-center", onPress && "pointer-events-auto")}
              onClick={onPress}
            />
          }
        >
          {steps.map((step, index) => {
            const look = lookOf(step, waitsOnOwner);
            return (
              <span
                key={step.key}
                role="listitem"
                aria-current={step.state === "current" ? "step" : undefined}
                className={cn(
                  "flex items-center",
                  // A name gives way before its mark and line do, and the current one never does.
                  isAt(step) ? "shrink-0" : index === 0 ? "min-w-3.5" : "min-w-7.5",
                )}
              >
                {index === 0 ? null : (
                  <span
                    aria-hidden
                    className={cn("mx-1 h-px w-2 shrink-0", lineClass(step.state !== "pending"))}
                  />
                )}
                <StageMark look={look} />
                {isAt(step) ? (
                  <>
                    {word === undefined ? null : <span className="sr-only">{step.label}: </span>}
                    <span
                      data-stage-name=""
                      {...(word === undefined ? {} : { "data-row-delivery-state": "" })}
                      className={cn("ml-1 truncate", STAGE_TEXT_CLASS[look])}
                    >
                      {word ?? step.label}
                    </span>
                    {elapsed === undefined ? null : (
                      <time
                        dateTime={elapsed.since}
                        className="ml-1.5 shrink-0 whitespace-nowrap tabular-nums"
                      >
                        {elapsed.text}
                      </time>
                    )}
                  </>
                ) : (
                  <span
                    data-stage-name=""
                    className={cn(
                      "sr-only",
                      named &&
                        "@min-[27.5rem]/stages:not-sr-only @min-[27.5rem]/stages:ml-1 @min-[27.5rem]/stages:truncate",
                      STAGE_TEXT_CLASS[look],
                    )}
                  >
                    {step.label}
                  </span>
                )}
              </span>
            );
          })}
        </TooltipTrigger>
        <TooltipPopup>
          <span className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 py-0.5">
            {steps.map((step) => {
              const look = lookOf(step, waitsOnOwner);
              return (
                <span key={step.key} className="col-span-full grid grid-cols-subgrid items-center">
                  <StageMark look={look} />
                  <span className={STAGE_TEXT_CLASS[look]}>{step.label}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {step.note ?? (isAt(step) ? elapsed?.text : null)}
                  </span>
                </span>
              );
            })}
            {elapsed === undefined ? null : (
              <span className="col-span-full text-muted-foreground">
                {gt({
                  context: "when a delivery's current stage started, or when it blocked",
                })`Since ${{ time: sinceTitle }}`}
              </span>
            )}
          </span>
        </TooltipPopup>
      </Tooltip>
    </span>
  );
}
