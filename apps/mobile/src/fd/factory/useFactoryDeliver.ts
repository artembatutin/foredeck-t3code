import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  type FactoryDeliverTarget,
  type FactoryDeliveryKind,
  factoryErrorText,
  factoryNotConfigured,
  type FactoryStartSetupFix,
  factoryStartSetupSettings,
  factoryStartRequest,
  recordStarted,
} from "@t3tools/client-runtime/fd/factory";

import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { factoryEnvironment, factoryStartedAtom } from "./state";

/** What the shared Deliver rule reads of a target's destination on this device. */
export function useFactoryDeliverState(target: FactoryDeliverTarget) {
  const { environmentId, projectId } = target;
  const supported = useAtomValue(factoryEnvironment.supported(environmentId));
  const planning = useAtomValue(factoryEnvironment.planning(environmentId));
  const connectionState = useWorkspaceEnvironments().find(
    (entry) => entry.environmentId === environmentId,
  )?.connectionState;
  const startPermitted = useAtomValue(factoryEnvironment.start.permissionAtom(environmentId));
  const deliveriesQuery = useEnvironmentQuery(
    factoryEnvironment.deliveries({ environmentId, input: { projectId } }),
  );
  const started = useAtomValue(factoryStartedAtom);
  return {
    destination: {
      supported,
      planning,
      connected: connectionState === "connected",
      startPermitted,
      deliveries: deliveriesQuery.data?.deliveries ?? null,
      started,
    },
    connectionState,
    deliveriesQuery,
  };
}

/** Why a start failed: its fixed text, and whether Project settings can fix it. */
export interface FactoryStartFailure {
  readonly message: string;
  readonly notConfigured: boolean;
}

/**
 * The one start path of every Deliver entry point, single or parent. Resolves to null once the
 * delivery started, counted as open until the deliveries list holds it.
 */
export function useFactoryStart(): (
  target: FactoryDeliverTarget,
  kind?: FactoryDeliveryKind,
) => Promise<FactoryStartFailure | null> {
  const start = useAtomCommand(factoryEnvironment.start, { reportFailure: false });
  const setStarted = useAtomSet(factoryStartedAtom);
  return async (target, kind) => {
    const result = await start(factoryStartRequest(target, kind));
    if (result._tag === "Failure") {
      return {
        message: factoryErrorText(result.cause),
        notConfigured: factoryNotConfigured(result.cause),
      };
    }
    setStarted((started) => recordStarted(started, target.environmentId, result.value));
    return null;
  };
}

/**
 * "Save and deliver" of the start sheet: reads the project's settings again, saves them with only
 * the fix replaced, then starts. Resolves like `useFactoryStart`; nothing starts after a failed
 * read or save.
 */
export function useFactorySetupStart(): (
  target: FactoryDeliverTarget,
  fix: FactoryStartSetupFix,
  kind?: FactoryDeliveryKind,
) => Promise<FactoryStartFailure | null> {
  const read = useAtomCommand(factoryEnvironment.readSettings, { reportFailure: false });
  const save = useAtomCommand(factoryEnvironment.setSettings, { reportFailure: false });
  const start = useFactoryStart();
  return async (target, fix, kind) => {
    const { environmentId, projectId } = target;
    const fresh = await read({ environmentId, input: { projectId } });
    if (fresh._tag === "Failure") {
      return { message: factoryErrorText(fresh.cause), notConfigured: false };
    }
    const stored = await save({
      environmentId,
      input: { projectId, settings: factoryStartSetupSettings(fresh.value, fix) },
    });
    if (stored._tag === "Failure") {
      return { message: factoryErrorText(stored.cause), notConfigured: false };
    }
    return start(target, kind);
  };
}
