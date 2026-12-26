import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";

import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as Factory from "./index.ts";
import { needsYou } from "./snapshot.ts";
import {
  authorCommits,
  drainFactory,
  drainOrchestration,
  ended,
  runReached,
  stateOf,
  verifyCommands,
  withProject,
} from "./testkit/deliveryHarness.ts";

/**
 * A delivery that only its owner can take further asks once, blocks `owner_decision` with the
 * questions, and goes on with the owner's comment on the item after Resume. Driven on the server's
 * real stack with the real Markdown Work source.
 */

const service = Factory.FactoryService.FactoryService;

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

const QUESTIONS = [
  "Which crash reporter should the app use: Sentry or Bugsnag?",
  "May the privacy declarations change to name it?",
];
const ANSWER = "Use Sentry, and yes: update the privacy declarations to name it.";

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

const submitReview = (threadId: ThreadId, review: unknown) =>
  Effect.flatMap(service, (factory) => factory.submitReview({ threadId, review })).pipe(
    Effect.orDie,
  );

describe("a delivery only its owner can take further", () => {
  it.live(
    "blocks once with the author's questions, and Resume sends the owner's comment to the author",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const factory = yield* service;
          const work = yield* WorkService.WorkService;
          const author = yield* world.start;
          const { deliveryId } = author;
          const turnOf = (runId: RunId) =>
            world.provider.started.find((turn) => turn.runId === runId) ??
            assert.fail(`No provider turn started run ${runId}.`);
          assert.include(turnOf(author.runId).message.text, "`factory_ask_owner`");

          // The author commits nothing and asks; its run's end blocks with no fix-commit turn.
          yield* factory
            .askOwner({ threadId: author.threadId, questions: QUESTIONS })
            .pipe(Effect.orDie);
          yield* world.endRun(author.runId, "completed");
          yield* drainFactory;
          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.deepStrictEqual(blocked.block, {
            reason: "owner_decision",
            role: "author",
            threadId: author.threadId,
            questions: QUESTIONS,
          });
          assert.strictEqual(blocked.fixCommitTurns, 0);
          assert.strictEqual(world.provider.started.length, 1);
          assert.strictEqual(
            needsYou(blocked),
            [
              "The author needs your decision to go on:",
              ...QUESTIONS.map((question) => `- ${question}`),
              "Reply in the author's thread to answer, or comment on the item and Resume.",
            ].join("\n"),
          );
          // The item's blocked comment carries the questions, so the owner sees them there.
          const posted = world.commentCalls.map(({ input }) => input.body).join("\n");
          for (const question of QUESTIONS) assert.include(posted, question);

          // The owner answers on the item and resumes: the author's next turn carries it.
          yield* work.addComment(owner, { ref: world.itemRef, body: ANSWER }).pipe(Effect.orDie);
          yield* factory.resume(deliveryId).pipe(Effect.orDie);
          yield* drainFactory;
          const answered = yield* awaitedTurn(deliveryId);
          assert.strictEqual(answered.threadId, author.threadId);
          const text = turnOf(answered.runId).message.text;
          assert.include(text, ANSWER);
          for (const question of QUESTIONS) assert.include(text, question);
          const resumed = yield* stateOf(deliveryId);
          assert.strictEqual(resumed.stage, "author");
          assert.strictEqual(resumed.receipts.length, 0);
        }),
      ),
  );

  it.live(
    "blocks a review whose only unmet criterion is the owner's, and Resume re-reviews without verify",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const factory = yield* service;
          const work = yield* WorkService.WorkService;
          const author = yield* world.start;
          const { deliveryId, worktreePath } = author;
          const turnOf = (runId: RunId) =>
            world.provider.started.find((turn) => turn.runId === runId) ??
            assert.fail(`No provider turn started run ${runId}.`);
          yield* authorCommits(worktreePath, "feat: add the export button");
          yield* world.endRun(author.runId, "completed");

          const reviewer = yield* awaitedTurn(deliveryId);
          assert.include(turnOf(reviewer.runId).message.text, "`owner_decision`");
          yield* submitReview(reviewer.threadId, ownerOnlyReview);
          yield* world.endRun(reviewer.runId, "completed");
          yield* drainFactory;
          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.strictEqual(blocked.block?.reason, "owner_decision");
          // No repair round went to the author.
          assert.strictEqual(blocked.rounds.review, 0);
          assert.include(needsYou(blocked) ?? "", "move the screenshots to an owner item");

          yield* work
            .addComment(owner, {
              ref: world.itemRef,
              body: "The screenshots are out of scope here; I moved them to their own item.",
            })
            .pipe(Effect.orDie);
          yield* factory.resume(deliveryId).pipe(Effect.orDie);
          yield* drainFactory;
          const again = yield* awaitedTurn(deliveryId);
          assert.strictEqual(again.threadId, reviewer.threadId);
          assert.include(
            turnOf(again.runId).message.text,
            "The screenshots are out of scope here; I moved them to their own item.",
          );
          const resumed = yield* stateOf(deliveryId);
          assert.strictEqual(resumed.stage, "review");
          // Verify finished before the block and the commit is the same: it did not run again.
          assert.strictEqual(resumed.receipts.length, blocked.receipts.length);
        }),
      ),
  );
});
