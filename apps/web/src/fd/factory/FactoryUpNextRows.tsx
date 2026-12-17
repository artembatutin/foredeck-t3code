import {
  FACTORY_FINISHED_SHOWN,
  factoryNeedsOwner,
  factoryWaitingOn,
} from "@t3tools/client-runtime/fd/factory";
import { workQueueBeforeLabel } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type {
  WorkItemRef,
  WorkItemSummary,
  WorkSource,
} from "@t3tools/contracts/fd/work-management";
import { T, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { FdListRowGrid, FdListSection, useFdListCut } from "../list-rows";
import type { useWorkToasts } from "../work-management";
import { FdInlineError } from "../states";
import { FactoryItemRow } from "./FactoryItemRow";
import { FactoryUpNextRowActions } from "./FactoryUpNextRowMenu";

type UpNextEntry = {
  readonly item: WorkItemSummary;
  readonly source: WorkSource;
  readonly before?: string;
};

/** As many rows of a list as show before the rest are cut off, as under Finished. */
const SHOWN_ROWS = FACTORY_FINISHED_SHOWN;

/**
 * A project's queued items as two sections: Up next, those that can start, numbered in Factory's
 * order (one waiting on its owner unnumbered and saying so), each moved ahead of its priority
 * naming who waits on it; then those waiting on other items, folded, each naming its blocker.
 */
export function FactoryUpNextRows({
  environmentId,
  projectId,
  rows,
  title,
  reason = null,
  settings,
  more = false,
  waitingOpen,
  onWaitingOpenChange,
  removable,
  toasts,
  onOpen,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  rows: ReadonlyArray<UpNextEntry>;
  /** The project's name, where the page shows several. */
  title?: string | undefined;
  /** What the next start waits for, said once, in the first section's heading. */
  reason?: string | null;
  /** The setting the reason is about, at the same heading's end. */
  settings?: ReactNode;
  /** More items are queued than were read. */
  more?: boolean;
  waitingOpen: boolean;
  onWaitingOpenChange: (open: boolean) => void;
  removable: (source: WorkSource) => boolean;
  /** The page's, so a removal's Undo outlives the row and the list it removed. */
  toasts: ReturnType<typeof useWorkToasts>;
  onOpen: (ref: WorkItemRef) => void;
}) {
  const ready = rows.filter(({ item }) => !item.blocked);
  const waiting = rows.filter(({ item }) => item.blocked);
  const place = `${environmentId}:${projectId}`;
  const readyCut = useFdListCut(ready, SHOWN_ROWS, `factory-cut|ready|${place}`);
  const waitingCut = useFdListCut(waiting, SHOWN_ROWS, `factory-cut|waiting|${place}`);
  const keyOf = (ref: WorkItemRef) =>
    rows.find(({ item }) => item.ref.sourceId === ref.sourceId && item.ref.itemId === ref.itemId)
      ?.item.key;
  // Factory starts none waiting on the owner, so the numbers count only the others.
  const positions = new Map<UpNextEntry, number>();
  for (const entry of ready) {
    if (!factoryNeedsOwner(entry.item)) positions.set(entry, positions.size + 1);
  }
  const row = (entry: UpNextEntry, position: number | "owner" | null) => (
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
  const secondary = (first: boolean) =>
    [title, first ? reason : null].filter((part) => part !== undefined && part !== null);
  // With nothing that can start, the one section left carries the reason.
  const upNext = ready.length > 0 || waiting.length === 0;
  const moreQueued = more ? (
    <p className="px-3 text-muted-foreground text-xs">
      <T>More items are queued.</T>
    </p>
  ) : null;
  return (
    <>
      {upNext ? (
        <FdListSection
          label={<T>Up next</T>}
          count={ready.length}
          secondary={secondary(true)}
          action={settings}
          defaultOpen
          keptAs={`factory-fold|ready|${place}`}
        >
          <div className="space-y-1">
            <FdListRowGrid>
              {readyCut.shown.map((entry) => row(entry, positions.get(entry) ?? "owner"))}
            </FdListRowGrid>
            {readyCut.more}
            {waiting.length === 0 ? moreQueued : null}
          </div>
        </FdListSection>
      ) : null}
      {waiting.length > 0 ? (
        <FdListSection
          label={<T>Waiting on other items</T>}
          count={waiting.length}
          secondary={secondary(!upNext)}
          action={upNext ? undefined : settings}
          fold={{ open: waitingOpen, onOpenChange: onWaitingOpenChange }}
        >
          <div className="space-y-1">
            <FdListRowGrid>{waitingCut.shown.map((entry) => row(entry, null))}</FdListRowGrid>
            {waitingCut.more}
            {moreQueued}
          </div>
        </FdListSection>
      ) : null}
    </>
  );
}

function UpNextRow({
  environmentId,
  projectId,
  entry: { item, before },
  position,
  waitingOn,
  removable,
  toasts,
  onOpen,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  entry: UpNextEntry;
  /**
   * Where it stands in the order Factory starts the project's items, from 1; "owner" when it waits
   * on its owner and null when it waits on other items.
   */
  position: number | "owner" | null;
  waitingOn: ReturnType<typeof factoryWaitingOn>;
  removable: boolean;
  toasts: ReturnType<typeof useWorkToasts>;
  onOpen: (ref: WorkItemRef) => void;
}) {
  const messages = useMessages();
  const [error, setError] = useState<string | null>(null);
  const blocker =
    waitingOn === null ? null : (
      <button
        type="button"
        className="pointer-events-auto relative z-10 cursor-pointer rounded-sm font-mono text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => onOpen(waitingOn.ref)}
      >
        {waitingOn.key}
      </button>
    );
  const delivery =
    before === undefined && position !== "owner" && waitingOn === null ? null : (
      <>
        {before === undefined ? null : (
          <span className="whitespace-nowrap">{workQueueBeforeLabel(before, messages)}</span>
        )}
        {position === "owner" ? (
          <span className="whitespace-nowrap">
            <T>Waits on you</T>
          </span>
        ) : null}
        {waitingOn === null ? null : (
          <span className="whitespace-nowrap">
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
      </>
    );
  return (
    <FactoryItemRow
      environmentId={environmentId}
      projectId={projectId}
      item={item}
      place={typeof position === "number" ? position : null}
      delivery={delivery}
      onOpen={() => onOpen(item.ref)}
      renderMenuItems={() => (
        <FactoryUpNextRowActions
          environmentId={environmentId}
          projectId={projectId}
          item={item}
          removable={removable}
          toasts={toasts}
          onOpen={() => onOpen(item.ref)}
          onError={setError}
        />
      )}
    >
      {error !== null ? (
        <FdInlineError className="col-span-full px-3">{error}</FdInlineError>
      ) : null}
    </FactoryItemRow>
  );
}
