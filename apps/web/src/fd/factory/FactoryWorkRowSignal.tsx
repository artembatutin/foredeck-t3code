import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  factoryCancelledDeliveryNote,
  factoryFinishedSince,
  type FactoryFleetRow,
  factoryQueuedPlaces,
  factoryWorkListGroupHint,
  factoryWorkRowLine,
  factoryWorkRowStatus,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import type {
  WorkListGroup,
  WorkListGroupHint,
  WorkRowActionHint,
} from "@t3tools/client-runtime/fd/work-management";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { factoryErrorText } from "./deliver";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { FactoryMergeButton, useFactoryMerge } from "./FactoryMergePullRequest";
import { FACTORY_STATUS_TONE, FactoryStatusBadge } from "./FactoryStatusBadge";
import { FactoryWorkRowMenuItems } from "./FactoryUpNextRowMenu";
import { useFactoryFinished, useFactoryFleet } from "./hooks";
import { factoryMergeReference } from "./itemSection";
import { factoryEnvironment } from "./state";
import type { WorkRowState } from "../work-management";

interface FactoryWorkRowTarget {
  readonly environmentId: EnvironmentId;
  /** The item's project; without it the row reads no queue. */
  readonly projectId?: ProjectId | undefined;
  readonly item: Pick<WorkItemSummary, "ref"> &
    Partial<Pick<WorkItemSummary, "status" | "labels" | "held">>;
  /** The group header the row sits under; omitted in a flat list. */
  readonly group?: WorkListGroup | undefined;
}

/**
 * What Factory says of a Work item (see `factoryWorkRowStatus`), with its delivery's tone while one
 * is listed. Reads the project's settings only for an item carrying the autopilot label.
 */
function useFactoryWorkRowStatus({ environmentId, projectId, item, group }: FactoryWorkRowTarget) {
  const messages = useMessages();
  const fleet = useFactoryFleet();
  const fleetRead =
    (fleet.environments.find((entry) => entry.environmentId === environmentId)?.deliveries ??
      null) !== null;
  const { status, labels } = item;
  const queued =
    projectId !== undefined &&
    fleetRead &&
    status === "todo" &&
    labels?.includes(FACTORY_AUTOPILOT_LABEL) === true
      ? { projectId, item: { ...item, status, labels } }
      : null;
  const settings = useEnvironmentQuery(
    queued === null
      ? null
      : factoryEnvironment.settings({ environmentId, input: { projectId: queued.projectId } }),
  );
  const presentation = factoryWorkRowStatus(
    fleet.rows,
    {
      environmentId,
      ref: item.ref,
      group,
      ...(queued === null ? {} : { queue: { item: queued.item, settings: settings.data } }),
    },
    messages,
  );
  const delivery = fleet.rows.find(
    (row) =>
      row.environmentId === environmentId &&
      row.itemRef.sourceId === item.ref.sourceId &&
      row.itemRef.itemId === item.ref.itemId,
  );
  return { presentation, deliveryTone: delivery?.presentation.tone };
}

/**
 * A Work item's Factory marker, for the board's cards and a thread's panel: its delivery in
 * progress, a running one with its stage, or Queued. Renders `fallback` when it has nothing to
 * say, so the thread badge never stands beside it, and nothing where its group header says it.
 */
export function FactoryWorkRowSignal({
  fallback = null,
  deliveryCancelled = false,
  ...target
}: FactoryWorkRowTarget & {
  readonly fallback?: ReactNode;
  readonly deliveryCancelled?: boolean | undefined;
}) {
  const { presentation } = useFactoryWorkRowStatus(target);
  if (presentation === "header") return null;
  if (presentation !== null) return <FactoryStatusBadge presentation={presentation} />;
  return deliveryCancelled && fallback !== null ? (
    <FactoryCancelledDeliveryNote environmentId={target.environmentId} item={target.item}>
      {fallback}
    </FactoryCancelledDeliveryNote>
  ) : (
    fallback
  );
}

