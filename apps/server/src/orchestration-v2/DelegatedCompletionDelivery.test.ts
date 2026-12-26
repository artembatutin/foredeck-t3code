import * as EffectWorker from "./EffectWorker.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as AutomaticTurnGate from "./AutomaticTurnGate.ts";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by delegated completion tests"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerWithGate = (gate: (typeof AutomaticTurnGate.AutomaticTurnGate)["Service"]) =>
  ProviderReplayHarness.layerWithRegistry(
    { name: "delegated-completion-gate" },
    ProviderAdapterRegistry.layerSingle(orchestrationAdapter),
    { runEffectWorker: false },
  ).pipe(Layer.provide(Layer.succeed(AutomaticTurnGate.AutomaticTurnGate, gate)));

const seedParentWithTerminalTask = (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly runId: RunId;
  readonly rootNodeId: NodeId;
  readonly taskId: NodeId;
  readonly deliveryState: "pending" | "delivered" | "claimed" | "acknowledged" | "disposed";
  readonly completionWake?: "always" | "settled_only";
  readonly deliveryTaskIds?: ReadonlyArray<NodeId>;
  readonly parentRunStatus?: "running" | "completed" | "rolled_back";
  readonly siblingTasks?: ReadonlyArray<{
    readonly id: NodeId;
    readonly deliveryState: "delivered" | "claimed";
  }>;
  readonly now: DateTime.Utc;
}) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const providerThreadId = ProviderThreadId.make(
      `provider-thread:${String(input.threadId).replace("thread:", "")}`,
    );

    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`command:seed-create:${input.threadId}`),
      threadId: input.threadId,
      projectId: input.projectId,
      title: "Delegated completion delivery",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });

    yield* eventSink.write({
      commandId: CommandId.make(`command:seed-projection:${input.threadId}`),
      events: [
        {
          id: EventId.make(`event:seed-provider-thread:${input.threadId}`),
          type: "provider-thread.updated",
          threadId: input.threadId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId: null,
            appThreadId: input.threadId,
            ownerNodeId: input.rootNodeId,
            nativeThreadRef: {
              driver,
              nativeId: `native:${input.threadId}`,
              strength: "strong",
            },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: input.now,
            updatedAt: input.now,
          },
        },
        {
          id: EventId.make(`event:seed-run:${input.threadId}`),
          type: "run.updated",
          threadId: input.threadId,
          runId: input.runId,
          nodeId: input.rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: input.runId,
            threadId: input.threadId,
            ordinal: 1,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make(`message:seed-user:${input.threadId}`),
            rootNodeId: input.rootNodeId,
            activeAttemptId: null,
            status: input.parentRunStatus ?? "running",
            requestedAt: input.now,
            startedAt: input.now,
            completedAt: (input.parentRunStatus ?? "running") === "running" ? null : input.now,
            checkpointId: null,
            contextHandoffId: null,
            delegatedCompletion: {
              disposition: "open",
              nextGeneration: 2,
              delivery:
                input.deliveryTaskIds === undefined
                  ? null
                  : {
                      generation: 1,
                      messageId: MessageId.make(`message:delegated-delivery:${input.threadId}`),
                      taskIds: input.deliveryTaskIds,
                    },
            },
          },
        },
        ...[
          { id: input.taskId, deliveryState: input.deliveryState },
          ...(input.siblingTasks ?? []),
        ].map((task) => ({
          id: EventId.make(`event:seed-task:${input.threadId}:${task.id}`),
          type: "subagent.updated" as const,
          threadId: input.threadId,
          runId: input.runId,
          nodeId: task.id,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: task.id,
            threadId: input.threadId,
            runId: input.runId,
            parentNodeId: input.rootNodeId,
            origin: "app_owned" as const,
            createdBy: "agent" as const,
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerThreadId: null,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "Inspect the delivered ownership edge.",
            title: null,
            model: null,
            completionWake: input.completionWake ?? "settled_only",
            completionDelivery: {
              state: task.deliveryState,
              observedByRunId: task.deliveryState === "acknowledged" ? input.runId : null,
            },
            status: "completed" as const,
            result: "child finished",
            startedAt: input.now,
            completedAt: input.now,
            updatedAt: input.now,
          },
        })),
      ],
    });
  });

