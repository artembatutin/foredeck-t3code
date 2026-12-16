import { assert, describe, it } from "@effect/vitest";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as Factory from "./index.ts";
import { toFactoryDelivery } from "./snapshot.ts";
import {
  authorCommits,
  drainFactory,
  git,
  stateOf,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import { authorAndReview } from "./testkit/followThrough.ts";

/**
 * What ended deliveries leave of their branches, on the server's real stack with a bare origin and
 * a host that merges by itself.
 */

const service = Factory.FactoryService.FactoryService;

/** Where the branch points here and on origin; null where it is gone. */
const tipsOf = (world: World, branch: string) =>
  Effect.gen(function* () {
    const local = yield* git(world.root, [
      "for-each-ref",
      "--format=%(objectname)",
      `refs/heads/${branch}`,
    ]);
    const remote = yield* git(world.root, ["ls-remote", "origin", `refs/heads/${branch}`]);
    return { local: local || null, remote: remote.split("\t")[0] || null };
  });

const cleanupOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(service, (factory) => factory.get(deliveryId)).pipe(
    Effect.map((delivery) => toFactoryDelivery(Option.getOrThrow(delivery)).branchCleanup),
  );

/** A delivery authored, reviewed, merged by its host and closed out. */
const delivered = (world: World, text = "export const x = 1;\n") =>
  Effect.gen(function* () {
    const author = yield* world.start;
    yield* authorAndReview(world, author, author.worktreePath, "feat: add the export button", text);
    yield* drainFactory;
    const state = yield* stateOf(author.deliveryId);
    assert.strictEqual(state.status, "done");
    const head = state.reviews.at(-1)?.summary.headSha ?? assert.fail("No review.");
    return { ...author, branch: state.branch, head };
  });

/** A delivery cancelled after its author committed, its run ended. */
const cancelled = (world: World) =>
  Effect.gen(function* () {
    const factory = yield* service;
    const author = yield* world.start;
    yield* authorCommits(author.worktreePath, "feat: try the export button");
    const head = yield* git(author.worktreePath, ["rev-parse", "HEAD"]);
    const { state } = yield* factory.cancel(author.deliveryId);
    yield* drainFactory;
    yield* world.endRun(author.runId, "cancelled");
    yield* drainFactory;
    return { ...author, branch: state.branch, head };
  });

describe("a merged delivery's branch", () => {
  it.live("goes here and on origin with its worktree, its commit noted on the delivery", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const done = yield* delivered(world);
          assert.isFalse(yield* world.exists(done.worktreePath));
          assert.deepStrictEqual(yield* tipsOf(world, done.branch), { local: null, remote: null });
          assert.deepStrictEqual(yield* cleanupOf(done.deliveryId), {
            local: "deleted",
            remote: "deleted",
            sha: done.head,
          });
          // Nothing else on origin went.
          assert.isNotNull((yield* tipsOf(world, "main")).remote);
        }).pipe(Effect.orDie),
      { merge: "automatic" },
    ),
  );

  it.live("stays as the project's settings say", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const done = yield* delivered(world);
          assert.isTrue(yield* world.exists(done.worktreePath));
          assert.deepStrictEqual(yield* tipsOf(world, done.branch), {
            local: done.head,
            remote: done.head,
          });
          assert.deepStrictEqual(yield* cleanupOf(done.deliveryId), {
            local: "kept",
            remote: "kept",
            reason: "setting",
          });
        }).pipe(Effect.orDie),
      {
        merge: "automatic",
        cleanup: {
          deleteLocalAfterMerge: false,
          deleteRemoteAfterMerge: false,
          removeWorktree: false,
        },
      },
    ),
  );

  it.live("stays on an origin that refuses the deletion, and the delivery is still done", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const origin = path.resolve(world.root, "..", "origin.git");
          yield* git(origin, ["config", "receive.denyDeletes", "true"]);
          const done = yield* delivered(world);
          assert.deepStrictEqual(yield* tipsOf(world, done.branch), {
            local: null,
            remote: done.head,
          });
          assert.deepInclude(yield* cleanupOf(done.deliveryId), {
            local: "deleted",
            remote: "kept",
            reason: "failed",
          });
        }).pipe(Effect.orDie),
      { merge: "automatic" },
    ),
  );
});

describe("a cancelled delivery's branch", () => {
  it.live("stays here unpushed, also once the item is done, as only it holds its commit", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const first = yield* cancelled(world);
          const left = { local: first.head, remote: null };
          assert.deepStrictEqual(yield* tipsOf(world, first.branch), left);
          assert.deepStrictEqual(yield* cleanupOf(first.deliveryId), {
            local: "kept",
            remote: "absent",
            reason: "unmerged",
          });

          const second = yield* delivered(world);
          assert.strictEqual(second.branch, `${first.branch}-2`);
          assert.deepStrictEqual(yield* tipsOf(world, second.branch), {
            local: null,
            remote: null,
          });
          assert.deepStrictEqual(yield* tipsOf(world, first.branch), left);
          assert.deepStrictEqual(yield* cleanupOf(first.deliveryId), {
            local: "kept",
            remote: "absent",
            reason: "unpushed",
          });
        }).pipe(Effect.orDie),
      { merge: "automatic" },
    ),
  );

  it.live("goes here once the item is done when origin holds its commit, and stays there", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const first = yield* cancelled(world);
          const pushed = { local: first.head, remote: first.head };
          assert.deepStrictEqual(yield* tipsOf(world, first.branch), pushed);
          yield* delivered(world);
          assert.deepStrictEqual(yield* tipsOf(world, first.branch), {
            local: null,
            remote: first.head,
          });
        }).pipe(Effect.orDie),
      { merge: "automatic", cleanup: { onCancel: "push" } },
    ),
  );

  it.live("is not deleted by `delete` while only it holds a commit", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const left = yield* cancelled(world);
          assert.deepStrictEqual(yield* tipsOf(world, left.branch), {
            local: left.head,
            remote: null,
          });
          assert.deepInclude(yield* cleanupOf(left.deliveryId), {
            local: "kept",
            reason: "unpushed",
          });

          // Nothing was committed on the next one: it goes whole.
          const factory = yield* service;
          const empty = yield* world.start;
          const { state } = yield* factory.cancel(empty.deliveryId);
          yield* drainFactory;
          yield* world.endRun(empty.runId, "cancelled");
          yield* drainFactory;
          assert.isFalse(yield* world.exists(empty.worktreePath));
          assert.deepStrictEqual(yield* tipsOf(world, state.branch), { local: null, remote: null });
        }).pipe(Effect.orDie),
      { cleanup: { onCancel: "delete" } },
    ),
  );

  it.live("stays with a worktree that has changes, even under `delete`", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const factory = yield* service;
          const author = yield* world.start;
          yield* fileSystem.writeFileString(path.join(author.worktreePath, "notes.txt"), "mine\n");
          const { state } = yield* factory.cancel(author.deliveryId);
          yield* drainFactory;
          yield* world.endRun(author.runId, "cancelled");
          yield* drainFactory;
          assert.isTrue(yield* world.exists(path.join(author.worktreePath, "notes.txt")));
          assert.isNotNull((yield* tipsOf(world, state.branch)).local);
          assert.deepInclude(yield* cleanupOf(author.deliveryId), {
            local: "kept",
            reason: "checked_out",
          });
        }).pipe(Effect.orDie),
      { cleanup: { onCancel: "delete" } },
    ),
  );
});
