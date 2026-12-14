import {
  FACTORY_AUTOPILOT_LABEL,
  FACTORY_NEEDS_OWNER_LABEL,
  FACTORY_NEXT_OVERLAP_CANDIDATES,
  type FactoryDelivery,
  factoryLiftedPickOrder,
  factoryPickLifts,
} from "@t3tools/contracts/fd/factory";
import {
  type WorkItemRef,
  workItemRefString,
  type WorkItemSummary,
  workItemHeld,
} from "@t3tools/contracts/fd/work-management";

import { type WorkQueuePlace, workWaitingOn } from "../work-management/index.ts";

import { factoryDeliveryInProgress } from "./section.ts";

/** Whether the item waits on its owner: Factory never starts it until they remove the label. */
export const factoryNeedsOwner = (item: { readonly labels?: ReadonlyArray<string> | undefined }) =>
  item.labels?.includes(FACTORY_NEEDS_OWNER_LABEL) === true;

/**
 * The items Factory may pick in the order it tries them: its pick order, except that of the first
 * ones it compares, those it last put last for touching a running delivery's files come after the
 * others.
 */
const startOrder = <Item extends Pick<WorkItemSummary, "ref" | "priority" | "createdAt">>(
  free: ReadonlyArray<Item>,
  overlapping: ReadonlyArray<WorkItemRef>,
  pickOrder: (left: Item, right: Item) => number,
): ReadonlyArray<Item> => {
  const sorted = [...free].sort(pickOrder);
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
 * A project's queued items as Factory would start them: those it may pick in its order
 * (`overlapping` as its last attempt reported), then those another item blocks. Items with an open
 * thread (a listing shows no links) or waiting on their owner stay listed; Factory skips both.
 */
export const factoryUpNext = <
  Item extends Pick<
    WorkItemSummary,
    | "ref"
    | "status"
    | "labels"
    | "blocked"
    | "blockedBy"
    | "held"
    | "invalid"
    | "priority"
    | "createdAt"
  >,
>(
  items: ReadonlyArray<Item>,
  deliveries: ReadonlyArray<FactoryDelivery>,
  overlapping: ReadonlyArray<WorkItemRef> = [],
): ReadonlyArray<Item> => {
  const listed = factoryQueueListed(items);
  const pickOrder = factoryLiftedPickOrder(listed);
  const queued = listed.filter(
    (item) =>
      item.invalid === null &&
      !workItemHeld(item) &&
      factoryDeliveryInProgress(deliveries, item.ref) !== true,
  );
  return [
    ...startOrder(
      queued.filter((item) => !item.blocked),
      overlapping,
      pickOrder,
    ),
    ...queued.filter((item) => item.blocked).sort(pickOrder),
  ];
};

/** The listed items carrying the queue label that are still to do, which lift what they wait on. */
const factoryQueueListed = <Item extends Pick<WorkItemSummary, "status" | "labels">>(
  items: ReadonlyArray<Item>,
): ReadonlyArray<Item> =>
  items.filter((item) => item.status === "todo" && item.labels.includes(FACTORY_AUTOPILOT_LABEL));

/**
 * Of a listing, the queued items Factory starts ahead of their own priority, each with the key of
 * the item waiting on it whose priority it takes, keyed by `workItemRefString`.
 */
export const factoryLiftedBefore = (
  items: ReadonlyArray<
    Pick<WorkItemSummary, "ref" | "key" | "status" | "labels" | "priority" | "blockedBy">
  >,
): ReadonlyMap<string, string> =>
  new Map(
    [...factoryPickLifts(factoryQueueListed(items))].map(([ref, { before }]) => [ref, before.key]),
  );

/**
 * A queued group as Factory starts it, each item with its place: by Factory's pick order, the first
 * Next and the rest numbered from 2 (one waiting on its owner stays in place unnumbered, as Factory
 * never starts it), each moved ahead of its priority naming who waits on it, then the items another
 * item blocks, after their first blocker `keyOf` names (its id when none does).
 */
export const factoryQueuedPlaces = <
  Item extends Pick<
    WorkItemSummary,
    "ref" | "key" | "labels" | "blocked" | "blockedBy" | "priority" | "createdAt"
  >,
>(
  items: ReadonlyArray<Item>,
  keyOf: (ref: WorkItemRef) => string | undefined,
): ReadonlyArray<{ readonly item: Item; readonly place: WorkQueuePlace }> => {
  const lifts = factoryPickLifts(items);
  const pickOrder = factoryLiftedPickOrder(items);
  const free = items.filter((item) => !item.blocked).sort(pickOrder);
  const blocked = items.filter((item) => item.blocked).sort(pickOrder);
  const blocker = (item: Item) => factoryWaitingOn(item, keyOf)?.key ?? item.ref.itemId;
  const before = (item: Item) => {
    const lift = lifts.get(workItemRefString(item.ref));
    return lift === undefined ? {} : { before: keyOf(lift.before.ref) ?? lift.before.key };
  };
  let numbered = 0;
  const placeOf = (item: Item): WorkQueuePlace => {
    if (factoryNeedsOwner(item)) return { kind: "owner" };
    numbered += 1;
    return numbered === 1
      ? { kind: "next", ...before(item) }
      : { kind: "number", place: numbered, ...before(item) };
  };
  return [
    ...free.map((item) => ({ item, place: placeOf(item) })),
    ...blocked.map((item) => ({ item, place: { kind: "after" as const, key: blocker(item) } })),
  ];
};

export const factoryWaitingOn = workWaitingOn;
