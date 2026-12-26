/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, describe, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as Factory from "./index.ts";
import * as FactoryQuestions from "./FactoryQuestions.ts";
import { ANSWER_WAIT_MS, QUESTIONS_PER_RUN } from "./FactoryQuestions.ts";
import * as FactoryThreadEffects from "./FactoryThreadEffects.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import type { StoredFactoryDelivery } from "./persistence/FactoryDeliveryStore.ts";
import { advance } from "./pipeline/engine.ts";
import { type FactoryDeliveryState, queuedDeliveryState } from "./pipeline/state.ts";
import { coreRecovery } from "./testkit/familyThreads.ts";
import { awaitedRun, passingReview } from "./testkit/followThrough.ts";
import { driver } from "./testkit/handoff.ts";
import { type McpCaller, withEndpoint } from "./testkit/mcpEndpoint.ts";
import {
  authorCommits,
  drainOrchestration,
  ended,
  runReached,
  stateOf,
  threadProjection,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import { requireRoleModel } from "./testkit/roleModel.ts";

/**
 * `factory_ask` through the server's MCP endpoint on the real stack: who may ask whom, the
 * read-only question turn, its answer, and a delivery that never notices the question's run.
 */

const service = Factory.FactoryService.FactoryService;

/** The `skip`th run after the thread's first, once its provider turn has started. */
const questionTurn = (world: World, threadId: ThreadId, skip: number) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const found = yield* sink.stream().pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "run.created" &&
          event.payload.threadId === threadId &&
          event.payload.ordinal > 1,
      ),
      Stream.map(({ event }) => (event.type === "run.created" ? event.payload.id : undefined)),
      Stream.drop(skip),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
    const runId = found ?? assert.fail("A run event named no run.");
    // Queued behind nothing, it starts once the effect worker promotes it.
    yield* drainOrchestration;
    assert.strictEqual(yield* runReached(runId, ["starting", ...ended]), "starting");
    yield* drainOrchestration;
    const turn = world.provider.started.find((candidate) => candidate.runId === runId);
    return turn ?? assert.fail(`No provider turn started question run ${runId}.`);
  }).pipe(Effect.orDie);

/** `questionTurn`, failing at once when the call answers before any question run starts. */
const startedOrAnswered = (
  world: World,
  asking: Fiber.Fiber<{ readonly isError: boolean; readonly text: string }>,
  threadId: ThreadId,
  skip: number,
) =>
  Effect.raceFirst(
    questionTurn(world, threadId, skip),
    Fiber.join(asking).pipe(
      Effect.flatMap((answer) => Effect.die(`Answered before a question ran: ${answer.text}`)),
    ),
  );

const answerOf = (text: string) => JSON.parse(text) as Record<string, unknown>;

/** Asks through the service itself, so a test clock can run the wait out. */
const ask = (threadId: ThreadId, to: string) =>
  Effect.flatMap(Factory.FactoryQuestions.FactoryQuestions, (questions) =>
    questions.ask({ threadId, to, question: "Why is the export synchronous?" }),
  );

const modeOf = (threadId: ThreadId) =>
  Effect.map(threadProjection(threadId), ({ thread }) => thread.interactionMode);

/** Whether a Stop was asked of the run: recorded with the request, before the provider hears it. */
const stopRequested = (threadId: ThreadId, runId: RunId) =>
  Effect.map(threadProjection(threadId), ({ turnItems }) =>
    turnItems.some((item) => item.type === "run_interrupt_request" && item.runId === runId),
  );

/** Asks as `caller`, answers with `reply` (or ends the run `status`), and returns the result. */
const askAndAnswer = (
  world: World,
  caller: McpCaller,
  args: { readonly to: string; readonly target: ThreadId; readonly skip: number },
  reply: { readonly text: string } | { readonly status: "failed" | "cancelled" },
) =>
  Effect.gen(function* () {
    const asking = yield* caller
      .call("factory_ask", { to: args.to, question: "Why is the export synchronous?" })
      .pipe(Effect.forkChild);
    const turn = yield* startedOrAnswered(world, asking, args.target, args.skip);
    if ("text" in reply) yield* world.provider.say(turn, reply.text);
    yield* world.endRun(turn.runId, "text" in reply ? "completed" : reply.status);
    const answer = yield* Fiber.join(asking);
    assert.isFalse(answer.isError, answer.text);
    return { turn, answer: answerOf(answer.text) };
  });

