import { assert, describe, it } from "@effect/vitest";
import { type RunId } from "@t3tools/contracts/baseSchemas";
import { PullRequestOperationError } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import * as Factory from "./index.ts";
import type { FactoryDeliveryState } from "./pipeline/state.ts";
import {
  authorCommits,
  drainFactory,
  stateOf,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import { itemStatus, awaitedRun, passingReview } from "./testkit/followThrough.ts";
import { unreadableBase } from "./testkit/gitProcesses.ts";

/**
 * Factory's own tries of an automatic merge that blocked because the base could not be read, on
 * the server's real stack. The base read fails as a remote that stopped answering leaves it; the
 * test clock drives the waits between tries.
 */

const service = Factory.FactoryService.FactoryService;
const automatic = { merge: "automatic" } as const;

const UNREADABLE = `Factory could not merge the pull request. Factory could not read the base branch of pull request #7. Check that its worktree can fetch from its remote, then Resume. The fetched tip of main could not be read.`;
const RETRIED =
  "Factory could not read the base branch of this item's pull request before, so it tried the merge again by itself, and this time it could; nothing is needed from you.";

/** The comments posted from `from` on, without the reference that ends each. */
const commentsFrom = (world: World, from: number) =>
  world.commentCalls
    .slice(from)
    .map(({ input }) => input.body.replace(/ Factory delivery [^ ]+, update \d+\.$/, ""));

const blockOf = (state: FactoryDeliveryState) =>
  state.status === "blocked" && state.block?.reason === "effect_failed"
    ? state.block
    : assert.fail(`Not blocked on a failed effect: ${state.status} ${state.block?.reason}.`);

/** Moves the test clock on by `minutes` and lets Factory finish what that set off. */
const after = (minutes: number) =>
  TestClock.adjust(`${minutes} minutes`).pipe(Effect.andThen(drainFactory));

/**
 * The author commits, verify and review pass, and the automatic merge cannot read the base: the
 * delivery is blocked on it.
 */
const blockedOnBase = (world: World, base: ReturnType<typeof unreadableBase>) =>
  Effect.gen(function* () {
    world.gitProcesses.before = base.before;
    const author = yield* world.start;
    yield* deliver(world, author);
    yield* drainFactory;
    const state = yield* stateOf(author.deliveryId);
    const block = blockOf(state);
    assert.strictEqual(block.effect.type, "merge_pr");
    assert.strictEqual(block.detail, UNREADABLE);
    assert.strictEqual(block.baseUnreadable?.tries, 0);
    assert.strictEqual(base.failedReads, 1);
    return { deliveryId: author.deliveryId, state };
  });

const deliver = (
  world: World,
  author: {
    readonly deliveryId: FactoryDeliveryId;
    readonly runId: RunId;
    readonly worktreePath: string;
  },
) =>
  Effect.gen(function* () {
    yield* authorCommits(author.worktreePath, "feat: add the export button");
    yield* world.endRun(author.runId, "completed");
    const reviewer = yield* awaitedRun(author.deliveryId);
    yield* Effect.flatMap(service, (factory) =>
      factory.submitReview({ threadId: reviewer.threadId, review: passingReview() }),
    );
    yield* world.endRun(reviewer.runId, "completed");
  }).pipe(Effect.orDie);

describe("Factory's own tries of a merge whose base could not be read", () => {
  it.effect("merges 5 minutes on once the base reads, closing the item with one note", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const base = unreadableBase();
          const { deliveryId } = yield* blockedOnBase(world, base);
          const comments = world.commentCalls.length;
          base.unreadable = false;

          yield* after(4);
          assert.strictEqual((yield* stateOf(deliveryId)).status, "blocked");
          assert.lengthOf(world.hostedMerges, 0);

          yield* after(1);
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(done.pullRequest?.outcome, "merged");
          assert.isUndefined(done.baseRetries);
          assert.lengthOf(world.hostedMerges, 1);
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          assert.deepStrictEqual(commentsFrom(world, comments), [
            RETRIED,
            "Pull request #7 https://github.com/acme/alpha/pull/7 for this item was merged, and Factory is done with it.",
          ]);
        }),
      automatic,
    ),
  );

  it.effect("tries 5, 15 and 30 minutes after each block, then leaves it for the owner", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const base = unreadableBase();
          const { deliveryId } = yield* blockedOnBase(world, base);
          const comments = world.commentCalls.length;
          const startedAt = Date.parse(blockOf(yield* stateOf(deliveryId)).baseUnreadable!.at);
          const minutesIn = (state: FactoryDeliveryState) =>
            (Date.parse(blockOf(state).baseUnreadable!.at) - startedAt) / 60_000;

          for (const [wait, tries, at] of [
            [5, 1, 5],
            [15, 2, 20],
            [30, 3, 50],
          ] as const) {
            yield* after(wait - 1);
            assert.strictEqual(base.failedReads, tries);
            yield* after(1);
            assert.strictEqual(base.failedReads, tries + 1);
            const state = yield* stateOf(deliveryId);
            const block = blockOf(state);
            assert.strictEqual(block.effect.type, "merge_pr");
            assert.strictEqual(block.detail, UNREADABLE);
            assert.strictEqual(block.baseUnreadable?.tries, tries);
            assert.strictEqual(minutesIn(state), at);
          }

          yield* after(24 * 60);
          assert.strictEqual(base.failedReads, 4);
          const left = blockOf(yield* stateOf(deliveryId));
          assert.strictEqual(left.detail, UNREADABLE);
          assert.lengthOf(world.hostedMerges, 0);
          // The item heard of the block once, when it first blocked: no note for a failed try.
          assert.deepStrictEqual(commentsFrom(world, comments), []);
        }),
      automatic,
    ),
  );

  it.effect("tries nothing for a delivery the owner cancelled first", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const base = unreadableBase();
          const { deliveryId } = yield* blockedOnBase(world, base);
          base.unreadable = false;
          yield* Effect.flatMap(service, (factory) => factory.cancel(deliveryId)).pipe(
            Effect.orDie,
          );
          yield* drainFactory;

          yield* after(60);
          assert.strictEqual((yield* stateOf(deliveryId)).status, "cancelled");
          assert.lengthOf(world.hostedMerges, 0);
          assert.strictEqual(base.failedReads, 1);
        }),
      automatic,
    ),
  );

  it.effect("carries on once on the owner's Resume, and the armed try does nothing", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const base = unreadableBase();
          const { deliveryId } = yield* blockedOnBase(world, base);
          const comments = world.commentCalls.length;
          base.unreadable = false;
          yield* after(2);
          yield* Effect.flatMap(service, (factory) => factory.resume(deliveryId)).pipe(
            Effect.orDie,
          );
          yield* drainFactory;
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          const calls = world.pullRequestCalls.length;

          yield* after(60);
          assert.deepStrictEqual(yield* stateOf(deliveryId), done);
          assert.lengthOf(world.hostedMerges, 1);
          assert.strictEqual(world.pullRequestCalls.length, calls);
          assert.notInclude(commentsFrom(world, comments), RETRIED);
        }),
      automatic,
    ),
  );

  it.effect("starts its own tries for a block after the owner's Resume", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const base = unreadableBase();
          const { deliveryId } = yield* blockedOnBase(world, base);
          yield* after(3);
          yield* Effect.flatMap(service, (factory) => factory.resume(deliveryId)).pipe(
            Effect.orDie,
          );
          yield* drainFactory;
          assert.strictEqual(base.failedReads, 2);
          assert.strictEqual(blockOf(yield* stateOf(deliveryId)).baseUnreadable?.tries, 0);

          // The first block's try was due 5 minutes in; this block's is 5 minutes after it.
          yield* after(4);
          assert.strictEqual(base.failedReads, 2);
          base.unreadable = false;
          yield* after(1);
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        }),
      automatic,
    ),
  );

  it.effect("never tries a merge the host refused again by itself", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          world.hostMergeAnswers.push(Effect.fail(refusal));
          const author = yield* world.start;
          yield* deliver(world, author);
          yield* drainFactory;
          const blocked = yield* stateOf(author.deliveryId);
          const block = blockOf(blocked);
          assert.strictEqual(block.effect.type, "merge_pr");
          assert.isUndefined(block.baseUnreadable);
          const calls = world.pullRequestCalls.length;

          yield* after(2 * 60);
          assert.deepStrictEqual(yield* stateOf(author.deliveryId), blocked);
          assert.lengthOf(world.hostedMerges, 1);
          assert.strictEqual(world.pullRequestCalls.length, calls);
        }),
      automatic,
    ),
  );

  it.effect("tries again after a restart, from the block the store holds", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const base = unreadableBase();
          const { deliveryId } = yield* blockedOnBase(world, base);
          base.unreadable = false;
          yield* after(2);

          yield* world.rebuild(
            Effect.gen(function* () {
              yield* drainFactory;
              assert.strictEqual((yield* stateOf(deliveryId)).status, "blocked");
              yield* after(3);
              assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
              assert.lengthOf(world.hostedMerges, 1);
            }),
          );
        }),
      automatic,
    ),
  );
});

const refusal = new PullRequestOperationError({
  operation: "runAction",
  detail: "GitHub could not merge the pull request.",
  cause: new PullRequestProviderError({
    provider: SourceControlProviderKind.make("github"),
    operation: "mergeChangeRequest",
    reason: "failed",
    detail: "GitHub could not merge the pull request.",
  }),
});
