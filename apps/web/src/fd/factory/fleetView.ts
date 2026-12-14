import {
  type FactoryFleetRow,
  factoryFleetRowPresentation,
} from "@t3tools/client-runtime/fd/factory";
import { workItemLinkTarget } from "@t3tools/client-runtime/fd/work-management";

import type { FactoryFleetSection } from "./FactoryFleetSections";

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

/** An item opened from the Factory page: closing it goes back to Factory where it was. */
export const factoryPageItemTarget = (target: ReturnType<typeof workItemLinkTarget>) => ({
  ...target,
  search: { ...target.search, back: true as const },
});

/**
 * The badge a fleet row shows under its heading, or null: under Needs you a blocked delivery shows
 * none, since its heading and its meta's "blocked 2h" already say it.
 */
export const factoryFleetRowBadge = (
  row: Pick<FactoryFleetRow, "presentation" | "deliveryStatus" | "stage" | "stages">,
  section: FactoryFleetSection,
) =>
  section === "needsYou" && row.deliveryStatus === "blocked"
    ? null
    : factoryFleetRowPresentation(row);

export {
  factoryFleetNotices,
  type FactoryFleetMetaPart,
  factoryFleetRowMeta,
  factoryFleetRowPresentation,
  factoryFleetRowSince,
  type FactoryFleetNotices,
} from "@t3tools/client-runtime/fd/factory";
