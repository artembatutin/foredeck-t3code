import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope } from "@t3tools/contracts/auth";
import { PullRequestOperationError } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as GitHubRequestPolicy from "@t3tools/source-control-github/server/GitHubRequestPolicy";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as Factory from "./index.ts";
import type { FactoryBlock } from "./pipeline/state.ts";
import {
  drainFactory,
  fakePullRequest,
  stateOf,
  verifyCommands,
  withProject,
} from "./testkit/deliveryHarness.ts";
import {
  authorAndReview,
  itemStatus,
  linkOf,
  openSingle,
  statusWrites,
  syncPullRequest,
} from "./testkit/followThrough.ts";

/**
 * The owner's Merge in T3 Code on the server's real stack: a delivery told to close its item on
 * merge sets it done through Work when its pull request merges, with nothing held for the owner.
 * Every source here is left not closing on merge, so only that ask marks the item done.
 */

const service = Factory.FactoryService.FactoryService;

const reader: WorkActor = { id: "session:owner", grants: [AuthWorkReadScope], label: "owner" };

/** The result of the item that waits on its owner, as Work serves it; undefined when none does. */
const heldOf = (ref: WorkItemRef) =>
  Effect.flatMap(WorkService.WorkService, (work) => work.getItem(reader, { ref })).pipe(
    Effect.map(({ held }) =>
      held === undefined ? undefined : [held.ended, held.outcome, held.pullRequestNumber ?? null],
    ),
    Effect.orDie,
  );

/** Why the held item was not marked done on merge; undefined when nothing says so. */
const markDoneFailedOf = (ref: WorkItemRef) =>
  Effect.flatMap(WorkService.WorkService, (work) => work.getItem(reader, { ref })).pipe(
    Effect.map(({ held }) => held?.markDoneFailed),
    Effect.orDie,
  );

const closeItemOnMerge = (
  deliveryId: Parameters<Factory.FactoryService.FactoryService["Service"]["closeItemOnMerge"]>[0],
) =>
  Effect.flatMap(service, (factory) => factory.closeItemOnMerge(deliveryId)).pipe(
    Effect.tap(() => drainFactory),
  );

describe("Factory's merge and mark done", () => {
  it.live("marks the item done when its pull request merges, holding nothing", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author } = yield* openSingle(world);
          const marked = yield* closeItemOnMerge(deliveryId).pipe(Effect.orDie);
          assert.strictEqual(marked.state.closeItemOnMerge, true);
          assert.strictEqual(marked.state.status, "pr_open");
          // Nothing is written before the merge lands.
          assert.deepStrictEqual(writes.calls, []);
          assert.strictEqual(yield* itemStatus(world.itemRef), "todo");

          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          assert.deepStrictEqual(
            writes.calls.map(({ actor, input }) => [actor.id, input]),
            [[`factory:${deliveryId}`, { ref: world.itemRef, status: "done" }]],
          );
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          assert.isUndefined(yield* heldOf(world.itemRef));
        }),
      { work: writes.work, closeOnMerge: false },
    );
  });

  it.live("without it, holds the item for its owner on the merge, as before", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author } = yield* openSingle(world);
          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          assert.deepStrictEqual(writes.calls, []);
          assert.strictEqual(yield* itemStatus(world.itemRef), "todo");
          assert.deepStrictEqual(yield* heldOf(world.itemRef), [
            "delivery",
            "finished",
            fakePullRequest.number,
          ]);
          assert.isUndefined(yield* markDoneFailedOf(world.itemRef));
        }),
      { work: writes.work, closeOnMerge: false },
    );
  });

  it.live("ignores it when the pull request closes unmerged", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author } = yield* openSingle(world);
          yield* closeItemOnMerge(deliveryId).pipe(Effect.orDie);

          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "closed");
          assert.strictEqual((yield* stateOf(deliveryId)).status, "cancelled");
          assert.deepStrictEqual(writes.calls, []);
          assert.strictEqual(yield* itemStatus(world.itemRef), "todo");
          assert.deepStrictEqual(yield* heldOf(world.itemRef), ["delivery", "stopped", null]);
        }),
      { work: writes.work, closeOnMerge: false },
    );
  });

  it.live("holds the item as before when it cannot be set done, saying why", () => {
    const writes = statusWrites();
    writes.fault.fails = () => true;
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author } = yield* openSingle(world);
          yield* closeItemOnMerge(deliveryId).pipe(Effect.orDie);

          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          assert.lengthOf(writes.calls, 1);
          assert.deepStrictEqual(writes.written, []);
          assert.strictEqual(yield* itemStatus(world.itemRef), "todo");
          assert.deepStrictEqual(yield* heldOf(world.itemRef), [
            "delivery",
            "finished",
            fakePullRequest.number,
          ]);
          assert.strictEqual(
            yield* markDoneFailedOf(world.itemRef),
            "The task file could not be written.",
          );
        }),
      { work: writes.work, closeOnMerge: false },
    );
  });

  it.live("is refused once the delivery is done, changing nothing", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author } = yield* openSingle(world);
          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          const done = yield* stateOf(deliveryId);

          const refused = yield* closeItemOnMerge(deliveryId).pipe(Effect.flip);
          assert.strictEqual(refused._tag, "FactoryCloseItemOnMergeRefusedError");
          assert.deepStrictEqual(yield* stateOf(deliveryId), done);
        }),
      { closeOnMerge: false },
    ),
  );
});

