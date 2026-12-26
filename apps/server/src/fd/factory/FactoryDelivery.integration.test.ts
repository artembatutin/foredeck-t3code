import { assert, describe, it } from "@effect/vitest";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProviderRuntimeRecoveryService from "../../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as FactoryStageRunStore from "./persistence/FactoryStageRunStore.ts";
import { isTerminalRunStatus } from "./pipeline/state.ts";

import {
  authorCommits,
  drainFactory,
  drainOrchestration,
  ended,
  git,
  runReached,
  stateOf,
  threadProjection,
  verifyCommands,
  withProject,
} from "./testkit/deliveryHarness.ts";
import {
  answersTo,
  approvalAsked,
  awaitedRun,
  passingReview,
  pendingRequestOn,
} from "./testkit/followThrough.ts";

/**
 * Waits until the provider's running turn on the thread (of `runId` when given) is stored, as core
 * recovery reads it.
 */
const providerTurnRunning = (threadId: ThreadId, runId?: RunId) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    sink.stream().pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "provider-turn.updated" &&
          event.threadId === threadId &&
          (runId === undefined || event.runId === runId) &&
          event.payload.status === "running",
      ),
      Stream.runHead,
    ),
  ).pipe(Effect.orDie);

/** Core's runtime recovery, over the server's stores: its shutdown and startup reconciles. */
const coreRecovery = Effect.service(
  ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService,
).pipe(
  Effect.provide(ProviderRuntimeRecoveryService.layer.pipe(Layer.provide(EffectOutbox.layer))),
);

/** The restart continuation core's outbox holds for the run, by its status; none if it holds none. */
const restartIntent = (runId: string) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql<{ readonly status: string }>`
      SELECT status FROM orchestration_v2_effect_outbox
      WHERE effect_id = ${`effect:restart-continuation:${runId}`}
        AND effect_type = 'provider-runtime.continue'
    `.pipe(Effect.map((rows) => rows.map(({ status }) => status))),
  ).pipe(Effect.orDie);

