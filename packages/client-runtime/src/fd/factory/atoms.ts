import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type ServerConfig } from "@t3tools/contracts/server";
import type { FactoryDeliveryRefInput, FactorySupport } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import * as EnvironmentSupervisor from "../../connection/supervisor.ts";
import {
  EnvironmentRpcUnavailableError,
  request,
  requestGuarded,
  subscribeDynamic,
} from "../../rpc/client.ts";
import type { RpcSession } from "../../rpc/session.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  environmentRpcKey,
  followStreamInEnvironment,
} from "../../state/runtime.ts";
import { factoryEnded, serverFactorySupport } from "./model.ts";

export interface EnvironmentTarget<Input> {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}

/**
 * What a request needs its destination to serve: Factory, Factory's planning (the plan gate's
 * actions and parent starts), which a server from before planning does not serve, its command
 * setup (discovering and validating commands), the answer of its last automatic start, or the
 * deliveries that ended since a time, likewise.
 */
type FactoryNeed = "factory" | "planning" | "commandSetup" | "nextStatus" | "finished";

const serves = (support: FactorySupport | undefined, need: FactoryNeed | "pipeline") =>
  support !== undefined && (need === "factory" || support[need]);

/** Whether a session's server serves `need`, from the config the session connected with. */
const sessionServes = (session: RpcSession, need: FactoryNeed) =>
  session.initialConfig.pipe(
    Effect.map((config) => serves(serverFactorySupport(config), need)),
    Effect.orElseSucceed(() => false),
  );

/**
 * Factory reads and writes for one client. Requests go out only when both the config view and the
 * carrying session advertise Factory (a view can be stale after reconnect), checked at send time;
 * plan-gate actions and parent starts also need planning advertised. Reads refetch on the
 * Factory epoch, so changes reach every view without polling; writes are `permissionAtom`-guarded.
 */
