import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import * as Factory from "./index.ts";
import {
  authorCommits,
  drainFactory,
  drainOrchestration,
  ended,
  fakePullRequest,
  runReached,
  stateOf,
  threadProjection,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import {
  approvalAsked,
  awaitedRun,
  itemStatus,
  linkOf,
  openParent,
  openSingle,
  passingReview,
  pendingRequestOn,
  syncPullRequest,
  threadShell,
  unsettleThread,
  watchPullRequest,
} from "./testkit/followThrough.ts";
import { usageLimitFailure, withLimitSweep } from "./testkit/handoff.ts";

/**
 * A delivery's close-out settles the threads its launches made, as the owner's Settle does, on
 * the server's real stack: never one someone wrote in since, nor any of a cancelled delivery.
 */

/** The threads Factory's settles named, in order, as they reached core's thread management. */
const settlesOf = (world: World) => {
  const settled: Array<ThreadId> = [];
  world.factoryDispatch.beforeThreadDispatch = (command) =>
    Effect.sync(() => {
      if (command.type === "thread.settle") settled.push(command.threadId);
    });
  return settled;
};

const isSettled = (threadId: ThreadId) =>
  Effect.map(threadShell(threadId), (shell) => shell.settledAt !== null);

const merge = (author: ThreadId) =>
  Effect.gen(function* () {
    yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
  });

describe("Factory's close-out settles its delivery's threads", () => {
  it.live("settles a merged delivery's idle threads once, as an owner can unsettle", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const settled = settlesOf(world);
        const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);
        assert.isFalse(yield* isSettled(author));
        assert.isFalse(yield* isSettled(reviewer));

        yield* merge(author);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        assert.isTrue(yield* isSettled(author));
        assert.isTrue(yield* isSettled(reviewer));
        assert.sameMembers(settled, [author, reviewer]);

        // The owner's Unsettle undoes it, and a merge synced again settles nothing more.
        yield* unsettleThread(author);
        yield* merge(author);
        assert.isFalse(yield* isSettled(author));
        assert.sameMembers(settled, [author, reviewer]);
      }),
    ),
  );

  it.live("settles a reviewer thread that asked for an approval before its review", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* authorCommits(author.worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");
        const reviewer = yield* awaitedRun(author.deliveryId);
        assert.strictEqual(yield* runReached(reviewer.runId, ["starting", ...ended]), "starting");
        yield* drainOrchestration;
        yield* approvalAsked(world, reviewer.runId);
        yield* Effect.flatMap(Factory.FactoryService.FactoryService, (factory) =>
          factory.submitReview({ threadId: reviewer.threadId, review: passingReview() }),
        ).pipe(Effect.orDie);
        yield* world.endRun(reviewer.runId, "completed");
        assert.strictEqual((yield* stateOf(author.deliveryId)).status, "pr_open");

        yield* merge(author.threadId);
        assert.strictEqual((yield* stateOf(author.deliveryId)).status, "done");
        assert.isTrue(yield* isSettled(reviewer.threadId));
        assert.isNull(yield* pendingRequestOn(reviewer.threadId));
      }),
    ),
  );

  it.live("settles a merged parent's threads and its children's", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, children } = yield* openParent(world);
        const last = children.at(-1) ?? assert.fail("No children.");
        yield* merge(last.author);
        const done = yield* stateOf(deliveryId);
        assert.strictEqual(done.status, "done");
        const planner = done.threads.planner ?? assert.fail("No planner thread.");
        for (const threadId of [planner, ...children.map(({ author }) => author)]) {
          assert.isTrue(yield* isSettled(threadId), `${threadId} is not settled.`);
        }
      }),
    ),
  );

  it.live("leaves open a thread the owner wrote in after Factory's last turn", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const settled = settlesOf(world);
        const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);
        const own = yield* world.ownerTurn(author, "Why did you name it that?");
        assert.strictEqual(yield* world.endRun(own, "completed"), "completed");

        yield* merge(author);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        assert.isFalse(yield* isSettled(author));
        assert.isTrue(yield* isSettled(reviewer));
        assert.deepStrictEqual(settled, [reviewer]);
      }),
    ),
  );

  it.live("leaves open a thread the owner's watch is on, and keeps that watch", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const settled = settlesOf(world);
        const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);
        // The owner watches another pull request on the author thread; settling would end it.
        const link = yield* linkOf(author, fakePullRequest.number);
        const other = { ...link, number: 8, url: "https://github.com/acme/alpha/pull/8" };
        yield* watchPullRequest(author, other);
        const owners = (yield* linkOf(author, other.number, other.url)).watch;
        assert.isDefined(owners);

        yield* merge(author);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        assert.isUndefined((yield* linkOf(author, fakePullRequest.number)).watch);
        assert.deepStrictEqual((yield* linkOf(author, other.number, other.url)).watch, owners);
        assert.isFalse(yield* isSettled(author));
        assert.isTrue(yield* isSettled(reviewer));
        assert.deepStrictEqual(settled, [reviewer]);
      }),
    ),
  );

  it.live("leaves open a thread whose limit resume is armed, still armed", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        withLimitSweep((sweep) =>
          Effect.gen(function* () {
            const settled = settlesOf(world);
            const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);
            const { runs } = yield* threadProjection(reviewer);
            const run = runs.at(-1) ?? assert.fail("The reviewer ran nothing.");
            yield* usageLimitFailure(reviewer, run.id);
            yield* sweep;
            const armed = (yield* threadShell(reviewer)).limitRecovery;
            assert.strictEqual(armed?.autoResume, true);

            yield* merge(author);
            assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
            // Settling would disarm it unseen; it stays for the limit sweep to present.
            assert.isFalse(yield* isSettled(reviewer));
            assert.deepStrictEqual((yield* threadShell(reviewer)).limitRecovery, armed);
            assert.isTrue(yield* isSettled(author));
            assert.deepStrictEqual(settled, [author]);
          }),
        ),
      { automaticTurnGate: true },
    ),
  );

  it.live("settles nothing of a delivery its owner cancels while it closes out", () =>
    Effect.gen(function* () {
      const writing = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      return yield* withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const settled = settlesOf(world);
            const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);

            // The merge's close-out waits in its item write while the owner's cancel is accepted.
            yield* syncPullRequest(
              author,
              yield* linkOf(author, fakePullRequest.number),
              "merged",
              { drain: false },
            );
            yield* Deferred.await(writing);
            const cancelled = yield* Effect.flatMap(
              Factory.FactoryService.FactoryService,
              (factory) => factory.cancel(deliveryId),
            ).pipe(Effect.orDie);
            assert.strictEqual(cancelled.state.status, "cancelled");
            yield* Deferred.succeed(release, undefined);
            yield* drainFactory;

            assert.strictEqual((yield* stateOf(deliveryId)).status, "cancelled");
            assert.isFalse(yield* isSettled(author));
            assert.isFalse(yield* isSettled(reviewer));
            assert.deepStrictEqual(settled, []);
          }),
        {
          work: (work) => ({
            ...work,
            setStatus: (actor, input) =>
              Deferred.succeed(writing, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(work.setStatus(actor, input)),
              ),
          }),
        },
      );
    }),
  );

  it.live("closes out whatever its settles do", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, reviewer, worktreePath } = yield* openSingle(world);
        // Core refuses the author thread's settle; the reviewer's is settled still.
        world.factoryDispatch.beforeThreadDispatch = (command) =>
          command.type === "thread.settle" && command.threadId === author
            ? Effect.die("core refused the settle")
            : Effect.void;

        yield* merge(author);
        const done = yield* stateOf(deliveryId);
        assert.strictEqual(done.status, "done");
        assert.isNull(done.awaiting);
        assert.strictEqual(yield* itemStatus(world.itemRef), "done");
        assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
        assert.isFalse(yield* isSettled(author));
        assert.isTrue(yield* isSettled(reviewer));
      }),
    ),
  );
});
