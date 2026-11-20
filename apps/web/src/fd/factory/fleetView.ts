import type { FactoryFleetRow, FactoryFleetState } from "@t3tools/client-runtime/fd/factory";
import { workItemLinkTarget } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

/**
 * Where a fleet row leads: its item in the Work page, in the delivery's own project, through the
 * search Work's page already reads, so Work needs nothing from Factory.
 */
export const factoryFleetRowTarget = (
  row: Pick<FactoryFleetRow, "environmentId" | "projectId" | "itemRef">,
) =>
  workItemLinkTarget({
    environmentId: row.environmentId,
    projectId: row.projectId,
    ref: row.itemRef,
  });

/** What the Factory page says about its servers, beside the rows. */
export interface FactoryFleetNotices {
  /** False only when no environment advertises Factory, connected or not. */
  readonly available: boolean;
  /** Names the connected Factory servers whose deliveries could not be read. */
  readonly failed: string | null;
  /** Names the Factory servers that are not connected, whose deliveries are not shown. */
  readonly disconnected: string | null;
  /** What an empty list says; nothing while no Factory server is connected to read. */
  readonly empty: string | null;
}

/** Words the fleet's state, naming servers by their labels (an id stands in for a missing one). */
export function factoryFleetNotices(
  fleet: Pick<FactoryFleetState, "environments" | "failed" | "disconnected">,
  labels: ReadonlyMap<EnvironmentId, string>,
  resolve: MessageResolver = m,
): FactoryFleetNotices {
  const names = (environmentIds: ReadonlyArray<EnvironmentId>) =>
    environmentIds.map((environmentId) => labels.get(environmentId) ?? environmentId).join(", ");
  return {
    available: fleet.environments.length > 0 || fleet.disconnected.length > 0,
    failed:
      fleet.failed.length === 0
        ? null
        : resolve(msg("Could not read deliveries on {servers}.", { servers: names(fleet.failed) })),
    disconnected:
      fleet.disconnected.length === 0
        ? null
        : resolve(
            msg(
              "{count, plural, =1 {Not connected to {servers}; its deliveries are not shown.} other {Not connected to {servers}; their deliveries are not shown.}}",
              { count: fleet.disconnected.length, servers: names(fleet.disconnected) },
            ),
          ),
    empty: fleet.environments.length > 0 ? resolve(msg("No active deliveries")) : null,
  };
}