/**
 * A cancelled delivery's badge with where and when it stopped on hover, as the Factory view's
 * finished row says it. Mounted only for such a badge, so other rows read no finished list.
 */
function FactoryCancelledDeliveryNote({
  environmentId,
  item,
  children,
}: Pick<FactoryWorkRowTarget, "environmentId" | "item"> & { readonly children: ReactNode }) {
  const messages = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const note = factoryCancelledDeliveryNote(
    useFactoryFinished(factoryFinishedSince(nowMs)),
    { environmentId, ref: item.ref },
    nowMs,
    messages,
  );
  if (note === null) return children;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{children}</TooltipTrigger>
      <TooltipPopup>{note}</TooltipPopup>
    </Tooltip>
  );
}

/**
 * A Work list row's Factory state, as the Factory view's row shows a delivery's: its delivery's
 * tone on the glyph and the marker's word after the meta, which a header that says it leaves out.
 */
function FactoryWorkRowState({
  children,
  ...target
}: FactoryWorkRowTarget & { readonly children: (state: WorkRowState | null) => ReactNode }) {
  const { presentation, deliveryTone } = useFactoryWorkRowStatus(target);
  if (presentation === null) return children(null);
  return children({
    tone: deliveryTone === undefined ? null : FACTORY_STATUS_TONE[deliveryTone],
    word:
      presentation === "header"
        ? null
        : { text: presentation.word, tone: FACTORY_STATUS_TONE[presentation.tone] },
  });
}

/**
 * Whose move each of a project's Work items is by Factory, handed to `children` as one lookup so
 * the list can place its rows under their headers. Reads the project's settings only while an item
 * carries the autopilot label.
 */
function FactoryWorkGroupHints({
  environmentId,
  projectId,
  items,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly items: ReadonlyArray<Pick<WorkItemSummary, "status" | "labels">>;
  readonly children: (
    hintOf: (
      item: Pick<WorkItemSummary, "ref" | "status" | "labels" | "held">,
    ) => WorkListGroupHint | null,
  ) => ReactNode;
}) {
  const fleet = useFactoryFleet();
  const fleetRead =
    (fleet.environments.find((entry) => entry.environmentId === environmentId)?.deliveries ??
      null) !== null;
  const queueable =
    fleetRead &&
    items.some((item) => item.status === "todo" && item.labels.includes(FACTORY_AUTOPILOT_LABEL));
  const settings = useEnvironmentQuery(
    queueable ? factoryEnvironment.settings({ environmentId, input: { projectId } }) : null,
  );
  return children((item) =>
    factoryWorkListGroupHint(fleet.rows, {
      environmentId,
      ref: item.ref,
      ...(fleetRead ? { queue: { item, settings: settings.data } } : {}),
    }),
  );
}

/**
 * What Factory says of a Work row's one action: Merge, with the card's confirmation, while the
 * item's delivery is ready for review and the host allows the merge; else that its delivery holds
 * the item, or nothing once no active delivery of it is listed.
 */
function FactoryWorkRowAction({
  environmentId,
  item,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: Pick<WorkItemSummary, "ref" | "key" | "invalid">;
  readonly children: WorkRowActionChildren;
}) {
  const fleet = useFactoryFleet();
  const row = fleet.rows.find(
    (entry) =>
      entry.environmentId === environmentId &&
      entry.itemRef.sourceId === item.ref.sourceId &&
      entry.itemRef.itemId === item.ref.itemId,
  );
  if (row === undefined) return children(null, null);
  if (row.action === "merge") {
    return (
      <FactoryWorkRowMerge row={row} item={item}>
        {children}
      </FactoryWorkRowMerge>
    );
  }
  // A delivery that stopped with nothing asked of its owner goes on with Resume alone; one that
  // asks keeps the owner on its item, where they answer first.
  if (row.action === "resume" && row.blockedLine?.ask === false) {
    return children(
      "resume",
      <FactoryWorkRowResume row={row} itemKey={item.key} />,
      factoryWorkRowLine(row),
    );
  }
  return children(
    row.presentation.tone === "finished" ? null : "delivery",
    null,
    factoryWorkRowLine(row),
  );
}

