import type { FactoryNextStatus } from "@t3tools/contracts/fd/factory";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { FACTORY_STAGE_LABELS, shortCommit } from "./model.ts";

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
