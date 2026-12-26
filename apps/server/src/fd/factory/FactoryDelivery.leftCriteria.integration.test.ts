import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";

import { type WorkActor, WorkService } from "../work-management/index.ts";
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

const realClient = "One pass in the real web client shows the export button works.";
const mobile = "The pull request says whether mobile rows get the export too.";

/** The item's description: one criterion for review, one for the owner, one for the body. */
const itemBody = [
  "Users can export the current table as CSV.",
  "",
  "## Done when",
  "",
  "- Tests show the export writes a header row before any record.",
  `- ${realClient}`,
  `- ${mobile}`,
  "",
  "## After it ships",
  "",
  "- Nothing here is a criterion.",
].join("\n");

const testedCriterion = {
  criterion: 1,
  requirement: "Tests show the export writes a header row before any record.",
  status: "verified",
  evidence: "The export writes its header row first.",
  paths: ["export.ts"],
};

const realClientPass = "The author reports a real web client pass: the export button downloads.";
const mobileNote = "Mobile is not covered by this change; a follow-up item tracks it.";

/** A passing review that keeps each criterion in the class the delivery gave it. */
const passingWithLeftCriteria = {
  verdict: "pass",
  findings: [],
  acceptance: [
    testedCriterion,
    {
      criterion: 2,
      requirement: realClient,
      status: "untested",
      evidence: realClientPass,
      paths: [],
      checked_at: "owner",
    },
    {
      criterion: 3,
      requirement: mobile,
      status: "untested",
      evidence: mobileNote,
      paths: [],
      checked_at: "pull_request",
    },
  ],
  missing_evidence: [],
};

const service = Factory.FactoryService.FactoryService;
const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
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

describe("Factory criteria classed when the delivery starts", () => {
  it.live(
    "a passing review with an unverified real-client criterion opens the pull request and leaves it for the owner",
    () =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const author = yield* world.start;
            const { deliveryId, worktreePath } = author;
            const turnText = (runId: string) =>
              world.provider.started.find((turn) => turn.runId === runId)?.message.text ?? "";

            // The author learns at start which criteria the pull request and the owner check.
            const authorText = turnText(author.runId);
            assert.include(
              authorText,
              "Checked in review; each blocks until tests or the code show it:\n1. Tests show the export writes a header row before any record.",
            );
            assert.include(authorText, `the reviewer takes it into the body:\n3. ${mobile}`);
            assert.include(authorText, `such as a real-client pass:\n2. ${realClient}`);

            // An edit after the start reclasses nothing.
            yield* Effect.gen(function* () {
              const work = yield* WorkService.WorkService;
              const current = yield* work.getItem(owner, { ref: world.itemRef });
              yield* work.updateItem(owner, {
                ref: world.itemRef,
                body: "Users can export CSV.",
                expectedRevision: current.revision ?? assert.fail("No revision."),
              });
            }).pipe(Effect.orDie);

            yield* authorCommits(worktreePath, "feat: add the export button");
            yield* world.endRun(author.runId, "completed");

            const reviewer = yield* awaitedTurn(deliveryId);
            const reviewText = turnText(reviewer.runId);
            assert.include(
              reviewText,
              'Checked in review ("review"); each blocks the commit until verified:\n1. Tests show the export writes a header row before any record.',
            );
            assert.include(
              reviewText,
              `Put in \`evidence\` what the author reported for each:\n2. ${realClient}`,
            );
            assert.include(
              reviewText,
              `ask it with \`factory_ask\` when its commits do not say):\n3. ${mobile}`,
            );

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
                `Factory approved commit ${approved.slice(0, 7)} for this item after verify and review and opened pull request #${fakePullRequest.number} ${fakePullRequest.url}. Left for you to check: criterion 2 (${realClient.slice(0, -1)}): ${realClientPass} Factory delivery ${deliveryId}, update 1.`,
              ],
            );
          }),
        { itemBody },
      ),
  );

  it.live("refuses a review that leaves a criterion classed for review to the owner", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          const { deliveryId, worktreePath } = author;
          yield* authorCommits(worktreePath, "feat: add the export button");
          yield* world.endRun(author.runId, "completed");

          const reviewer = yield* awaitedTurn(deliveryId);
          const refused = yield* Effect.flatMap(service, (factory) =>
            factory.submitReview({
              threadId: reviewer.threadId,
              review: {
                ...passingWithLeftCriteria,
                acceptance: [
                  {
                    ...testedCriterion,
                    status: "untested",
                    evidence: "The author reports it works.",
                    paths: [],
                    checked_at: "owner",
                  },
                  ...passingWithLeftCriteria.acceptance.slice(1),
                ],
              },
            }),
          ).pipe(Effect.flip);
          assert.strictEqual(refused._tag, "FactoryReviewInvalidError");
          assert.include(
            refused.message,
            'Criterion 1 is classed "review" for this delivery since it started; set its checked_at to "review".',
          );
          assert.deepStrictEqual(world.pullRequestCalls, []);
        }),
      { itemBody },
    ),
  );

  it.live("an unverified criterion classed for review still blocks a passing verdict", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          const { deliveryId, worktreePath } = author;
          yield* authorCommits(worktreePath, "feat: add the export button");
          yield* world.endRun(author.runId, "completed");

          const reviewer = yield* awaitedTurn(deliveryId);
          const judged = yield* submitReview(reviewer.threadId, {
            ...passingWithLeftCriteria,
            acceptance: [
              { ...testedCriterion, status: "untested", evidence: "No test covers it." },
              ...passingWithLeftCriteria.acceptance.slice(1),
            ],
          });
          assert.isTrue(judged.review.summary.blocking);
          yield* world.endRun(reviewer.runId, "completed");

          const state = yield* stateOf(deliveryId);
          assert.strictEqual(state.status, "running");
          assert.strictEqual(state.stage, "repair");
          assert.deepStrictEqual(world.pullRequestCalls, []);
        }),
      { itemBody },
    ),
  );

  it.live("a test criterion that mentions the pull request stays in review and blocks", () => {
    const failedPush = "Server tests show a failed push leaves the pull request unopened.";
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          const { deliveryId, worktreePath } = author;
          yield* authorCommits(worktreePath, "feat: add the export button");
          yield* world.endRun(author.runId, "completed");

          const reviewer = yield* awaitedTurn(deliveryId);
          const reviewText =
            world.provider.started.find((turn) => turn.runId === reviewer.runId)?.message.text ??
            "";
          assert.include(
            reviewText,
            `Checked in review ("review"); each blocks the commit until verified:\n1. ${failedPush}`,
          );
          const judged = yield* submitReview(reviewer.threadId, {
            verdict: "pass",
            findings: [],
            acceptance: [
              {
                criterion: 1,
                requirement: failedPush,
                status: "untested",
                evidence: "No server test covers a failed push.",
                paths: [],
              },
            ],
            missing_evidence: [],
          });
          assert.isTrue(judged.review.summary.blocking);
          yield* world.endRun(reviewer.runId, "completed");

          const state = yield* stateOf(deliveryId);
          assert.strictEqual(state.stage, "repair");
          assert.deepStrictEqual(world.pullRequestCalls, []);
        }),
      { itemBody: `Pushes can fail.\n\n## Done when\n\n- ${failedPush}\n` },
    );
  });
});
