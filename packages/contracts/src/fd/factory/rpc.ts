import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
} from "../../auth.ts";
import { NonNegativeInt } from "../../baseSchemas.ts";
import {
  FactoryCommandDiscoverInput,
  FactoryCommandDiscovery,
  FactoryCommandValidateInput,
  FactoryCommandValidation,
  FactoryDelivery,
  FactoryDeliveryList,
  FactoryDeliveryListInput,
  FactoryDeliveryRefInput,
  FactoryDeliveryRunOnModelInput,
  FactoryDeliveryStartInput,
  FactoryError,
  FactoryFinishedDeliveries,
  FactoryFinishedDeliveriesInput,
  FactoryMainCheckResult,
  FactoryMainCheckRunning,
  FactoryNextStatus,
  FactoryPlanReplanInput,
  FactoryPlanUpdateInput,
  FactoryProjectSettings,
  FactorySettingsGetInput,
  FactorySettingsSetInput,
} from "./schemas.ts";

/**
 * The Factory WebSocket methods. Core `rpc.ts` spreads these into `WS_METHODS` and
 * `FactoryRpcs` into the RPC group; the scope and instrumentation tables below are spread into
 * their core maps the same way, so each core edit stays one line.
 */
export const FACTORY_WS_METHODS = {
  factorySettingsGet: "factory.settings.get",
  factorySettingsSet: "factory.settings.set",
  factoryMainCheckGet: "factory.mainCheck.get",
  factoryMainCheckRun: "factory.mainCheck.run",
  factoryMainCheckRunning: "factory.mainCheck.running",
  factoryNextStatus: "factory.next.status",
  factoryBuildBehindGet: "factory.build.behind",
  factoryCommandsDiscover: "factory.commands.discover",
  factoryCommandsValidate: "factory.commands.validate",
  factoryDeliveriesStart: "factory.deliveries.start",
  factoryDeliveriesStop: "factory.deliveries.stop",
  factoryDeliveriesResume: "factory.deliveries.resume",
  factoryDeliveriesCancel: "factory.deliveries.cancel",
  factoryDeliveriesCloseItemOnMerge: "factory.deliveries.closeItemOnMerge",
  factoryDeliveriesMerge: "factory.deliveries.merge",
  factoryDeliveriesRunOnModel: "factory.deliveries.runOnModel",
  factoryDeliveriesGet: "factory.deliveries.get",
  factoryDeliveriesList: "factory.deliveries.list",
  factoryDeliveriesFinished: "factory.deliveries.finished",
  factoryDeliveriesSubscribe: "factory.deliveries.subscribe",
  factoryPlanUpdate: "factory.plan.update",
  factoryPlanApprove: "factory.plan.approve",
  factoryPlanReject: "factory.plan.reject",
  factoryPlanReplan: "factory.plan.replan",
} as const;

const FactoryRpcError = Schema.Union([FactoryError, EnvironmentAuthorizationError]);

const WsFactorySettingsGetRpc = Rpc.make(FACTORY_WS_METHODS.factorySettingsGet, {
  payload: FactorySettingsGetInput,
  success: FactoryProjectSettings,
  error: FactoryRpcError,
});
/** Answers the settings as stored, defaults filled in. */
const WsFactorySettingsSetRpc = Rpc.make(FACTORY_WS_METHODS.factorySettingsSet, {
  payload: FactorySettingsSetInput,
  success: FactoryProjectSettings,
  error: FactoryRpcError,
});
/** The project's last main check; null before its first. */
const WsFactoryMainCheckGetRpc = Rpc.make(FACTORY_WS_METHODS.factoryMainCheckGet, {
  payload: FactorySettingsGetInput,
  success: Schema.NullOr(FactoryMainCheckResult),
  error: FactoryRpcError,
});
/**
 * Starts the project's main check and answers null at once; its result arrives through
 * `factory.mainCheck.get` once recorded. Starts nothing while one is queued or running for the
 * project, or when it has neither a main check nor a verify command. The success schema stays as
 * older servers answered it.
 */
const WsFactoryMainCheckRunRpc = Rpc.make(FACTORY_WS_METHODS.factoryMainCheckRun, {
  payload: FactorySettingsGetInput,
  success: Schema.NullOr(FactoryMainCheckResult),
  error: FactoryRpcError,
});
/**
 * The project's main check queued or running, null when none is. Older servers fail the read;
 * clients take that as none running.
 */
const WsFactoryMainCheckRunningRpc = Rpc.make(FACTORY_WS_METHODS.factoryMainCheckRunning, {
  payload: FactorySettingsGetInput,
  success: Schema.NullOr(FactoryMainCheckRunning),
  error: FactoryRpcError,
});
/**
 * The answer of the project's last automatic start attempt; null when none has run since the server
 * started. Servers advertising `nextStatus` serve it.
 */
