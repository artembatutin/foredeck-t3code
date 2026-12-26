/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AutomaticTurnGate from "./AutomaticTurnGate.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadTitleRegenerationService from "./ThreadTitleRegenerationService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";

const threadId = ThreadId.make("thread:effect-worker-restart");
const providerThreadId = ProviderThreadId.make("provider-thread:effect-worker-restart");
const providerTurnId = ProviderTurnId.make("provider-turn:effect-worker-restart");
const attemptId = RunAttemptId.make("run-attempt:effect-worker-restart");
const runId = RunId.make("run:effect-worker-restart");

const layerExecutorFor = (input: {
  readonly threads: Partial<ThreadManagementService.ThreadManagementService["Service"]>;
  readonly gate: (typeof AutomaticTurnGate.AutomaticTurnGate)["Service"];
  readonly continueAfterRestart?: boolean;
  readonly steer?: ProviderTurnControlService.ProviderTurnControlServiceV2Shape["steer"];
}) =>
  // Fresh, so a test running inside a whole runtime gets this executor rather than the
  // runtime's own, which layer memoization would otherwise hand back.
  Layer.fresh(EffectWorker.layerExecutor).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderTurnControlService.ProviderTurnControlServiceV2)({
          steer: input.steer ?? (() => Effect.void),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
        Layer.mock(ProviderTurnStartService.ProviderTurnStartServiceV2)({}),
        Layer.mock(RunFinalizationService.RunFinalizationService)({}),
        Layer.mock(CheckpointRollbackService.CheckpointRollbackServiceV2)({}),
        Layer.mock(RuntimeRequestService.RuntimeRequestServiceV2)({}),
        Layer.mock(ThreadTitleRegenerationService.ThreadTitleRegenerationService)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)(input.threads),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        Layer.mock(ProjectionMaintenance.ProjectionMaintenanceV2)({}),
        ServerSettings.layerTest(
          input.continueAfterRestart === true ? { continueThreadsAfterServerUpdate: true } : {},
        ),
        Layer.succeed(AutomaticTurnGate.AutomaticTurnGate, input.gate),
      ),
    ),
  );

type DispatchedCommand = Parameters<
  ThreadManagementService.ThreadManagementService["Service"]["dispatch"]
>[0];

/** A gate that records each consult and answers `answer`, or fails undecided. */
const answeringGate = (
  consults: Array<AutomaticTurnGate.AutomaticTurn>,
  answer: "admit" | "deferred" | "declined" | "error",
) =>
  AutomaticTurnGate.AutomaticTurnGate.of({
    admit: (turn, dispatch) =>
      Effect.gen(function* () {
        consults.push(turn);
        if (answer === "admit") return AutomaticTurnGate.ran(yield* dispatch);
        if (answer === "error") {
          return yield* new AutomaticTurnGate.AutomaticTurnDecisionError({
            kind: turn.kind,
            thread: turn.threadId,
            stage: "record",
            cause: new Error("the turn could not be recorded"),
          });
        }
        return AutomaticTurnGate.notNow(answer);
      }),
    hand: () => Effect.die("no native wake in these tests"),
  });

const outboxEffect = (
  now: string,
  request: EffectOutbox.OrchestrationEffectV2["request"],
  attemptCount = 1,
): EffectOutbox.OrchestrationEffectV2 => ({
  id: `effect:gated:${request.type}`,
  commandId: CommandId.make(`command:gated:${request.type}`),
  threadId,
  request,
  status: "running",
  attemptCount,
  availableAt: now,
  leaseOwner: "test-worker",
  createdAt: now,
  updatedAt: now,
  completedAt: null,
  lastError: null,
});

