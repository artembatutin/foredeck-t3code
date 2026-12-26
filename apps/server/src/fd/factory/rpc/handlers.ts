import { RpcScopeAuthorization } from "@t3tools/contracts/rpc";
import {
  FACTORY_WS_METHODS,
  type FactoryDeliveryId,
  FactoryRpcs,
} from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Stream from "effect/Stream";

import { RpcInstrumentation } from "../../../observability/RpcInstrumentation.ts";
import * as ServerRuntimeStartup from "../../../serverRuntimeStartup.ts";
import * as FactoryAutoStart from "../FactoryAutoStart.ts";
import * as FactoryBuildBehind from "../FactoryBuildBehind.ts";
import * as FactoryCommandSetup from "../FactoryCommandSetup.ts";
import * as FactoryMainCheck from "../FactoryMainCheck.ts";
import * as FactoryService from "../FactoryService.ts";
import * as FactorySettings from "../FactorySettings.ts";
import type { StoredMainCheck } from "../persistence/FactorySettingsStore.ts";
import { toFactoryDelivery } from "../snapshot.ts";
import { type FactoryServiceError, toFactoryError } from "../wireError.ts";

/**
 * The Factory procedures with the server's middleware, in core's order (instrumentation wraps
 * authorization). `ws.ts` serves this layer beside its own and leaves these methods out of its
 * handler object, as it does Work's.
 */
const FactoryServerRpcGroup = RpcGroup.make(...FactoryRpcs)
  .middleware(RpcScopeAuthorization)
  .middleware(RpcInstrumentation);

type FactoryHandlers = RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof FactoryServerRpcGroup>>;

/** The methods `ws.ts` leaves out of its own handler layer. */
export const WS_METHOD_TAGS = Object.values(FACTORY_WS_METHODS);

const snapshot = (
  effect: Effect.Effect<FactoryService.FactoryDeliveryWithRuns, FactoryServiceError>,
) => effect.pipe(Effect.map(toFactoryDelivery), Effect.mapError(toFactoryError));

/** A main check as clients see it: its log's path stays on the server. */
const mainCheckResult = Option.match({
  onNone: () => null,
  onSome: ({ logPath: _, ...result }: StoredMainCheck) => result,
});

const forDelivery = <A, E>(deliveryId: FactoryDeliveryId, effect: Effect.Effect<A, E>) =>
  Effect.annotateCurrentSpan({ "factory.delivery_id": deliveryId }).pipe(Effect.andThen(effect));

/**
 * Thin WebSocket handlers: decode is done by the group, each entry calls one service method and
 * maps its errors to the wire error. Deliveries go out as snapshots.
 */