const refusal =
  (code: string) => (answer: { readonly isError: boolean; readonly text: string }) => {
    assert.isTrue(answer.isError, answer.text);
    assert.include(answer.text, code);
  };

/** Single item, verified: the code reviewer's run is awaited. */
const inReview = (world: World) =>
  Effect.gen(function* () {
    const author = yield* world.start;
    yield* authorCommits(author.worktreePath, "feat: add the export button");
    yield* world.endRun(author.runId, "completed");
    return { author, reviewer: yield* awaitedRun(author.deliveryId) };
  });

describe("factory_ask", () => {
  it.live(
    "runs a reviewer's question as a read-only turn on the author and answers with its reply",
    () =>
      withProject(verifyCommands.passes, (world) =>
        withEndpoint(driver, (endpoint) =>
          Effect.gen(function* () {
            const { author, reviewer } = yield* inReview(world);
            const before = yield* stateOf(author.deliveryId);
            const agent = yield* endpoint.callerOn(reviewer.threadId);

            const { turn, answer } = yield* askAndAnswer(
              world,
              agent,
              { to: "author", target: author.threadId, skip: 0 },
              { text: "Because the rows fit in memory." },
            );
            assert.strictEqual(turn.runtimePolicy.interactionMode, "plan");
            assert.include(
              turn.message.text,
              `Question from the code reviewer of Factory delivery ${author.deliveryId}:`,
            );
            assert.include(turn.message.text, "Why is the export synchronous?");
            assert.include(turn.message.text, "This turn is read-only");
            assert.deepStrictEqual(answer, {
              answered: true,
              from: "author",
              answer: "Because the rows fit in memory.",
              truncated: false,
            });
            // The author thread writes again, and the delivery never saw the question's run.
            assert.strictEqual(
              (yield* threadProjection(author.threadId)).thread.interactionMode,
              "default",
            );
            const after = yield* stateOf(author.deliveryId);
            assert.deepStrictEqual(after, before);

            // A run that ends without completing answers nothing; the asking run carries on.
            const failed = yield* askAndAnswer(
              world,
              agent,
              { to: "author", target: author.threadId, skip: 1 },
              { status: "failed" },
            );
            assert.deepStrictEqual(failed.answer, {
              answered: false,
              from: "author",
              reason: "The author's turn ended failed without an answer.",
            });

            yield* Effect.flatMap(service, (factory) =>
              factory.submitReview({ threadId: reviewer.threadId, review: passingReview() }),
            ).pipe(Effect.orDie);
            yield* world.endRun(reviewer.runId, "completed");
            const reviewed = yield* stateOf(author.deliveryId);
            assert.strictEqual(reviewed.status, "pr_open");
            assert.isNull(reviewed.block);
          }),
        ),
      ),
  );

  it.live("refuses callers and targets it cannot ask, sending nothing", () =>
    withProject(verifyCommands.passes, (world) =>
      withEndpoint(driver, (endpoint) =>
        Effect.gen(function* () {
          const { author, reviewer } = yield* inReview(world);
          const reviewerAgent = yield* endpoint.callerOn(reviewer.threadId);
          const question = { question: "Why?" };
          // The author's live run is the owner's turn, not the one the delivery awaits.
          const ownerRun = yield* world.ownerTurn(author.threadId, "Rename the button.");
          const cases: ReadonlyArray<readonly [McpCaller, string, string]> = [
            [yield* endpoint.callerOn(author.threadId), "reviewer", "not_asker"],
            [reviewerAgent, "author", "target_busy"],
            [reviewerAgent, "planner", "no_target"],
            [reviewerAgent, "security", "no_target"],
            [reviewerAgent, "reviewer", "invalid_request"],
          ];
          for (const [caller, to, code] of cases) {
            refusal(code)(yield* caller.call("factory_ask", { to, ...question }));
          }
          yield* world.endRun(ownerRun, "completed");
          const { messages } = yield* threadProjection(author.threadId);
          assert.isFalse(messages.some(({ id }) => id.startsWith("factory-question-message:")));
        }),
      ),
    ),
  );

  it.live(
    "lets a project reviewer ask the code reviewer within its budget, and not a deleted one",
    () =>
      withProject(verifyCommands.passes, (world) =>
        withEndpoint(driver, (endpoint) =>
          Effect.gen(function* () {
            const settings = yield* Factory.FactorySettings.FactorySettings;
            const current = yield* settings.get(world.projectId).pipe(Effect.orDie);
            const security = {
              id: "security",
              name: "Security",
              instructions: "Check every new endpoint for auth.",
              model: null,
            };
            yield* settings
              .set(world.projectId, {
                ...current,
                pipeline: { ...current.pipeline, reviewers: [security] },
              })
              .pipe(Effect.orDie);
            const { author, reviewer: code } = yield* inReview(world);
            yield* Effect.flatMap(service, (factory) =>
              factory.submitReview({ threadId: code.threadId, review: passingReview() }),
            ).pipe(Effect.orDie);
            yield* world.endRun(code.runId, "completed");
            const pass = yield* awaitedRun(author.deliveryId);
            assert.notStrictEqual(pass.threadId, code.threadId);
            const agent = yield* endpoint.callerOn(pass.threadId);

            for (let asked = 0; asked < QUESTIONS_PER_RUN; asked += 1) {
              const { turn, answer } = yield* askAndAnswer(
                world,
                agent,
                { to: "reviewer", target: code.threadId, skip: asked },
                { text: `Answer ${asked + 1}.` },
              );
              assert.strictEqual(turn.runtimePolicy.interactionMode, "plan");
              assert.include(turn.message.text, 'Question from the project reviewer "Security"');
              assert.deepStrictEqual(answer, {
                answered: true,
                from: "code reviewer",
                answer: `Answer ${asked + 1}.`,
                truncated: false,
              });
            }
            refusal("questions_exhausted")(
              yield* agent.call("factory_ask", { to: "reviewer", question: "One more?" }),
            );

            yield* Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
              orchestrator.dispatch({
                type: "thread.delete",
                commandId: CommandId.make("delete-code-review"),
                threadId: code.threadId,
              }),
            ).pipe(Effect.orDie);
            refusal("no_target")(
              yield* agent.call("factory_ask", { to: "reviewer", question: "Still there?" }),
            );
            const state = yield* stateOf(author.deliveryId);
            assert.isNull(state.block);
            assert.deepStrictEqual(state.awaiting, {
              type: "run",
              threadId: pass.threadId,
              runId: pass.runId,
            });
          }),
        ),
      ),
  );

  it.effect("gives up after its wait, stopping the question and restoring the author", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { author, reviewer } = yield* inReview(world);
        const before = yield* stateOf(author.deliveryId);
        const asking = yield* ask(reviewer.threadId, "author").pipe(Effect.forkChild);
        const turn = yield* questionTurn(world, author.threadId, 0);
        assert.strictEqual(turn.runtimePolicy.interactionMode, "plan");

        yield* TestClock.adjust(ANSWER_WAIT_MS);
        assert.deepStrictEqual(yield* Fiber.join(asking), {
          answered: false,
          from: "author",
          reason: "No answer came within 10 minutes; carry on without it.",
        });
        assert.isTrue(yield* stopRequested(author.threadId, turn.runId));
        assert.strictEqual(yield* modeOf(author.threadId), "default");

        // A reply that comes late is nobody's answer, and the delivery never saw the run.
        yield* world.provider.say(turn, "Because the rows fit in memory.");
        yield* world.endRun(turn.runId, "cancelled");
        assert.deepStrictEqual(yield* stateOf(author.deliveryId), before);
      }),
    ),
  );

  it.live("after a restart stops what continues a cut question, then sets the author back", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { author } = yield* inReview(world);
        // A question as a server dying under it leaves it: no `ask` is left to end or restore it.
        const threads = yield* ThreadManagement.ThreadManagementService;
        yield* threads
          .dispatch({
            type: "thread.interaction-mode.set",
            commandId: CommandId.make("cut-question-mode"),
            threadId: author.threadId,
            interactionMode: "plan",
          })
          .pipe(Effect.orDie);
        const cut = yield* threads
          .sendToThread({
            projectId: world.projectId,
            commandId: CommandId.make("cut-question"),
            threadId: author.threadId,
            messageId: FactoryThreadEffects.questionMessageId(author.deliveryId, "1"),
            text: "Why is the export synchronous?",
            attachments: [],
            mode: "queue",
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.orDie);
        yield* drainOrchestration;
        // The thread's second provider turn: core continues only a run whose turn was running.
        yield* Effect.flatMap(EventSink.EventSinkV2, (sink) =>
          sink.stream().pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "provider-turn.updated" &&
                event.threadId === author.threadId &&
                event.payload.status === "running",
            ),
            Stream.drop(1),
            Stream.runHead,
          ),
        ).pipe(Effect.orDie);
        const recovery = yield* coreRecovery;
        yield* recovery.prepareForShutdown;
        yield* recovery.reconcile("shutdown");

        yield* world.rebuild(
          Effect.gen(function* () {
            // Core continues the cut run while its thread is still in plan mode.
            yield* drainOrchestration;
            yield* Effect.flatMap(
              Factory.FactoryQuestions.FactoryQuestions,
              (questions) => questions.recovered,
            );
            const { thread, runs } = yield* threadProjection(author.threadId);
            const continued = runs.find((run) => run.restartContinuationOfRunId === cut.run.id);
            if (continued === undefined) return assert.fail("Core continued no cut question.");
            assert.isTrue(yield* stopRequested(author.threadId, continued.id));
            assert.strictEqual(continued.status, "interrupted");
            assert.strictEqual(thread.interactionMode, "default");
            // Whatever of the question reached the provider did so able only to read.
            const turns = world.provider.started.filter(
              ({ runId }) => runId === cut.run.id || runId === continued.id,
            );
            assert.isTrue(
              turns.every(({ runtimePolicy }) => runtimePolicy.interactionMode === "plan"),
            );
          }),
          { orchestration: true },
        );
      }),
    ),
  );

  // Live: the question's Stop is among the effects the reviewer's end drains, and under a test
  // clock that drain does not return.
  it.live("ends a question when the asking run is stopped on its thread", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { author, reviewer } = yield* inReview(world);
        const asking = yield* ask(reviewer.threadId, "author").pipe(Effect.forkChild);
        const turn = yield* questionTurn(world, author.threadId, 0);

        // The thread's own Stop, not a delivery cancel, whose sweep would stop the question too.
        yield* Effect.flatMap(ThreadManagement.ThreadManagementService, (threads) =>
          threads.interruptThread({
            projectId: world.projectId,
            commandId: CommandId.make("stop-the-reviewer"),
            threadId: reviewer.threadId,
            runId: reviewer.runId,
          }),
        ).pipe(Effect.orDie);
        yield* world.endRun(reviewer.runId, "cancelled");

        assert.deepStrictEqual(yield* Fiber.join(asking), {
          answered: false,
          from: "author",
          reason: "Your run ended before the answer came.",
        });
        assert.isTrue(yield* stopRequested(author.threadId, turn.runId));
        assert.strictEqual(yield* modeOf(author.threadId), "default");
        yield* world.endRun(turn.runId, "cancelled");
      }),
    ),
  );

  it.effect("ends a question another turn queues behind, which then starts able to write", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { author, reviewer } = yield* inReview(world);
        const asking = yield* ask(reviewer.threadId, "author").pipe(Effect.forkChild);
        const turn = yield* questionTurn(world, author.threadId, 0);

        const queued = yield* Effect.flatMap(ThreadManagement.ThreadManagementService, (threads) =>
          threads.sendToThread({
            projectId: world.projectId,
            commandId: CommandId.make("owner-queued"),
            threadId: author.threadId,
            messageId: MessageId.make("owner-queued-message"),
            text: "Rename the button.",
            attachments: [],
            mode: "queue",
            createdBy: "user",
            creationSource: "web",
          }),
        ).pipe(Effect.orDie);
        assert.strictEqual(queued.delivery, "queued");

        assert.deepStrictEqual(yield* Fiber.join(asking), {
          answered: false,
          from: "author",
          reason: "The author was given other work before it answered.",
        });
        // Restored while the question's run is still ending, so before the queued turn starts.
        assert.strictEqual(yield* modeOf(author.threadId), "default");
        assert.isTrue(yield* stopRequested(author.threadId, turn.runId));
        yield* world.endRun(turn.runId, "cancelled");
        yield* drainOrchestration;
        const next = world.provider.started.find(({ runId }) => runId === queued.run.id);
        assert.strictEqual(next?.runtimePolicy.interactionMode, "default");
        yield* world.endRun(queued.run.id, "completed");
      }),
    ),
  );

  it.live("interrupts a question when its delivery is cancelled", () =>
    withProject(verifyCommands.passes, (world) =>
      withEndpoint(driver, (endpoint) =>
        Effect.gen(function* () {
          const { author, reviewer } = yield* inReview(world);
          const agent = yield* endpoint.callerOn(reviewer.threadId);
          const asking = yield* agent
            .call("factory_ask", { to: "author", question: "Why?" })
            .pipe(Effect.forkChild);
          const turn = yield* startedOrAnswered(world, asking, author.threadId, 0);

          yield* Effect.flatMap(service, (factory) => factory.cancel(author.deliveryId)).pipe(
            Effect.orDie,
          );
          yield* drainOrchestration;
          assert.isTrue(
            world.provider.interrupted.some(
              ({ providerTurnId }) => providerTurnId === `provider-turn:${turn.attemptId}`,
            ),
          );
          yield* world.endRun(turn.runId, "cancelled");
          const answer = answerOf((yield* Fiber.join(asking)).text);
          assert.strictEqual(answer["answered"], false);
          assert.strictEqual(
            (yield* threadProjection(author.threadId)).thread.interactionMode,
            "default",
          );
        }),
      ),
    ),
  );
});

