import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AutomaticTurnGate from "./AutomaticTurnGate.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

/**
 * Turns off the armed recovery whose resume the automatic turn gate declined for good, under
 * that resume's identity. The recovery's request is part of it: an owner who arms the same run
 * and reset again arms a new recovery, and a decline of that one must disarm it too rather than
 * replay the first disarm's receipt. The thread keeps its usage-limit failure for its owner.
 */
function limitDisarmCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
): OrchestrationV2Command | null {
  const recovery = thread.limitRecovery;
  if (!recovery) return null;
  return {
    type: "thread.metadata.update",
    commandId: CommandId.make(
      `limit-disarm:${thread.id}:${recovery.runId}:${Date.parse(recovery.resetAt)}:${recovery.requestId ?? "legacy"}`,
    ),
    threadId: thread.id,
    limitRecovery: {
      runId: recovery.runId,
      resetAt: recovery.resetAt,
      autoResume: false,
      snooze: false,
    },
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const gate = yield* AutomaticTurnGate.AutomaticTurnGate;
  /**
   * Arms a recovery, or presents its resume to the automatic turn gate, keyed by the resume's
   * command. A deferred resume, or one the gate could not decide, dispatches nothing and is
   * presented again on the next sweep.
   */
  const resumeOrArm = Effect.fnUntraced(function* (
    thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
    command: OrchestrationV2Command,
  ) {
    if (command.type !== "message.dispatch" || command.usageLimitContinuationOfRunId === undefined)
      return yield* threads.dispatch(command);
    const outcome = yield* gate.admit(
      {
        kind: "usage_limit_resume",
        threadId: command.threadId,
        messageId: command.messageId,
        key: command.commandId,
        usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId,
      },
      threads.dispatch(command),
    );
    if (outcome._tag === "Ran" || outcome.reason === "deferred") return;
    const disarm = limitDisarmCommand(thread);
    if (disarm !== null) yield* threads.dispatch(disarm);
  });

  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = false;
    for (const thread of candidates) {
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* resumeOrArm(thread, command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