export const wsHandlers = (input: {
  readonly factory: FactoryService.FactoryService["Service"];
  readonly settings: FactorySettings.FactorySettings["Service"];
  readonly commands: FactoryCommandSetup.FactoryCommandSetup["Service"];
  readonly mainCheck: FactoryMainCheck.FactoryMainCheck["Service"];
  readonly buildBehind: FactoryBuildBehind.FactoryBuildBehind["Service"];
  readonly startup: ServerRuntimeStartup.ServerRuntimeStartup["Service"];
  readonly autoStart: FactoryAutoStart.FactoryAutoStart["Service"];
}) => {
  const { factory, settings, commands, mainCheck, buildBehind, startup, autoStart } = input;
  // Direct WebSocket calls are not gated on command readiness, so delivery controls and the plan
  // gate's actions, which run and interrupt threads, queue like core's commands.
  const command = (
    effect: Effect.Effect<FactoryService.FactoryDeliveryWithRuns, FactoryServiceError>,
  ) => snapshot(startup.enqueueCommand(effect));
  return {
    [FACTORY_WS_METHODS.factorySettingsGet]: ({ projectId }) =>
      settings.get(projectId).pipe(Effect.mapError(toFactoryError)),
    // The payload decoded with the defaults filled in, which is what the store keeps.
    [FACTORY_WS_METHODS.factorySettingsSet]: (payload) =>
      settings
        .set(payload.projectId, payload.settings)
        .pipe(Effect.as(payload.settings), Effect.mapError(toFactoryError)),
    [FACTORY_WS_METHODS.factoryMainCheckGet]: ({ projectId }) =>
      settings
        .mainCheck(projectId)
        .pipe(Effect.map(mainCheckResult), Effect.mapError(toFactoryError)),
    // Answers at once; the result reaches clients through `factoryMainCheckGet` once recorded.
    [FACTORY_WS_METHODS.factoryMainCheckRun]: ({ projectId }) =>
      mainCheck.start(projectId).pipe(Effect.as(null), Effect.mapError(toFactoryError)),
    [FACTORY_WS_METHODS.factoryMainCheckRunning]: ({ projectId }) =>
      mainCheck.pending(projectId).pipe(Effect.map(Option.getOrNull)),
    [FACTORY_WS_METHODS.factoryNextStatus]: ({ projectId }) =>
      autoStart.status(projectId).pipe(Effect.map(Option.getOrNull)),
    [FACTORY_WS_METHODS.factoryBuildBehindGet]: ({ projectId }) => buildBehind.get(projectId),
    [FACTORY_WS_METHODS.factoryCommandsDiscover]: ({ projectId }) =>
      commands.discover(projectId).pipe(Effect.mapError(toFactoryError)),
    [FACTORY_WS_METHODS.factoryCommandsValidate]: ({ projectId, command }) =>
      commands.validate({ projectId, command }).pipe(Effect.mapError(toFactoryError)),
    [FACTORY_WS_METHODS.factoryDeliveriesStart]: ({ itemRef, kind }) =>
      Effect.annotateCurrentSpan({
        "work.source_id": itemRef.sourceId,
        "work.item_id": itemRef.itemId,
      }).pipe(
        Effect.andThen(
          command(factory.start({ itemRef, ...(kind === undefined ? {} : { kind }) })),
        ),
      ),
    [FACTORY_WS_METHODS.factoryDeliveriesStop]: ({ deliveryId }) =>
      forDelivery(deliveryId, command(factory.stop(deliveryId))),
    [FACTORY_WS_METHODS.factoryDeliveriesResume]: ({ deliveryId }) =>
      forDelivery(deliveryId, command(factory.resume(deliveryId))),
    [FACTORY_WS_METHODS.factoryDeliveriesCancel]: ({ deliveryId }) =>
      forDelivery(deliveryId, command(factory.cancel(deliveryId))),
    [FACTORY_WS_METHODS.factoryDeliveriesCloseItemOnMerge]: ({ deliveryId }) =>
      forDelivery(deliveryId, command(factory.closeItemOnMerge(deliveryId))),
    [FACTORY_WS_METHODS.factoryDeliveriesMerge]: ({ deliveryId }) =>
      forDelivery(deliveryId, command(factory.merge(deliveryId))),
    [FACTORY_WS_METHODS.factoryDeliveriesRunOnModel]: ({ deliveryId, modelSelection }) =>
      forDelivery(deliveryId, command(factory.runOnModel({ deliveryId, modelSelection }))),
    [FACTORY_WS_METHODS.factoryDeliveriesGet]: ({ deliveryId }) =>
      forDelivery(
        deliveryId,
        snapshot(
          factory.getForClient(deliveryId).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(new FactoryService.FactoryDeliveryNotFoundError({ deliveryId })),
                onSome: Effect.succeed,
              }),
            ),
          ),
        ),
      ),
    [FACTORY_WS_METHODS.factoryDeliveriesList]: (query) =>
      factory.listForClients(query).pipe(
        Effect.map((deliveries) => ({ deliveries: deliveries.map(toFactoryDelivery) })),
        Effect.mapError(toFactoryError),
      ),
    [FACTORY_WS_METHODS.factoryDeliveriesFinished]: ({ endedSince }) =>
      factory.listFinished({ endedSince }).pipe(Effect.mapError(toFactoryError)),
    // The last automatic start's answer and the running main check are read beside the
    // deliveries, so a change to either moves it too.
    [FACTORY_WS_METHODS.factoryDeliveriesSubscribe]: () =>
      Stream.zipLatestAll(factory.listingChanges, autoStart.statusChanges, mainCheck.changes).pipe(
        Stream.map(([listing, status, checking]) => listing + status + checking),
      ),
    [FACTORY_WS_METHODS.factoryPlanUpdate]: ({ deliveryId, plan }) =>
      forDelivery(deliveryId, command(factory.updatePlan({ deliveryId, plan }))),
    [FACTORY_WS_METHODS.factoryPlanApprove]: ({ deliveryId }) =>
      forDelivery(deliveryId, command(factory.approvePlan(deliveryId))),
    [FACTORY_WS_METHODS.factoryPlanReject]: ({ deliveryId }) =>
      forDelivery(deliveryId, command(factory.rejectPlan(deliveryId))),
    [FACTORY_WS_METHODS.factoryPlanReplan]: ({ deliveryId, note }) =>
      forDelivery(deliveryId, command(factory.replan({ deliveryId, note }))),
  } satisfies FactoryHandlers;
};

/** The Factory handler layer. Factory acts for the environment, so it needs no session. */
export const layerWsRpc = FactoryServerRpcGroup.toLayer(
  Effect.gen(function* () {
    const factory = yield* FactoryService.FactoryService;
    const settings = yield* FactorySettings.FactorySettings;
    const commands = yield* FactoryCommandSetup.FactoryCommandSetup;
    const mainCheck = yield* FactoryMainCheck.FactoryMainCheck;
    const buildBehind = yield* FactoryBuildBehind.FactoryBuildBehind;
    const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
    const autoStart = yield* FactoryAutoStart.FactoryAutoStart;
    return wsHandlers({ factory, settings, commands, mainCheck, buildBehind, startup, autoStart });
  }),
);
