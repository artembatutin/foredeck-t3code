/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, it } from "@effect/vitest";
import {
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
import * as ServerSettings from "../serverSettings.ts";
import * as AutomaticTurnGate from "./AutomaticTurnGate.ts";
import { continueRestartedRun } from "./RestartContinuation.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const threadId = ThreadId.make("thread:restart");
const runId = RunId.make("run:restart");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const providerThreadId = ProviderThreadId.make("provider-thread:restart");
const sessionId = ProviderSessionId.make("session:restart");
const attemptId = RunAttemptId.make("attempt:restart");
const now = DateTime.makeUnsafe("2026-10-03T12:00:00.000Z");

function makeProjection() {
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("restart-project"),
      providerInstanceId: instanceId,
      archivedAt: null,
      deletedAt: null,
      lineage: { parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
    },
    runs: [
      {
        id: runId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-6" },
        providerThreadId,
        activeAttemptId: attemptId,
        status: "running",
        requestedAt: now,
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
      {
        id: ProviderTurnId.make("turn:restart"),
        providerThreadId,
        runAttemptId: attemptId,
        status: "running",
      },
    ],
    runtimeRequests: [],
    attempts: [],
    nodes: [],
    subagents: [],
    messages: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
}

/** A run the restart cut mid-turn, and one that had settled waiting on a monitor it cancelled. */
const gatedSources = () => {
  const base = makeProjection();
  return {
    cut: {
      ...base,
      runs: [{ ...base.runs[0]!, status: "cancelled" }],
    } as unknown as OrchestrationV2ThreadProjection,
    settled: {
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
    } as unknown as OrchestrationV2ThreadProjection,
  };
};

const continueThrough = (
  projection: OrchestrationV2ThreadProjection,
  gate: (typeof AutomaticTurnGate.AutomaticTurnGate)["Service"],
  dispatch: ThreadManagementService.ThreadManagementService["Service"]["dispatch"],
) =>
  Effect.gen(function* () {
    const recovered: Array<readonly [ThreadId, RunId]> = [];
    yield* continueRestartedRun({ threadId, sourceRunId: runId }).pipe(
      Effect.provideService(AutomaticTurnGate.AutomaticTurnGate, gate),
      Effect.provide(
        Layer.merge(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadRecords: () => Effect.succeed(projection),
            recoverDelegatedTask: (childThreadId, options) =>
              Effect.sync(() => {
                if (options?.sourceRunId !== undefined) {
                  recovered.push([childThreadId, options.sourceRunId]);
                }
              }),
            dispatch,
          }),
          ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true }),
        ),
      ),
    );
    return recovered;
  });

it.effect.each(
  (["cut", "settled"] as const).flatMap((source) =>
    (["deferred", "declined"] as const).map((reason) => [source, reason] as const),
  ),
)(
  "a %s source's continuation held back as %s starts nothing and recovers its child",
  ([source, reason]) =>
    Effect.gen(function* () {
      const consults: Array<AutomaticTurnGate.AutomaticTurn> = [];
      const commands: Array<
        Parameters<ThreadManagementService.ThreadManagementService["Service"]["dispatch"]>[0]
      > = [];
      const recovered = yield* continueThrough(
        gatedSources()[source],
        AutomaticTurnGate.AutomaticTurnGate.of({
          admit: (turn) =>
            Effect.sync(() => {
              consults.push(turn);
              return AutomaticTurnGate.notNow(reason);
            }),
          hand: () => Effect.die("a restart continuation hands no native wake"),
        }),
        (command) => Effect.sync(() => commands.push(command)).pipe(Effect.as({} as never)),
      );
      assert.deepEqual(consults, [
        {
          kind: "restart_continuation",
          threadId,
          messageId: MessageId.make(`message:restart-continuation:${runId}`),
          key: runId,
          sourceRunId: runId,
          settled: source === "settled",
        },
      ]);
      assert.deepEqual(commands, []);
      // The effect settles like any declined continuation, so a waiting child gets its result.
      assert.deepEqual(recovered, [[threadId, runId]]);
    }),
);

it.effect("an admitted continuation keeps the disabled-instance handling", () =>
  Effect.gen(function* () {
    const consults: Array<AutomaticTurnGate.AutomaticTurn> = [];
    const commands: Array<
      Parameters<ThreadManagementService.ThreadManagementService["Service"]["dispatch"]>[0]
    > = [];
    const recovered = yield* continueThrough(
      gatedSources().cut,
      AutomaticTurnGate.AutomaticTurnGate.of({
        admit: (turn, dispatch) =>
          Effect.sync(() => consults.push(turn)).pipe(
            Effect.andThen(dispatch),
            Effect.map(AutomaticTurnGate.ran),
          ),
        hand: () => Effect.die("a restart continuation hands no native wake"),
      }),
      (command) =>
        Effect.sync(() => commands.push(command)).pipe(
          Effect.andThen(
            Effect.fail(
              new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                projectId: ProjectId.make("restart-project"),
                instanceId,
              }),
            ),
          ),
        ),
    );
    assert.lengthOf(consults, 1);
    assert.deepEqual(
      commands.map((command) => command.type),
      ["message.dispatch"],
    );
    // The refusal will not change, so the effect succeeds and recovers the child at once.
    assert.deepEqual(recovered, [[threadId, runId]]);
  }),
);
