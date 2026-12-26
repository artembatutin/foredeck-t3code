// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous hash derives message ids.
import * as NodeCrypto from "node:crypto";

import {
  CommandId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { type ProviderInteractionMode } from "@t3tools/contracts/providerPolicy";
import { type FactoryDeliveryId, FactoryRole } from "@t3tools/contracts/fd/factory";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as FactoryThreadEffects from "./FactoryThreadEffects.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import {
  currentReviewPass,
  type FactoryDeliveryState,
  followedThread,
  isProceeding,
  isTerminalRunStatus,
} from "./pipeline/state.ts";

/** Questions one run of an asking agent may send. */
export const QUESTIONS_PER_RUN = 3;
/** How long an asking agent waits for an answer; T3's own thread waits default to as long. */
export const ANSWER_WAIT_MS = 10 * 60 * 1_000;
export const QUESTION_MAX_CHARS = 4_000;
const ANSWER_MAX_CHARS = 8_000;
/** A restart continues a cut run at most three times in a row, each a pass to stop. */
const RECOVERY_PASSES = 4;

export class FactoryQuestionRefusedError extends Schema.TaggedError<FactoryQuestionRefusedError>()(
  "FactoryQuestionRefusedError",
  {
    reason: Schema.Literals([
      "not_asker",
      "no_target",
      "target_busy",
      "questions_exhausted",
      "invalid_request",
      "forbidden",
    ]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

/** A read or dispatch failed; whatever it reported stays server-side. */
export class FactoryQuestionUnavailableError extends Schema.TaggedError<FactoryQuestionUnavailableError>()(
  "FactoryQuestionUnavailableError",
  { cause: Schema.Defect() },
) {}

const isRefused = Schema.is(FactoryQuestionRefusedError);

export type FactoryAnswer =
  | {
      readonly answered: true;
      readonly from: string;
      readonly answer: string;
      readonly truncated: boolean;
    }
  | { readonly answered: false; readonly from: string; readonly reason: string };

/**
 * Lets the agent whose run a delivery awaits ask another agent of that delivery: the question is
 * a read-only Factory turn on the target's thread, and the target run's final message the answer.
 * Delivery state never records it; its run is one the engine does not await. Core has no mode for
 * one turn, so an author's thread is held in plan mode for the question and set back after it.
 */
export class FactoryQuestions extends Context.Service<
  FactoryQuestions,
  {
    readonly ask: (input: {
      readonly threadId: ThreadId;
      readonly to: string;
      readonly question: string;
    }) => Effect.Effect<
      FactoryAnswer,
      FactoryQuestionRefusedError | FactoryQuestionUnavailableError
    >;
    /**
     * Resolves once the questions a restart cut off are cleaned up: none continues, and their
     * threads are out of plan mode. Tests await this instead of sleeping.
     */
    readonly recovered: Effect.Effect<void>;
  }
>()("t3/fd/factory/FactoryQuestions") {}

/** A question's run on its target thread. */
interface Question {
  readonly projectId: ProjectId;
  readonly target: ThreadId;
  readonly key: string;
  readonly runId: RunId;
}

const noAnswer = (from: string, reason: string): FactoryAnswer => ({
  answered: false,
  from,
  reason,
});

const refuse = (reason: FactoryQuestionRefusedError["reason"], detail: string) =>
  Effect.fail(new FactoryQuestionRefusedError({ reason, detail }));

/**
 * The thread of a review pass (`null`: the built-in code review): the current reviewer while the
 * pass runs, else the thread of its latest accepted review.
 */
const passThread = (state: FactoryDeliveryState, id: string | null): ThreadId | undefined => {
  const running =
    (state.stage === "review" && (currentReviewPass(state)?.id ?? null) === id) ||
    (state.stage === "integrate" && id === null);
  if (running && state.threads.reviewer !== undefined) return state.threads.reviewer;
  return state.reviews.findLast((review) => (review.summary.reviewer?.id ?? null) === id)?.threadId;
};

/** How the asking agent is named to its target. */
const callerLabel = (state: FactoryDeliveryState, threadId: ThreadId) => {
  const role = FactoryRole.literals.find((candidate) => state.threads[candidate] === threadId);
  if (role !== "reviewer") return role ?? "agent";
  const pass = currentReviewPass(state);
  return pass === null ? "code reviewer" : `project reviewer "${pass.name}"`;
};

const targetLabel = (to: string) => {
  if (to === "planner" || to === "author") return to;
  return to === "reviewer" ? "code reviewer" : `reviewer "${to}"`;
};

const renderQuestionPrompt = (input: {
  readonly from: string;
  readonly deliveryId: FactoryDeliveryId;
  readonly question: string;
}) =>
  [
    `Question from the ${input.from} of Factory delivery ${input.deliveryId}:`,
    input.question,
    "Answer it in your reply only; your final message goes back to the asking agent as the answer. This turn is read-only: change no file, branch, commit or Work item, and submit no plan or review.",
  ].join("\n\n");

/** A digit id for the question's message, which Factory's message ids end with. */
const questionNumber = (callerRunId: RunId, asked: number) =>
  BigInt(
    `0x${NodeCrypto.createHash("sha256").update(`${callerRunId}\0${asked}`).digest("hex").slice(0, 13)}`,
  ).toString();

const make = Effect.gen(function* () {
  const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
  const threadEffects = yield* FactoryThreadEffects.FactoryThreadEffects;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  // Per asking run: questions that started, and sends tried, which number their ids.
  const asked = yield* Ref.make(
    new Map<RunId, { readonly sent: number; readonly tried: number }>(),
  );
  // Check and send under one permit, so two questions never both find a target idle.
  const sending = yield* Semaphore.make(1);
  // Threads whose question an `ask` of this process still waits on, and will restore.
  const waiting = yield* Ref.make<ReadonlySet<ThreadId>>(new Set());
  const recovered = yield* Deferred.make<void>();

  const resolveTarget = Effect.fn("FactoryQuestions.resolveTarget")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    to: string,
  ) {
    const { state } = delivery;
    switch (to) {
      case "planner": {
        if (state.threads.planner !== undefined) return state.threads.planner;
        if (delivery.parentId === null) return undefined;
        const parent = yield* deliveries.get(delivery.parentId);
        return Option.getOrUndefined(parent)?.state.threads.planner;
      }
      case "author":
        return state.threads.author;
      case "reviewer":
        return passThread(state, null);
      default:
        return passThread(state, to);
    }
  });

  /** The delivery whose awaited run is the caller's live run, and that run. */
  const callerOf = Effect.fn("FactoryQuestions.callerOf")(function* (threadId: ThreadId) {
    const owner = (yield* deliveries.listActive()).find(
      ({ state }) =>
        isProceeding(state) &&
        state.awaiting?.type === "run" &&
        state.awaiting.threadId === threadId,
    );
    const awaiting = owner?.state.awaiting;
    if (owner === undefined || awaiting?.type !== "run") return undefined;
    // A tool call names its thread, not its run: only the awaited run may ask.
    if ((yield* threadEffects.liveRun(threadId)) !== awaiting.runId) return undefined;
    return { delivery: owner, runId: awaiting.runId };
  });

  const setMode = (threadId: ThreadId, interactionMode: ProviderInteractionMode, key: string) =>
    threads.dispatch({
      type: "thread.interaction-mode.set",
      commandId: CommandId.make(`factory-question-mode:${key}`),
      threadId,
      interactionMode,
    });
  const restore = (threadId: ThreadId, key: string) =>
    Effect.ignore(setMode(threadId, "default", `${key}:restore`));

  /** Whether the thread has a turn unfinished: preparing, running, waiting on a request or queued. */
  const isBusy = (threadId: ThreadId) =>
    projections
      .getThreadRecords(threadId, ["runs"])
      .pipe(Effect.map(({ runs }) => runs.some((run) => !isTerminalRunStatus(run.status))));

  const withdraw = (question: Question) =>
    threads.dispatch({
      type: "queued-run.cancel",
      commandId: CommandId.make(`factory-question-withdraw:${question.key}`),
      threadId: question.target,
      runId: question.runId,
    });

  /** Ends the question's run: interrupted once it started, withdrawn while it is still queued. */
  const stop = (question: Question) =>
    threads
      .interruptThread({
        projectId: question.projectId,
        commandId: CommandId.make(`factory-question-stop:${question.key}`),
        threadId: question.target,
        runId: question.runId,
        reason: "Factory question ended",
      })
      .pipe(
        Effect.catch(() => withdraw(question)),
        Effect.ignore,
      );

  /** Resolves once a run `arrives` holds for is created on the thread after `afterSequence`. */
  const arrival = (
    threadId: ThreadId,
    afterSequence: number,
    arrives: (run: OrchestrationV2Run) => boolean,
  ) =>
    threads.streamStoredEventsFrom({ threadId, afterSequence, eventType: "run.created" }).pipe(
      Stream.filter(({ event }) => event.type === "run.created" && arrives(event.payload)),
      Stream.runHead,
      Effect.flatMap(Option.match({ onNone: () => Effect.never, onSome: () => Effect.void })),
    );

  /**
   * Cleans up the latest question on a thread that no `ask` waits on, as a restart leaves one:
   * stops what continues it, waits out a continuation core may still start, and only then sets a
   * thread found in plan mode back, so no continuation of a question starts able to write.
   */
  const recoverThread = Effect.fn("FactoryQuestions.recoverThread")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    for (let pass = 0; pass < RECOVERY_PASSES; pass += 1) {
      const { thread, runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
      const question = runs.findLast((run) =>
        FactoryThreadEffects.isQuestionMessage(run.userMessageId),
      );
      if (question === undefined || thread.deletedAt !== null) return;
      if ((yield* Ref.get(waiting)).has(threadId)) return;
      const afterSequence = yield* threads.getThreadEventSequence(threadId);
      let last = question;
      for (let hops = 0; hops < runs.length; hops += 1) {
        const next = runs.find((run) => run.restartContinuationOfRunId === last.id);
        if (next === undefined) break;
        last = next;
      }
      const key = `recover:${last.id}`;
      if (!isTerminalRunStatus(last.status)) {
        yield* stop({ projectId, target: threadId, key, runId: last.id });
      }
      const settled = yield* Effect.raceFirst(
        threads
          .waitForThread({ projectId, threadId, runId: question.id, timeoutMs: ANSWER_WAIT_MS })
          .pipe(Effect.map((waited) => !waited.timedOut)),
        arrival(
          threadId,
          afterSequence,
          (run) => run.restartContinuationOfRunId !== undefined && run.id !== last.id,
        ).pipe(Effect.as(false)),
      );
      if (!settled) continue;
      yield* sending.withPermit(
        Effect.gen(function* () {
          if ((yield* Ref.get(waiting)).has(threadId)) return;
          const shell = yield* projections.getThreadShell(threadId);
          if (shell?.interactionMode === "plan") yield* setMode(threadId, "default", key);
        }),
      );
      return;
    }
  });

  const recoverySkipped = (cause: unknown) =>
    Effect.logWarning("factory question recovery skipped", cause);

  // After a restart no `ask` is left to end a question or restore its thread: every active
  // delivery's author thread, and the thread its pull request wakes, is cleaned up once.
  yield* forkParked(
    deliveries.listActive().pipe(
      Effect.flatMap((active) => {
        const found = new Map<ThreadId, ProjectId>();
        for (const { projectId, state } of active) {
          for (const threadId of [state.threads.author, followedThread(state)]) {
            if (threadId !== undefined) found.set(threadId, projectId);
          }
        }
        return Effect.forEach(
          found,
          ([threadId, projectId]) =>
            recoverThread(projectId, threadId).pipe(Effect.catchCause(recoverySkipped)),
          { concurrency: "unbounded", discard: true },
        );
      }),
      Effect.catchCause(recoverySkipped),
      Effect.ensuring(Deferred.succeed(recovered, undefined)),
    ),
  );

  /** The run's final assistant text, cut to the answer bound; null when it wrote none. */
  const answerOf = (threadId: ThreadId, runId: RunId) =>
    projections
      .getThreadRecords(threadId, ["messages"], {
        messageRunIds: [runId],
        messageRoles: ["assistant"],
      })
      .pipe(
        Effect.map(
          ({ messages }) =>
            messages.findLast((message) => message.text.trim().length > 0)?.text.trim() ?? null,
        ),
      );

  /**
   * Checks who asks whom and sends the question, returning it only once its run has started. A
   * question that was not sent, or was withdrawn, leaves the thread's mode and the budget alone.
   */
  const send = Effect.fn("FactoryQuestions.send")(function* (
    threadId: ThreadId,
    to: string,
    text: string,
  ) {
    const from = targetLabel(to);
    const caller = yield* callerOf(threadId);
    if (caller === undefined) {
      return yield* refuse(
        "not_asker",
        "Only the Factory agent whose run its delivery awaits can ask, during that run.",
      );
    }
    const { delivery, runId: callerRunId } = caller;
    const target = yield* resolveTarget(delivery, to);
    if (target === undefined) {
      return yield* refuse(
        "no_target",
        `This delivery has no ${from} thread to ask. Ask planner, author, reviewer or a project reviewer's id that ran.`,
      );
    }
    if (target === threadId) {
      return yield* refuse("invalid_request", "That is your own thread; ask another agent.");
    }
    const shell = yield* projections.getThreadShell(target);
    if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
      return yield* refuse("no_target", `The ${from} thread was deleted or archived.`);
    }
    const busy = refuse(
      "target_busy",
      `The ${from} is working on another turn; carry on without its answer.`,
    );
    if (yield* isBusy(target)) return yield* busy;
    const used = (yield* Ref.get(asked)).get(callerRunId) ?? { sent: 0, tried: 0 };
    if (used.sent >= QUESTIONS_PER_RUN) {
      return yield* refuse(
        "questions_exhausted",
        `This run has asked its ${QUESTIONS_PER_RUN} questions; carry on without more.`,
      );
    }
    // Under a review its pins hold the turn: the reviewed selection, mode and host policy.
    const launchedBy = FactoryThreadEffects.launchDeliveryId(target) ?? delivery.deliveryId;
    yield* threadEffects.prepareReviewedTurn(target, launchedBy).pipe(
      Effect.andThen(threadEffects.checkThreadHostPolicy(target, launchedBy)),
      Effect.catch(() =>
        refuse(
          "forbidden",
          `The ${from} cannot take a turn within what this delivery may run now.`,
        ),
      ),
    );
    // A turn dispatched while the pins were read would start in the question's mode.
    if (yield* isBusy(target)) return yield* busy;
    // The thread's last event before the question, to tell what arrives behind it.
    const afterSequence = yield* threads.getThreadEventSequence(target);
    const number = questionNumber(callerRunId, used.tried);
    yield* Ref.update(asked, (map) =>
      new Map(map).set(callerRunId, { ...used, tried: used.tried + 1 }),
    );
    const key = `${delivery.deliveryId}:${number}`;
    const { projectId } = delivery;
    // A turn's modes are read from its thread when it starts, so a question to a thread that
    // may write runs it in plan mode until it ends. An author's own turns always write.
    const restores = to === "author" || shell.interactionMode !== "plan";
    const runId = yield* Effect.gen(function* () {
      if (shell.interactionMode !== "plan") yield* setMode(target, "plan", `${key}:plan`);
      const result = yield* threads.sendToThread({
        projectId: shell.projectId,
        commandId: CommandId.make(`factory-question:${key}`),
        threadId: target,
        messageId: FactoryThreadEffects.questionMessageId(delivery.deliveryId, number),
        text: renderQuestionPrompt({
          from: callerLabel(delivery.state, threadId),
          deliveryId: delivery.deliveryId,
          question: text,
        }),
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      });
      // Queued behind a turn that arrived meanwhile, it would start after its wait ended,
      // in whatever mode the thread then had. One that started after all goes on.
      if (result.delivery !== "started") {
        const withdrawn = yield* withdraw({ projectId, target, key, runId: result.run.id }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (withdrawn) return yield* busy;
      }
      return result.run.id;
    }).pipe(Effect.onError(() => (restores ? restore(target, key) : Effect.void)));
    yield* Ref.update(asked, (map) =>
      new Map(map).set(callerRunId, { sent: used.sent + 1, tried: used.tried + 1 }),
    );
    yield* Ref.update(waiting, (threadIds) => new Set(threadIds).add(target));
    return { projectId, callerRunId, target, key, runId, restores, afterSequence };
  });

  const ask: FactoryQuestions["Service"]["ask"] = Effect.fn("FactoryQuestions.ask")(
    function* ({ threadId, to, question }) {
      const text = question.trim();
      if (text.length === 0 || text.length > QUESTION_MAX_CHARS) {
        return yield* refuse(
          "invalid_request",
          `Ask a question of 1 to ${QUESTION_MAX_CHARS} characters.`,
        );
      }
      const from = targetLabel(to);
      const waitFor = (projectId: ProjectId, thread: ThreadId, run: RunId) =>
        threads.waitForThread({
          projectId,
          threadId: thread,
          runId: run,
          timeoutMs: ANSWER_WAIT_MS,
        });
      // Sent whole or not at all, so a call interrupted mid-send still stops and restores.
      const outcome = yield* Effect.acquireUseRelease(
        sending.withPermit(send(threadId, to, text)),
        (sent) =>
          Effect.raceFirst(
            waitFor(sent.projectId, sent.target, sent.runId).pipe(
              Effect.map((waited) => ({ type: "answer", waited, target: sent.target }) as const),
            ),
            // The asking run ending (a stop, a cancel) ends the question too, and so does another
            // turn arriving on a thread the question holds in plan mode: restored before the
            // question's run ends, the mode is the thread's own when that turn starts.
            Effect.raceFirst(
              waitFor(sent.projectId, threadId, sent.callerRunId).pipe(
                Effect.flatMap((waited) =>
                  waited.timedOut
                    ? Effect.never
                    : Effect.succeed({ type: "caller_ended" } as const),
                ),
              ),
              sent.restores
                ? arrival(sent.target, sent.afterSequence, (run) => run.id !== sent.runId).pipe(
                    Effect.as({ type: "preempted" } as const),
                  )
                : Effect.never,
            ),
          ),
        (sent, exit) =>
          (Exit.isSuccess(exit) &&
          exit.value.type === "answer" &&
          isTerminalRunStatus(exit.value.waited.run?.status)
            ? Effect.void
            : stop(sent)
          ).pipe(
            Effect.andThen(sent.restores ? restore(sent.target, sent.key) : Effect.void),
            Effect.ensuring(
              Ref.update(waiting, (threadIds) => {
                const rest = new Set(threadIds);
                rest.delete(sent.target);
                return rest;
              }),
            ),
          ),
      );
      if (outcome.type === "caller_ended") {
        return noAnswer(from, "Your run ended before the answer came.");
      }
      if (outcome.type === "preempted") {
        return noAnswer(from, `The ${from} was given other work before it answered.`);
      }
      const { target } = outcome;
      const run = outcome.waited.run;
      if (run === null || !isTerminalRunStatus(run.status)) {
        return noAnswer(
          from,
          `No answer came within ${ANSWER_WAIT_MS / 60_000} minutes; carry on without it.`,
        );
      }
      if (run.status !== "completed") {
        return noAnswer(from, `The ${from}'s turn ended ${run.status} without an answer.`);
      }
      const answer = yield* answerOf(target, run.id);
      if (answer === null) {
        return noAnswer(from, `The ${from} replied with no text.`);
      }
      return {
        answered: true as const,
        from,
        answer: answer.slice(0, ANSWER_MAX_CHARS),
        truncated: answer.length > ANSWER_MAX_CHARS,
      };
    },
    Effect.mapError((error) =>
      isRefused(error) ? error : new FactoryQuestionUnavailableError({ cause: error }),
    ),
  );

  return FactoryQuestions.of({ ask, recovered: Deferred.await(recovered) });
});

export const layer = Layer.effect(FactoryQuestions, make);
