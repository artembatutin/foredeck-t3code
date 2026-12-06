import { factoryWorkRowSignal } from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import type { ReactNode } from "react";

import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { useFactoryFleet } from "./hooks";

/**
 * A Work row's Factory marker: the status word of the item's delivery when its next move is the
 * owner's. Reads the fleet's active deliveries, one shared read for every row, and renders
 * `fallback` otherwise, nothing without one.
 */
export function FactoryWorkRowSignal({
  environmentId,
  item,
  fallback = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: Pick<WorkItemSummary, "ref">;
  readonly fallback?: ReactNode;
}) {
  const word = factoryWorkRowSignal(useFactoryFleet().rows, { environmentId, ref: item.ref });
  return word === null ? (
    fallback
  ) : (
    <FactoryStatusBadge size="sm" presentation={{ word, tone: "yours" }} />
  );
}