const reconcileCommandId = (name: string) => CommandId.make(`command:runtime-reconcile:${name}`);

const parentProviderThreadId = (threadId: ThreadId) =>
  ProviderThreadId.make(`provider-thread:${String(threadId).replace("thread:", "")}`);

const runEvent = (input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly status: OrchestrationV2Run["status"];
  readonly now: DateTime.Utc;
  readonly providerThreadId?: ProviderThreadId;
  readonly userMessageId?: MessageId;
  readonly delegatedCompletion?: OrchestrationV2Run["delegatedCompletion"];
}) => ({
  id: EventId.make(`event:${input.runId}:${input.status}`),
  type: "run.updated" as const,
  threadId: input.threadId,
  runId: input.runId,
  providerInstanceId: modelSelection.instanceId,
  occurredAt: input.now,
  payload: {
    id: input.runId,
    threadId: input.threadId,
    ordinal: input.ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: input.providerThreadId ?? null,
    userMessageId: input.userMessageId ?? MessageId.make(`message:${input.runId}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: input.status,
    requestedAt: input.now,
    startedAt: input.now,
    completedAt: input.status === "running" ? null : input.now,
    checkpointId: null,
    contextHandoffId: null,
    ...(input.delegatedCompletion === undefined
      ? {}
      : { delegatedCompletion: input.delegatedCompletion }),
  },
});

const seedRestartCancelledChild = (input: {
  readonly parentThreadId: ThreadId;
  readonly projectId: ProjectId;
  readonly parentRunId: RunId;
  readonly rootNodeId: NodeId;
  readonly name: string;
  readonly completionWake: "always" | "settled_only";
  readonly continuationPending: boolean;
  readonly runStatus?: "cancelled" | "completed" | "interrupted";
  readonly lostWork?: OrchestrationV2Run["restartCancelledBackgroundWork"];
  readonly now: DateTime.Utc;
}) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const taskId = NodeId.make(`node:${input.name}`);
    const childThreadId = ThreadId.make(`thread:${input.name}`);
    const childRunId = RunId.make(`run:${input.name}:1`);
    yield* eventSink.write({
      commandId: CommandId.make(`command:seed-child:${input.name}`),
      events: [
        {
          id: EventId.make(`event:${input.name}:thread`),
          type: "thread.created",
          threadId: childThreadId,
          occurredAt: input.now,
          payload: {
            createdBy: "agent",
            creationSource: "server",
            id: childThreadId,
            projectId: input.projectId,
            title: input.name,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: {
              parentThreadId: input.parentThreadId,
              relationshipToParent: "subagent",
              rootThreadId: input.parentThreadId,
            },
            forkedFrom: { type: "node", nodeId: taskId },
            createdAt: input.now,
            updatedAt: input.now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        },
        {
          id: EventId.make(`event:${input.name}:task`),
          type: "subagent.updated",
          threadId: input.parentThreadId,
          runId: input.parentRunId,
          nodeId: taskId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: input.now,
          payload: {
            id: taskId,
            threadId: input.parentThreadId,
            runId: input.parentRunId,
            parentNodeId: input.rootNodeId,
            origin: "app_owned",
            createdBy: "agent",
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerThreadId: null,
            childThreadId,
            nativeTaskRef: null,
            prompt: `Run ${input.name}.`,
            title: null,
            model: null,
            completionWake: input.completionWake,
            status: "running",
            result: null,
            startedAt: input.now,
            completedAt: null,
            updatedAt: input.now,
          },
        },
      ],
    });
    const childRun = runEvent({
      threadId: childThreadId,
      runId: childRunId,
      ordinal: 1,
      status: input.runStatus ?? "cancelled",
      now: input.now,
    });
    yield* eventSink.writeWithEffects({
      commandId: reconcileCommandId(input.name),
      events: [
        input.lostWork === undefined
          ? childRun
          : {
              ...childRun,
              payload: { ...childRun.payload, restartCancelledBackgroundWork: input.lostWork },
            },
      ],
      effects: input.continuationPending
        ? [
            {
              id: `effect:restart-continuation:${childRunId}`,
              commandId: reconcileCommandId(input.name),
              threadId: childThreadId,
              request: { type: "provider-runtime.continue", sourceRunId: childRunId },
            },
          ]
        : [],
    });
    return { taskId, childThreadId, childRunId };
  });

it.effect.each([
  ["cut", "cancelled"],
  ["settled", "interrupted"],
] as const)(
  "an undecided continuation of a %s child holds it through the outbox's retries, then recovers it",
  ([source, recoveredStatus]) =>
    Effect.gen(function* () {
      const consults: Array<AutomaticTurnGate.AutomaticTurn> = [];
      // A gate that can never decide, as when the manager's tables cannot be read.
      const gate = AutomaticTurnGate.AutomaticTurnGate.of({
        admit: (turn) =>
          Effect.gen(function* () {
            consults.push(turn);
            return yield* new AutomaticTurnGate.AutomaticTurnDecisionError({
              kind: turn.kind,
              thread: turn.threadId,
              stage: "read",
              cause: new Error("the manager could not be read"),
            });
          }),
        hand: () => Effect.die("a restart continuation hands no native wake"),
      });
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const now = yield* DateTime.now;
        const threadId = ThreadId.make(`thread:undecided-${source}-parent`);
        const runId = RunId.make(`run:undecided-${source}-parent`);
        const rootNodeId = NodeId.make(`node:undecided-${source}-parent-root`);
        yield* seedParentWithTerminalTask({
          threadId,
          projectId: ProjectId.make(`project:undecided-${source}`),
          runId,
          rootNodeId,
          taskId: NodeId.make(`node:undecided-${source}-parent-settled`),
          deliveryState: "delivered",
          now,
        });
        const child = yield* seedRestartCancelledChild({
          parentThreadId: threadId,
          projectId: ProjectId.make(`project:undecided-${source}`),
          parentRunId: runId,
          rootNodeId,
          name: `undecided-${source}-child`,
          completionWake: "always",
          continuationPending: true,
          ...(source === "settled"
            ? {
                runStatus: "completed" as const,
                lostWork: [{ kind: "monitor" as const, label: "Watch CI run 42", awaited: true }],
              }
            : {}),
          now,
        });
        yield* orchestrator.recoverDelegatedTasks;
        const task = Effect.map(orchestrator.getThreadProjection(threadId), (projection) =>
          projection.subagents.find((row) => row.id === child.taskId),
        );

        // Each failed attempt is retried after the outbox's backoff, the child still waiting.
        for (const backoff of [100, 200, 400, 800]) {
          assert.isTrue(yield* worker.runOnce());
          assert.equal((yield* task)?.status, "running");
          assert.isTrue(yield* orchestrator.delegatedTaskResultPending(child.childThreadId));
          assert.isFalse(yield* worker.runOnce());
          yield* TestClock.adjust(`${backoff} millis`);
        }
        // The last attempt declines the continuation and gives the parent the child's result.
        assert.isTrue(yield* worker.runOnce());
        assert.isFalse(yield* worker.runOnce());
        const recovered = yield* task;
        assert.equal(recovered?.status, recoveredStatus);
        assert.equal(recovered?.completionDelivery?.state, "claimed");
        assert.isFalse(yield* orchestrator.delegatedTaskResultPending(child.childThreadId));
        // No continuation turn ever started on the child.
        assert.lengthOf((yield* orchestrator.getThreadProjection(child.childThreadId)).runs, 1);
      }).pipe(Effect.provide(layerWithGate(gate)));
      // The recovered result's own delivery to the parent asks the gate too.
      assert.deepEqual(
        consults.flatMap((turn) => (turn.kind === "restart_continuation" ? [turn.settled] : [])),
        Array.from({ length: 5 }, () => source === "settled"),
      );
      assert.isTrue(
        consults.every(
          ({ kind }) => kind === "restart_continuation" || kind === "delegated_completion",
        ),
      );
    }),
);

it.effect("a held-back completion steer is dispatched once by a later offer", () =>
  Effect.gen(function* () {
    const consults = yield* Queue.unbounded<AutomaticTurnGate.AutomaticTurn>();
    const gate = AutomaticTurnGate.AutomaticTurnGate.of({
      admit: (turn, dispatch) =>
        Effect.map(dispatch, AutomaticTurnGate.ran).pipe(
          Effect.tap(() => Queue.offer(consults, turn)),
        ),
      hand: (turn) =>
        Queue.offer(consults, turn).pipe(Effect.as(AutomaticTurnGate.notNow("declined"))),
    });
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:held-steer");
      const runId = RunId.make("run:held-steer");
      const taskId = NodeId.make("node:held-steer-task");
      const messageId = MessageId.make(`message:delegated-delivery:${threadId}`);
      const steeredRunId = RunId.make("run:held-steer-steered");
      yield* seedParentWithTerminalTask({
        threadId,
        projectId: ProjectId.make("project:held-steer"),
        runId,
        rootNodeId: NodeId.make("node:held-steer-root"),
        taskId,
        deliveryState: "claimed",
        completionWake: "always",
        deliveryTaskIds: [taskId],
        now,
      });
      // The steer reached a turn that completed first, and the gate held its follow-up back:
      // the delivery stays an undelivered mailbox steer on that run.
      yield* eventSink.write({
        commandId: reconcileCommandId("held-steer"),
        events: [
          runEvent({
            threadId,
            runId: steeredRunId,
            ordinal: 2,
            status: "completed",
            now,
            providerThreadId: parentProviderThreadId(threadId),
            userMessageId: MessageId.make("message:held-steer-user"),
          }),
          {
            id: EventId.make("event:held-steer-message"),
            type: "message.updated",
            threadId,
            runId: steeredRunId,
            occurredAt: now,
            payload: {
              id: messageId,
              threadId,
              runId: steeredRunId,
              nodeId: null,
              role: "user",
              text: `Delegated task ${taskId} reached a terminal state.`,
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "server",
              createdAt: now,
              updatedAt: now,
              delegatedCompletion: { parentRunId: runId, generation: 1, taskIds: [taskId] },
            },
          },
        ],
      });

      const completion = {
        threadId,
        providerThreadId: parentProviderThreadId(threadId),
        driver,
        detail: null,
        delivery: "message_text" as const,
        delegatedCompletion: { parentRunId: runId, generation: 1, messageId },
      };
      yield* requests.offer(completion);
      yield* requests.offer(completion);
      // The worker takes offers in order, so once this wake is consulted both are done.
      yield* requests.offer({
        threadId,
        providerThreadId: parentProviderThreadId(threadId),
        driver,
        detail: null,
        messageId: MessageId.make("message:held-steer-marker"),
      });
      const delivered = yield* Queue.take(consults);
      assert.equal(delivered.kind, "delegated_completion");
      assert.equal(delivered.messageId, messageId);
      assert.equal((yield* Queue.take(consults)).kind, "background_wake");
      const runs = (yield* orchestrator.getThreadProjection(threadId)).runs.filter(
        (run) => run.userMessageId === messageId,
      );
      assert.lengthOf(runs, 1);
    }).pipe(Effect.provide(layerWithGate(gate)));
  }),
);
