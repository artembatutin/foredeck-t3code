/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2CheckpointScope,
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";

const driver = ProviderDriverKind.make("codex");
const providerInstanceId = ProviderInstanceId.make("codex");

it.effect("captures failed multi-repository runs without changing their failure state", () =>
  Effect.gen(function* () {
    const { finalEvents, committedEffects } = yield* settleRootRun({
      key: "failed-multiple-repositories",
      multiRepository: true,
      status: "failed",
    });
    assert.deepEqual(
      committedEffects.map((effect) => effect.request.type),
      ["checkpoint.capture"],
    );
    assert.equal(
      finalEvents.find((event) => event.type === "run.updated")?.payload.status,
      "failed",
    );
  }),
);

it.effect.each(["completed", "interrupted", "cancelled", "failed"] as const)(
  "finalizes %s runs according to their filesystem checkpoint capability",
  (status) =>
    Effect.gen(function* () {
      for (const canCheckpointFilesystem of [false, true]) {
        const { baselineCaptures, finalEvents, committedEffects } = yield* settleRootRun({
          key: `checkpoint-capability:${canCheckpointFilesystem}:${status}`,
          canCheckpointFilesystem,
          status,
        });
        assert.equal(baselineCaptures, canCheckpointFilesystem ? 1 : 0);
        assert.deepEqual(
          committedEffects.map((effect) => effect.request.type),
          canCheckpointFilesystem ? ["checkpoint.capture"] : [],
        );
        const runEvent = finalEvents.find((event) => event.type === "run.updated");
        const nodeEvent = finalEvents.find((event) => event.type === "node.updated");
        assert.isDefined(runEvent);
        assert.isDefined(nodeEvent);
        if (runEvent?.type !== "run.updated" || nodeEvent?.type !== "node.updated") return;
        assert.equal(runEvent.payload.status, status);
        assert.equal(nodeEvent.payload.status, status);
        assert.isNotNull(runEvent.payload.completedAt);
        assert.isNotNull(nodeEvent.payload.completedAt);
        assert.equal(nodeEvent.payload.checkpointScopeId === null, !canCheckpointFilesystem);
      }
    }),
);

const runIds = (key: string) => ({
  threadId: ThreadId.make(`thread:${key}`),
  runId: RunId.make(`run:${key}`),
  attemptId: RunAttemptId.make(`attempt:${key}`),
  providerThreadId: ProviderThreadId.make(`provider-thread:${key}`),
  rootProviderTurnId: ProviderTurnId.make(`provider-turn:${key}`),
  rootNodeId: NodeId.make(`node:${key}`),
});
type RunIds = ReturnType<typeof runIds>;

