import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  cancelConfirmationTarget as deliveryCancelTarget,
  type FactoryDeliveryFamily,
  factoryItemSection as sharedItemSection,
  type FactoryItemSectionView,
  type FactoryThreadTarget,
} from "@t3tools/client-runtime/fd/factory";
import type { ProjectId, PullRequestRef, ThreadPullRequestLink } from "@t3tools/contracts";
import type { FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";

import { m, type MessageResolver } from "../../i18n/messages";
import { buildThreadRouteParams } from "../../threadRoutes";

export type {
  FactoryItemPermissions,
  FactoryItemSectionView,
} from "@t3tools/client-runtime/fd/factory";
export type { FactoryReviewLine } from "@t3tools/client-runtime/fd/factory";

/**
 * What a Work item's Factory section shows, or null when it shows nothing; see the shared
 * `factoryItemSection`. Each thread is this client's route params.
 */
export function factoryItemSection(
  input: Parameters<typeof sharedItemSection>[0],
  resolve: MessageResolver = m,
): FactoryItemSectionView | null {
  const section = sharedItemSection(input, resolve);
  if (section === null) return null;
  const { delivery } = section;
  return {
    deliverAgain: section.deliverAgain,
    deliverAgainLeads: section.deliverAgainLeads,
    outOfQueue: section.outOfQueue,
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
      timeline: delivery.timeline.map(routed),
      history: delivery.history.map((row) => ({
        ...routed(row),
        attempts: row.attempts.map(routed),
      })),
    },
  };
}

const routed = <Row extends { readonly thread: FactoryThreadTarget | null }>(row: Row): Row => ({
  ...row,
  thread:
    row.thread === null
      ? null
      : buildThreadRouteParams(scopeThreadRef(row.thread.environmentId, row.thread.threadId)),
});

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
  openedFor === null || view?.delivery.family !== openedFor.family
    ? null
    : deliveryCancelTarget(view.delivery, openedFor.deliveryId);

/**
 * The pull request a delivery ready for the owner's review can be merged through, or null: it is
 * the thread link whose number and URL equal the delivery's, which carries the host and repository.
 */
export const factoryMergeReference = (input: {
  readonly projectId: ProjectId;
  readonly readyForReview: boolean;
  readonly pullRequest: FactoryDelivery["pullRequest"];
  readonly thread: {
    readonly pullRequests?: ReadonlyArray<
      Pick<ThreadPullRequestLink, "host" | "repository" | "number" | "url">
    >;
  } | null;
}): PullRequestRef | null => {
  const { pullRequest } = input;
  if (!input.readyForReview || pullRequest === undefined) return null;
  const link = input.thread?.pullRequests?.find(
    (candidate) => candidate.number === pullRequest.number && candidate.url === pullRequest.url,
  );
  return link === undefined
    ? null
    : {
        projectId: input.projectId,
        host: link.host,
        repository: link.repository,
        number: link.number,
      };
};
