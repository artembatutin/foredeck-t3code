import { factoryWorkRowSignal } from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";

import { Badge } from "../../components/ui/badge";
import { useFactoryFleet } from "./hooks";

/**
 * A Work row's Factory marker: the item's delivery when it waits on the owner. Reads the fleet's
 * active deliveries, one shared read for every row, and renders nothing otherwise.
 */
export function FactoryWorkRowSignal({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: Pick<WorkItemSummary, "ref">;
}) {
  const title = factoryWorkRowSignal(useFactoryFleet().rows, { environmentId, ref: item.ref });
  return title === null ? null : (
    <Badge size="sm" variant="warning">
      {title}
    </Badge>
  );
}
