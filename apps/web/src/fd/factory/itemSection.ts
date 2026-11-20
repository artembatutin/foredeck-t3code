import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  cancelConfirmationTarget as deliveryCancelTarget,
  type FactoryControlPermissions,
  type FactoryDeliveryFamily,
  factoryDeliveryView,
  type FactoryDeliveryView,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId } from "@t3tools/contracts";
import type { FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef, WorkItemSummary } from "@t3tools/contracts/fd/work-management";

import { m, type MessageResolver } from "../../i18n/messages";
import { buildThreadRouteParams } from "../../threadRoutes";
import { deliveriesWithStarted, factoryDeliverable, type FactoryStartedDelivery } from "./deliver";

export type { FactoryReviewLine } from "@t3tools/client-runtime/fd/factory";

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
 * cannot start. Deliver follows `factoryDeliverable`, the rule every Deliver entry point shares;
 * the delivery is the shared section view, with each thread as this client's route params.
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
  resolve: MessageResolver = m,
): FactoryItemSectionView | null {
  const deliveries = deliveriesWithStarted(input);
  if (!input.supported || deliveries === null) return null;
  const deliver = factoryDeliverable({ ...input, startPermitted: input.permitted.start });
  const delivery = factoryDeliveryView({ ...input, deliveries }, resolve);
  if (delivery === null) return deliver ? { deliver, delivery: null } : null;
  return {
    deliver,
    delivery: {
      ...delivery,
      nextAction: {
        ...delivery.nextAction,
        reviewThread:
          delivery.nextAction.reviewThread === null
            ? null
            : buildThreadRouteParams(
                scopeThreadRef(
                  delivery.nextAction.reviewThread.environmentId,
                  delivery.nextAction.reviewThread.threadId,
                ),
              ),
      },
      timeline: delivery.timeline.map((row) => ({
        ...row,
        thread:
          row.thread === null
            ? null
            : buildThreadRouteParams(scopeThreadRef(row.thread.environmentId, row.thread.threadId)),
      })),
    },
  };
}

/** A cancel confirmation as it was opened: for one delivery, saying what cancelling it ends. */
export interface FactoryCancelConfirmation {
  readonly deliveryId: FactoryDeliveryId;
  readonly family: FactoryDeliveryFamily;
}

/**
 * The delivery an open cancel confirmation cancels; see the shared `cancelConfirmationTarget`. It
 * also closes once cancelling would end other deliveries than it said, as when a parent's plan
 * is approved and gives it children while the confirmation is open.
 */
export const cancelConfirmationTarget = (
  view: FactoryItemSectionView | null,
  openedFor: FactoryCancelConfirmation | null,
): FactoryDeliveryId | null =>
  openedFor === null || view?.delivery?.family !== openedFor.family
    ? null
    : deliveryCancelTarget(view.delivery, openedFor.deliveryId);
