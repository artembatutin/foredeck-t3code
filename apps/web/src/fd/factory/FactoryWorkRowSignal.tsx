import {
  factoryCancelledDeliveryNote,
  factoryFinishedSince,
  type FactoryFleetRow,
  factoryQueuedPlaces,
  factoryWorkListGroupHint,
  factoryWorkRowStatus,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import type { WorkListGroup, WorkListGroupHint } from "@t3tools/client-runtime/fd/work-management";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useMessages } from "gt-react";
import type { ComponentProps, ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useEnvironmentQuery } from "../../state/query";
import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { FactoryWorkRowMenuItems } from "./FactoryUpNextRowMenu";
import { useFactoryFinished, useFactoryFleet } from "./hooks";
import { factoryEnvironment } from "./state";
import { useFactoryDeliveryRow } from "./useFactoryDeliveryRow";
import type { WorkRowDeliverySlot } from "../work-management";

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
 * What Factory says of a Work item (see `factoryWorkRowStatus`). Reads the project's settings only for an item carrying the autopilot label.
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
  return factoryWorkRowStatus(
    fleet.rows,
    {
      environmentId,
      ref: item.ref,
      group,
      ...(queued === null ? {} : { queue: { item: queued.item, settings: settings.data } }),
    },
    messages,
  );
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
  const presentation = useFactoryWorkRowStatus(target);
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
 * A Work row's delivery, as the Factory view's row shows it: the same state and the same button.
 * Null while no delivery of the item is in progress.
 */
function FactoryWorkRowDelivery({
  environmentId,
  item,
  onOpen,
  children,
}: ComponentProps<WorkRowDeliverySlot>) {
  const row = useFactoryFleet().rows.find(
    (entry) =>
      entry.environmentId === environmentId &&
      entry.itemRef.sourceId === item.ref.sourceId &&
      entry.itemRef.itemId === item.ref.itemId,
  );
  if (row === undefined) return children(null);
  return (
    <FactoryWorkRowDelivered row={row} onOpen={onOpen}>
      {children}
    </FactoryWorkRowDelivered>
  );
}

/** Mounted only for an item with a delivery, so other rows read nothing more. */
function FactoryWorkRowDelivered({
  row,
  onOpen,
  children,
}: {
  readonly row: FactoryFleetRow;
} & Pick<ComponentProps<WorkRowDeliverySlot>, "onOpen" | "children">) {
  return children(useFactoryDeliveryRow({ row, onOpen }));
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

FactoryWorkRowSignal.GroupHints = FactoryWorkGroupHints;
FactoryWorkRowSignal.Delivery = FactoryWorkRowDelivery;
FactoryWorkRowSignal.MenuItems = FactoryWorkRowMenuItems;
// The Queued group's header and place say what the queue label would.
FactoryWorkRowSignal.ownedLabels = [FACTORY_AUTOPILOT_LABEL] as ReadonlyArray<string>;
FactoryWorkRowSignal.queuePlaces = factoryQueuedPlaces;
