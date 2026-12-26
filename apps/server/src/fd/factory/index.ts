import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as RuntimePolicy from "../../orchestration-v2/RuntimePolicy.ts";
import { forkParked } from "../../serverActivation.ts";
import * as BranchHygiene from "../branch-hygiene/index.ts";
import * as AgentSourceControlEnvironment from "../../sourceControl/AgentSourceControlEnvironment.ts";
import { RepositorySet } from "../multirepo/index.ts";
import { WorkOwnedLabels, WorkThreads } from "../work-management/index.ts";
import * as FactoryAutoStart from "./FactoryAutoStart.ts";
import * as FactoryAutomaticTurns from "./FactoryAutomaticTurns.ts";
import * as FactoryBranchCleanup from "./FactoryBranchCleanup.ts";
import * as FactoryBranchClaims from "./FactoryBranchClaims.ts";
import * as FactoryBuildBehind from "./FactoryBuildBehind.ts";
import * as FactoryChildren from "./FactoryChildren.ts";
import * as FactoryCommandSetup from "./FactoryCommandSetup.ts";
import * as FactoryMainCheck from "./FactoryMainCheck.ts";
import * as FactoryPlanning from "./FactoryPlanning.ts";
import * as FactoryPullRequest from "./FactoryPullRequest.ts";
import * as FactoryQuestions from "./FactoryQuestions.ts";
import * as FactoryReactor from "./FactoryReactor.ts";
import * as FactoryRecord from "./FactoryRecord.ts";
import * as FactoryReview from "./FactoryReview.ts";
import * as FactoryService from "./FactoryService.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as FactoryThreadEffects from "./FactoryThreadEffects.ts";
import * as FactoryWorkComments from "./FactoryWorkComments.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import * as FactoryForgeScopes from "./git/credentialScope.ts";
import { makeItemWorkBaseRef } from "./git/startBase.ts";
import * as FactoryAutomaticTurnStore from "./persistence/FactoryAutomaticTurnStore.ts";
import * as FactoryBranchStore from "./persistence/FactoryBranchStore.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import * as FactoryMigrations from "./persistence/FactoryMigrations.ts";
import * as FactorySettingsStore from "./persistence/FactorySettingsStore.ts";
import * as FactoryStageRunStore from "./persistence/FactoryStageRunStore.ts";
import * as FactoryTaskStore from "./persistence/FactoryTaskStore.ts";
import * as FactoryTurnSelectionStore from "./persistence/FactoryTurnSelectionStore.ts";
import * as FactoryWorkCommentStore from "./persistence/FactoryWorkCommentStore.ts";
import * as FactoryEvidence from "./verify/FactoryEvidence.ts";
import * as FactoryVerifyRunner from "./verify/FactoryVerifyRunner.ts";
// Last: core's runtime layer cannot be the first module of its import cycle to load, and the
// Factory modules above enter that cycle where native ESM can initialize it (entry.test.ts).
import * as RuntimeLayer from "../../orchestration-v2/runtimeLayer.ts";

export * as FactoryActivity from "./FactoryActivity.ts";
export * as FactoryAdmission from "./FactoryAdmission.ts";
export * as FactoryAutoStart from "./FactoryAutoStart.ts";
export * as FactoryQuestions from "./FactoryQuestions.ts";
export * as FactoryReactor from "./FactoryReactor.ts";
export * as FactoryService from "./FactoryService.ts";
export * as FactoryBuildBehind from "./FactoryBuildBehind.ts";
export * as FactoryCommandSetup from "./FactoryCommandSetup.ts";
export * as FactoryMainCheck from "./FactoryMainCheck.ts";
export * as FactorySettings from "./FactorySettings.ts";
export * as FactoryThreadEffects from "./FactoryThreadEffects.ts";
export * as FactoryWorker from "./FactoryWorker.ts";
export { isAdvancing } from "./pipeline/state.ts";
export { blockCode, needsYou } from "./snapshot.ts";
export { ownerPendingActions, withRefusedTurns } from "./pendingActions.ts";
export { toolLayer as factoryToolLayer } from "./mcp/handlers.ts";
export { layerWsRpc, WS_METHOD_TAGS } from "./rpc/handlers.ts";
export { FactoryToolkit } from "./mcp/tools.ts";

/**
 * Factory persistence on the core-migrated SQL client. The `fd_factory_migrations` ledger
 * migrates first, so no Factory store is ever built against an older schema.
 */
