import { factoryWaitingOn } from "@t3tools/client-runtime/fd/factory";
import { workQueuePlaceLabel } from "@t3tools/client-runtime/fd/work-management";
import type {
  WorkItemRef,
  WorkItemSummary,
  WorkSource,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { FdListRow } from "../list-rows";
import { PRIORITY_LABELS, WorkSourceGlyph } from "../work-management";
import { FdInlineError } from "../states";

type UpNextEntry = {
  readonly item: WorkItemSummary;
  readonly source: WorkSource;
  readonly before?: string;
};

/**
 * A project's Up next rows: the items that can start next, numbered in the order Factory starts
 * them, each moved ahead of its own priority naming the item waiting on it, then those waiting on
 * other items folded under one line, each naming what it waits for.
 */
export function FactoryUpNextRows({
  rows,
  waitingOpen,
  onWaitingOpenChange,
  removable,
  onOpen,
  onRemove,
}: {
  rows: ReadonlyArray<UpNextEntry>;
  waitingOpen: boolean;
  onWaitingOpenChange: (open: boolean) => void;
  removable: (source: WorkSource) => boolean;
  onOpen: (ref: WorkItemRef) => void;
  /** Takes the item out of the queue; resolves to the error to show, or null. */
  onRemove: (item: WorkItemSummary) => Promise<string | null>;
}) {
  const foldId = useId();
  const ready = rows.filter(({ item }) => !item.blocked);
  const waiting = rows.filter(({ item }) => item.blocked);
  const keyOf = (ref: WorkItemRef) =>
    rows.find(({ item }) => item.ref.sourceId === ref.sourceId && item.ref.itemId === ref.itemId)
      ?.item.key;
  const row = (entry: UpNextEntry, position: number | null) => (
    <UpNextRow
      key={`${entry.item.ref.sourceId}:${entry.item.ref.itemId}`}
      entry={entry}
      position={position}
      waitingOn={position === null ? factoryWaitingOn(entry.item, keyOf) : null}
      removable={removable(entry.source)}
      onOpen={onOpen}
      onRemove={onRemove}
    />
  );
  return (
    <>
      {ready.length > 0 ? (
        <div className="space-y-0.5" role="list">
          {ready.map((entry, index) => row(entry, index + 1))}
        </div>
      ) : null}
      {waiting.length > 0 ? (
        <div className="space-y-1">
          <button
            type="button"
            aria-expanded={waitingOpen}
            aria-controls={foldId}
            onClick={() => onWaitingOpenChange(!waitingOpen)}
            className="group/waiting mx-3 flex max-w-[calc(100%-1.5rem)] cursor-pointer items-center gap-2 rounded-sm py-0.5 text-left text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {/* In the rows' glyph column, so the fold hangs off its section's rows. */}
            <span className="flex w-4 shrink-0 justify-center">
              <ChevronRightIcon
                aria-hidden
                className="size-3.5 group-aria-expanded/waiting:rotate-90"
              />
            </span>
            <span className="min-w-0 truncate tabular-nums">
              <T>
                <Var>{waiting.length}</Var> waiting on other items
              </T>
            </span>
          </button>
          {waitingOpen ? (
            <div id={foldId} className="space-y-0.5" role="list">
              {waiting.map((entry) => row(entry, null))}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function UpNextRow({
  entry: { item, source, before },
  position,
  waitingOn,
  removable,
  onOpen,
  onRemove,
}: {
  entry: UpNextEntry;
  /** Where it stands in the order Factory starts the project's items, from 1; null when waiting. */
  position: number | null;
  waitingOn: ReturnType<typeof factoryWaitingOn>;
  removable: boolean;
  onOpen: (ref: WorkItemRef) => void;
  onRemove: (item: WorkItemSummary) => Promise<string | null>;
}) {
  const messages = useMessages();
  const gt = useGT();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setPending(true);
    setError(null);
    const failure = await onRemove(item);
    setPending(false);
    setError(failure);
  };
  const meta = [
    position === null
      ? null
      : workQueuePlaceLabel(
          { kind: "number", place: position, ...(before === undefined ? {} : { before }) },
          messages,
        ),
    item.priority === null
      ? null
      : (item.nativePriority?.name ?? messages(PRIORITY_LABELS[item.priority])),
  ].filter((part) => part !== null);
  const removeLabel = gt`Remove from queue`;
  const blocker =
    waitingOn === null ? null : (
      <button
        type="button"
        className="cursor-pointer rounded-sm font-mono text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => onOpen(waitingOn.ref)}
      >
        {waitingOn.key}
      </button>
    );
  return (
    <div role="listitem" className="group/up-next">
      <FdListRow
        glyph={<WorkSourceGlyph kind={source.kind} className="size-4" />}
        reference={item.key}
        title={item.title}
        meta={meta.join(" · ")}
        onSelect={() => onOpen(item.ref)}
        actions={
          blocker === null && !removable ? undefined : (
            <>
              {waitingOn === null ? null : (
                <span className="whitespace-nowrap text-muted-foreground text-xs">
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
              {removable ? (
                <span className="flex opacity-0 focus-within:opacity-100 group-hover/up-next:opacity-100 pointer-coarse:opacity-100">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={removeLabel}
                          disabled={pending}
                          onClick={() => void remove()}
                        />
                      }
                    >
                      <XIcon aria-hidden />
                    </TooltipTrigger>
                    <TooltipPopup>{removeLabel}</TooltipPopup>
                  </Tooltip>
                </span>
              ) : null}
            </>
          )
        }
      />
      {error !== null ? <FdInlineError className="px-3">{error}</FdInlineError> : null}
    </div>
  );
}
