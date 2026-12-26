import { factoryThreadDeliveries } from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useMessages } from "gt-react";
import type { ReactNode } from "react";

import { useFactoryDeliverState } from "./hooks";

/**
 * Tells the Work panel which of the item's deliveries each linked thread belongs to; null until
 * the item's deliveries load, so the list stays as it is without them.
 */
export function FactoryThreadDeliveries({
  environmentId,
  projectId,
  item,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: Pick<WorkItemSummary, "ref">;
  readonly children: (deliveryOf: ReturnType<typeof factoryThreadDeliveries> | null) => ReactNode;
}) {
  const messages = useMessages();
  const { destination } = useFactoryDeliverState({ environmentId, projectId, itemRef: item.ref });
  const deliveries = destination.deliveries;
  return children(
    deliveries === null ? null : factoryThreadDeliveries(deliveries, item.ref, messages),
  );
}