const WsFactoryNextStatusRpc = Rpc.make(FACTORY_WS_METHODS.factoryNextStatus, {
  payload: FactorySettingsGetInput,
  success: Schema.NullOr(FactoryNextStatus),
  error: FactoryRpcError,
});
/**
 * How many commits on the project's base branch, as last fetched, change Factory since the running
 * server's build commit. Zero when the build is current or cannot be compared.
 */
const WsFactoryBuildBehindGetRpc = Rpc.make(FACTORY_WS_METHODS.factoryBuildBehindGet, {
  payload: FactorySettingsGetInput,
  success: NonNegativeInt,
  error: FactoryRpcError,
});
/**
 * What the settings form offers and checks. Both read only: neither runs a command or saves one.
 * Guarded like a settings write, the only thing they serve, since they answer with what the server's
 * checkout and environment hold. Servers advertising `commandSetup` serve them.
 */
const WsFactoryCommandsDiscoverRpc = Rpc.make(FACTORY_WS_METHODS.factoryCommandsDiscover, {
  payload: FactoryCommandDiscoverInput,
  success: FactoryCommandDiscovery,
  error: FactoryRpcError,
});
const WsFactoryCommandsValidateRpc = Rpc.make(FACTORY_WS_METHODS.factoryCommandsValidate, {
  payload: FactoryCommandValidateInput,
  success: FactoryCommandValidation,
  error: FactoryRpcError,
});
const WsFactoryDeliveriesStartRpc = Rpc.make(FACTORY_WS_METHODS.factoryDeliveriesStart, {
  payload: FactoryDeliveryStartInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});
const WsFactoryDeliveriesStopRpc = Rpc.make(FACTORY_WS_METHODS.factoryDeliveriesStop, {
  payload: FactoryDeliveryRefInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});
const WsFactoryDeliveriesResumeRpc = Rpc.make(FACTORY_WS_METHODS.factoryDeliveriesResume, {
  payload: FactoryDeliveryRefInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});
const WsFactoryDeliveriesCancelRpc = Rpc.make(FACTORY_WS_METHODS.factoryDeliveriesCancel, {
  payload: FactoryDeliveryRefInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});
/** The owner's merge and mark done: the delivery's merge close-out sets its item done. */
const WsFactoryDeliveriesCloseItemOnMergeRpc = Rpc.make(
  FACTORY_WS_METHODS.factoryDeliveriesCloseItemOnMerge,
  {
    payload: FactoryDeliveryRefInput,
    success: FactoryDelivery,
    error: FactoryRpcError,
  },
);
/**
 * The owner's merge through Factory of every open pull request of a delivery across several
 * repositories: none merges unless all can, and they merge in the project's order.
 */
const WsFactoryDeliveriesMergeRpc = Rpc.make(FACTORY_WS_METHODS.factoryDeliveriesMerge, {
  payload: FactoryDeliveryRefInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});
/**
 * The owner's choice to run a stage waiting for its model's usage limit on another model now.
 * Only a server that sends a delivery's `limitWait` serves it.
 */
const WsFactoryDeliveriesRunOnModelRpc = Rpc.make(FACTORY_WS_METHODS.factoryDeliveriesRunOnModel, {
  payload: FactoryDeliveryRunOnModelInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});
const WsFactoryDeliveriesGetRpc = Rpc.make(FACTORY_WS_METHODS.factoryDeliveriesGet, {
  payload: FactoryDeliveryRefInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});
const WsFactoryDeliveriesListRpc = Rpc.make(FACTORY_WS_METHODS.factoryDeliveriesList, {
  payload: FactoryDeliveryListInput,
  success: FactoryDeliveryList,
  error: FactoryRpcError,
});
/**
 * The environment's deliveries that ended at or after a time, newest ended first, at most
 * `FACTORY_FINISHED_DELIVERIES_MAX`, as summaries. Servers advertising `finished` serve it.
 */
const WsFactoryDeliveriesFinishedRpc = Rpc.make(FACTORY_WS_METHODS.factoryDeliveriesFinished, {
  payload: FactoryFinishedDeliveriesInput,
  success: FactoryFinishedDeliveries,
  error: FactoryRpcError,
});

/**
 * The plan gate's owner actions, each on a delivery waiting at the gate and refused on any other.
 * Update stores the edited plan, which keeps the delivery waiting; approve freezes the plan and
 * creates its child items and deliveries; reject cancels the delivery; replan sends the note to
 * the planner thread and plans again. Servers advertising `planning` serve them.
 */
const WsFactoryPlanUpdateRpc = Rpc.make(FACTORY_WS_METHODS.factoryPlanUpdate, {
  payload: FactoryPlanUpdateInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});
const WsFactoryPlanApproveRpc = Rpc.make(FACTORY_WS_METHODS.factoryPlanApprove, {
  payload: FactoryDeliveryRefInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});
