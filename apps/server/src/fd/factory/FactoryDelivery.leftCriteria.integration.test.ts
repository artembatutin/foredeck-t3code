import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";

import * as Factory from "./index.ts";
import {
  authorCommits,
  drainOrchestration,
  ended,
  fakePullRequest,
  runReached,
  stateOf,
  verifyCommands,
  withProject,
} from "./testkit/deliveryHarness.ts";

const testedCriterion = {
  criterion: 1,
  requirement: "The export writes a header row before any record.",
  status: "verified",
  evidence: "The export writes its header row first.",
  paths: ["export.ts"],
};

const realClientPass = "The author reports a real web client pass: the export button downloads.";
const mobileNote = "Mobile is not covered by this change; a follow-up item tracks it.";

/** A passing review that leaves a real-client pass to the owner and a note to the pull request. */
const passingWithLeftCriteria = {
  verdict: "pass",
  findings: [],
  acceptance: [
    testedCriterion,
    {
      criterion: 2,
      requirement: "One pass in the real web client shows the export button works.",
      status: "untested",
      evidence: realClientPass,
      paths: [],
      checked_at: "owner",
    },
    {
      criterion: 3,
      requirement: "The pull request says whether mobile is covered.",
      status: "untested",
      evidence: mobileNote,
      paths: [],
      checked_at: "pull_request",
    },
  ],
  missing_evidence: [],
};

const service = Factory.FactoryService.FactoryService;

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

describe("Factory criteria review leaves to the pull request or the owner", () => {
  it.live(
    "a passing review with an unverified real-client criterion opens the pull request and leaves it for the owner",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          const { deliveryId, worktreePath } = author;
          yield* authorCommits(worktreePath, "feat: add the export button");
          yield* world.endRun(author.runId, "completed");

          const reviewer = yield* awaitedTurn(deliveryId);
          const judged = yield* submitReview(reviewer.threadId, passingWithLeftCriteria);
          assert.isFalse(judged.review.summary.blocking);
          yield* world.endRun(reviewer.runId, "completed");

          const state = yield* stateOf(deliveryId);
          assert.strictEqual(state.status, "pr_open");
          assert.strictEqual(state.stage, "pr");
          assert.isNull(state.block);
          assert.deepStrictEqual(
            state.reviews.at(-1)?.details?.criteria.map(({ criterion, leftFor }) => ({
              criterion,
              leftFor,
            })),
            [
              { criterion: 2, leftFor: "owner" },
              { criterion: 3, leftFor: "pull_request" },
            ],
          );

          // The pull request stage wrote the note into the body and found it there.
          assert.strictEqual(world.pullRequestCalls.length, 1);
          const body = world.pullRequestCalls[0]?.input.prBody ?? assert.fail("No body.");
          assert.include(body, `   - Checked in this pull request:\n     3. ${mobileNote}`);
          assert.include(body, `   - Left for you to check:\n     2. ${realClientPass}`);

          // The item's note says what is left for the owner, with the author's evidence.
          const approved = state.receipts.at(-1)?.headSha ?? assert.fail("No receipt.");
          assert.deepStrictEqual(
            world.commentCalls.map(({ input }) => input.body),
            [
              `Factory approved commit ${approved.slice(0, 7)} for this item after verify and review and opened pull request #${fakePullRequest.number} ${fakePullRequest.url}. Left for you to check: criterion 2 (One pass in the real web client shows the export button works): ${realClientPass} Factory delivery ${deliveryId}, update 1.`,
            ],
          );
        }),
      ),
  );

  it.live("an unverified criterion review checks still blocks a passing verdict", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        const { deliveryId, worktreePath } = author;
        yield* authorCommits(worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");

        const reviewer = yield* awaitedTurn(deliveryId);
        const judged = yield* submitReview(reviewer.threadId, {
          ...passingWithLeftCriteria,
          acceptance: [
            {
              ...testedCriterion,
              status: "untested",
              evidence: "No test exercises the header row.",
              checked_at: "review",
            },
          ],
        });
        assert.isTrue(judged.review.summary.blocking);
        yield* world.endRun(reviewer.runId, "completed");

        const state = yield* stateOf(deliveryId);
        assert.strictEqual(state.status, "running");
        assert.strictEqual(state.stage, "repair");
        assert.deepStrictEqual(world.pullRequestCalls, []);
      }),
    ),
  );
});
