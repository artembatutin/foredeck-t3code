import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  factoryNextPickOrder,
} from "@t3tools/contracts/fd/factory";
import { type WorkItemSummary, workItemHeld } from "@t3tools/contracts/fd/work-management";

import { factoryDeliveryInProgress } from "./section.ts";

/**
 * A project's queued items as Factory would start them: the ones it may pick, in its pick order,
 * then the ones another item blocks. It applies `startNext`'s filter to a listing, except that an
 * item with an open thread stays listed, since a listing does not show links; Factory skips it.
 */
export const factoryUpNext = <
  Item extends Pick<
    WorkItemSummary,
    "ref" | "status" | "labels" | "blocked" | "held" | "invalid" | "priority" | "createdAt"
  >,
>(
  items: ReadonlyArray<Item>,
  deliveries: ReadonlyArray<FactoryDelivery>,
): ReadonlyArray<Item> => {
  const queued = items.filter(
    (item) =>
      item.status === "todo" &&
      item.labels.includes(FACTORY_AUTOPILOT_LABEL) &&
      item.invalid === null &&
      !workItemHeld(item) &&
      factoryDeliveryInProgress(deliveries, item.ref) !== true,
  );
  return [
    ...queued.filter((item) => !item.blocked).sort(factoryNextPickOrder),
    ...queued.filter((item) => item.blocked).sort(factoryNextPickOrder),
  ];
};
