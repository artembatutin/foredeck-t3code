import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type FactoryFleetRow,
  factoryWorkListGroupHint,
  factoryWorkRowStatus,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import type {
  WorkListGroupHint,
  WorkRowActionHint,
} from "@t3tools/client-runtime/fd/work-management";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useFactoryMerge } from "./FactoryMergePullRequest";
import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { useFactoryFleet } from "./hooks";
import { factoryMergeReference } from "./itemSection";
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
  readonly item: Pick<WorkItemSummary, "ref" | "key">;
  readonly children: (hint: WorkRowActionHint | null, merge: ReactNode) => ReactNode;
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
      <FactoryWorkRowMerge row={row} itemKey={item.key}>
        {children}
      </FactoryWorkRowMerge>
    );
  }
  return children(row.presentation.tone === "finished" ? null : "delivery", null);
}

/** Mounted only for a delivery ready for review, so other rows read no pull request. */
function FactoryWorkRowMerge({
  row,
  itemKey,
  children,
}: {
  readonly row: FactoryFleetRow;
  readonly itemKey: string;
  readonly children: (hint: WorkRowActionHint | null, merge: ReactNode) => ReactNode;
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
  });
  if (!merge.offered) return children("delivery", null);
  return children(
    "merge",
    <>
      <Button
        size="xs"
        disabled={merge.merging}
        aria-label={gt`Merge the pull request of ${{ key: itemKey }}`}
        onClick={merge.confirm}
      >
        {merge.merging ? gt`Merging…` : <T context="verb, merges a pull request">Merge</T>}
      </Button>
      {merge.dialog}
    </>,
  );
}

FactoryWorkRowSignal.GroupHints = FactoryWorkGroupHints;
FactoryWorkRowSignal.Action = FactoryWorkRowAction;
