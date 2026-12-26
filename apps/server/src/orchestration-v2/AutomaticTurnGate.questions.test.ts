import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  EventId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as AutomaticTurnGate from "./AutomaticTurnGate.ts";
import * as DelegatedTaskQuestionReactor from "./DelegatedTaskQuestionReactor.ts";
import * as EventSink from "./EventSink.ts";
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
  openSession: () => Effect.die("No provider process needed for metadata controls"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "delegated-question-gate" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

/**
 * A parent whose run delegated a task to a child thread, and a question the child asks. The
 * question is written as `status`, with `capability`, and the child's run then `childRun`.
 */
const seedQuestion = (input: {
  readonly name: string;
  readonly status?: "pending" | "resolved" | "cancelled" | "expired";
  readonly capability?: "live" | "message";
  readonly childRun?: "running" | "completed";
  /** The node the question names; by default the child run's root. */
  readonly nodeId?: NodeId;
}) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const parentThreadId = ThreadId.make(`thread:redeliver-${input.name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create-redeliver-${input.name}`),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:redeliver"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`start-redeliver-${input.name}`),
      threadId: parentThreadId,
      messageId: MessageId.make(`message:redeliver-${input.name}`),
      text: "Delegate the research",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parentRun = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate-redeliver-${input.name}`),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Research the sources",
      completionWake: "settled_only",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
    const childThreadId = task.childThreadId!;
    const childRun = (yield* projections.getThreadRecords(childThreadId, ["runs"])).runs[0]!;
    const now = yield* DateTime.now;
    const requestId = RuntimeRequestId.make(`request:redeliver-${input.name}`);
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`event:redeliver-${input.name}`),
          type: "runtime-request.updated",
          threadId: childThreadId,
          runId: childRun.id,
          occurredAt: now,
          payload: {
            id: requestId,
            nodeId: input.nodeId ?? childRun.rootNodeId!,
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: input.status ?? "pending",
            responseCapability:
              input.capability === "live"
                ? { type: "live", providerSessionId: ProviderSessionId.make("session:redeliver") }
                : { type: "message" },
            createdAt: now,
            resolvedAt: (input.status ?? "pending") === "pending" ? null : now,
          },
        },
        ...(input.childRun === "completed"
          ? [
              {
                id: EventId.make(`event:redeliver-child-completed-${input.name}`),
                type: "run.updated" as const,
                threadId: childThreadId,
                runId: childRun.id,
                occurredAt: now,
                payload: { ...childRun, status: "completed" as const, completedAt: now },
              },
            ]
          : []),
      ],
    });
    const wakes = Effect.map(
      projections.getThreadRecords(parentThreadId, ["messages"]),
      ({ messages }) => messages.filter((message) => message.notification !== undefined),
    );
    return { parentThreadId, parentRun, task, childThreadId, childRun, requestId, wakes };
  });

/** The reactor, built over `gate`, and every turn it presented there. */
const reactorWith = (answer: "admit" | "deferred" | "declined") =>
  Effect.gen(function* () {
    const consults: Array<AutomaticTurnGate.AutomaticTurn> = [];
    const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor.pipe(
      Effect.provide(
        DelegatedTaskQuestionReactor.layer.pipe(
          Layer.provide(
            Layer.succeed(
              AutomaticTurnGate.AutomaticTurnGate,
              AutomaticTurnGate.AutomaticTurnGate.of({
                admit: (turn, dispatch) =>
                  Effect.sync(() => consults.push(turn)).pipe(
                    Effect.andThen(
                      answer === "admit"
                        ? Effect.map(dispatch, AutomaticTurnGate.ran)
                        : Effect.succeed(AutomaticTurnGate.notNow(answer)),
                    ),
                  ),
                hand: () => Effect.die("a question wake hands no native wake"),
              }),
            ),
          ),
        ),
      ),
    );
    return { reactor, consults };
  });

it.effect("a held-back question wake dispatches nothing, and redelivery delivers it once", () =>
  Effect.gen(function* () {
    // The child keeps working: a settled task's question wake is one the orchestrator drops.
    const seeded = yield* seedQuestion({ name: "held" });
    const held = yield* reactorWith("deferred");
    const eventSink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const request = (yield* projections.getRuntimeRequest(seeded.childThreadId, seeded.requestId))!;
    const now = yield* DateTime.now;
    const event = {
      id: EventId.make("event:redeliver-held-again"),
      type: "runtime-request.updated",
      threadId: seeded.childThreadId,
      runId: seeded.childRun.id,
      occurredAt: now,
      payload: request,
    } satisfies OrchestrationV2DomainEvent;
    yield* eventSink.write({ events: [event] });
    yield* held.reactor.handle(event);
    const expected: AutomaticTurnGate.DelegatedQuestionTurn = {
      kind: "delegated_question",
      threadId: seeded.parentThreadId,
      messageId: MessageId.make(
        `message:delegated-task-question:${seeded.parentThreadId}:${seeded.requestId}`,
      ),
      key: `${seeded.childThreadId}:${seeded.requestId}`,
      childThreadId: seeded.childThreadId,
      requestId: seeded.requestId,
      taskId: seeded.task.id,
      delegatingRunId: seeded.parentRun.id,
    };
    assert.deepEqual(held.consults, [expected]);
    assert.deepEqual(yield* seeded.wakes, []);
    assert.equal(
      yield* held.reactor.redeliver({
        childThreadId: seeded.childThreadId,
        requestId: seeded.requestId,
      }),
      "deferred",
    );
    assert.deepEqual(yield* seeded.wakes, []);

    // Redelivered once admitted, the message-capable question of the working child wakes the
    // parent once, however often it is redelivered.
    const admitted = yield* reactorWith("admit");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.equal(
        yield* admitted.reactor.redeliver({
          childThreadId: seeded.childThreadId,
          requestId: seeded.requestId,
        }),
        "dispatched",
      );
    }
    assert.deepEqual(admitted.consults, [expected, expected]);
    const wakes = yield* seeded.wakes;
    assert.deepEqual(
      wakes.map((message) => message.id),
      [expected.messageId],
    );
    assert.include(wakes[0]?.text, "asked a question and is still working");
    const wakeRuns = (yield* projections.getThreadRecords(seeded.parentThreadId, [
      "runs",
    ])).runs.filter((run) => run.userMessageId === expected.messageId);
    assert.lengthOf(wakeRuns, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a settled task's question is moot, not redelivered for a later follow-up's task", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const seeded = yield* seedQuestion({ name: "followed-up", childRun: "completed" });
    const now = yield* DateTime.now;

    // The task publishes its result, and the owner then sends the child a follow-up, which
    // becomes a task of its own on the child's latest run.
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("event:redeliver-followed-up-task-completed"),
          type: "subagent.updated",
          threadId: seeded.parentThreadId,
          occurredAt: now,
          payload: {
            ...seeded.task,
            status: "completed",
            result: "Sources researched.",
            completedAt: now,
          },
        },
      ],
    });
    const followUpMessageId = MessageId.make("message:redeliver-followed-up-followup");
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("redeliver-followed-up-followup"),
      threadId: seeded.childThreadId,
      messageId: followUpMessageId,
      text: "Check the sources again",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const followUp = (yield* projections.getThreadRecords(seeded.childThreadId, [
      "runs",
    ])).runs.find((run) => run.userMessageId === followUpMessageId)!;
    assert.isDefined(followUp.delegatedTaskId);
    assert.notEqual(followUp.delegatedTaskId, seeded.task.id);
    assert.isAbove(followUp.ordinal, seeded.childRun.ordinal);

    // Redelivered, the question stays with the task it was asked in, through the request's
    // node: that task settled, and the orchestrator drops a settled task's question wake, so it
    // is moot rather than a wake for the follow-up's working task.
    const admitted = yield* reactorWith("admit");
    assert.equal(
      yield* admitted.reactor.redeliver({
        childThreadId: seeded.childThreadId,
        requestId: seeded.requestId,
      }),
      "moot",
    );
    assert.deepEqual(admitted.consults, []);
    assert.deepEqual(yield* seeded.wakes, []);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  "answered",
  "dismissed",
  "expired",
  "missing task",
  "archived parent",
  "deleted parent",
  "blocking wait",
  "untraceable run",
] as const)("redelivery is moot for a question whose wake no longer applies: %s", (reason) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const name = reason.replace(" ", "-");
    const seeded = yield* seedQuestion({
      name,
      ...(reason === "answered"
        ? { status: "resolved" as const }
        : reason === "dismissed"
          ? { status: "cancelled" as const }
          : reason === "expired"
            ? { status: "expired" as const }
            : {}),
      // A live question while the delegating run waits on its task is that wait's to deliver.
      ...(reason === "blocking wait" ? { capability: "live" as const } : {}),
      // No node of the child ties the question to the run it was asked in.
      ...(reason === "untraceable run"
        ? { nodeId: NodeId.make("node:redeliver-untraceable") }
        : {}),
    });
    const now = yield* DateTime.now;
    if (reason === "missing task") {
      // The run the question was asked in answers a task its parent no longer lists.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:redeliver-orphan-run"),
            type: "run.updated",
            threadId: seeded.childThreadId,
            runId: seeded.childRun.id,
            occurredAt: now,
            payload: {
              ...seeded.childRun,
              delegatedTaskId: NodeId.make("node:redeliver-missing-task"),
            },
          },
        ],
      });
    }
    if (reason === "archived parent") {
      // Archive now refuses a parent with a running task, but one archived before that rule
      // still holds its task, and its question stays moot.
      const parent = (yield* projections.getThreadProjection(seeded.parentThreadId)).thread;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:redeliver-archived-parent:archived"),
            type: "thread.archived",
            threadId: seeded.parentThreadId,
            providerInstanceId: parent.providerInstanceId,
            occurredAt: now,
            payload: { ...parent, archivedAt: now, updatedAt: now },
          },
        ],
      });
    }
    if (reason === "deleted parent") {
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("delete-redeliver-parent"),
        threadId: seeded.parentThreadId,
      });
    }
    const { reactor, consults } = yield* reactorWith("admit");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.equal(
        yield* reactor.redeliver({
          childThreadId: seeded.childThreadId,
          requestId: seeded.requestId,
        }),
        "moot",
      );
    }
    assert.deepEqual(consults, []);
    assert.deepEqual(yield* seeded.wakes, []);
  }).pipe(Effect.provide(layerTest)),
);
