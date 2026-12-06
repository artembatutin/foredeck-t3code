import { factoryWorkListGroupHint, factoryWorkRowStatus } from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import type { WorkListGroupHint } from "@t3tools/client-runtime/fd/work-management";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useMessages } from "gt-react";
import type { ReactNode } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { useFactoryFleet } from "./hooks";
import { factoryEnvironment } from "./state";

/**
 * A Work row's Factory marker: its delivery in progress, a running one with its stage, or Queued.
 * Reads the project's settings only for an item carrying the autopilot label. Renders `fallback`
 * when it has nothing to say, so the row's thread badge never stands beside it.
 */
export function FactoryWorkRowSignal({
  environmentId,
  projectId,
  item,
  fallback = null,
}: {
  readonly environmentId: EnvironmentId;
  /** The item's project; without it the row reads no queue. */
  readonly projectId?: ProjectId | undefined;
  readonly item: Pick<WorkItemSummary, "ref"> &
    Partial<Pick<WorkItemSummary, "status" | "labels" | "held">>;
  readonly fallback?: ReactNode;
}) {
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
      ...(queued === null ? {} : { queue: { item: queued.item, settings: settings.data } }),
    },
    messages,
  );
  return presentation === null ? fallback : <FactoryStatusBadge presentation={presentation} />;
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