/**
 * Renders a Work row from Factory's hint for its action, its Merge or Resume, and, while its
 * delivery waits on its owner, the line the Factory view's row shows (see `factoryWorkRowLine`).
 */
type WorkRowActionChildren = (
  hint: WorkRowActionHint | null,
  button: ReactNode,
  line?: string | undefined,
) => ReactNode;

/** Resume on a Work row, as the Factory view's row offers it; a refusal shows as its error. */
function FactoryWorkRowResume({
  row,
  itemKey,
}: {
  readonly row: FactoryFleetRow;
  readonly itemKey: string;
}) {
  const gt = useGT();
  const { environmentId } = row;
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const permitted = useAtomValue(factoryEnvironment.resume.permissionAtom(environmentId));
  const resume = useAtomCommand(factoryEnvironment.resume);
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setResuming(true);
    setError(null);
    const result = await resume({ environmentId, input: { deliveryId: row.deliveryId } });
    setResuming(false);
    if (result._tag === "Failure") setError(factoryErrorText(result.cause));
  };
  return (
    <>
      {error === null ? null : (
        <span role="alert" className="truncate text-destructive text-xs">
          {error}
        </span>
      )}
      <Button
        size="xs"
        disabled={resuming || !permitted || !connected}
        aria-label={gt`Resume the delivery of ${{ key: itemKey }}`}
        onClick={() => void run()}
      >
        {resuming ? gt`Resuming…` : gt({ context: "verb" })`Resume`}
      </Button>
    </>
  );
}

/** Mounted only for a delivery ready for review, so other rows read no pull request. */
function FactoryWorkRowMerge({
  row,
  item,
  children,
}: {
  readonly row: FactoryFleetRow;
  readonly item: Pick<WorkItemSummary, "ref" | "key" | "invalid">;
  readonly children: WorkRowActionChildren;
}) {
  const gt = useGT();
  const { environmentId } = row;
  const pullRequestThreadId = row.pullRequest?.threadId;
  const pullRequestThread = useQuietThreadShell(
    pullRequestThreadId === undefined ? null : scopeThreadRef(environmentId, pullRequestThreadId),
  );
  const merge = useFactoryMerge({
    environmentId,
    projectId: row.projectId,
    reference: factoryMergeReference({
      projectId: row.projectId,
      readyForReview: true,
      pullRequest: row.pullRequest,
      thread: pullRequestThread,
    }),
    delivery: {
      deliveryId: row.deliveryId,
      itemRef: item.ref,
      itemKey: item.key,
      invalid: item.invalid !== null,
      severalRepositories: row.severalRepositories,
      repositories: row.repositories,
    },
  });
  if (!merge.offered) return children("delivery", null, row.pullRequestLine);
  return children(
    "merge",
    <>
      <FactoryMergeButton
        merging={merge.merging}
        disabled={merge.merging}
        aria-label={gt`Merge the pull request of ${{ key: item.key }}`}
        onClick={merge.confirm}
      />
      {merge.dialog}
    </>,
    row.pullRequestLine,
  );
}

FactoryWorkRowSignal.GroupHints = FactoryWorkGroupHints;
FactoryWorkRowSignal.State = FactoryWorkRowState;
FactoryWorkRowSignal.Action = FactoryWorkRowAction;
FactoryWorkRowSignal.MenuItems = FactoryWorkRowMenuItems;
// The Queued group's header and place say what the queue label would.
FactoryWorkRowSignal.ownedLabels = [FACTORY_AUTOPILOT_LABEL] as ReadonlyArray<string>;
FactoryWorkRowSignal.queuePlaces = factoryQueuedPlaces;