it.effect.each(["cut", "settled"] as const)(
  "retries an undecided continuation of a %s source, then declines it with recovery",
  (source) =>
    Effect.gen(function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      const instanceId = ProviderInstanceId.make("codex");
      const driver = ProviderDriverKind.make("codex");
      const sessionId = ProviderSessionId.make("session:gated-restart");
      // A run the restart cut while its provider turn was still running, or one that had
      // completed waiting on a monitor the restart cancelled.
      const base = {
        thread: {
          id: threadId,
          projectId: ProjectId.make("project:gated-restart"),
          providerInstanceId: instanceId,
          archivedAt: null,
          deletedAt: null,
          forkedFrom: null,
          lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
        },
        runs: [
          {
            id: runId,
            ordinal: 1,
            providerInstanceId: instanceId,
            modelSelection: { instanceId, model: "gpt-6" },
            providerThreadId,
            activeAttemptId: attemptId,
            status: "cancelled",
            requestedAt: DateTime.makeUnsafe(now),
            completedAt: null,
          },
        ],
        providerThreads: [
          {
            id: providerThreadId,
            appThreadId: threadId,
            ownerNodeId: null,
            driver,
            providerInstanceId: instanceId,
            providerSessionId: sessionId,
            nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
            status: "active",
          },
        ],
        providerSessions: [
          { id: sessionId, driver, providerInstanceId: instanceId, status: "running" },
        ],
        providerTurns: [
          { id: providerTurnId, providerThreadId, runAttemptId: attemptId, status: "running" },
        ],
        runtimeRequests: [],
        attempts: [],
        messages: [],
        turnItems: [],
      };
      const projection = (source === "cut"
        ? base
        : {
            ...base,
            runs: [
              {
                ...base.runs[0]!,
                status: "completed",
                restartCancelledBackgroundWork: [
                  { kind: "monitor", label: "Watch CI run 42", awaited: true },
                ],
              },
            ],
            providerTurns: [{ ...base.providerTurns[0]!, status: "completed" }],
          }) as unknown as OrchestrationV2ThreadProjection;
      const consults: Array<AutomaticTurnGate.AutomaticTurn> = [];
      const commands: Array<DispatchedCommand> = [];
      const recovered: Array<ThreadId> = [];
      const settlements: Array<string> = [];
      const layerExecutor = layerExecutorFor({
        continueAfterRestart: true,
        gate: answeringGate(consults, "error"),
        threads: {
          getThreadRecords: () => Effect.succeed(projection),
          dispatch: (command) =>
            Effect.sync(() => commands.push(command)).pipe(Effect.as({} as never)),
          recoverDelegatedTask: (childThreadId) => Effect.sync(() => recovered.push(childThreadId)),
        },
      });
      const runAttempt = (attemptCount: number) => {
        const claimed = outboxEffect(
          now,
          { type: "provider-runtime.continue", sourceRunId: runId },
          attemptCount,
        );
        const layerOutbox = Layer.mock(EffectOutbox.EffectOutboxV2)({
          claimNext: () => Effect.succeedSome(claimed),
          get: () => Effect.succeedSome(claimed),
          awaitCancellation: () => Effect.never,
          clearCancellation: () => Effect.void,
          retry: () => Effect.sync(() => settlements.push("retry")).pipe(Effect.as(true)),
          fail: () => Effect.sync(() => settlements.push("fail")).pipe(Effect.as(true)),
          succeed: () => Effect.sync(() => settlements.push("succeed")).pipe(Effect.as(true)),
        });
        return EffectWorker.OrchestrationEffectWorkerV2.pipe(
          Effect.flatMap((worker) => worker.runOnce()),
          Effect.provide(
            EffectWorker.layerWithOptions({ workerId: "test-worker", maxAttempts: 5 }).pipe(
              Layer.provide(Layer.merge(layerOutbox, layerExecutor)),
            ),
          ),
        );
      };

      yield* runAttempt(1);
      assert.deepEqual(settlements, ["retry"]);
      assert.deepEqual(recovered, []);
      yield* runAttempt(5);
      assert.deepEqual(settlements, ["retry", "fail"]);
      assert.deepEqual(recovered, [threadId]);
      assert.deepEqual(commands, []);
      assert.deepEqual(
        consults.map((turn) => (turn as AutomaticTurnGate.RestartContinuationTurn).settled),
        [source === "settled", source === "settled"],
      );
    }),
);

const replayModelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6" };