/** A single item authored and reviewed; with Merge automatic, Factory merges its pull request. */
const deliver = (world: Parameters<Parameters<typeof withProject>[1]>[0]) =>
  Effect.gen(function* () {
    const author = yield* world.start;
    yield* authorAndReview(
      world,
      author,
      author.worktreePath,
      "feat: add the export button",
      "export const x = 1;\n",
    );
    yield* drainFactory;
    return author;
  }).pipe(Effect.orDie);

const doneWrites = (writes: ReturnType<typeof statusWrites>) =>
  writes.calls
    .filter(({ input }) => input.status === "done")
    .map(({ actor, input }) => [actor.id, input]);

describe("Factory's automatic merge", () => {
  it.live("marks the item done when it merges, holding nothing, with close on merge off", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId } = yield* deliver(world);
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(done.pullRequest?.outcome, "merged");
          assert.deepStrictEqual(doneWrites(writes), [
            [`factory:${deliveryId}`, { ref: world.itemRef, status: "done" }],
          ]);
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          assert.isUndefined(yield* heldOf(world.itemRef));
        }),
      { work: writes.work, closeOnMerge: false, autoStart: true, merge: "automatic" },
    );
  });

  it.live("with Merge set to you, leaves the item in progress and holds it", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author } = yield* deliver(world);
          const open = yield* stateOf(deliveryId);
          assert.strictEqual(open.status, "pr_open");
          assert.isUndefined(open.closeItemOnMerge);
          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          assert.deepStrictEqual(doneWrites(writes), []);
          assert.strictEqual(yield* itemStatus(world.itemRef), "in_progress");
          assert.deepStrictEqual(yield* heldOf(world.itemRef), [
            "delivery",
            "finished",
            fakePullRequest.number,
          ]);
        }),
      { work: writes.work, closeOnMerge: false, autoStart: true, merge: "owner" },
    );
  });

  it.live("keeps a merged item held in progress when Factory checks for items left there", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author } = yield* deliver(world);
          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          assert.strictEqual(yield* itemStatus(world.itemRef), "in_progress");

          // A done delivery still answers for its item: only a cancelled one gave it up.
          yield* Effect.flatMap(service, (factory) => factory.repairDrift(world.projectId));
          assert.strictEqual(yield* itemStatus(world.itemRef), "in_progress");
          assert.deepStrictEqual(yield* heldOf(world.itemRef), [
            "delivery",
            "finished",
            fakePullRequest.number,
          ]);
        }),
      { closeOnMerge: false, autoStart: true, merge: "owner" },
    ),
  );

  it.live("leaves the item as before when its pull request closes unmerged", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author } = yield* deliver(world);
          // The host took the merge into its queue, then the pull request closed unmerged.
          assert.lengthOf(world.hostedMerges, 1);
          const queued = yield* stateOf(deliveryId);
          assert.strictEqual(queued.status, "pr_open");
          assert.strictEqual(queued.closeItemOnMerge, true);
          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "closed");
          assert.strictEqual((yield* stateOf(deliveryId)).status, "cancelled");
          assert.deepStrictEqual(doneWrites(writes), []);
          assert.notStrictEqual(yield* itemStatus(world.itemRef), "done");
          assert.deepStrictEqual(yield* heldOf(world.itemRef), ["delivery", "stopped", null]);
        }),
      {
        work: writes.work,
        closeOnMerge: false,
        autoStart: true,
        merge: "automatic",
        queuesMerges: true,
      },
    );
  });
});

/** GitHub's answer to a merge, as the PR service fails with it, its client's error under its own. */
const mergeFailure = (cause: unknown, rateLimit?: { readonly retryAt: number }) =>
  new PullRequestOperationError({
    operation: "runAction",
    detail: "GitHub could not merge the pull request.",
    cause: new PullRequestProviderError({
      provider: SourceControlProviderKind.make("github"),
      operation: "mergeChangeRequest",
      reason: rateLimit === undefined ? "failed" : "rate-limited",
      detail: "GitHub could not merge the pull request.",
      ...(rateLimit === undefined ? {} : { retryAt: rateLimit.retryAt }),
      cause,
    }),
  });
