import {
  type FactoryStageGroup,
  type FactoryStageRunRow,
  type FactoryStageSum,
  factoryStageSum,
  type FactoryThreadTarget,
} from "@t3tools/client-runtime/fd/factory";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { part, plural, T, useGT, Var } from "gt-react";
import { MessageSquareIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { FdFold, FdIconAction, FdRelativeTime, FdToneBadge } from "../list-rows";
import { ReviewEvidence, ReviewNotesList } from "./FactoryReviewNotes";
import { lineClass, STAGE_TEXT_CLASS, type StageLook, StageMark } from "./FactoryStageStrip";
import { FACTORY_OUTCOME_TONE } from "./FactoryStatusBadge";

type TimestampFormat = Parameters<typeof formatDateTimeTimestamp>[1];

interface RunActions {
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (thread: FactoryThreadTarget) => void;
  readonly threadMenu: ((threadId: ThreadId) => ReactNode) | undefined;
}

// Cells name their column: a narrow panel hides the token columns and the rest must not move up.
const SUBGRID = "col-span-full grid grid-cols-subgrid items-center";
const NUMBER = "whitespace-nowrap ps-3 text-end text-muted-foreground tabular-nums";
const TIME = cn("col-start-3", NUMBER);
const TOKENS = cn("@max-[26rem]/stages:hidden", NUMBER);

/**
 * A delivery's pipeline from first step to last with, under each, the attempts that worked for it:
 * how long each took, the tokens it used and its thread. A step one attempt settled is one line.
 */
export function FactoryStageList({
  groups,
  ended,
  waitsOnOwner,
  ...actions
}: {
  readonly groups: ReadonlyArray<FactoryStageGroup>;
  readonly ended: boolean;
  readonly waitsOnOwner: boolean;
} & RunActions) {
  const gt = useGT();
  if (groups.length === 0) return null;
  const runs = groups.flatMap((group) => group.runs);
  const total = factoryStageSum(runs);
  const counted = total.tokens !== undefined;
  return (
    <div className="@container/stages text-xs">
      <div className="grid grid-cols-[auto_minmax(0,1fr)_repeat(5,auto)]">
        <div className={cn(SUBGRID, "pb-1 text-muted-foreground")}>
          <h4 className="col-span-2 col-start-1 font-medium">
            <T context="heading of a delivery's pipeline and its threads">Stages</T>
          </h4>
          {runs.length === 0 ? null : (
            <span className={TIME}>
              <T context="column: how long a stage took">Time</T>
            </span>
          )}
          {counted ? (
            <>
              <span className={cn("col-start-4", TOKENS)}>
                <T context="column: input tokens">In</T>
              </span>
              <span className={cn("col-start-5", TOKENS)}>
                <T context="column: share of input tokens read from the cache">Cached</T>
              </span>
              <span className={cn("col-start-6", TOKENS)}>
                <T context="column: output tokens">Out</T>
              </span>
            </>
          ) : null}
        </div>
        <ol aria-label={gt`Delivery stages`} className={SUBGRID}>
          {groups.map((group, index) => (
            <StageGroup
              key={group.step.key}
              group={group}
              look={lookOf(group, ended, waitsOnOwner)}
              next={groups[index + 1]}
              {...actions}
            />
          ))}
        </ol>
        {runs.length > 1 && (counted || total.duration !== undefined) ? (
          <div className={cn(SUBGRID, "mt-1 border-t pt-1.5")} data-stage-total="">
            <span className="col-start-2 ps-2 text-muted-foreground">
              <T context="sum of a delivery's stages">Total</T>
            </span>
            <SumCells sum={total} />
            <NarrowTokens sum={total} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

const lookOf = ({ step }: FactoryStageGroup, ended: boolean, waitsOnOwner: boolean): StageLook =>
  step.state !== "current" ? step.state : ended ? "stopped" : waitsOnOwner ? "waiting" : "current";

function StageGroup({
  group,
  look,
  next,
  ...actions
}: {
  readonly group: FactoryStageGroup;
  readonly look: StageLook;
  readonly next: FactoryStageGroup | undefined;
} & RunActions) {
  const { step, runs, note } = group;
  const [only] = runs;
  // One attempt that is the step itself needs no line of its own under it.
  const merged =
    runs.length === 1 && only !== undefined && (only.kind === "review" || only.title === step.label)
      ? only
      : undefined;
  return (
    <li
      aria-current={step.state === "current" && look !== "stopped" ? "step" : undefined}
      className={cn(SUBGRID, "relative py-1")}
    >
      {next === undefined ? null : (
        <span
          aria-hidden
          className={cn(
            "-bottom-1.5 absolute start-[0.4375rem] top-7 w-px",
            lineClass(next.step.state !== "pending"),
          )}
        />
      )}
      <span className="col-start-1 flex">
        <StageMark look={look} />
      </span>
      <span className="col-start-2 flex min-h-6 min-w-0 items-center gap-2 ps-2">
        <span
          className={cn("shrink-0", STAGE_TEXT_CLASS[look], look === "done" && "text-foreground")}
        >
          {step.label}
        </span>
        {merged === undefined ? null : <RunOutcome run={merged} quiet />}
        {note === undefined ? null : (
          <span className="min-w-0 truncate text-muted-foreground">{note}</span>
        )}
      </span>
      {merged === undefined ? <SumCells sum={group} /> : <RunCells run={merged} {...actions} />}
      {merged === undefined ? null : <RunRecord run={merged} />}
      {merged !== undefined || runs.length === 0 ? null : (
        <ol className={SUBGRID} aria-label={step.label}>
          {runs.map((run) => (
            <li key={run.key} className={SUBGRID}>
              <span className="col-start-2 flex min-h-6 min-w-0 items-center gap-2 ps-2 text-muted-foreground">
                <span className="shrink-0">{run.title}</span>
                {run.round !== null && run.round > 1 ? (
                  <span className="shrink-0">
                    <T>
                      Attempt <Var>{run.round}</Var>
                    </T>
                  </span>
                ) : null}
                <RunOutcome run={run} />
              </span>
              <RunCells run={run} {...actions} />
              <RunRecord run={run} />
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

/** How an attempt went. `quiet` leaves out a pass, which the step's own mark already says. */
function RunOutcome({ run, quiet = false }: { run: FactoryStageRunRow; quiet?: boolean }) {
  const said = quiet && (run.outcomeTone === "success" || run.outcomeTone === "active");
  return (
    <>
      {said ? null : (
        <FdToneBadge tone={FACTORY_OUTCOME_TONE[run.outcomeTone]}>{run.outcome}</FdToneBadge>
      )}
      {run.detail === undefined ? null : (
        <span className="min-w-0 truncate text-muted-foreground">{run.detail}</span>
      )}
    </>
  );
}

function SumCells({ sum }: { readonly sum: FactoryStageSum }) {
  return (
    <>
      {sum.duration === undefined ? null : <span className={TIME}>{sum.duration}</span>}
      <TokenCells sum={sum} />
    </>
  );
}

function TokenCells({ sum: { tokens } }: { readonly sum: Pick<FactoryStageSum, "tokens"> }) {
  return tokens === undefined ? null : (
    <>
      <span className={cn("col-start-4", TOKENS)}>{tokens.input}</span>
      <span className={cn("col-start-5", TOKENS)}>{tokens.cached}</span>
      <span className={cn("col-start-6", TOKENS)}>{tokens.output}</span>
    </>
  );
}

/** The token columns as one line, where the panel is too narrow for them. */
function NarrowTokens({ sum: { tokens } }: { readonly sum: Pick<FactoryStageSum, "tokens"> }) {
  return tokens === undefined ? null : (
    <span className="col-span-full col-start-2 ps-2 text-muted-foreground tabular-nums @min-[26rem]/stages:hidden">
      <T>
        <Var>{tokens.input}</Var> in · <Var>{tokens.cached ?? "0%"}</Var> cached ·{" "}
        <Var>{tokens.output}</Var> out
      </T>
    </span>
  );
}

function RunCells({
  run,
  timestampFormat,
  onOpenThread,
  threadMenu,
}: { readonly run: FactoryStageRunRow } & RunActions) {
  const gt = useGT();
  const { thread } = run;
  return (
    <>
      {run.startedAt === undefined ? null : run.duration === undefined ? (
        <span className={TIME}>
          <FdRelativeTime at={run.startedAt} />
        </span>
      ) : (
        <Tooltip>
          <TooltipTrigger render={<span className={TIME} />}>{run.duration}</TooltipTrigger>
          <TooltipPopup>
            <T>
              Started <Var>{formatDateTimeTimestamp(run.startedAt, timestampFormat)}</Var>
            </T>
            {run.receipts.map((receipt) => (
              <span key={receipt.key} className="block">
                {receipt.text}
              </span>
            ))}
          </TooltipPopup>
        </Tooltip>
      )}
      <TokenCells sum={factoryStageSum([run])} />
      {thread === null ? null : (
        <span className="col-start-7 flex items-center ps-2">
          <FdIconAction label={gt`Open thread`} onClick={() => onOpenThread(thread)}>
            <MessageSquareIcon />
          </FdIconAction>
          {threadMenu?.(thread.threadId)}
        </span>
      )}
    </>
  );
}

/** What an attempt left to read under its line: a receipt that did not pass, and review notes. */
function RunRecord({ run }: { readonly run: FactoryStageRunRow }) {
  const gt = useGT();
  const receipts = run.outcomeTone === "success" ? [] : run.receipts;
  const count = run.notes.length;
  const omitted =
    run.omitted === undefined ? null : <p className="text-muted-foreground">{run.omitted}</p>;
  return (
    <>
      <NarrowTokens sum={factoryStageSum([run])} />
      {receipts.length === 0 &&
      run.reviews.length === 0 &&
      count === 0 &&
      omitted === null ? null : (
        <div className="col-span-full col-start-2 space-y-1 pb-1 ps-2">
          {receipts.map((receipt) => (
            <p key={receipt.key} className="text-muted-foreground">
              {receipt.text}
            </p>
          ))}
          {run.reviews.map((review) => (
            <ReviewEvidence key={review.key} review={review} />
          ))}
          {count === 0 ? (
            omitted
          ) : (
            // Keyed by where it starts, so a reader's toggle stays until a newer review takes the open one.
            <FdFold
              key={String(run.notesOpen)}
              defaultOpen={run.notesOpen}
              summary={gt`${plural({ count }, { one: part`${{ count }} note`, other: part`${{ count }} notes` })}`}
            >
              <div className="space-y-1 pt-1">
                <ReviewNotesList notes={run.notes} />
                {omitted}
              </div>
            </FdFold>
          )}
        </div>
      )}
    </>
  );
}