const WsFactoryPlanRejectRpc = Rpc.make(FACTORY_WS_METHODS.factoryPlanReject, {
  payload: FactoryDeliveryRefInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});
const WsFactoryPlanReplanRpc = Rpc.make(FACTORY_WS_METHODS.factoryPlanReplan, {
  payload: FactoryPlanReplanInput,
  success: FactoryDelivery,
  error: FactoryRpcError,
});

/**
 * An epoch that moves after every committed delivery or settings write, and whenever what a listing
 * shows beside a delivery may have changed (Work's refresh epoch, a queue priority): clients refetch
 * the deliveries and settings they show on each value. It carries no data.
 */
const WsFactoryDeliveriesSubscribeRpc = Rpc.make(FACTORY_WS_METHODS.factoryDeliveriesSubscribe, {
  payload: Schema.Struct({}),
  success: NonNegativeInt,
  error: EnvironmentAuthorizationError,
  stream: true,
});

export const FactoryRpcs = [
  WsFactorySettingsGetRpc,
  WsFactorySettingsSetRpc,
  WsFactoryMainCheckGetRpc,
  WsFactoryMainCheckRunRpc,
  WsFactoryMainCheckRunningRpc,
  WsFactoryNextStatusRpc,
  WsFactoryBuildBehindGetRpc,
  WsFactoryCommandsDiscoverRpc,
  WsFactoryCommandsValidateRpc,
  WsFactoryDeliveriesStartRpc,
  WsFactoryDeliveriesStopRpc,
  WsFactoryDeliveriesResumeRpc,
  WsFactoryDeliveriesCancelRpc,
  WsFactoryDeliveriesCloseItemOnMergeRpc,
  WsFactoryDeliveriesMergeRpc,
  WsFactoryDeliveriesRunOnModelRpc,
  WsFactoryDeliveriesGetRpc,
  WsFactoryDeliveriesListRpc,
  WsFactoryDeliveriesFinishedRpc,
  WsFactoryDeliveriesSubscribeRpc,
  WsFactoryPlanUpdateRpc,
  WsFactoryPlanApproveRpc,
  WsFactoryPlanRejectRpc,
  WsFactoryPlanReplanRpc,
] as const;

/** Reads, authorized server-side only; the client never guards them. */
export const FACTORY_RPC_READ_SCOPES = {
  [FACTORY_WS_METHODS.factorySettingsGet]: AuthOrchestrationReadScope,
  [FACTORY_WS_METHODS.factoryMainCheckGet]: AuthOrchestrationReadScope,
  [FACTORY_WS_METHODS.factoryMainCheckRunning]: AuthOrchestrationReadScope,
  [FACTORY_WS_METHODS.factoryNextStatus]: AuthOrchestrationReadScope,
  [FACTORY_WS_METHODS.factoryBuildBehindGet]: AuthOrchestrationReadScope,
  [FACTORY_WS_METHODS.factoryDeliveriesGet]: AuthOrchestrationReadScope,
  [FACTORY_WS_METHODS.factoryDeliveriesList]: AuthOrchestrationReadScope,
  [FACTORY_WS_METHODS.factoryDeliveriesFinished]: AuthOrchestrationReadScope,
  [FACTORY_WS_METHODS.factoryDeliveriesSubscribe]: AuthOrchestrationReadScope,
} as const;

/**
 * Writes, and the reads that serve one, guarded on the client through `permissionAtom` and again
 * on the server. Delivery controls and the plan gate's actions run and interrupt agent threads, as
 * starting a thread does.
 */
export const FACTORY_CLIENT_GUARDED_RPC_SCOPES = {
  [FACTORY_WS_METHODS.factorySettingsSet]: AuthSettingsWriteScope,
  [FACTORY_WS_METHODS.factoryCommandsDiscover]: AuthSettingsWriteScope,
  [FACTORY_WS_METHODS.factoryCommandsValidate]: AuthSettingsWriteScope,
  [FACTORY_WS_METHODS.factoryMainCheckRun]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryDeliveriesStart]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryDeliveriesStop]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryDeliveriesResume]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryDeliveriesCancel]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryDeliveriesCloseItemOnMerge]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryDeliveriesMerge]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryDeliveriesRunOnModel]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryPlanUpdate]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryPlanApprove]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryPlanReject]: AuthOrchestrationOperateScope,
  [FACTORY_WS_METHODS.factoryPlanReplan]: AuthOrchestrationOperateScope,
} as const;

/** Every Factory method under one instrumentation class. */
export const FACTORY_RPC_INSTRUMENTATION = Object.fromEntries(
  Object.values(FACTORY_WS_METHODS).map((method) => [method, "factory"] as const),
) as {
  readonly [Method in (typeof FACTORY_WS_METHODS)[keyof typeof FACTORY_WS_METHODS]]: "factory";
};
