import type { FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { workItemLinkTarget } from "@t3tools/client-runtime/fd/work-management";

/**
 * Where a fleet row leads: its item in the Work page, in the delivery's own project, through the
 * search Work's page already reads, so Work needs nothing from Factory.
 */
export const factoryFleetRowTarget = (
  row: Pick<FactoryFleetRow, "environmentId" | "projectId" | "itemRef">,
) =>
  workItemLinkTarget({
    environmentId: row.environmentId,
    projectId: row.projectId,
    ref: row.itemRef,
  });

export {
  factoryFleetNotices,
  type FactoryFleetMetaPart,
  factoryFleetRowMeta,
  factoryFleetRowPresentation,
  factoryFleetRowSince,
  type FactoryFleetNotices,
} from "@t3tools/client-runtime/fd/factory";
