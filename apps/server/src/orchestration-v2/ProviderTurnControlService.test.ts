/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";

const driver = ProviderDriverKind.make("codex");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;

it.effect.each([
  "confirmed",
  "rejected",
  "missing adapter",
  "wrong session",
  "replaced driver",
  "subagent",
  "legacy provider",
  "later run",
  "new attempt",
  "restart confirmed",
] as const)("detached Stop validates its durable target and preserves failures: %s", (scenario) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const threadId = ThreadId.make("thread:detached-stop");
    const sessionId = ProviderSessionId.make("session:detached-stop");
    const providerTurnId = ProviderTurnId.make("turn:detached-stop");
    const providerThread: OrchestrationV2ProviderThread = {
      id: ProviderThreadId.make("provider-thread:detached-stop"),
      driver,
      providerInstanceId,
      providerSessionId: sessionId,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver, nativeId: "remote-session", strength: "strong" },
      nativeConversationHeadRef: null,
      status: "active",
      firstRunOrdinal: 1,
      lastRunOrdinal: scenario === "later run" ? 2 : 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    };
    const projection = makeProjection({
      now,
      threadId,
      providerThread,
      providerTurnId,
      attemptId: RunAttemptId.make("attempt:detached-stop"),
    });
    const attempt = { ...projection.attempts[0]!, status: "running" as const, completedAt: null };
    const run = {
      id: attempt.runId,
      threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection,
      providerThreadId: providerThread.id,
      userMessageId: MessageId.make("message:detached-stop"),
      rootNodeId: attempt.rootNodeId,
      activeAttemptId:
        scenario === "new attempt" ? RunAttemptId.make("attempt:replacement") : attempt.id,
      status: "running" as const,
      requestedAt: now,
      startedAt: now,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
    const interrupted: Array<OrchestrationV2ProviderThread> = [];
    const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
      instanceId: providerInstanceId,
      driver: scenario === "replaced driver" ? ProviderDriverKind.make("changed") : driver,
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () => Effect.die("Detached Stop must not open a session"),
      ...(scenario === "legacy provider"
        ? {}
        : {
            interruptDetachedTurn: (input) =>
              Effect.gen(function* () {
                interrupted.push(input.providerThread);
                assert.equal(input.providerTurnId, providerTurnId);
                if (scenario === "rejected")
                  return yield* new ProviderAdapter.ProviderAdapterInterruptError({
                    driver,
                    providerThreadId: providerThread.id,
                    providerTurnId,
                  });
              }),
          }),
    };
    const layerControl = ProviderTurnControlService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getProviderControlContext: () =>
              Effect.succeed({
                providerThread,
                providerTurn: projection.providerTurns[0],
                attempt,
                message: undefined,
                run: undefined,
              }),
            getThreadRecords: () => Effect.succeed({ ...projection, runs: [run] }),
          }),
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            get: () => Effect.succeedNone,
          }),
          ProviderAdapterRegistry.layerFromAdapters(
            scenario === "missing adapter" ? [] : [adapter],
          ),
          Layer.mock(EventSink.EventSinkV2)({}),
          McpAppModelContext.layerEmpty,
        ),
      ),
    );
    const result = yield* Effect.gen(function* () {
      const control = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
      if (scenario === "restart confirmed") {
        return yield* control
          .interruptAndAwaitTerminal({
            threadId,
            providerSessionId: sessionId,
            providerThreadId: providerThread.id,
            providerTurnId,
            interruptedAttemptId: attempt.id,
          })
          .pipe(Effect.result);
      }
      return yield* control
        .interrupt({
          threadId,
          providerSessionId:
            scenario === "wrong session" ? ProviderSessionId.make("session:stale") : sessionId,
          providerThreadId: providerThread.id,
          providerTurnId,
          ...(scenario === "subagent"
            ? { subagent: { id: NodeId.make("child"), nativeTaskId: "remote-child" } }
            : {}),
        })
        .pipe(Effect.result);
    }).pipe(Effect.provide(layerControl));
    assert.equal(
      result._tag,
      scenario === "confirmed" || scenario === "legacy provider" || scenario === "restart confirmed"
        ? "Success"
        : "Failure",
    );
    if (result._tag === "Failure")
      assert.instanceOf(result.failure, ProviderTurnControlService.ProviderTurnControlError);
    assert.lengthOf(
      interrupted,
      scenario === "confirmed" || scenario === "rejected" || scenario === "restart confirmed"
        ? 1
        : 0,
    );
    assert.equal(
      interrupted[0]?.nativeThreadRef?.nativeId,
      interrupted.length ? "remote-session" : undefined,
    );
    assert.equal(projection.providerTurns[0]?.status, "running");
  }),
);

function makeProjection(input: {
  readonly now: DateTime.Utc;
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly attemptId: RunAttemptId;
}): OrchestrationV2ThreadProjection {
  const runId = RunId.make("run:restart-session");
  const nodeId = NodeId.make("node:restart-session");
  return {
    thread: {
      createdBy: "user",
      creationSource: "web",
      id: input.threadId,
      projectId: ProjectId.make("project:restart-session"),
      title: "Restart session",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: "/workspace",
      activeProviderThreadId: input.providerThread.id,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: input.threadId,
      },
      forkedFrom: null,
      createdAt: input.now,
      updatedAt: input.now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [
      {
        id: input.attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId: nodeId,
        providerInstanceId,
        providerThreadId: input.providerThread.id,
        providerTurnId: input.providerTurnId,
        reason: "initial",
        status: "superseded",
        startedAt: input.now,
        completedAt: input.now,
      },
    ],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [input.providerThread],
    providerTurns: [
      {
        id: input.providerTurnId,
        providerThreadId: input.providerThread.id,
        nodeId,
        runAttemptId: input.attemptId,
        nativeTurnRef: {
          driver,
          nativeId: "native-turn:restart-session",
          strength: "strong",
        },
        ordinal: 1,
        status: "running",
        startedAt: input.now,
        completedAt: null,
      },
    ],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: input.now,
  };
}
