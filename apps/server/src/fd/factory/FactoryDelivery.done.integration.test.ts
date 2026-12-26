import { assert, describe, it } from "@effect/vitest";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";

import * as Factory from "./index.ts";
import type { FactoryDoneReport } from "./pipeline/state.ts";
import { needsYou } from "./snapshot.ts";
import {
  authorCommits,
  drainOrchestration,
  ended,
  runReached,
  stateOf,
  verifyCommands,
  withProject,
} from "./testkit/deliveryHarness.ts";
import { itemStatus } from "./testkit/followThrough.ts";

/**
 * An author that finds its item already done on the base branch reports it instead of committing:
 * Factory verifies the untouched branch, a reviewer checks the report, and a passing review ends
 * the delivery done with no pull request. Driven on the server's real stack, as a delivery runs.
 */

const service = Factory.FactoryService.FactoryService;

const report: FactoryDoneReport = {
  summary: "The README already documents the project, as the item asks.",
  commits: [],
  files: ["README.md"],
  tests: ["README.md"],
};

const passingReview = {
  verdict: "pass",
  findings: [],
  acceptance: [
    {
      criterion: 1,
      requirement: "The project has a README.",
      status: "verified",
      evidence: "README.md is on the base branch.",
      paths: ["README.md"],
    },
  ],
  missing_evidence: [],
};

const refusingReview = {
  verdict: "changes-required",
  findings: [
    {
      id: "not-done",
      severity: "high",
      required: true,
      file: "README.md",
      line: 1,
      detail: "The README names the project but documents nothing, so the item is not done.",
    },
  ],
  acceptance: [
    {
      criterion: 1,
      requirement: "The README documents the project.",
      status: "failed",
      evidence: "README.md holds only a heading.",
      paths: ["README.md"],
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

const submitDone = (threadId: ThreadId) =>
  Effect.flatMap(service, (factory) => factory.submitDone({ threadId, report })).pipe(Effect.orDie);

const submitReview = (threadId: ThreadId, review: unknown) =>
  Effect.flatMap(service, (factory) => factory.submitReview({ threadId, review })).pipe(
    Effect.orDie,
  );

describe("an item whose work is already on main", () => {
  it.live(
    "ends done without a pull request, with one item comment and the item done, after verify and an approving review",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          const { deliveryId } = author;
          const turnOf = (runId: RunId) =>
            world.provider.started.find((turn) => turn.runId === runId) ??
            assert.fail(`No provider turn started run ${runId}.`);
          assert.include(turnOf(author.runId).message.text, "`factory_submit_done`");

          yield* submitDone(author.threadId);
          yield* world.endRun(author.runId, "completed");

          // Verify passed on the untouched branch; the reviewer checks the report.
          const reviewer = yield* awaitedTurn(deliveryId);
          assert.notStrictEqual(reviewer.threadId, author.threadId);
          const reviewing = yield* stateOf(deliveryId);
          assert.strictEqual(reviewing.receipts.length, 1);
          assert.strictEqual(reviewing.receipts[0]?.headSha, reviewing.baseline);
          const prompt = turnOf(reviewer.runId).message.text;
          assert.include(prompt, "reports that this item is already done");
          assert.include(prompt, report.summary);

          yield* submitReview(reviewer.threadId, passingReview);
          yield* world.endRun(reviewer.runId, "completed");

          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.isNull(done.pullRequest);
          assert.deepStrictEqual(world.pullRequestCalls, []);
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          const commit = reviewing.receipts[0]?.headSha.slice(0, 7);
          assert.deepStrictEqual(
            world.commentCalls.map(({ input }) => input.body),
            [
              `Factory found the work for this item already done on its base branch. ${report.summary} Files: README.md. Tests: README.md. Verify and review passed on commit ${commit}, so Factory opened no pull request and is done with it. Factory delivery ${deliveryId}, update 1.`,
            ],
          );
        }),
      ),
  );

  it.live(
    "sends a refused report back to the author as a round, and blocks naming the review on a second refusal",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          const { deliveryId } = author;

          yield* submitDone(author.threadId);
          yield* world.endRun(author.runId, "completed");
          const reviewer = yield* awaitedTurn(deliveryId);
          yield* submitReview(reviewer.threadId, refusingReview);
          yield* world.endRun(reviewer.runId, "completed");

          // The first refusal is a review round on the author's thread; the report no longer stands.
          const round = yield* awaitedTurn(deliveryId);
          assert.strictEqual(round.threadId, author.threadId);
          const repairing = yield* stateOf(deliveryId);
          assert.strictEqual(repairing.status, "running");
          assert.strictEqual(repairing.stage, "repair");
          assert.isUndefined(repairing.doneClaim);
          assert.strictEqual(repairing.doneRefusals, 1);

          // The author reports again in that round, and the review refuses it again.
          yield* submitDone(round.threadId);
          yield* world.endRun(round.runId, "completed");
          const followUp = yield* awaitedTurn(deliveryId);
          assert.strictEqual(followUp.threadId, reviewer.threadId);
          yield* submitReview(followUp.threadId, refusingReview);
          yield* world.endRun(followUp.runId, "completed");

          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.strictEqual(blocked.block?.reason, "done_refused");
          assert.isNull(blocked.pullRequest);
          assert.strictEqual(
            needsYou(blocked),
            "The review refused the author's report that the item is already done, for the second time (1 high, 0 medium, 0 low).",
          );
          assert.notStrictEqual(yield* itemStatus(world.itemRef), "done");
        }),
      ),
  );

  it.live("refuses a report from a branch the author already changed", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* authorCommits(author.worktreePath, "feat: add the export");
        const refusal = yield* Effect.flip(
          Effect.flatMap(service, (factory) =>
            factory.submitDone({ threadId: author.threadId, report }),
          ),
        );
        assert.strictEqual(refusal._tag, "FactoryDoneRefusedError");
        assert.strictEqual(
          refusal._tag === "FactoryDoneRefusedError" ? refusal.reason : undefined,
          "branch_changed",
        );
        assert.isUndefined((yield* stateOf(author.deliveryId)).doneClaim);
      }),
    ),
  );
});
