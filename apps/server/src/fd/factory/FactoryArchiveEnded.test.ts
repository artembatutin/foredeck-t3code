import { assert, describe, it } from "@effect/vitest";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as Factory from "./index.ts";
import {
  fakePullRequest,
  stateOf,
  verifyCommands,
  withProject,
} from "./testkit/deliveryHarness.ts";
import type { World } from "./testkit/deliveryHarness.ts";
import {
  linkOf,
  openSingle,
  settleThread,
  syncPullRequest,
  threadShell,
  watchPullRequest,
} from "./testkit/followThrough.ts";

/**
 * A week after a delivery ended, Factory archives the settled threads its launches made, as the
 * owner's Archive does, on the server's real stack. Time moves by shifting the clock the sweep reads.
 */

/** The threads Factory's archives named, in order, as they reached core's thread management. */
const archivesOf = (world: World) => {
  const archived: Array<ThreadId> = [];
  world.factoryDispatch.beforeThreadDispatch = (command) =>
    Effect.sync(() => {
      if (command.type === "thread.archive") archived.push(command.threadId);
    });
  return archived;
};

/** The live clock, `days` ahead. */
const daysAhead = (live: Clock.Clock, days: number): Clock.Clock => {
  const millis = Duration.toMillis(Duration.days(days));
  const nanos = BigInt(millis) * 1_000_000n;
  return {
    monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: live.monotonicTimeNanos,
    sleep: (duration) => live.sleep(duration),
    currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe() + millis,
    currentTimeMillis: Effect.map(live.currentTimeMillis, (now) => now + millis),
    currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe() + nanos,
    currentTimeNanos: Effect.map(live.currentTimeNanos, (now) => now + nanos),
  };
};

/** Factory's archive sweep as it runs `days` from now. */
const sweepAfter = (days: number) =>
  Effect.gen(function* () {
    const live = yield* Clock.Clock;
    const worker = yield* Factory.FactoryWorker.FactoryWorker;
    yield* worker.archiveEnded.pipe(Effect.provideService(Clock.Clock, daysAhead(live, days)));
  });

const isArchived = (threadId: ThreadId) =>
  Effect.map(threadShell(threadId), (shell) => shell.archivedAt !== null);

const merge = (author: ThreadId) =>
  Effect.gen(function* () {
    yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
  });

const pinThread = (threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make(`test-pin:${threadId}`),
      threadId,
    }),
  ).pipe(Effect.asVoid, Effect.orDie);

describe("Factory archives an ended delivery's threads a week later", () => {
  it.live("archives a delivery's settled threads once, eight days after it is done", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const archived = archivesOf(world);
        const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);
        yield* merge(author);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");

        yield* sweepAfter(8);
        assert.isTrue(yield* isArchived(author));
        assert.isTrue(yield* isArchived(reviewer));
        assert.sameMembers(archived, [author, reviewer]);

        // A second sweep finds them archived and issues nothing more.
        yield* sweepAfter(9);
        assert.sameMembers(archived, [author, reviewer]);
        assert.lengthOf(archived, 2);
      }),
    ),
  );

  it.live("leaves a delivery done six days ago in the thread list", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const archived = archivesOf(world);
        const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);
        yield* merge(author);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");

        yield* sweepAfter(6);
        assert.isFalse(yield* isArchived(author));
        assert.isFalse(yield* isArchived(reviewer));
        assert.deepStrictEqual(archived, []);

        yield* sweepAfter(8);
        assert.sameMembers(archived, [author, reviewer]);
      }),
    ),
  );

  it.live("archives a cancelled delivery's settled threads", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const archived = archivesOf(world);
        const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);
        yield* Effect.flatMap(Factory.FactoryService.FactoryService, (factory) =>
          factory.cancel(deliveryId),
        ).pipe(Effect.orDie);
        yield* Effect.flatMap(Factory.FactoryWorker.FactoryWorker, (worker) => worker.drain);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "cancelled");

        yield* sweepAfter(8);
        assert.sameMembers(archived, [author, reviewer]);
      }),
    ),
  );

  it.live("leaves a thread its owner wrote in after Factory's last message, settled since", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const archived = archivesOf(world);
        const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);
        const own = yield* world.ownerTurn(author, "Why did you name it that?");
        assert.strictEqual(yield* world.endRun(own, "completed"), "completed");
        yield* merge(author);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        // The owner settles it themselves; it is still theirs.
        yield* settleThread(author);

        yield* sweepAfter(8);
        assert.isFalse(yield* isArchived(author));
        assert.isTrue(yield* isArchived(reviewer));
        assert.deepStrictEqual(archived, [reviewer]);
      }),
    ),
  );

  it.live("leaves a thread its owner pinned after the delivery settled it", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const archived = archivesOf(world);
        const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);
        yield* merge(author);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        yield* pinThread(author);

        yield* sweepAfter(8);
        assert.isFalse(yield* isArchived(author));
        assert.isTrue(yield* isArchived(reviewer));
        assert.deepStrictEqual(archived, [reviewer]);
      }),
    ),
  );

  it.live("leaves a thread the owner's pull request watch is on", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const archived = archivesOf(world);
        const { deliveryId, threadId: author, reviewer } = yield* openSingle(world);
        const link = yield* linkOf(author, fakePullRequest.number);
        const other = { ...link, number: 8, url: "https://github.com/acme/alpha/pull/8" };
        yield* watchPullRequest(author, other);
        yield* merge(author);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");

        yield* sweepAfter(8);
        assert.isFalse(yield* isArchived(author));
        assert.isDefined((yield* linkOf(author, other.number, other.url)).watch);
        assert.isTrue(yield* isArchived(reviewer));
        assert.deepStrictEqual(archived, [reviewer]);
      }),
    ),
  );
});
