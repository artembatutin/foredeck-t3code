import { useAtomValue } from "@effect/atom-react";
import {
  assistantThreadId,
  createAssistantCommands,
  findAssistantThread,
  type OverviewEpochs,
} from "@t3tools/client-runtime/fd/assistant";
import {
  type FactoryDeliveryFamily,
  factoryDeliveryFamily,
} from "@t3tools/client-runtime/fd/factory";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type AssistantOverview } from "@t3tools/contracts/fd/assistant";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useMemo } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { threadFamilies } from "../../state/threads";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { factoryEnvironment } from "../factory";
import { useWorkReadable, workEnvironment } from "../work-management";

export const assistantCommands = createAssistantCommands(connectionAtomRuntime);

/** The last overview each environment answered, shared by the Assistant page and its details. */
export const assistantOverviewAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<AssistantOverview | null>(null).pipe(
    Atom.withLabel(`assistant:overview:${environmentId}`),
    Atom.keepAlive,
  ),
);

const factoryEnvironmentsAtom = Atom.make((get) =>
  [...get(environmentServerConfigsAtom).keys()].filter((environmentId) =>
    get(factoryEnvironment.supported(environmentId)),
  ),
).pipe(Atom.withLabel("assistant:factory-environments"));

export interface AssistantEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
}

/**
 * Where the assistant can be used from this device: environments whose server offers Factory,
 * which the assistant hands work to, and where this device may run agents. There is no assistant
 * capability of its own, so a stock server never shows it.
 */
export function useAssistantEnvironments(): ReadonlyArray<AssistantEnvironment> {
  const supported = useAtomValue(factoryEnvironmentsAtom);
  const candidates = useMemo(
    () => supported.map((environmentId) => ({ environmentId })),
    [supported],
  );
  const permitted = useEnvironmentsWithScope(candidates, AuthOrchestrationOperateScope);
  const environments = useWorkspaceEnvironments();
  return useMemo(
    () =>
      environments
        .filter((environment) => permitted.has(environment.environmentId))
        .map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.environmentLabel,
          connected: environment.connectionState === "connected",
        })),
    [environments, permitted],
  );
}

/** A project's assistant thread while it is open, which every control and review names. */
export function useAssistantThread(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
) {
  const shells = useThreadShells();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the shell leaves out older settled threads; the family read keeps the assistant in the rows while mounted
  useEffect(() => {
    if (environmentId === null || projectId === null) return;
    return threadFamilies.mount(appAtomRegistry, environmentId, assistantThreadId(projectId));
  }, [environmentId, projectId]);
  if (environmentId === null || projectId === null) return null;
  const thread = findAssistantThread(shells, environmentId, projectId);
  return thread === undefined || thread.archivedAt ? null : thread;
}

const IDLE = Atom.make(AsyncResult.initial<number, never>()).pipe(
  Atom.withLabel("assistant:overview-epoch-idle"),
);

/** The Factory and Work change epochs the overview is built from, followed while mounted. */
export function useOverviewEpochs(environmentId: EnvironmentId): OverviewEpochs {
  const factory = useAtomValue(factoryEnvironment.changes({ environmentId, input: {} }));
  const workReadable = useWorkReadable(environmentId);
  const work = useAtomValue(
    workReadable ? workEnvironment.refreshes({ environmentId, input: {} }) : IDLE,
  );
  return {
    factory: Option.getOrNull(AsyncResult.value(factory)),
    work: Option.getOrNull(AsyncResult.value(work)),
  };
}

/**
 * What cancelling a Factory assignment's delivery ends: null while the delivery is being read, and
 * `single` where it cannot be, as Factory's own confirmation falls back.
 */
export function useFactoryCancelFamily(
  environmentId: EnvironmentId,
  deliveryId: string | null,
): FactoryDeliveryFamily | null {
  const supported = useAtomValue(factoryEnvironment.supported(environmentId));
  const query = useEnvironmentQuery(
    deliveryId === null || !supported
      ? null
      : factoryEnvironment.delivery({
          environmentId,
          input: { deliveryId: FactoryDeliveryId.make(deliveryId) },
        }),
  );
  if (query.data !== null) return factoryDeliveryFamily(query.data);
  return !supported || query.error !== null ? "single" : null;
}
