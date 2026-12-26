import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderTurnId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const makeTestLayer = (canCheckpointFilesystem: boolean, supportsDetachedStop: boolean) =>
  ProviderReplayHarness.layerWithRegistry(
    { name: "thread-stop" },
    ProviderAdapterRegistry.layerFromAdapters([
      {
        ...adapter,
        ...(supportsDetachedStop
          ? {
              interruptDetachedTurn: () =>
                Effect.die("Stop must enqueue detached work before executing it"),
            }
          : {}),
        getCapabilities: () =>
          Effect.succeed({
            ...CodexProviderCapabilities,
            checkpointing: {
              ...CodexProviderCapabilities.checkpointing,
              appCanCheckpointFilesystem: canCheckpointFilesystem,
            },
          }),
      },
    ]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ).pipe(Layer.provideMerge(layerDatabase));

const pullRequest = (number: number) => ({
  host: "github.com",
  repository: "pingdotgg/t3code",
  number,
});

const createWatchingThread = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:thread-stop"),
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* watch(threadId, number);
  });

const watch = (threadId: ThreadId, number: number) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${threadId}:${number}`),
      threadId,
      ...pullRequest(number),
      watching: true,
      link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
    });
  });

const send = (threadId: ThreadId, text: string, type: "start_immediately" | "queue_after_active") =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}:${text}`),
      threadId,
      messageId: MessageId.make(`message:${threadId}:${text}`),
      text,
      attachments: [],
      dispatchMode: { type },
      createdBy: "user",
      creationSource: "web",
    });
  });

it.effect.each([
  { canCheckpointFilesystem: true, supportsDetachedStop: false },
  { canCheckpointFilesystem: false, supportsDetachedStop: false },
  { canCheckpointFilesystem: false, supportsDetachedStop: true },
])(
  "Stop without a live session respects checkpoint=$canCheckpointFilesystem, detached=$supportsDetachedStop",
  ({ canCheckpointFilesystem, supportsDetachedStop }) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make(
        `thread:stop-checkpoint:${canCheckpointFilesystem}:${supportsDetachedStop}`,
      );
      yield* createWatchingThread(threadId, 13);
      yield* send(threadId, "work", "start_immediately");
      const before = yield* orchestrator.getThreadProjection(threadId);
      const run = before.runs[0]!;
      const attempt = before.attempts.find((candidate) => candidate.id === run.activeAttemptId)!;
      const node = before.nodes.find((candidate) => candidate.id === run.rootNodeId)!;
      const turnId = ProviderTurnId.make(`turn:stop-checkpoint:${canCheckpointFilesystem}`);
      const now = yield* DateTime.now;
      assert.isNotNull(node.checkpointScopeId);
      for (const event of [
        {
          id: EventId.make(`event:${threadId}:run`),
          type: "run.updated" as const,
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...run, status: "running" as const, startedAt: now },
        },
        {
          id: EventId.make(`event:${threadId}:attempt`),
          type: "run-attempt.updated" as const,
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            ...attempt,
            status: "running" as const,
            providerTurnId: turnId,
            startedAt: now,
          },
        },
        {
          id: EventId.make(`event:${threadId}:node`),
          type: "node.updated" as const,
          threadId,
          runId: run.id,
          occurredAt: now,
          payload: { ...node, status: "running" as const, providerTurnId: turnId, startedAt: now },
        },
        {
          id: EventId.make(`event:${threadId}:turn`),
          type: "provider-turn.updated" as const,
          threadId,
          occurredAt: now,
          payload: {
            id: turnId,
            providerThreadId: run.providerThreadId!,
            nodeId: node.id,
            runAttemptId: attempt.id,
            nativeTurnRef: null,
            ordinal: 1,
            status: "running" as const,
            startedAt: now,
            completedAt: null,
          },
        },
      ])
        yield* projections.apply(event);

      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make(`stop:${threadId}`),
        threadId,
        runId: run.id,
      });

      const stopped = yield* orchestrator.getThreadProjection(threadId);
      const expectedStatus = supportsDetachedStop ? "running" : "interrupted";
      assert.equal(
        stopped.runs.find((candidate) => candidate.id === run.id)?.status,
        expectedStatus,
      );
      assert.equal(
        stopped.attempts.find((candidate) => candidate.id === attempt.id)?.status,
        expectedStatus,
      );
      assert.equal(
        stopped.providerTurns.find((candidate) => candidate.id === turnId)?.status,
        expectedStatus,
      );
      const effects = yield* sql<{ readonly effect_type: string }>`
        SELECT effect_type FROM orchestration_v2_effect_outbox
        WHERE thread_id = ${threadId} AND effect_type = 'checkpoint.capture'
      `;
      assert.equal(effects.length, canCheckpointFilesystem ? 1 : 0);
      const interrupts = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_effect_outbox
        WHERE thread_id = ${threadId} AND effect_type = 'provider-turn.interrupt'
      `;
      assert.equal(interrupts.length, supportsDetachedStop ? 1 : 0);
      if (supportsDetachedStop) {
        assert.deepEqual(JSON.parse(interrupts[0]!.payload_json), {
          type: "provider-turn.interrupt",
          providerSessionId: before.providerThreads.find(
            (thread) => thread.id === run.providerThreadId,
          )!.providerSessionId,
          providerThreadId: run.providerThreadId,
          providerTurnId: turnId,
        });
        yield* orchestrator.dispatch({
          type: "thread.background-work.settle",
          commandId: CommandId.make(`confirmed-stop:${threadId}`),
          threadId,
          providerThreadId: run.providerThreadId!,
          providerTurnId: turnId,
        });
        const confirmed = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          confirmed.runs.find((candidate) => candidate.id === run.id)?.status,
          "interrupted",
        );
        assert.equal(
          confirmed.attempts.find((candidate) => candidate.id === attempt.id)?.status,
          "interrupted",
        );
      }
    }).pipe(Effect.provide(makeTestLayer(canCheckpointFilesystem, supportsDetachedStop))),
);