describe("Factory single-item delivery", () => {
  it.live("launches the author on a new worktree, verifies, reviews and approves it", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        const path = yield* Path.Path;

        // The author thread works on the delivery branch in a new worktree under T3 home.
        const before = yield* stateOf(author.deliveryId);
        const thread = (yield* threadProjection(author.threadId)).thread;
        assert.strictEqual(thread.worktreePath, author.worktreePath);
        assert.strictEqual(thread.branch, before.branch);
        assert.isTrue(author.worktreePath.startsWith(path.join(world.t3Home, "worktrees")));
        assert.strictEqual(
          yield* git(author.worktreePath, ["branch", "--show-current"]),
          before.branch,
        );
        assert.strictEqual(before.baseline, yield* git(world.root, ["rev-parse", "HEAD"]));
        const [turn] = world.provider.started;
        assert.strictEqual(world.provider.started.length, 1);
        assert.strictEqual(turn?.runId, author.runId);
        assert.strictEqual(turn?.runtimePolicy.cwd, author.worktreePath);
        assert.include(turn?.message.text ?? "", world.itemTitle);

        yield* authorCommits(author.worktreePath, "feat: add the export button");
        assert.strictEqual(yield* world.endRun(author.runId, "completed"), "completed");

        // Verified, so the review began: a reviewer thread works on the same worktree.
        const state = yield* stateOf(author.deliveryId);
        assert.strictEqual(state.status, "running");
        assert.strictEqual(state.stage, "review");
        assert.isNull(state.block);
        const receipt = state.receipts.at(-1);
        assert.strictEqual(state.receipts.length, 1);
        assert.strictEqual(receipt?.code, 0);
        assert.isFalse(receipt?.timedOut);
        assert.strictEqual(
          receipt?.headSha,
          yield* git(author.worktreePath, ["rev-parse", "HEAD"]),
        );
        assert.strictEqual(
          receipt?.tree,
          yield* git(author.worktreePath, ["rev-parse", "HEAD^{tree}"]),
        );

        // Evidence lives under T3 home; the repository and its worktree are untouched by it.
        const evidence = world.evidenceDir(author.deliveryId);
        assert.strictEqual(receipt?.logPath, path.join(evidence, "verify-1.log"));
        const fileSystem = yield* FileSystem.FileSystem;
        assert.include(
          yield* fileSystem.readFileString(path.join(evidence, "verify-1.log")),
          "checks passed",
        );
        assert.deepStrictEqual(
          JSON.parse(yield* fileSystem.readFileString(path.join(evidence, "verify-1.json"))),
          receipt,
        );
        assert.strictEqual(
          yield* git(world.root, ["status", "--porcelain=v1", "--untracked-files=all"]),
          world.rootStatus,
        );
        assert.strictEqual(world.rootStatus, "");
        assert.strictEqual(
          yield* git(author.worktreePath, ["status", "--porcelain=v1", "--untracked-files=all"]),
          "",
        );

        // The reviewer is a separate thread in plan mode, prompted with the verified commit.
        const { awaiting } = state;
        if (awaiting?.type !== "run") return assert.fail("The reviewer launch recorded no run.");
        assert.strictEqual(state.threads.reviewer, awaiting.threadId);
        assert.notStrictEqual(awaiting.threadId, author.threadId);
        assert.strictEqual(yield* runReached(awaiting.runId, ["starting", ...ended]), "starting");
        yield* drainOrchestration;
        assert.strictEqual(world.provider.started.length, 2);
        const review = world.provider.started[1];
        assert.strictEqual(review?.threadId, awaiting.threadId);
        assert.strictEqual(review?.runtimePolicy.cwd, author.worktreePath);
        assert.strictEqual(review?.runtimePolicy.interactionMode, "plan");
        assert.include(review?.message.text ?? "", `${state.baseline}..${receipt?.headSha}`);
        assert.include(review?.message.text ?? "", "factory_submit_review");

        // This provider has no t3 tools: its review arrives in the run's last message.
        if (review === undefined) return;
        yield* world.provider.say(
          review,
          `Reviewed.\n\n\`\`\`json\n${JSON.stringify({
            verdict: "pass",
            findings: [],
            acceptance: [
              {
                criterion: 1,
                requirement: "The export module is committed.",
                status: "verified",
                evidence: "The export module is committed.",
                paths: ["export.ts"],
              },
            ],
            missing_evidence: [],
          })}\n\`\`\``,
        );
        assert.strictEqual(yield* world.endRun(awaiting.runId, "completed"), "completed");

        // Accepted from the fallback, then approved: the approval names the task the start stored.
        // FactoryDelivery.pr.integration.test.ts covers the pull request that follows.
        const reviewed = yield* stateOf(author.deliveryId);
        assert.strictEqual(reviewed.stage, "pr");
        assert.strictEqual(reviewed.status, "pr_open");
        assert.isNull(reviewed.block);
        assert.strictEqual(world.pullRequestCalls.length, 1);
        const approval = JSON.parse(
          yield* fileSystem.readFileString(path.join(evidence, "approval-item.json")),
        );
        assert.strictEqual(approval.deliveryId, author.deliveryId);
        assert.strictEqual(approval.taskId, "item");
        assert.strictEqual(approval.headSha, receipt?.headSha);
        assert.strictEqual(approval.tree, receipt?.tree);
        assert.strictEqual(approval.receiptPath, path.join(evidence, "verify-1.json"));
        assert.strictEqual(approval.reviewPath, path.join(evidence, "review-1.json"));
        assert.deepStrictEqual(
          reviewed.reviews.map(({ round, source, summary, evidencePath }) => ({
            round,
            source,
            headSha: summary.headSha,
            blocking: summary.blocking,
            evidencePath,
          })),
          [
            {
              round: 1,
              source: "fallback",
              headSha: receipt?.headSha,
              blocking: false,
              evidencePath: path.join(evidence, "review-1.json"),
            },
          ],
        );
        assert.isTrue(yield* world.exists(path.join(evidence, "review-1.json")));
        assert.strictEqual(
          yield* git(author.worktreePath, ["status", "--porcelain=v1", "--untracked-files=all"]),
          "",
        );
        assert.strictEqual(world.provider.started.length, 2);
      }),
    ),
  );

  it.live("declines the reviewer's pending approval once its fallback review is accepted", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* authorCommits(author.worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");
        const reviewer = yield* awaitedRun(author.deliveryId);
        assert.strictEqual(yield* runReached(reviewer.runId, ["starting", ...ended]), "starting");
        yield* drainOrchestration;
        const requestId = yield* approvalAsked(world, reviewer.runId);
        assert.strictEqual(yield* pendingRequestOn(reviewer.threadId), requestId);

        const turn =
          world.provider.started.find(({ runId }) => runId === reviewer.runId) ??
          assert.fail("The reviewer's turn did not start.");
        yield* world.provider.say(
          turn,
          `Reviewed.\n\n\`\`\`json\n${JSON.stringify(passingReview())}\n\`\`\``,
        );
        yield* world.endRun(reviewer.runId, "completed");
        const reviewed = yield* stateOf(author.deliveryId);
        assert.deepStrictEqual(
          reviewed.reviews.map(({ source }) => source),
          ["fallback"],
        );
        yield* drainOrchestration;
        assert.deepStrictEqual(answersTo(world, requestId), ["decline"]);
        assert.isNull(yield* pendingRequestOn(reviewer.threadId));
      }),
    ),
  );

  it.live("blocks with the failing receipt and its log when verify fails without fix rounds", () =>
    withProject(
      verifyCommands.fails,
      (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          yield* authorCommits(author.worktreePath, "feat: add the export button");
          yield* world.endRun(author.runId, "completed");

          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.status, "blocked");
          assert.strictEqual(state.stage, "verify");
          assert.deepStrictEqual(state.block, { reason: "verify_failed" });
          const receipt = state.receipts.at(-1);
          assert.strictEqual(state.receipts.length, 1);
          assert.strictEqual(receipt?.code, 3);
          assert.strictEqual(
            receipt?.headSha,
            yield* git(author.worktreePath, ["rev-parse", "HEAD"]),
          );

          const path = yield* Path.Path;
          const fileSystem = yield* FileSystem.FileSystem;
          const evidence = world.evidenceDir(author.deliveryId);
          assert.strictEqual(receipt?.logPath, path.join(evidence, "verify-1.log"));
          assert.include(
            yield* fileSystem.readFileString(path.join(evidence, "verify-1.log")),
            "one check failed",
          );
          assert.isTrue(yield* world.exists(path.join(evidence, "verify-1.json")));
        }),
      // The project allows no fix round, and the delivery keeps the limit it started with.
      { limits: { maxFixRounds: 0 } },
    ),
  );

  it.live("sends one fix-commit turn on the author thread, then blocks unsettled", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        const noCommit = "No commit was added since the baseline.";

        // The author's turn ends without a commit: the same thread gets one fix-commit turn.
        yield* world.endRun(author.runId, "completed");
        const repairing = yield* stateOf(author.deliveryId);
        assert.strictEqual(repairing.status, "running");
        assert.strictEqual(repairing.stage, "author");
        assert.strictEqual(repairing.fixCommitTurns, 1);
        const { awaiting } = repairing;
        if (awaiting?.type !== "run") return assert.fail("The fix-commit turn started no run.");
        assert.strictEqual(awaiting.threadId, author.threadId);
        assert.notStrictEqual(awaiting.runId, author.runId);

        assert.strictEqual(yield* runReached(awaiting.runId, ["starting", ...ended]), "starting");
        yield* drainOrchestration;
        assert.deepStrictEqual(
          world.provider.started.map((turn) => [turn.threadId, turn.runId]),
          [
            [author.threadId, author.runId],
            [author.threadId, awaiting.runId],
          ],
        );
        const fixCommit = world.provider.started[1]?.message.text ?? "";
        assert.include(fixCommit, `- ${noCommit}`);
        assert.include(fixCommit, repairing.branch);

        // That turn leaves no commit either: the delivery blocks without a second repair turn,
        // and nothing is left queued that could start one.
        yield* world.endRun(awaiting.runId, "completed");
        yield* drainOrchestration;
        yield* drainFactory;
        const state = yield* stateOf(author.deliveryId);
        assert.strictEqual(state.status, "blocked");
        assert.strictEqual(state.stage, "author");
        assert.deepStrictEqual(state.block, { reason: "unsettled", problems: [noCommit] });
        assert.strictEqual(state.fixCommitTurns, 1);
        assert.deepStrictEqual(state.receipts, []);

        const projection = yield* threadProjection(author.threadId);
        assert.deepStrictEqual(
          projection.runs.map((run) => [run.id, run.status]),
          [
            [author.runId, "completed"],
            [awaiting.runId, "completed"],
          ],
        );
        assert.strictEqual(world.provider.started.length, 2);
        // No verify ran: the evidence folder holds only the criteria the first launch classed, an
        // intended write since 47d5ff6aea.
        const evidence = world.evidenceDir(author.deliveryId);
        const fileSystem = yield* FileSystem.FileSystem;
        assert.deepStrictEqual(yield* fileSystem.readDirectory(evidence), ["criteria.json"]);
        assert.deepStrictEqual(
          JSON.parse(
            yield* fileSystem.readFileString((yield* Path.Path).join(evidence, "criteria.json")),
          ),
          { version: 1, criteria: [] },
        );
      }),
    ),
  );

  it.live("goes on by itself once a later completed author run leaves the branch settled", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        const noCommit = "No commit was added since the baseline.";
        yield* world.endRun(author.runId, "completed");
        const repairing = yield* stateOf(author.deliveryId);
        const { awaiting } = repairing;
        if (awaiting?.type !== "run") return assert.fail("The fix-commit turn started no run.");
        yield* world.endRun(awaiting.runId, "completed");
        yield* drainOrchestration;
        yield* drainFactory;
        const blocked = yield* stateOf(author.deliveryId);
        assert.deepStrictEqual(blocked.block, { reason: "unsettled", problems: [noCommit] });
        assert.strictEqual(world.provider.started.length, 2);

        // A later run that commits nothing leaves the block exactly as it was, with no new turn.
        const idle = yield* world.ownerTurn(author.threadId, "Are the translations done?");
        yield* world.endRun(idle, "completed");
        yield* drainFactory;
        assert.deepStrictEqual(yield* stateOf(author.deliveryId), blocked);
        assert.strictEqual(world.provider.started.length, 3);
        assert.strictEqual(world.provider.started[2]?.runId, idle);

        // The author commits, and the next completed run on its thread lifts the block.
        yield* authorCommits(author.worktreePath, "feat: export x");
        const head = yield* git(author.worktreePath, ["rev-parse", "HEAD"]);
        const committed = yield* world.ownerTurn(author.threadId, "Merged and committed?");
        yield* world.endRun(committed, "completed");
        yield* drainOrchestration;
        yield* drainFactory;
        const state = yield* stateOf(author.deliveryId);
        assert.notStrictEqual(state.status, "blocked");
        assert.strictEqual(state.fixCommitTurns, 1);
        assert.deepStrictEqual(
          state.receipts.map((receipt) => [receipt.headSha, receipt.code]),
          [[head, 0]],
        );
      }),
    ),
  );

  it.live.each(["failed", "cancelled"] as const)(
    "blocks naming the author run when it ends %s, and never verifies",
    (status) =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          // A commit is there, so only the run's end can keep verify from running.
          yield* authorCommits(author.worktreePath, "feat: add the export button");
          assert.strictEqual(yield* world.endRun(author.runId, status), status);

          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.status, "blocked");
          assert.strictEqual(state.stage, "author");
          assert.deepStrictEqual(state.block, {
            reason: "run_ended",
            threadId: author.threadId,
            runId: author.runId,
            runStatus: status,
          });
          assert.deepStrictEqual(state.receipts, []);
          const path = yield* Path.Path;
          const evidence = world.evidenceDir(author.deliveryId);
          assert.isFalse(yield* world.exists(path.join(evidence, "verify-1.log")));
          assert.strictEqual(world.provider.started.length, 1);
        }),
      ),
  );

  it.live("relaunches a reviewer whose run failed once, as an attempt of its own", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* authorCommits(author.worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");
        const first = yield* awaitedRun(author.deliveryId);
        assert.strictEqual(yield* world.endRun(first.runId, "failed"), "failed");

        const relaunched = yield* stateOf(author.deliveryId);
        assert.strictEqual(relaunched.status, "running");
        assert.strictEqual(relaunched.stage, "review");
        assert.strictEqual(relaunched.reviewRound, 1);
        const second = yield* awaitedRun(author.deliveryId);
        assert.notStrictEqual(second.threadId, first.threadId);
        assert.strictEqual(relaunched.threads.reviewer, second.threadId);
        const attempts = () =>
          Effect.flatMap(FactoryStageRunStore.FactoryStageRunStore, (runs) =>
            runs.listByDelivery(author.deliveryId),
          ).pipe(
            Effect.orDie,
            Effect.map((rows) =>
              rows
                .filter(({ stage }) => stage === "review")
                .map(({ attempt, runId, outcome }) => ({ attempt, runId, outcome })),
            ),
          );
        assert.deepStrictEqual(yield* attempts(), [
          { attempt: 1, runId: first.runId, outcome: "cancelled" },
          { attempt: 2, runId: second.runId, outcome: null },
        ]);

        // The second run that ends without a review blocks as before.
        yield* world.endRun(second.runId, "failed");
        const state = yield* stateOf(author.deliveryId);
        assert.strictEqual(state.status, "blocked");
        assert.deepStrictEqual(state.block, {
          reason: "run_ended",
          threadId: second.threadId,
          runId: second.runId,
          runStatus: "failed",
        });
        assert.deepStrictEqual(yield* attempts(), [
          { attempt: 1, runId: first.runId, outcome: "cancelled" },
          { attempt: 2, runId: second.runId, outcome: "blocked" },
        ]);
      }),
    ),
  );

  it.live.each(["still pending", "already running"] as const)(
    "awaits the author run's restart continuation, its continuation %s as Factory boots, and goes on once it completes",
    (continuation) =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const recovery = yield* coreRecovery;

            // Server 1: the author works when the owner quits, and core's shutdown cuts its turn
            // after recording restart intent for it.
            const author = yield* world.boot(
              Effect.gen(function* () {
                const author = yield* world.start;
                yield* providerTurnRunning(author.threadId);
                return author;
              }),
            );
            yield* recovery.prepareForShutdown;
            yield* recovery.reconcile("shutdown");

            // Server 2: core recovery runs first; the continuation waits in core's outbox.
            yield* recovery.reconcile("startup");
            assert.deepStrictEqual(yield* restartIntent(author.runId), ["pending"]);
            // Core's effect worker delivers it before Factory's sweep runs.
            if (continuation === "already running") yield* drainOrchestration;
            yield* world.boot(
              Effect.gen(function* () {
                yield* drainOrchestration;
                yield* drainFactory;
                yield* drainOrchestration;
              }),
            );
            assert.deepStrictEqual(yield* restartIntent(author.runId), ["succeeded"]);

            const continued = (yield* threadProjection(author.threadId)).runs.find(
              (run) => run.restartContinuationOfRunId === author.runId,
            );
            if (continued === undefined) return assert.fail("Core did not continue the turn.");
            assert.isFalse(isTerminalRunStatus(continued.status));
            const state = yield* stateOf(author.deliveryId);
            assert.strictEqual(state.status, "running");
            assert.strictEqual(state.stage, "author");
            assert.isNull(state.block);
            assert.deepStrictEqual(state.awaiting, {
              type: "run",
              threadId: author.threadId,
              runId: continued.id,
            });
            const attempts = yield* Effect.flatMap(
              FactoryStageRunStore.FactoryStageRunStore,
              (runs) => runs.listByDelivery(author.deliveryId),
            ).pipe(Effect.orDie);
            assert.deepStrictEqual(
              attempts.map(({ stage, runId, outcome }) => ({ stage, runId, outcome })),
              [{ stage: "author", runId: continued.id, outcome: null }],
            );

            // The continuation's turn commits and completes: the delivery goes on as after an
            // uncut author run.
            yield* authorCommits(author.worktreePath, "feat: add the export button");
            yield* world.boot(world.endRun(continued.id, "completed"));
            const after = yield* stateOf(author.deliveryId);
            assert.strictEqual(after.status, "running");
            assert.strictEqual(after.stage, "review");
            assert.isNull(after.block);
            assert.strictEqual(after.receipts.length, 1);
            assert.strictEqual(after.receipts[0]?.code, 0);
          }),
        { manualReactor: true },
      ).pipe(Effect.orDie),
  );

  it.live.each([
    { command: "commits", refusal: "head_changed" },
    { command: "dirties", refusal: "tree_dirty" },
  ] as const)(
    "refuses the receipt when the verify command $command the tree",
    ({ command, refusal }) =>
      withProject(verifyCommands[command], (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          yield* authorCommits(author.worktreePath, "feat: add the export button");
          const authored = yield* git(author.worktreePath, ["rev-parse", "HEAD"]);
          yield* world.endRun(author.runId, "completed");

          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.status, "blocked");
          assert.strictEqual(state.stage, "verify");
          assert.deepStrictEqual(state.block, { reason: "receipt_refused", refusals: [refusal] });
          assert.deepStrictEqual(state.receipts, []);

          // The command did run: its log stays as evidence, but no receipt was written.
          const path = yield* Path.Path;
          const evidence = world.evidenceDir(author.deliveryId);
          assert.isTrue(yield* world.exists(path.join(evidence, "verify-1.log")));
          assert.isFalse(yield* world.exists(path.join(evidence, "verify-1.json")));
          const head = yield* git(author.worktreePath, ["rev-parse", "HEAD"]);
          assert.strictEqual(head === authored, refusal === "tree_dirty");
        }),
      ),
  );
});