/** Runs one root turn whose provider reports only its end, and returns what the run committed. */
const settleRootRun = (input: {
  readonly key: string;
  readonly status: "completed" | "interrupted" | "cancelled" | "failed";
  readonly canCheckpointFilesystem?: boolean;
  readonly multiRepository?: boolean;
}) =>
  Effect.gen(function* () {
    const ids = runIds(input.key);
    const finalEvents = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
    const committedEffects = yield* Ref.make<ReadonlyArray<PendingOrchestrationEffectV2>>([]);
    const baselineCaptures = yield* Ref.make(0);
    const ingestionDone = yield* Deferred.make<void>();
    const commit = (request: {
      readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
      readonly effects?: ReadonlyArray<PendingOrchestrationEffectV2>;
    }) =>
      Ref.update(finalEvents, (current) => [...current, ...request.events]).pipe(
        Effect.andThen(
          Ref.update(committedEffects, (current) => [...current, ...(request.effects ?? [])]),
        ),
      );
    const layerTest = RunExecutionService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          DelegateLaunches.layer,
          Layer.mock(McpAppModelContext.McpAppModelContext)({
            forThread: () => Effect.succeed([]),
          }),
          Layer.mock(CheckpointService.CheckpointServiceV2)({
            captureBaseline: () => Ref.update(baselineCaptures, (count) => count + 1),
          }),
          Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({
            allocate: () => Effect.succeed(1),
          }),
          Layer.mock(EventSink.EventSinkV2)({
            consumeProviderEvents: (source, process, after) =>
              source.pipe(
                Stream.mapEffect((event) => process(event).pipe(Effect.andThen(after))),
                Stream.takeUntil(Boolean),
                Stream.runDrain,
              ),
            write: () => Effect.succeed([]),
            writeWithEffects: (request) => commit(request).pipe(Effect.as([])),
            writeIfRunCurrent: (request) =>
              commit(request).pipe(Effect.as({ committed: true, storedEvents: [] })),
          }),
          IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
          ThreadViewers.layer,
          ThreadCommandExecutor.layer,
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: () => Effect.succeed([]),
          }),
          PreviewAgentActivity.layer,
          ServerSettings.layerTest(),
          NodeServices.layer,
        ),
      ),
      Layer.provide(ProviderInstanceRegistry.layerEmpty),
    );
    yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      yield* runExecution.startRootRun({
        commandId: CommandId.make(`command:${input.key}`),
        appThread: {
          id: ids.threadId,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: ids.threadId,
          },
        } as OrchestrationV2AppThread,
        providerSessionId: ProviderSessionId.make(`session:${input.key}`),
        session: {
          driver,
          providerSession: {
            capabilities: {
              sessions: { supportsMultipleProviderThreadsPerSession: false },
              checkpointing: {
                appCanCheckpointFilesystem: input.canCheckpointFilesystem ?? true,
              },
            },
          },
          events: Stream.empty,
          subscribeEvents: () =>
            Effect.succeed({
              events: Stream.make(rootTerminalEvent(ids, input.status)),
              close: Deferred.succeed(ingestionDone, undefined),
            }),
          startTurn: () => Effect.void,
          interruptTurn: () => Effect.void,
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
        run: {
          id: ids.runId,
          threadId: ids.threadId,
          ordinal: 1,
          providerInstanceId,
        } as OrchestrationV2Run,
        rootNode: {
          id: ids.rootNodeId,
          providerTurnId: ids.rootProviderTurnId,
        } as OrchestrationV2ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make(`checkpoint-scope:${input.key}`),
          threadId: ids.threadId,
          runId: ids.runId,
          nodeId: ids.rootNodeId,
          parentScopeId: null,
          providerThreadId: ids.providerThreadId,
          kind: "root_run",
          ordinalWithinParent: 0,
          advancesAppRunCount: true,
          cwd: "/one",
          createdAt: yield* DateTime.now,
          ...(input.multiRepository
            ? {
                repositories: [
                  { id: "one", name: "One", rootPath: "/one" },
                  { id: "two", name: "Two", rootPath: "/two" },
                ],
              }
            : {}),
        } as OrchestrationV2CheckpointScope,
        providerThread: { id: ids.providerThreadId, driver } as OrchestrationV2ProviderThread,
        attempt: {
          id: ids.attemptId,
          providerTurnId: ids.rootProviderTurnId,
        } as OrchestrationV2RunAttempt,
        attemptId: ids.attemptId,
        providerTurnOrdinal: 1,
        shouldFinalizeRun: () => Effect.succeed(true),
        message: {
          messageId: MessageId.make(`message:${input.key}`),
          text: "Settle this run.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        },
      });
      yield* Deferred.await(ingestionDone);
    }).pipe(Effect.provide(layerTest));

    return {
      finalEvents: yield* Ref.get(finalEvents),
      committedEffects: yield* Ref.get(committedEffects),
      baselineCaptures: yield* Ref.get(baselineCaptures),
    };
  });

function rootTerminalEvent(
  ids: RunIds,
  status: "completed" | "interrupted" | "cancelled" | "failed",
): ProviderAdapter.ProviderAdapterEvent {
  const common = {
    type: "turn.terminal" as const,
    driver,
    providerThreadId: ids.providerThreadId,
    providerTurnId: ids.rootProviderTurnId,
    runOrdinal: 1,
    threadDisposition: "reusable" as const,
  };
  return status === "failed"
    ? {
        ...common,
        status,
        failureItemOrdinal: 101,
        failure: {
          class: "provider_error",
          message: "Provider failed",
          code: null,
          retryable: null,
        },
      }
    : { ...common, status, failure: null };
}