const answered = (status: number) =>
  mergeFailure(
    new GitHubRequestPolicy.GitHubApiResponseError({
      host: "github.com",
      operation: "mergeChangeRequest",
      status,
    }),
  );
const unanswered = mergeFailure(
  new GitHubRequestPolicy.GitHubApiRequestError({
    host: "github.com",
    operation: "mergeChangeRequest",
    cause: new Error("socket hang up"),
  }),
);
const rateLimited = (retryAt: number) =>
  mergeFailure(
    new GitHubRequestPolicy.GitHubApiRateLimitError({
      host: "github.com",
      operation: "mergeChangeRequest",
      retryAt,
    }),
    { retryAt },
  );

const automatic = (writes: ReturnType<typeof statusWrites>) =>
  ({ work: writes.work, closeOnMerge: false, autoStart: true, merge: "automatic" }) as const;

const blockDetail = ({ block }: { readonly block: FactoryBlock | null }) =>
  block?.reason === "effect_failed" ? block.detail : "";

/** Signals on `failed` once the fake host has answered a merge with `error`. */
const failingWith = (failed: Queue.Queue<void>, error: PullRequestOperationError) =>
  Queue.offer(failed, undefined).pipe(Effect.andThen(Effect.fail(error)));

// The test clock steps the retries' pauses; nothing else here needs time to pass.
describe("Factory's automatic merge on a host error", () => {
  it.effect("merges after a 502 once its pause has passed, and ends done", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const failed = yield* Queue.unbounded<void>();
          world.hostMergeAnswers.push(failingWith(failed, answered(502)));
          const delivering = yield* Effect.forkChild(deliver(world));
          yield* Queue.take(failed);
          yield* TestClock.adjust("4 seconds");
          assert.lengthOf(world.hostedMerges, 1);
          yield* TestClock.adjust("1 second");
          const { deliveryId } = yield* Fiber.join(delivering);

          assert.lengthOf(world.hostedMerges, 2);
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(done.pullRequest?.outcome, "merged");
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
        }),
      automatic(writes),
    );
  });

  it.effect("takes a merge whose answer was lost from the host's read, asking once", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const failed = yield* Queue.unbounded<void>();
          world.hostMergeAnswers.push(
            Effect.sync(() =>
              world.setHostedPullRequestState(fakePullRequest.number, "merged"),
            ).pipe(Effect.andThen(failingWith(failed, unanswered))),
          );
          const delivering = yield* Effect.forkChild(deliver(world));
          yield* Queue.take(failed);
          yield* TestClock.adjust("5 seconds");
          const { deliveryId } = yield* Fiber.join(delivering);

          assert.lengthOf(world.hostedMerges, 1);
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(done.pullRequest?.outcome, "merged");
        }),
      automatic(writes),
    );
  });

  it.effect("blocks on a 422 without asking again", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          world.hostMergeAnswers.push(Effect.fail(answered(422)));
          const { deliveryId } = yield* deliver(world);

          assert.lengthOf(world.hostedMerges, 1);
          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.include(blockDetail(blocked), "GitHub refused the request with HTTP 422");
          assert.isUndefined(blocked.pullRequest?.outcome);
        }),
      automatic(writes),
    );
  });

  it.effect("waits out a rate limit that ends within the retries' total, then merges", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const failed = yield* Queue.unbounded<void>();
          const retryAt = (yield* Clock.currentTimeMillis) + 30_000;
          world.hostMergeAnswers.push(failingWith(failed, rateLimited(retryAt)));
          const delivering = yield* Effect.forkChild(deliver(world));
          yield* Queue.take(failed);
          yield* TestClock.adjust("29 seconds");
          assert.lengthOf(world.hostedMerges, 1);
          yield* TestClock.adjust("1 second");
          const { deliveryId } = yield* Fiber.join(delivering);

          assert.lengthOf(world.hostedMerges, 2);
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        }),
      automatic(writes),
    );
  });

  it.effect("blocks at once on a rate limit that ends later, naming when", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          world.hostMergeAnswers.push(
            Effect.suspend(() =>
              Effect.map(Clock.currentTimeMillis, (now) => rateLimited(now + 10 * 60_000)).pipe(
                Effect.flatMap(Effect.fail),
              ),
            ),
          );
          const { deliveryId } = yield* deliver(world);

          assert.lengthOf(world.hostedMerges, 1);
          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.match(
            blockDetail(blocked),
            /GitHub is rate limiting requests; try again after \d{4}-\d\d-\d\d \d\d:\d\d UTC/,
          );
        }),
      automatic(writes),
    );
  });
});
