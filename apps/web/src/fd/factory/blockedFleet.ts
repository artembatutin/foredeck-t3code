import * as Atom from "effect/reactivity/Atom";

import { fleetAtom } from "./hooks";
import type { FactoryBlockedFleet } from "./notifications";

/** The fleet as desktop notifications read it; see `startFactoryNotifications`. */
export const factoryBlockedFleetAtom = Atom.make((get): FactoryBlockedFleet => {
  const fleet = get(fleetAtom);
  return {
    read: fleet.environments
      .filter(({ deliveries }) => deliveries !== null)
      .map(({ environmentId }) => environmentId),
    known: [...fleet.environments.map(({ environmentId }) => environmentId), ...fleet.disconnected],
    blocked: fleet.rows.filter((row) => row.deliveryStatus === "blocked"),
  };
}).pipe(Atom.withLabel("factory:blocked-fleet"));
