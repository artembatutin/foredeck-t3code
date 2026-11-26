import type { EnvironmentId } from "@t3tools/contracts";
import type { FactoryDelivery } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { mFallback } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import {
  deliveriesWithStarted,
  factoryDeliverable,
  type FactoryDeliverInput,
  type FactoryStartedDelivery,
} from "./deliver.ts";
import { factoryPlanGate, type FactoryPlanGateInput } from "./planGate.ts";
import {
  type FactoryControlPermissions,
  factoryDeliveryView,
  type FactoryDeliveryView,
} from "./section.ts";

/** Whether this session holds each command's grant where the destination serves Factory. */
export interface FactoryItemPermissions extends FactoryControlPermissions {
  readonly start: boolean;
}

export interface FactoryItemSectionView {
  readonly deliver: boolean;
  readonly delivery: FactoryDeliveryView | null;
}

/**
 * What a Work item's Factory section shows, or null when it shows nothing: on a server without
 * Factory, before the project's deliveries load, and for an item with no delivery the session
 * cannot start. Deliver follows `factoryDeliverable`, the rule every Deliver entry point shares.
 */
export function factoryItemSection(
  input: {
    readonly environmentId: EnvironmentId;
    readonly itemRef: WorkItemRef;
    readonly supported: boolean;
    readonly connected: boolean;
    /** The project's deliveries; null until they load. */
    readonly deliveries: ReadonlyArray<FactoryDelivery> | null;
    /** Every delivery a start in this session returned, counted until the list holds it. */
    readonly started: ReadonlyArray<FactoryStartedDelivery>;
    readonly permitted: FactoryItemPermissions;
    /** The item as the Work page read it, for what its source says now. */
    readonly item?: Pick<WorkItemSummary, "status" | "nativeStatus" | "assignee">;
  },
  resolve: MFunctionType = mFallback,
): FactoryItemSectionView | null {
  const deliveries = deliveriesWithStarted(input);
  if (!input.supported || deliveries === null) return null;
  const deliver = factoryDeliverable({ ...input, startPermitted: input.permitted.start });
  const delivery = factoryDeliveryView({ ...input, deliveries }, resolve);
  return delivery === null && !deliver ? null : { deliver, delivery };
}

/**
 * The plan gate of an item's current delivery, counting a delivery a start in this session just
 * returned until the list holds it, as the item's section shows it (see `deliveriesWithStarted`).
 */
export const factoryItemPlanGate = (
  input: Omit<FactoryPlanGateInput, "deliveries"> &
    Pick<FactoryDeliverInput, "deliveries" | "started">,
) => factoryPlanGate({ ...input, deliveries: deliveriesWithStarted(input) });
