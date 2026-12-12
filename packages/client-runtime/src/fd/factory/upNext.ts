import {
  FACTORY_AUTOPILOT_LABEL,
  FACTORY_NEXT_OVERLAP_CANDIDATES,
  type FactoryDelivery,
  factoryNextPickOrder,
} from "@t3tools/contracts/fd/factory";
import {
  type WorkItemRef,
  workItemRefString,
  type WorkItemSummary,
  workItemHeld,
} from "@t3tools/contracts/fd/work-management";

import { type WorkQueuePlace, workWaitingOn } from "../work-management/index.ts";

import { factoryDeliveryInProgress } from "./section.ts";

/**
 * The items Factory may pick in the order it tries them: its pick order, except that of the first
 * ones it compares, those it last put last for touching a running delivery's files come after the
 * others.
 */
const startOrder = <Item extends Pick<WorkItemSummary, "ref" | "priority" | "createdAt">>(
  free: ReadonlyArray<Item>,
  overlapping: ReadonlyArray<WorkItemRef>,
): ReadonlyArray<Item> => {
  const sorted = [...free].sort(factoryNextPickOrder);
  if (overlapping.length === 0) return sorted;
  const later = new Set(overlapping.map(workItemRefString));
  const compared = sorted.slice(0, FACTORY_NEXT_OVERLAP_CANDIDATES);
  return [
    ...compared.filter((item) => !later.has(workItemRefString(item.ref))),
    ...compared.filter((item) => later.has(workItemRefString(item.ref))),
    ...sorted.slice(FACTORY_NEXT_OVERLAP_CANDIDATES),
  ];
};

/**
 * A project's queued items as Factory would start them: the ones it may pick, in the order it
 * tries them (`overlapping` as its last attempt reported), then the ones another item blocks. It
 * applies `startNext`'s filter to a listing, except that an item with an open thread stays listed,
 * since a listing does not show links; Factory skips it.
 */
export const factoryUpNext = <
  Item extends Pick<
    WorkItemSummary,
    "ref" | "status" | "labels" | "blocked" | "held" | "invalid" | "priority" | "createdAt"
  >,
>(
  items: ReadonlyArray<Item>,
  deliveries: ReadonlyArray<FactoryDelivery>,
  overlapping: ReadonlyArray<WorkItemRef> = [],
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
    ...startOrder(
      queued.filter((item) => !item.blocked),
      overlapping,
    ),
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
  const blocker = (item: Item) => factoryWaitingOn(item, keyOf)?.key ?? item.ref.itemId;
  return [
    ...free.map((item, index) => ({
      item,
      place:
        index === 0 ? ({ kind: "next" } as const) : { kind: "number" as const, place: index + 1 },
    })),
    ...blocked.map((item) => ({ item, place: { kind: "after" as const, key: blocker(item) } })),
  ];
};

export const factoryWaitingOn = workWaitingOn;