/** A real orchestrator with its command receipts, whose provider turns never run. */
const layerReplayRuntime = ProviderReplayHarness.layerWithRegistry(
  { name: "effect-worker-steer-replay" },
  ProviderAdapterRegistry.layerFromAdapters([
    {
      instanceId: replayModelSelection.instanceId,
      driver: ProviderDriverKind.make("codex"),
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
      openSession: () => Effect.die("no provider process in these tests"),
    } as ProviderAdapter.ProviderAdapter["Service"],
  ]),
  { runEffectWorker: false },
);

const steerThreadId = threadId;
const completedRunId = RunId.make("run:steer-target");
const parentRunId = RunId.make("run:steer-parent");
const driver = ProviderDriverKind.make("codex");
const steerFailed = () =>
  new ProviderTurnControlService.ProviderTurnControlError({
    threadId: steerThreadId,
    operation: "steer",
    providerTurnId,
    turnCompleted: true,
  });
const steerEffect = (now: string, messageId: MessageId) =>
  outboxEffect(now, {
    type: "provider-turn.steer",
    providerSessionId: ProviderSessionId.make("session:effect-worker-steer"),
    providerThreadId,
    providerTurnId,
    messageId,
  });
const projectionWith = (message: Record<string, unknown>) =>
  ({
    thread: { id: steerThreadId, archivedAt: null, deletedAt: null },
    messages: [
      {
        text: "Look at the failing test too.",
        attachments: [],
        runId: completedRunId,
        ...message,
      },
    ],
    runs: [
      {
        id: completedRunId,
        status: "completed",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6" },
      },
    ],
    providerThreads: [{ id: providerThreadId, driver }],
  }) as unknown as OrchestrationV2ThreadProjection;

it.effect.each(["deferred", "declined"] as const)(
  "a held-back completion steer (%s) leaves its mailbox steer undelivered",
  (reason) =>
    Effect.gen(function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      const messageId = MessageId.make("message:completion-steer");
      const consults: Array<AutomaticTurnGate.AutomaticTurn> = [];
      const commands: Array<DispatchedCommand> = [];
      const layer = layerExecutorFor({
        gate: answeringGate(consults, reason),
        steer: () => steerFailed(),
        threads: {
          getThreadRecords: () =>
            Effect.succeed(
              projectionWith({
                id: messageId,
                createdBy: "agent",
                creationSource: "server",
                delegatedCompletion: { parentRunId, generation: 3, taskIds: [] },
              }),
            ),
          dispatch: (command) =>
            Effect.sync(() => commands.push(command)).pipe(Effect.as({} as never)),
        },
      });
      yield* EffectWorker.OrchestrationEffectExecutorV2.pipe(
        Effect.flatMap((executor) => executor.execute(steerEffect(now, messageId))),
        Effect.provide(layer),
      );
      assert.deepEqual(consults, [
        {
          kind: "delegated_completion",
          threadId: steerThreadId,
          messageId,
          key: `${parentRunId}:3:${messageId}`,
          parentRunId,
          generation: 3,
          providerThreadId,
          driver,
          origin: "steer",
        },
      ]);
      assert.deepEqual(commands, []);
    }),
);

it.effect("an admitted completion steer follows up pinned to its run", () =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const messageId = MessageId.make("message:completion-steer-admitted");
    const consults: Array<AutomaticTurnGate.AutomaticTurn> = [];
    const commands: Array<DispatchedCommand> = [];
    const layer = layerExecutorFor({
      gate: answeringGate(consults, "admit"),
      steer: () => steerFailed(),
      threads: {
        getThreadRecords: () =>
          Effect.succeed(
            projectionWith({
              id: messageId,
              createdBy: "agent",
              creationSource: "server",
              delegatedCompletion: { parentRunId, generation: 1, taskIds: [] },
            }),
          ),
        dispatch: (command) =>
          Effect.sync(() => commands.push(command)).pipe(Effect.as({} as never)),
      },
    });
    yield* EffectWorker.OrchestrationEffectExecutorV2.pipe(
      Effect.flatMap((executor) => executor.execute(steerEffect(now, messageId))),
      Effect.provide(layer),
    );
    assert.lengthOf(consults, 1);
    assert.lengthOf(commands, 1);
    const followUp = commands[0]!;
    assert.equal(followUp.type, "message.dispatch");
    if (followUp.type !== "message.dispatch") return;
    assert.equal(followUp.messageId, messageId);
    assert.deepEqual(followUp.dispatchMode, { type: "queue_after_active" });
    assert.deepEqual(followUp.delegatedCompletion, { parentRunId, generation: 1, taskIds: [] });
  }),
);

