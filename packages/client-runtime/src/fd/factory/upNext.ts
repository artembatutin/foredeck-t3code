import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  factoryNextPickOrder,
} from "@t3tools/contracts/fd/factory";
import {
  type WorkItemRef,
  type WorkItemSummary,
  workItemHeld,
} from "@t3tools/contracts/fd/work-management";

import type { WorkQueuePlace } from "../work-management/index.ts";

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

/**
 * A queued group as Factory starts it, each item with its place: by Factory's pick order, the first
 * Next and the rest numbered from 2, then the items another item blocks, unnumbered and after their
 * first blocker `keyOf` names (its id when none does).
 */
export const factoryQueuedPlaces = <
  Item extends Pick<WorkItemSummary, "ref" | "blocked" | "blockedBy" | "priority" | "createdAt">,
>(
  items: ReadonlyArray<Item>,
  keyOf: (ref: WorkItemRef) => string | undefined,
): ReadonlyArray<{ readonly item: Item; readonly place: WorkQueuePlace }> => {
  const free = items.filter((item) => !item.blocked).sort(factoryNextPickOrder);
  const blocked = items.filter((item) => item.blocked).sort(factoryNextPickOrder);
  const blocker = (item: Item) => {
    const refs = item.blockedBy.map((itemId) => ({ sourceId: item.ref.sourceId, itemId }));
    return refs.map(keyOf).find((key) => key !== undefined) ?? refs[0]?.itemId ?? item.ref.itemId;
  };
  return [
    ...free.map((item, index) => ({
      item,
      place:
        index === 0 ? ({ kind: "next" } as const) : { kind: "number" as const, place: index + 1 },
    })),
    ...blocked.map((item) => ({ item, place: { kind: "after" as const, key: blocker(item) } })),
  ];
};
