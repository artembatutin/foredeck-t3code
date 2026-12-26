import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";

import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as Factory from "./index.ts";
import {
  authorCommits,
  drainFactory,
  drainOrchestration,
  ended,
  runReached,
  stateOf,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import { passingReview } from "./testkit/followThrough.ts";

/**
 * The owner answers a delivery blocked `owner_decision` by replying in the thread that asked: the
 * reply's own turn is the answer's, the delivery runs again at once, and its reviewers judge with
 * the reply as the delivery's `ownerAnswer`. Driven on the server's real stack.
 */

const service = Factory.FactoryService.FactoryService;

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

const QUESTIONS = ["Which crash reporter should the app use: Sentry or Bugsnag?"];
const REPLY = "Use Sentry.";

const ownerOnlyReview = {
  verdict: "pass",
  findings: [],
  acceptance: [
    {
      criterion: 1,
      requirement: "Screenshots for the required device sizes exist.",
      status: "failed",
      evidence: "No screenshot is in the repository, and only the owner can capture approved ones.",
      paths: ["export.ts"],
      owner_decision: "Add approved PNGs, or move the screenshots to an owner item of their own.",
    },
  ],
  missing_evidence: [],
};

/** The run the delivery awaits, once its provider turn has started. */
const awaitedTurn = (deliveryId: FactoryDeliveryId) =>
  Effect.gen(function* () {
    const { awaiting } = yield* stateOf(deliveryId);
    if (awaiting?.type !== "run") return assert.fail("The delivery awaits no run.");
    assert.strictEqual(yield* runReached(awaiting.runId, ["starting", ...ended]), "starting");
    yield* drainOrchestration;
    return { threadId: awaiting.threadId, runId: awaiting.runId };
  });

/** The author asks the owner and its run ends: the delivery blocks `owner_decision`. */
const authorAsks = (world: World) =>
  Effect.gen(function* () {
    const factory = yield* service;
    const author = yield* world.start;
    yield* factory.askOwner({ threadId: author.threadId, questions: QUESTIONS }).pipe(Effect.orDie);
    yield* world.endRun(author.runId, "completed");
    const blocked = yield* stateOf(author.deliveryId);
    assert.strictEqual(blocked.block?.reason, "owner_decision");
    return author;
  });

/** Turns the provider started on the thread, in order. */
const turnsOn = (world: World, threadId: ThreadId) =>
  world.provider.started.filter((turn) => turn.threadId === threadId);

describe("the owner's reply in the thread that asked", () => {
  it.live("answers the author and resumes the delivery with no answer turn of Factory's", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* authorAsks(world);
        const before = turnsOn(world, author.threadId).length;

        const reply = yield* world.ownerTurn(author.threadId, REPLY);
        yield* drainFactory;

        const resumed = yield* stateOf(author.deliveryId);
        assert.strictEqual(resumed.status, "running");
        assert.strictEqual(resumed.block, null);
        assert.strictEqual(resumed.stage, "author");
        assert.deepStrictEqual(resumed.awaiting, {
          type: "run",
          threadId: author.threadId,
          runId: reply,
        });
        assert.deepStrictEqual(resumed.ownerAnswer, { questions: QUESTIONS, answer: REPLY });
        // The owner's own turn is the only one since the block: no answer turn followed it.
        assert.strictEqual(turnsOn(world, author.threadId).length, before + 1);
        assert.strictEqual(turnsOn(world, author.threadId).at(-1)?.runId, reply);
      }),
    ),
  );

  it.live("answers a reviewer with a fresh round on the same verified commit", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* service;
        const author = yield* world.start;
        const { deliveryId, worktreePath } = author;
        yield* authorCommits(worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");
        const reviewer = yield* awaitedTurn(deliveryId);
        yield* factory
          .submitReview({ threadId: reviewer.threadId, review: ownerOnlyReview })
          .pipe(Effect.orDie);
        yield* world.endRun(reviewer.runId, "completed");
        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.block?.reason, "owner_decision");
        const before = turnsOn(world, reviewer.threadId).length;

        const answer = "The screenshots are out of scope; I moved them to their own item.";
        const reply = yield* world.ownerTurn(reviewer.threadId, answer);
        yield* drainFactory;

        const again = yield* stateOf(deliveryId);
        assert.strictEqual(again.status, "running");
        assert.strictEqual(again.stage, "review");
        assert.strictEqual(again.reviewRound, blocked.reviewRound + 1);
        assert.deepStrictEqual(again.awaiting, {
          type: "run",
          threadId: reviewer.threadId,
          runId: reply,
        });
        assert.strictEqual(again.ownerAnswer?.answer, answer);
        // Verify did not run again: the commit it verified is the one judged.
        assert.strictEqual(again.receipts.length, blocked.receipts.length);
        assert.strictEqual(turnsOn(world, reviewer.threadId).length, before + 1);

        // The reviewer judges in the owner's turn, and its review is the round's.
        yield* factory
          .submitReview({ threadId: reviewer.threadId, review: passingReview() })
          .pipe(Effect.orDie);
        yield* world.endRun(reply, "completed");
        const judged = yield* stateOf(deliveryId);
        assert.notStrictEqual(judged.status, "blocked");
        assert.strictEqual(judged.reviews.at(-1)?.round, again.reviewRound);
        assert.strictEqual(
          judged.reviews.at(-1)?.summary.headSha,
          blocked.receipts.at(-1)?.headSha,
        );
        assert.strictEqual(turnsOn(world, reviewer.threadId).length, before + 1);
      }),
    ),
  );

  it.live(
    "leaves a delivery not blocked on the owner, or blocked for another reason, as it is",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          const { deliveryId, worktreePath } = author;
          yield* authorCommits(worktreePath, "feat: add the export button");
          yield* world.endRun(author.runId, "completed");
          // Reviewing: a message on the idle author thread is not an answer to anything.
          const reviewer = yield* awaitedTurn(deliveryId);
          const reviewing = yield* stateOf(deliveryId);
          yield* world.ownerTurn(author.threadId, "Looks fine so far.");
          yield* drainFactory;
          const still = yield* stateOf(deliveryId);
          assert.strictEqual(still.status, "running");
          assert.deepStrictEqual(still.awaiting, reviewing.awaiting);
          assert.strictEqual(still.ownerAnswer, undefined);

          // Blocked because the review's run failed, after its one relaunch failed too: a reply on
          // its thread does not resume it.
          yield* world.endRun(reviewer.runId, "failed");
          const relaunched = yield* awaitedTurn(deliveryId);
          yield* world.endRun(relaunched.runId, "failed");
          const failed = yield* stateOf(deliveryId);
          assert.strictEqual(failed.status, "blocked");
          const reason = failed.block?.reason;
          assert.notStrictEqual(reason, "owner_decision");
          yield* world.ownerTurn(failed.threads.reviewer ?? reviewer.threadId, REPLY);
          yield* drainFactory;
          const after = yield* stateOf(deliveryId);
          assert.strictEqual(after.status, "blocked");
          assert.strictEqual(after.block?.reason, reason);
        }),
      ),
  );

  it.live("blocks again, naming its run, when the reply's turn fails", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* authorAsks(world);
        const reply = yield* world.ownerTurn(author.threadId, REPLY);
        yield* drainFactory;
        assert.strictEqual((yield* stateOf(author.deliveryId)).status, "running");

        yield* world.endRun(reply, "failed");
        const blocked = yield* stateOf(author.deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.deepStrictEqual(blocked.block, {
          reason: "run_ended",
          threadId: author.threadId,
          runId: reply,
          runStatus: "failed",
        });
      }),
    ),
  );
});