export function createFactoryEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>,
) {
  /** Whether this client's view of the environment's server config serves `need`. */
  const viewServes = (need: FactoryNeed | "pipeline") =>
    Atom.family((environmentId: EnvironmentId) =>
      Atom.make((get) =>
        serves(serverFactorySupport(get(serverConfigsAtom).get(environmentId)), need),
      ).pipe(Atom.withLabel(`factory:${need === "factory" ? "supported" : need}:${environmentId}`)),
    );
  const supported = viewServes("factory");
  const planning = viewServes("planning");
  const commandSetup = viewServes("commandSetup");
  const nextStatus = viewServes("nextStatus");
  const finished = viewServes("finished");
  const viewed = { factory: supported, planning, commandSetup, nextStatus, finished } as const;

  /** Whether a request needing `need` may leave now for the environment the effect targets. */
  const servedNow = Effect.fn("FactoryAtoms.servedNow")(function* (need: FactoryNeed) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    // Query atoms run with their registry in context; writes provide it (see `writeWhenServed`).
    const registry = yield* Effect.serviceOption(AtomRegistry.AtomRegistry);
    if (
      Option.isNone(registry) ||
      !registry.value.get(viewed[need](supervisor.target.environmentId))
    ) {
      return false;
    }
    const session = yield* SubscriptionRef.get(supervisor.session);
    return Option.isSome(session) && (yield* sessionServes(session.value, need));
  });
  /** A read held while the destination does not serve what it needs, so it stays idle. */
  const readWhenServed = <A, Err>(
    send: Effect.Effect<A, Err, EnvironmentSupervisor.EnvironmentSupervisor>,
    need: FactoryNeed = "factory",
  ) => Effect.flatMap(servedNow(need), (served) => (served ? send : Effect.never));
  /**
   * A write that fails, unsent, while the destination does not serve what it needs. Commands
   * hand their registry to `execute` rather than running with it in context.
   */
  const writeWhenServed = Effect.fn("FactoryAtoms.writeWhenServed")(function* <A, Err>(
    registry: AtomRegistry.AtomRegistry,
    need: FactoryNeed,
    send: Effect.Effect<A, Err, EnvironmentSupervisor.EnvironmentSupervisor>,
  ) {
    const served = yield* servedNow(need).pipe(
      Effect.provideService(AtomRegistry.AtomRegistry, registry),
    );
    if (served) return yield* send;
    const { environmentId, label } = (yield* EnvironmentSupervisor.EnvironmentSupervisor).target;
    const wanted = {
      factory: "Factory. Update its server to use Factory.",
      planning: "Factory planning. Update its server to plan deliveries.",
      commandSetup: "Factory command setup. Update its server to find and check commands.",
      nextStatus: "Factory's automatic start status. Update its server to see why nothing starts.",
      finished: "Factory's finished deliveries. Update its server to see what finished.",
    } as const;
    return yield* new EnvironmentRpcUnavailableError({
      environmentId,
      message: `${label} does not offer ${wanted[need]}`,
    });
  });

  const supportedOnly = <Input, A, Err>(
    label: string,
    read: (target: EnvironmentTarget<Input>) => Atom.Atom<AsyncResult.AsyncResult<A, Err>>,
    need: FactoryNeed = "factory",
  ) => {
    const family = Atom.family((key: string) => {
      const [environmentId, input] = JSON.parse(key) as [EnvironmentId, Input];
      const target = { environmentId, input };
      // A refresh reaches the query only once a supported read built it, so it never builds one.
      let open = false;
      return Atom.readable(
        (get): AsyncResult.AsyncResult<A, Err> => {
          open = get(viewed[need](environmentId));
          return open ? get(read(target)) : AsyncResult.initial();
        },
        (refresh) => {
          if (open) refresh(read(target));
        },
      ).pipe(Atom.withLabel(`${label}:${key}`));
    });
    return (target: EnvironmentTarget<Input>) => family(environmentRpcKey(target));
  };

  // Reading support ties the stream's life to it, which an outer read cannot: a dropped
  // dependency leaves this atom alive on its idle TTL, and a reconnect would subscribe again.
  const changes = Atom.family((environmentId: EnvironmentId) =>
    runtime
      .atom((get) =>
        get(supported(environmentId))
          ? followStreamInEnvironment(
              environmentId,
              subscribeDynamic(WS_METHODS.factoryDeliveriesSubscribe, (session) =>
                Effect.flatMap(sessionServes(session, "factory"), (served) =>
                  served ? Effect.succeed({}) : Effect.never,
                ),
              ),
            ).pipe(
              // A resubscribe answers the current epoch again; only a move refetches, and a
              // reconnect already re-runs every read.
              Stream.changes,
            )
          : Stream.never,
      )
      .pipe(
        Atom.setIdleTTL(5 * 60_000),
        Atom.withLabel(`environment-data:factory:changes:${environmentId}`),
      ),
  );
  const refreshTrigger = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    changes(environmentId);

  const scheduler = createAtomCommandScheduler();
  // Writes to one delivery, one item's start and one project's settings each run in order, so a
  // stop then a cancel, or two saves, reach the server as issued; other targets do not wait.
  const lane = (environmentId: EnvironmentId, ...target: ReadonlyArray<string>) =>
    JSON.stringify([environmentId, ...target]);
  const byDelivery = {
    mode: "serial",
    key: ({ environmentId, input }: EnvironmentTarget<FactoryDeliveryRefInput>) =>
      lane(environmentId, "delivery", input.deliveryId),
  } as const;
  /** Offers a command only where its grant is held and the destination serves what it needs. */
  const whereSupported = <
    Command extends {
      readonly permissionAtom: (environmentId: EnvironmentId | null) => Atom.Atom<boolean>;
    },
  >(
    command: Command,
    need: FactoryNeed = "factory",
  ) => {
    const available = Atom.family((environmentId: EnvironmentId | null) =>
      Atom.make(
        (get) =>
          environmentId !== null &&
          get(viewed[need](environmentId)) &&
          get(command.permissionAtom(environmentId)),
      ),
    );
    // Factory's scopes are fixed per method, so availability does not depend on the input.
    return {
      ...command,
      permissionAtom: (environmentId: EnvironmentId | null) => available(environmentId),
    };
  };

  return {
    supported,
    /** Whether this client's view of the environment's server config advertises planning. */
    planning,
    /**
     * Whether the server stores a project's pipeline. No request needs it: a server from before
     * pipelines drops the key from a save without an error, so a form hides the editor instead.
     */
    pipeline: viewServes("pipeline"),
    changes: supportedOnly(
      "factory:changes",
      ({ environmentId }: EnvironmentTarget<Record<string, never>>) => changes(environmentId),
    ),
    /** One project's deliveries, or the environment's without a project, newest first. */
    deliveries: supportedOnly(
      "factory:deliveries",
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:factory:deliveries",
        tag: WS_METHODS.factoryDeliveriesList,
        execute: (input) => readWhenServed(request(WS_METHODS.factoryDeliveriesList, input)),
        staleTimeMs: 30_000,
        refreshTrigger,
      }),
    ),
    /**
     * The environment's deliveries that ended at or after `endedSince`, as summaries; refetched as
     * Factory changes, so one that ends joins them. Idle on a server from before it.
     */
    finished: supportedOnly(
      "factory:finished",
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:factory:finished",
        tag: WS_METHODS.factoryDeliveriesFinished,
        execute: (input) =>
          readWhenServed(request(WS_METHODS.factoryDeliveriesFinished, input), "finished"),
        staleTimeMs: 30_000,
        refreshTrigger,
      }),
      "finished",
    ),
    delivery: supportedOnly(
      "factory:delivery",
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:factory:delivery",
        tag: WS_METHODS.factoryDeliveriesGet,
        execute: (input) => readWhenServed(request(WS_METHODS.factoryDeliveriesGet, input)),
        staleTimeMs: 15_000,
        refreshTrigger,
      }),
    ),
    /**
     * A delivery read for one that ended: Factory's changes refetch it only until it answers done
     * or cancelled, after which it no longer changes, so each crosses the wire once.
     */
    endedDelivery: supportedOnly(
      "factory:ended-delivery",
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:factory:ended-delivery",
        tag: WS_METHODS.factoryDeliveriesGet,
        execute: (input) => readWhenServed(request(WS_METHODS.factoryDeliveriesGet, input)),
        refreshTrigger,
        isFinal: (delivery) => factoryEnded(delivery.status),
      }),
    ),
    settings: supportedOnly(
      "factory:settings",
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:factory:settings",
        tag: WS_METHODS.factorySettingsGet,
        execute: (input) => readWhenServed(request(WS_METHODS.factorySettingsGet, input)),
        staleTimeMs: 30_000,
        refreshTrigger,
      }),
    ),
    /** The project's last main check, null before its first; refetched as Factory changes. */
    mainCheck: supportedOnly(
      "factory:main-check",
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:factory:main-check",
        tag: WS_METHODS.factoryMainCheckGet,
        execute: (input) => readWhenServed(request(WS_METHODS.factoryMainCheckGet, input)),
        staleTimeMs: 30_000,
        refreshTrigger,
      }),
    ),
    /**
     * The project's main check queued or running, null when none is; refetched as Factory changes.
     * A server from before it fails the read, which clients take as none running.
     */
    mainCheckRunning: supportedOnly(
      "factory:main-check-running",
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:factory:main-check-running",
        tag: WS_METHODS.factoryMainCheckRunning,
        execute: (input) => readWhenServed(request(WS_METHODS.factoryMainCheckRunning, input)),
        staleTimeMs: 30_000,
        refreshTrigger,
      }),
    ),
    /**
     * What the project's last automatic start found, null before its first since the server
     * started; refetched as Factory changes. Idle on a server from before it.
     */
    nextStatus: supportedOnly(
      "factory:next-status",
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:factory:next-status",
        tag: WS_METHODS.factoryNextStatus,
        execute: (input) =>
          readWhenServed(request(WS_METHODS.factoryNextStatus, input), "nextStatus"),
        staleTimeMs: 30_000,
        refreshTrigger,
      }),
      "nextStatus",
    ),
    /** Factory changes on the project's base branch the server's build lacks; the server caches it. */
    buildBehind: supportedOnly(
      "factory:build-behind",
      createEnvironmentRpcQueryAtomFamily(runtime, {
        label: "environment-data:factory:build-behind",
        tag: WS_METHODS.factoryBuildBehindGet,
        execute: (input) => readWhenServed(request(WS_METHODS.factoryBuildBehindGet, input)),
        staleTimeMs: 5 * 60_000,
      }),
    ),
    /**
     * Starts the project's main check and answers at once; `mainCheckRunning` shows it and
     * `mainCheck` its result once recorded. A server from before answered only once it ended.
     */
    runMainCheck: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:run-main-check",
        tag: WS_METHODS.factoryMainCheckRun,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "factory",
            requestGuarded(WS_METHODS.factoryMainCheckRun, input),
          ),
        scheduler,
        concurrency: {
          mode: "serial",
          key: ({ environmentId, input }) => lane(environmentId, "main-check", input.projectId),
        },
      }),
    ),
    /**
     * A single start, or with `kind: "parent"` a parent's, which needs planning: offer it only
     * where `planning` holds. A server from before planning would refuse the kind, and a parent
     * start must never run as a single one.
     */
    start: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:start",
        tag: WS_METHODS.factoryDeliveriesStart,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            input.kind === "parent" ? "planning" : "factory",
            requestGuarded(WS_METHODS.factoryDeliveriesStart, input),
          ),
        scheduler,
        concurrency: {
          mode: "serial",
          key: ({ environmentId, input }) =>
            lane(environmentId, "item", input.itemRef.sourceId, input.itemRef.itemId),
        },
      }),
    ),
    stop: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:stop",
        tag: WS_METHODS.factoryDeliveriesStop,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "factory",
            requestGuarded(WS_METHODS.factoryDeliveriesStop, input),
          ),
        scheduler,
        concurrency: byDelivery,
      }),
    ),
    resume: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:resume",
        tag: WS_METHODS.factoryDeliveriesResume,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "factory",
            requestGuarded(WS_METHODS.factoryDeliveriesResume, input),
          ),
        scheduler,
        concurrency: byDelivery,
      }),
    ),
    cancel: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:cancel",
        tag: WS_METHODS.factoryDeliveriesCancel,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "factory",
            requestGuarded(WS_METHODS.factoryDeliveriesCancel, input),
          ),
        scheduler,
        concurrency: byDelivery,
      }),
    ),
    closeItemOnMerge: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:close-item-on-merge",
        tag: WS_METHODS.factoryDeliveriesCloseItemOnMerge,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "factory",
            requestGuarded(WS_METHODS.factoryDeliveriesCloseItemOnMerge, input),
          ),
        scheduler,
        concurrency: byDelivery,
      }),
    ),
    merge: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:merge",
        tag: WS_METHODS.factoryDeliveriesMerge,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "factory",
            requestGuarded(WS_METHODS.factoryDeliveriesMerge, input),
          ),
        scheduler,
        concurrency: byDelivery,
      }),
    ),
    runOnModel: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:run-on-model",
        tag: WS_METHODS.factoryDeliveriesRunOnModel,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "factory",
            requestGuarded(WS_METHODS.factoryDeliveriesRunOnModel, input),
          ),
        scheduler,
        concurrency: byDelivery,
      }),
    ),
    setSettings: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:set-settings",
        tag: WS_METHODS.factorySettingsSet,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "factory",
            requestGuarded(WS_METHODS.factorySettingsSet, input),
          ),
        scheduler,
        concurrency: {
          mode: "serial",
          key: ({ environmentId, input }) => lane(environmentId, "settings", input.projectId),
        },
      }),
    ),
    /**
     * The project's settings as the server holds them now, never the cached read: what a save
     * made outside the settings form starts from, since a save replaces the whole object.
     */
    readSettings: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:read-settings",
        tag: WS_METHODS.factorySettingsGet,
        execute: (input, registry) =>
          writeWhenServed(registry, "factory", request(WS_METHODS.factorySettingsGet, input)),
        scheduler,
      }),
    ),
    /** What the project's checkout offers as commands. It runs and saves nothing. */
    discoverCommands: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:discover-commands",
        tag: WS_METHODS.factoryCommandsDiscover,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "commandSetup",
            requestGuarded(WS_METHODS.factoryCommandsDiscover, input),
          ),
        scheduler,
      }),
      "commandSetup",
    ),
    /** What resolving a command on the server finds. It runs and saves nothing. */
    validateCommand: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:validate-command",
        tag: WS_METHODS.factoryCommandsValidate,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "commandSetup",
            requestGuarded(WS_METHODS.factoryCommandsValidate, input),
          ),
        scheduler,
      }),
      "commandSetup",
    ),
    /** Stores the owner's edit of the plan a delivery waits on at the plan gate. */
    updatePlan: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:update-plan",
        tag: WS_METHODS.factoryPlanUpdate,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "planning",
            requestGuarded(WS_METHODS.factoryPlanUpdate, input),
          ),
        scheduler,
        concurrency: byDelivery,
      }),
      "planning",
    ),
    approvePlan: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:approve-plan",
        tag: WS_METHODS.factoryPlanApprove,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "planning",
            requestGuarded(WS_METHODS.factoryPlanApprove, input),
          ),
        scheduler,
        concurrency: byDelivery,
      }),
      "planning",
    ),
    rejectPlan: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:reject-plan",
        tag: WS_METHODS.factoryPlanReject,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "planning",
            requestGuarded(WS_METHODS.factoryPlanReject, input),
          ),
        scheduler,
        concurrency: byDelivery,
      }),
      "planning",
    ),
    replan: whereSupported(
      createEnvironmentRpcCommand(runtime, {
        label: "environment-data:factory:replan",
        tag: WS_METHODS.factoryPlanReplan,
        execute: (input, registry) =>
          writeWhenServed(
            registry,
            "planning",
            requestGuarded(WS_METHODS.factoryPlanReplan, input),
          ),
        scheduler,
        concurrency: byDelivery,
      }),
      "planning",
    ),
  };
}
