import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { mSource, msg, type M, type Msg } from "gt-i18n";

import { currentDelivery, FACTORY_STAGE_LABELS, type FactoryStage } from "./model.ts";

/** Which of an item's deliveries a thread works for, and as what. */
export interface FactoryThreadDelivery {
  readonly deliveryId: FactoryDeliveryId;
  /** Author, Reviewer or Planner; the stage's label for a thread of any other stage. */
  readonly role: string;
  /** A review thread's row name, its round; absent for any other thread. */
  readonly name?: string;
  /** Whether the delivery is the item's current one. */
  readonly latest: boolean;
  /** Whether the delivery's stage list shows the thread, under a stage it worked on. */
  readonly listed: boolean;
  /** Delivered once done, else cancelled; null while it has not ended. */
  readonly ended: { readonly outcome: "delivered" | "cancelled"; readonly at: string } | null;
}

const endOf = (delivery: FactoryDelivery): FactoryThreadDelivery["ended"] =>
  delivery.status === "done"
    ? { outcome: "delivered", at: delivery.updatedAt }
    : delivery.status === "cancelled"
      ? { outcome: "cancelled", at: delivery.updatedAt }
      : null;

type Role = keyof FactoryDelivery["threads"];

const ROLE_LABELS: Record<Role, string | Msg> = {
  planner: msg({ context: "Factory agent role" })`Planner`,
  author: msg({ context: "Factory agent role" })`Author`,
  reviewer: msg({ context: "Factory agent role" })`Reviewer`,
};

const STAGE_ROLES: Partial<Record<FactoryStage, Role>> = {
  plan: "planner",
  author: "author",
  review: "reviewer",
};

/**
 * Answers, for a thread id, which of the item's deliveries it belongs to. A thread's first role
 * wins: the delivery's named role threads, then its stage attempts in the order they started.
 */
export const factoryThreadDeliveries = (
  deliveries: ReadonlyArray<FactoryDelivery>,
  itemRef: WorkItemRef,
  resolve: M = mSource,
): ((threadId: ThreadId) => FactoryThreadDelivery | null) => {
  const latest = currentDelivery(deliveries, itemRef);
  const byThread = new Map<ThreadId, FactoryThreadDelivery>();
  // The newest review a thread ran, so its row names the round and not only "Reviewer".
  const reviewRound = new Map<ThreadId, number>();
  const add = (delivery: FactoryDelivery, threadId: ThreadId | undefined, role: string) => {
    if (threadId === undefined || byThread.has(threadId)) return;
    const round = reviewRound.get(threadId);
    byThread.set(threadId, {
      deliveryId: delivery.deliveryId,
      role,
      ...(round === undefined
        ? {}
        : {
            name: resolve(
              msg({ context: "a Factory review thread, then its round" })`Review ${{ round }}`,
            ),
          }),
      latest: delivery === latest,
      listed:
        delivery === latest &&
        delivery.stageRuns.some((run) => run.threadId === threadId && run.stage !== "record"),
      ended: endOf(delivery),
    });
  };
  for (const delivery of deliveries) {
    if (
      delivery.itemRef.sourceId !== itemRef.sourceId ||
      delivery.itemRef.itemId !== itemRef.itemId
    ) {
      continue;
    }
    for (const run of delivery.stageRuns) {
      if (run.stage === "review" && run.threadId !== undefined) {
        reviewRound.set(run.threadId, run.reviewNumber ?? run.attempt);
      }
    }
    for (const role of Object.keys(ROLE_LABELS) as ReadonlyArray<Role>) {
      add(delivery, delivery.threads[role], resolve(ROLE_LABELS[role]));
    }
    for (const run of delivery.stageRuns) {
      const role = STAGE_ROLES[run.stage];
      add(
        delivery,
        run.threadId,
        role === undefined ? FACTORY_STAGE_LABELS[run.stage] : resolve(ROLE_LABELS[role]),
      );
    }
  }
  return (threadId) => byThread.get(threadId) ?? null;
};