it.effect.each([
  ["an owner", { createdBy: "user", creationSource: "web" }],
  ["an agent", { createdBy: "agent", creationSource: "mcp", sender: true }],
] as const)(
  "%s steer follows up inline without asking the gate, and a replay creates nothing",
  ([_who, source]) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const name = source.creationSource;
      const steeredThreadId = ThreadId.make(`thread:steer-replay-${name}`);
      const senderThreadId = ThreadId.make(`thread:steer-replay-sender-${name}`);
      for (const id of [steeredThreadId, senderThreadId]) {
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`create:${id}`),
          threadId: id,
          projectId: ProjectId.make("project:steer-replay"),
          title: "Steered",
          modelSelection: replayModelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
      }
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`start:${steeredThreadId}`),
        threadId: steeredThreadId,
        messageId: MessageId.make(`message:steer-replay-first-${name}`),
        text: "Fix the failing test.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const target = (yield* orchestrator.getThreadProjection(steeredThreadId)).runs[0]!;
      // The steer reached the run after its turn had completed.
      const messageId = MessageId.make(`message:steer-replay-${name}`);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`event:steer-replay-completed-${name}`),
            type: "run.updated",
            threadId: steeredThreadId,
            runId: target.id,
            occurredAt: now,
            payload: { ...target, status: "completed", startedAt: now, completedAt: now },
          },
          {
            id: EventId.make(`event:steer-replay-message-${name}`),
            type: "message.updated",
            threadId: steeredThreadId,
            runId: target.id,
            occurredAt: now,
            payload: {
              id: messageId,
              threadId: steeredThreadId,
              runId: target.id,
              nodeId: target.rootNodeId,
              role: "user",
              text: "Look at the failing test too.",
              attachments: [],
              streaming: false,
              createdBy: source.createdBy,
              creationSource: source.creationSource,
              ...("sender" in source ? { senderThreadId } : {}),
              createdAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      const consults: Array<AutomaticTurnGate.AutomaticTurn> = [];
      const execute = EffectWorker.OrchestrationEffectExecutorV2.pipe(
        Effect.flatMap((executor) =>
          executor.execute({
            ...steerEffect(DateTime.formatIso(now), messageId),
            threadId: steeredThreadId,
          }),
        ),
        Effect.provide(
          layerExecutorFor({
            gate: answeringGate(consults, "declined"),
            steer: () => steerFailed(),
            threads: {
              getThreadRecords: orchestrator.getThreadRecords,
              dispatch: orchestrator.dispatch,
            },
          }),
        ),
      );
      const followUps = Effect.map(
        orchestrator.getThreadProjection(steeredThreadId),
        (projection) => ({
          runs: projection.runs.filter((run) => run.userMessageId === messageId).length,
          messages: projection.messages.filter((message) => message.role === "user").length,
          message: projection.messages.find((message) => message.id === messageId),
        }),
      );

      yield* execute;
      const first = yield* followUps;
      assert.equal(first.runs, 1);
      assert.equal(first.messages, 2);
      assert.equal(first.message?.createdBy, source.createdBy);
      assert.equal(first.message?.creationSource, source.creationSource);
      assert.equal(first.message?.senderThreadId, "sender" in source ? senderThreadId : undefined);
      // A replay reuses the follow-up's command, whose receipt makes it create nothing.
      yield* execute;
      assert.deepEqual(yield* followUps, first);
      assert.deepEqual(consults, []);
    }).pipe(Effect.provide(layerReplayRuntime)),
);
