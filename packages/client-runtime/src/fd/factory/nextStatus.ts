import type { FactoryDelivery, FactoryNextStatus } from "@t3tools/contracts/fd/factory";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { FACTORY_STAGE_LABELS, factoryEnded, shortCommit } from "./model.ts";

/**
 * What Factory's last automatic start in a project is waiting for, as one sentence; null when it
 * started an item, or when no attempt has run since the server started.
 */
export const factoryNextStatusText = (
  status: FactoryNextStatus | null | undefined,
  resolve: M = mFallback,
): string | null => {
  if (status === null || status === undefined) return null;
  const { attempt } = status;
  switch (attempt.type) {
    case "started":
      return null;
    case "nothing_ready":
      return attempt.incomplete
        ? resolve(
            msg(
              "A Work source could not be read completely, so nothing starts. Check the source in Work.",
            ),
          )
        : resolve(msg("No Ready item is labeled autopilot."));
    case "at_limit":
      return resolve(
        msg`Waiting for a delivery to finish (${{ active: attempt.active }} of ${{ limit: attempt.limit }} in progress).`,
      );
    case "paused": {
      const stage = FACTORY_STAGE_LABELS[attempt.stage ?? "unknown"];
      return resolve(
        msg`On hold: deliveries are blocked for the same reason at ${{ stage }}. Resume or cancel one of them.`,
      );
    }
    case "main_failing":
      return resolve(msg("Scheduled deliveries are on hold because the last main check failed."));
    case "main_checking": {
      if (attempt.commit === null) return resolve(msg("Waiting for the main check to finish."));
      const commit = shortCommit(attempt.commit);
      return resolve(msg`Waiting for the main check on ${{ commit }} to finish.`);
    }
  }
};

/** Whether the last attempt's sentence comes from the project's main check, failed or running. */
export const factoryNextStatusFromMainCheck = (
  status: FactoryNextStatus | null | undefined,
): boolean => status?.attempt.type === "main_failing" || status?.attempt.type === "main_checking";

/**
 * The project's deliveries counted against its limit: a child runs inside its parent, so only
 * parents and single deliveries not ended count. Null while they load.
 */
export const factoryDeliveriesInProgress = (
  deliveries: ReadonlyArray<Pick<FactoryDelivery, "status" | "parentId">> | null,
): number | null =>
  deliveries === null
    ? null
    : deliveries.filter(
        (delivery) => delivery.parentId === undefined && !factoryEnded(delivery.status),
      ).length;

/**
 * The last start attempt's sentence on a queued item, null once it can no longer be true of it: a
 * whole listing that found nothing Ready, an attempt made before the item last changed (the change
 * starts the next one), or a wait for the limit after a delivery finished.
 */
export const factoryQueuedItemStatusText = (
  status: FactoryNextStatus | null | undefined,
  item: { readonly updatedAt?: string | null | undefined },
  inProgress: number | null,
  resolve: M = mFallback,
): string | null => {
  if (status === null || status === undefined) return null;
  const { attempt } = status;
  if (attempt.type === "nothing_ready" && !attempt.incomplete) return null;
  if (
    item.updatedAt !== null &&
    item.updatedAt !== undefined &&
    Date.parse(status.finishedAt) < Date.parse(item.updatedAt)
  ) {
    return null;
  }
  if (attempt.type === "at_limit" && inProgress !== null && inProgress < attempt.limit) return null;
  return factoryNextStatusText(status, resolve);
};
