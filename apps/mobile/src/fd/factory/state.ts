import {
  createFactoryEnvironmentAtoms,
  createFactoryFleetAtom,
  FACTORY_FLEET_INPUT,
  factoryFleet,
  type FactorySetupRefusal,
  type FactoryStartedDelivery,
} from "@t3tools/client-runtime/fd/factory";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentServerConfigsAtom } from "../../state/server";
import { workspaceConnections } from "../../state/workspace";

/** Factory reads and guarded commands for this mobile client. */
export const factoryEnvironment = createFactoryEnvironmentAtoms(
  connectionAtomRuntime,
  environmentServerConfigsAtom,
);

/** Whether any environment's server advertises Factory. */
export const factoryAnySupportedAtom = Atom.make((get) =>
  [...get(environmentServerConfigsAtom).keys()].some((environmentId) =>
    get(factoryEnvironment.supported(environmentId)),
  ),
).pipe(Atom.withLabel("factory:any-supported"));

/** Active deliveries across the connected environments that serve Factory. */
export const factoryFleetAtom = createFactoryFleetAtom({
  environmentsAtom: workspaceConnections.environmentsAtom,
  supported: factoryEnvironment.supported,
  deliveries: (environmentId) =>
    factoryEnvironment.deliveries({ environmentId, input: FACTORY_FLEET_INPUT }),
});

/** The fleet's active rows, built once for every Work row that looks its item up in them. */
export const factoryFleetRowsAtom = Atom.make((get) =>
  factoryFleet(get(factoryFleetAtom).environments),
).pipe(Atom.withLabel("factory:fleet-rows"));

/** The deliveries starts in this session returned, shared by every Deliver entry point. */
export const factoryStartedAtom = Atom.make<ReadonlyArray<FactoryStartedDelivery>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("factory:started"),
);

export const factorySetupRefusalAtom = Atom.make<FactorySetupRefusal | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("factory:setup-refusal"),
);