export const layerPersistence = Layer.mergeAll(
  FactorySettingsStore.layer,
  FactoryDeliveryStore.layer,
  FactoryBranchStore.layer,
  FactoryTaskStore.layer,
  FactoryTurnSelectionStore.layer,
  FactoryStageRunStore.layer,
  FactoryWorkCommentStore.layer,
  FactoryAutomaticTurnStore.layer,
).pipe(Layer.provide(FactoryMigrations.layer));

/**
 * The Factory service, settings and worker over Factory persistence, for transports and the
 * reactor; its effects stay private. server.ts also mounts `layerPersistence` with core and Work
 * persistence so the ledger migrates with theirs. Building it installs Factory's automatic turn
 * gate (see `FactoryAutomaticTurns`) until the build's scope closes.
 */
/**
 * Factory's queue label, declared to Work where the layers are composed: a proposed item that took
 * it from its parent would start a delivery as soon as it was created.
 */
export const layerWorkOwnedLabels = Layer.succeed(WorkOwnedLabels, [FACTORY_AUTOPILOT_LABEL]);

/**
 * Where Work's implement and plan threads start: the project's Factory branch settings, read by
 * the same function a delivery's start uses, so a thread and a delivery of an item agree, its
 * parent's branch included. Needs
 * `FactorySettings.layer`, the instance `layerLive` builds.
 */
export const layerWorkStartBase = Layer.effect(
  WorkThreads.WorkStartBase,
  Effect.gen(function* () {
    const settings = yield* FactorySettings.FactorySettings;
    const itemWorkBase = yield* makeItemWorkBaseRef;
    return ({ projectId, workspaceRoot, item, read }) =>
      settings
        .get(projectId)
        .pipe(
          Effect.flatMap(({ branches }) =>
            itemWorkBase({ cwd: workspaceRoot, branches, item, read }),
          ),
        );
  }),
);

export const layerLive = FactoryAutoStart.layer.pipe(
  Layer.provideMerge(FactoryService.layer),
  Layer.merge(FactoryAutomaticTurns.layer),
  Layer.merge(FactoryQuestions.layer),
  Layer.provideMerge(FactoryWorker.layer),
  // Merged out for the RPC handlers' Check main now.
  Layer.provideMerge(FactoryMainCheck.layer),
  // Merged out for the RPC handlers' build comparison.
  Layer.provideMerge(FactoryBuildBehind.layer),
  Layer.provide(
    Layer.mergeAll(
      FactoryThreadEffects.layer.pipe(
        Layer.provide(
          RuntimePolicy.layerFromProjectStore.pipe(
            Layer.provide(RepositorySet.layerDefault),
            Layer.provide(AgentSourceControlEnvironment.layer),
          ),
        ),
      ),
      FactoryVerifyRunner.layer,
      FactoryPlanning.layer,
      FactoryReview.layer,
      FactoryRecord.layer,
      FactoryPullRequest.layer,
      FactoryChildren.layer,
      FactoryBranchCleanup.layer,
      FactoryWorkComments.layer,
    ),
  ),
  Layer.provide(FactoryEvidence.layer),
  // Merged out for its own RPC handlers; it asks here which branches Factory's deliveries use.
  Layer.provideMerge(BranchHygiene.layerLive.pipe(Layer.provide(FactoryBranchClaims.layer))),
  // Read when the service and thread effects are built, so both ask the GitHub CLI.
  Layer.provide(FactoryForgeScopes.layerGitHubCli),
  Layer.provideMerge(FactoryCommandSetup.layer),
  Layer.provideMerge(FactorySettings.layer),
  Layer.provideMerge(layerPersistence),
  Layer.provide(ProjectionStore.layer),
);

/**
 * Starts the reactor over `layerLive`'s worker, then the automatic starts once its boot sweep is
 * through. All of it parks until the server activates.
 */
const startWorkers = Effect.gen(function* () {
  const reactor = yield* FactoryReactor.FactoryReactor;
  const autoStart = yield* FactoryAutoStart.FactoryAutoStart;
  yield* reactor.start;
  yield* forkParked(reactor.drain.pipe(Effect.andThen(autoStart.start)));
});

/**
 * `startWorkers` over the orchestration runtime's own event sink, which the server's build
 * shares, so the tail receives the events the orchestrator commits. A sink from any other layer
 * would be a second instance whose live tail never sees them.
 */
export const workerLayer = Layer.effectDiscard(startWorkers).pipe(
  Layer.provideMerge(FactoryReactor.layer),
  Layer.provide(RuntimeLayer.layerEventSink),
  Layer.provide(ProjectionStore.layer),
);
