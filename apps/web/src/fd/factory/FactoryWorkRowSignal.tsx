import { factoryWorkRowSignal } from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";

import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { useFactoryFleet } from "./hooks";

/**
 * A Work row's Factory marker: the status word of the item's delivery when its next move is the
 * owner's. Reads the fleet's active deliveries, one shared read for every row, and renders nothing
 * otherwise.
 */
export function FactoryWorkRowSignal({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: Pick<WorkItemSummary, "ref">;
}) {
  const word = factoryWorkRowSignal(useFactoryFleet().rows, { environmentId, ref: item.ref });
  return word === null ? null : (
    <FactoryStatusBadge size="sm" presentation={{ word, tone: "yours" }} />
  );
}