/**
 * Orderings the real stack offers no place to arrange: a turn that arrives between the idle check
 * and the send, and a send that fails. Core's thread services are fakes here.
 */
describe("a factory_ask question that does not start", () => {
  const deliveryId = FactoryDeliveryId.make("fd-aaaaaa");
  const projectId = ProjectId.make("project-alpha");
  const author = ThreadId.make("thread-author");
  const planner = ThreadId.make("thread-planner");
  const authorRun = RunId.make("run-author");
  const state: FactoryDeliveryState = {
    ...advance(
      advance(queuedDeliveryState({ branch: "fd/export", baseRef: "main" }), { type: "start" })
        .delivery,
      {
        type: "thread.launched",
        effectId: 1,
        threadId: author,
        runId: authorRun,
        worktreePath: "/tmp/fd-export",
        baseline: "a".repeat(40),
      },
    ).delivery,
    threads: { author, planner },
  };

  interface Fake {
    readonly runs: Array<{ readonly id: RunId; status: string; readonly userMessageId: string }>;
    readonly commands: Array<string>;
    mode: "default" | "plan";
    delivery: "started" | "queued";
    sendFails: boolean;
  }

  const fakes = (fake: Fake) =>
    Layer.mergeAll(
      Layer.mock(FactoryDeliveryStore.FactoryDeliveryStore)({
        listActive: () =>
          Effect.succeed([
            { deliveryId, projectId, parentId: null, state } as StoredFactoryDelivery,
          ]),
      }),
      Layer.mock(FactoryThreadEffects.FactoryThreadEffects)({
        requireRoleModel,
        liveRun: () => Effect.succeed(authorRun),
        prepareReviewedTurn: () => Effect.void,
        checkThreadHostPolicy: () => Effect.void,
      }),
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadShell: ((id: ThreadId) =>
          Effect.sync(() => ({
            id,
            projectId,
            deletedAt: null,
            archivedAt: null,
            interactionMode: fake.mode,
          }))) as unknown as ProjectionStore.ProjectionStoreV2["Service"]["getThreadShell"],
        getThreadRecords: ((id: ThreadId, fields: ReadonlyArray<string>) =>
          Effect.sync(() => ({
            thread: { id, deletedAt: null },
            runs: id === planner ? fake.runs : [],
            messages: fields.includes("messages") ? [{ text: "Because it must." }] : [],
          }))) as unknown as ProjectionStore.ProjectionStoreV2["Service"]["getThreadRecords"],
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadEventSequence: () => Effect.succeed(0),
        streamStoredEventsFrom: () => Stream.never,
        dispatch: ((command: { readonly type: string; readonly [key: string]: unknown }) =>
          Effect.sync(() => {
            if (command.type === "thread.interaction-mode.set") {
              fake.mode = command["interactionMode"] === "plan" ? "plan" : "default";
              fake.commands.push(fake.mode);
            }
            if (command.type === "queued-run.cancel") {
              fake.runs.find(({ id }) => id === command["runId"])!.status = "cancelled";
              fake.commands.push("withdraw");
            }
            return {};
          })) as unknown as ThreadManagement.ThreadManagementService["Service"]["dispatch"],
        sendToThread: ((input: ThreadManagement.ThreadManagementSendInput) =>
          Effect.suspend(() => {
            fake.commands.push("send");
            if (fake.sendFails) {
              return Effect.fail(
                new ThreadManagement.ThreadManagementThreadNotFoundError({
                  projectId,
                  threadId: input.threadId,
                }),
              );
            }
            const run = {
              id: RunId.make(`run:${input.messageId}`),
              status: fake.delivery === "started" ? "running" : "queued",
              userMessageId: input.messageId,
            };
            fake.runs.push(run);
            return Effect.succeed({ run, delivery: fake.delivery });
          })) as unknown as ThreadManagement.ThreadManagementService["Service"]["sendToThread"],
        // The asking run never ends; a question's run answers at once.
        waitForThread: ((input: { readonly threadId: ThreadId; readonly runId: RunId }) =>
          input.threadId === author
            ? Effect.never
            : Effect.sync(() => {
                const run = fake.runs.find(({ id }) => id === input.runId)!;
                run.status = "completed";
                return { threadId: input.threadId, run, timedOut: false };
              })) as unknown as ThreadManagement.ThreadManagementService["Service"]["waitForThread"],
      }),
    );

  const asked = Effect.flatMap(FactoryQuestions.FactoryQuestions, (questions) =>
    questions.ask({ threadId: author, to: "planner", question: "Why?" }),
  );
  const refusedAs = (reason: string) =>
    Effect.map(Effect.flip(asked), (error) =>
      assert.strictEqual(
        error._tag === "FactoryQuestionRefusedError" ? error.reason : error._tag,
        reason,
      ),
    );

  it.effect("leaves the thread's mode and the run's budget as they were", () => {
    const fake: Fake = {
      runs: [],
      commands: [],
      mode: "default",
      delivery: "started",
      sendFails: false,
    };
    return Effect.gen(function* () {
      // A turn waiting on a request, or queued behind a held queue, is as busy as a running one.
      for (const status of ["waiting", "queued"]) {
        fake.runs.push({ id: RunId.make(`run-${status}`), status, userMessageId: "owner" });
        yield* refusedAs("target_busy");
        fake.runs.length = 0;
      }
      assert.deepStrictEqual(fake.commands, []);

      // Queued behind a turn that arrived after the idle check: withdrawn, not waited for.
      fake.delivery = "queued";
      yield* refusedAs("target_busy");
      assert.deepStrictEqual(fake.commands.splice(0), ["plan", "send", "withdraw", "default"]);
      fake.runs.length = 0;

      fake.delivery = "started";
      fake.sendFails = true;
      yield* refusedAs("FactoryQuestionUnavailableError");
      assert.deepStrictEqual(fake.commands.splice(0), ["plan", "send", "default"]);
      fake.sendFails = false;

      // None of those was asked, so the run still has every question.
      for (let sent = 0; sent < QUESTIONS_PER_RUN; sent += 1) {
        assert.strictEqual((yield* asked).answered, true);
        assert.deepStrictEqual(fake.commands.splice(0), ["plan", "send", "default"]);
      }
      yield* refusedAs("questions_exhausted");
    }).pipe(Effect.provide(FactoryQuestions.layer.pipe(Layer.provide(fakes(fake)))));
  });
});
