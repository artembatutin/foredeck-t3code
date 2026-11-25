import type { EnvironmentId } from "@t3tools/contracts";
import type { FactoryDelivery } from "@t3tools/contracts/fd/factory";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import type { EnvironmentConnectionPhase } from "../../connection/presentation.ts";
import type { FactoryFleetEnvironment } from "./fleet.ts";

/** What the fleet reads; each client passes its environment connections and Factory atoms. */
interface FactoryFleetSources {
  /** Every known environment with its actual connection phase, not its cached server config. */
  readonly environmentsAtom: Atom.Atom<
    ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly connectionState: EnvironmentConnectionPhase;
    }>
  >;
  readonly supported: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  /** The environment's deliveries across its projects. */
  readonly deliveries: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<
    AsyncResult.AsyncResult<{ readonly deliveries: ReadonlyArray<FactoryDelivery> }, unknown>
  >;
}

/** The fleet's environments: those read, those whose read failed, and those not connected. */
export interface FactoryFleetState {
  /** The connected environments that serve Factory, with their deliveries once read. */
  readonly environments: ReadonlyArray<FactoryFleetEnvironment>;
  /** Whether a connected environment's deliveries are still loading. */
  readonly loading: boolean;
  /** Whether deliveries already read are being read again, as a refresh does. */
  readonly refreshing: boolean;
  readonly failed: ReadonlyArray<EnvironmentId>;
  /** Environments whose server advertises Factory but that are not connected now. */
  readonly disconnected: ReadonlyArray<EnvironmentId>;
}

/**
 * The fleet across the environments that serve Factory. Deliveries are read only while an
 * environment is connected: a read made while it reconnects waits forever on stale rows, so it is
 * listed as not connected instead. Refreshing the fleet refetches the deliveries it last read.
 */
export const createFactoryFleetAtom = (sources: FactoryFleetSources) => {
  let read: ReadonlyArray<EnvironmentId> = [];
  return Atom.readable(
    (get): FactoryFleetState => {
      const environments: Array<FactoryFleetEnvironment> = [];
      const failed: Array<EnvironmentId> = [];
      const disconnected: Array<EnvironmentId> = [];
      let loading = false;
      let refreshing = false;
      const known = [...get(sources.environmentsAtom)].sort((left, right) =>
        left.environmentId < right.environmentId
          ? -1
          : left.environmentId > right.environmentId
            ? 1
            : 0,
      );
      for (const { environmentId, connectionState } of known) {
        if (!get(sources.supported(environmentId))) continue;
        if (connectionState !== "connected") {
          disconnected.push(environmentId);
          continue;
        }
        const result = get(sources.deliveries(environmentId));
        const deliveries = Option.getOrNull(AsyncResult.value(result))?.deliveries ?? null;
        if (result._tag === "Failure") failed.push(environmentId);
        else if (deliveries === null) loading = true;
        if (result.waiting && deliveries !== null) refreshing = true;
        environments.push({ environmentId, supported: true, deliveries });
      }
      read = environments.map(({ environmentId }) => environmentId);
      return { environments, loading, refreshing, failed, disconnected };
    },
    (refresh) => {
      for (const environmentId of read) refresh(sources.deliveries(environmentId));
    },
  ).pipe(Atom.withLabel("factory:fleet"));
};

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
): FactoryFleetNotices {
  const names = (environmentIds: ReadonlyArray<EnvironmentId>) =>
    environmentIds.map((environmentId) => labels.get(environmentId) ?? environmentId).join(", ");
  return {
    available: fleet.environments.length > 0 || fleet.disconnected.length > 0,
    failed:
      fleet.failed.length === 0 ? null : `Could not read deliveries on ${names(fleet.failed)}.`,
    disconnected:
      fleet.disconnected.length === 0
        ? null
        : `Not connected to ${names(fleet.disconnected)}; ${
            fleet.disconnected.length === 1 ? "its" : "their"
          } deliveries are not shown.`,
    empty: fleet.environments.length > 0 ? "No active deliveries" : null,
  };
}
