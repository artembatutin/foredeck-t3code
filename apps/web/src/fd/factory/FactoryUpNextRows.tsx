import { factoryWaitingOn } from "@t3tools/client-runtime/fd/factory";
import { workItemPriority, workQueueBeforeLabel } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type {
  WorkItemRef,
  WorkItemSummary,
  WorkSource,
} from "@t3tools/contracts/fd/work-management";
import { T, useMessages, Var } from "gt-react";
import { useState } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { FdFold, FdListRow } from "../list-rows";
import {
  type useWorkToasts,
  WorkPriorityMark,
  workPriorityLabel,
  WorkSourceGlyph,
} from "../work-management";
import { FdInlineError } from "../states";
import { FactoryUpNextRowMenu } from "./FactoryUpNextRowMenu";

type UpNextEntry = {
  readonly item: WorkItemSummary;
  readonly source: WorkSource;
  readonly before?: string;
};

/** How many of the items that can start show before the rest fold under one line. */
const SHOWN_READY = 5;

/**
 * A project's Up next rows, one line each: the items that can start next, numbered in the order
 * Factory starts them, the first few shown and the rest folded, each moved ahead of its own
 * priority naming the item waiting on it, then those waiting on other items folded under one
 * line, each naming what it waits for. Each row's menu offers its item's queue moves.
 */
export function FactoryUpNextRows({
  environmentId,
  projectId,
  rows,
  waitingOpen,
  onWaitingOpenChange,
  removable,
  toasts,
  onOpen,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  rows: ReadonlyArray<UpNextEntry>;
  waitingOpen: boolean;
  onWaitingOpenChange: (open: boolean) => void;
  removable: (source: WorkSource) => boolean;
  /** The page's, so a removal's Undo outlives the row and the list it removed. */
  toasts: ReturnType<typeof useWorkToasts>;
  onOpen: (ref: WorkItemRef) => void;
}) {
  const ready = rows.filter(({ item }) => !item.blocked);
  const waiting = rows.filter(({ item }) => item.blocked);
  const keyOf = (ref: WorkItemRef) =>
    rows.find(({ item }) => item.ref.sourceId === ref.sourceId && item.ref.itemId === ref.itemId)
      ?.item.key;
  const row = (entry: UpNextEntry, position: number | null) => (
    <UpNextRow
      key={`${entry.item.ref.sourceId}:${entry.item.ref.itemId}`}
      environmentId={environmentId}
      projectId={projectId}
      entry={entry}
      position={position}
      waitingOn={position === null ? factoryWaitingOn(entry.item, keyOf) : null}
      removable={removable(entry.source)}
      toasts={toasts}
      onOpen={onOpen}
    />
  );
  const folded = ready.slice(SHOWN_READY);
  return (
    <>
      {ready.length > 0 ? (
        <div className="space-y-0.5" role="list">
          {ready.slice(0, SHOWN_READY).map((entry, index) => row(entry, index + 1))}
        </div>
      ) : null}
      {folded.length > 0 ? (
        <FdFold
          inset
          summary={
            <span className="min-w-0 truncate tabular-nums">
              <T>
                <Var>{folded.length}</Var> more
              </T>
            </span>
          }
        >
          <div className="space-y-0.5 pt-1" role="list">
            {folded.map((entry, index) => row(entry, SHOWN_READY + index + 1))}
          </div>
        </FdFold>
      ) : null}
      {waiting.length > 0 ? (
        <FdFold
          inset
          summary={
            <span className="min-w-0 truncate tabular-nums">
              <T>
                <Var>{waiting.length}</Var> waiting on other items
              </T>
            </span>
          }
          open={waitingOpen}
          onOpenChange={onWaitingOpenChange}
        >
          <div className="space-y-0.5 pt-1" role="list">
            {waiting.map((entry) => row(entry, null))}
          </div>
        </FdFold>
      ) : null}
    </>
  );
}

function UpNextRow({
  environmentId,
  projectId,
  entry: { item, source, before },
  position,
  waitingOn,
  removable,
  toasts,
  onOpen,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  entry: UpNextEntry;
  /** Where it stands in the order Factory starts the project's items, from 1; null when waiting. */
  position: number | null;
  waitingOn: ReturnType<typeof factoryWaitingOn>;
  removable: boolean;
  toasts: ReturnType<typeof useWorkToasts>;
  onOpen: (ref: WorkItemRef) => void;
}) {
  const messages = useMessages();
  const [error, setError] = useState<string | null>(null);
  const priority = workItemPriority(item);
  const priorityLabel = item.priority === null ? null : workPriorityLabel(priority, messages);
  const blocker =
    waitingOn === null ? null : (
      <button
        type="button"
        className="cursor-pointer rounded-sm font-mono text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => onOpen(waitingOn.ref)}
      >
        {waitingOn.key}
      </button>
    );
  return (
    <div role="listitem">
      <FdListRow
        glyph={
          position === null ? (
            <WorkSourceGlyph kind={source.kind} className="size-4" />
          ) : (
            <span
              data-up-next-place=""
              className="w-full text-right font-mono text-xs tabular-nums"
            >
              {position}
            </span>
          )
        }
        reference={item.key}
        title={item.title}
        status={
          priorityLabel === null ? undefined : (
            <Tooltip>
              <TooltipTrigger render={<span className="flex items-center" />}>
                <WorkPriorityMark priority={priority} />
                <span className="sr-only">{priorityLabel}</span>
              </TooltipTrigger>
              <TooltipPopup>{priorityLabel}</TooltipPopup>
            </Tooltip>
          )
        }
        onSelect={() => onOpen(item.ref)}
        actions={
          <>
            {before === undefined ? null : (
              <span className="whitespace-nowrap text-2xs text-muted-foreground">
                {workQueueBeforeLabel(before, messages)}
              </span>
            )}
            {waitingOn === null ? null : (
              <span className="whitespace-nowrap text-2xs text-muted-foreground">
                {waitingOn.more === 0 ? (
                  <T>
                    after <Var>{blocker}</Var>
                  </T>
                ) : (
                  <T>
                    after <Var>{blocker}</Var> and <Var>{waitingOn.more}</Var> more
                  </T>
                )}
              </span>
            )}
            <FactoryUpNextRowMenu
              environmentId={environmentId}
              projectId={projectId}
              item={item}
              removable={removable}
              toasts={toasts}
              onOpen={() => onOpen(item.ref)}
              onError={setError}
            />
          </>
        }
      />
      {error !== null ? <FdInlineError className="px-3">{error}</FdInlineError> : null}
    </div>
  );
}