describe("Resume after the owner replied where Factory did not hear it", () => {
  it.live(
    "answers with the owner's thread reply and item comment, oldest first, and nobody else's",
    () =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const factory = yield* service;
            const work = yield* WorkService.WorkService;
            const author = yield* world.boot(authorAsks(world));

            // Factory is down: a server turn and the owner's reply land on the asking thread.
            const threads = yield* ThreadManagement.ThreadManagementService;
            const note = "A note the server posted, which is nobody's answer.";
            const posted = yield* threads
              .sendToThread({
                projectId: world.projectId,
                commandId: CommandId.make("server-note"),
                threadId: author.threadId,
                messageId: MessageId.make("server-note-message"),
                text: note,
                attachments: [],
                mode: "queue",
                createdBy: "system",
                creationSource: "server",
              })
              .pipe(Effect.orDie);
            yield* endTurnQuietly(world, posted.run.id);
            yield* world.ownerTurn(author.threadId, REPLY);
            const comment = "And yes: name it in the privacy declarations.";
            yield* work.addComment(owner, { ref: world.itemRef, body: comment }).pipe(Effect.orDie);

            yield* world.boot(
              Effect.gen(function* () {
                yield* factory.resume(author.deliveryId).pipe(Effect.orDie);
                yield* drainFactory;
              }),
            );
            const resumed = yield* stateOf(author.deliveryId);
            assert.deepStrictEqual(resumed.ownerAnswer, {
              questions: QUESTIONS,
              answer: `${REPLY}\n\nowner: ${comment}`,
            });
          }),
        { manualReactor: true },
      ),
  );
});

/** Ends a provider turn with Factory's reactor down, so nothing drains Factory. */
const endTurnQuietly = (world: World, runId: RunId) =>
  Effect.gen(function* () {
    assert.strictEqual(yield* runReached(runId, ["starting", ...ended]), "starting");
    yield* drainOrchestration;
    const turn =
      world.provider.started.find((candidate) => candidate.runId === runId) ??
      assert.fail(`No provider turn started run ${runId}.`);
    yield* world.provider.endTurn(turn, "completed");
    yield* runReached(runId, ended);
    yield* drainOrchestration;
  }).pipe(Effect.orDie);
