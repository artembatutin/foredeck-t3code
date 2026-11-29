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
  type FactoryPullRequestThread,
} from "./section.ts";

/** Whether this session holds each command's grant where the destination serves Factory. */
export interface FactoryItemPermissions extends FactoryControlPermissions {
  readonly start: boolean;
}

export interface FactoryItemSectionView {
  /** Whether the section offers its one start, Deliver again, beside the delivery that ended. */
  readonly deliverAgain: boolean;
  readonly delivery: FactoryDeliveryView;
}

/**
 * What a Work item's Factory section shows, or null when it shows nothing: on a server without
 * Factory, before the project's deliveries load, and for an item never delivered, whose first
 * delivery starts from Work's start dialog or sheet. Deliver again is offered once the item's
 * delivery ended, by `factoryDeliverable`, the rule every Deliver entry point shares.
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
    /** The shell of the thread the current delivery's pull request is linked to, when held. */
    readonly pullRequestThread?: FactoryPullRequestThread | null;
    /** The item as the Work page read it, for what its source says now. */
    readonly item?: Pick<WorkItemSummary, "status" | "nativeStatus" | "assignee">;
  },
  resolve: MFunctionType = mFallback,
): FactoryItemSectionView | null {
  const deliveries = deliveriesWithStarted(input);
  if (!input.supported || deliveries === null) return null;
  const delivery = factoryDeliveryView({ ...input, deliveries }, resolve);
  if (delivery === null) return null;
  return {
    deliverAgain: factoryDeliverable({ ...input, startPermitted: input.permitted.start }),
    delivery,
  };
}

/**
 * The plan gate of an item's current delivery, counting a delivery a start in this session just
 * returned until the list holds it, as the item's section shows it (see `deliveriesWithStarted`).
 */
export const factoryItemPlanGate = (
  input: Omit<FactoryPlanGateInput, "deliveries"> &
    Pick<FactoryDeliverInput, "deliveries" | "started">,
) => factoryPlanGate({ ...input, deliveries: deliveriesWithStarted(input) });
