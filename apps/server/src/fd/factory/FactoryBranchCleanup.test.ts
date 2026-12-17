import { assert, describe, it } from "@effect/vitest";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as Factory from "./index.ts";
import { toFactoryDelivery } from "./snapshot.ts";
import {
  authorCommits,
  drainFactory,
  git,
  type Services,
  stateOf,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import { authorAndReview, awaitedRun, passingReview } from "./testkit/followThrough.ts";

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

/** A delivery across `api` and `web` in a project folder, which only tests may start. */
const inWorkspace = <A, E>(
  body: (world: World) => Effect.Effect<A, E, Services>,
  options: Omit<NonNullable<Parameters<typeof withProject>[2]>, "repositories"> = {},
) =>
  withProject(verifyCommands.passes, body, {
    ...options,
    repositories: { names: ["api", "web"] },
  }).pipe(Effect.provideService(Factory.FactoryService.SeveralRepositoryStartsForTests, true));

/** Reviews of a workspace cite a file by its repository. */
const workspaceReview = {
  ...passingReview(),
  acceptance: passingReview().acceptance.map((criterion) => ({
    ...criterion,
    paths: ["api/export.ts"],
  })),
};

/** A commit in each repository, verified and reviewed: its pull requests are open. */
const reviewedWorkspace = (world: World) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const factory = yield* service;
    const author = yield* world.start;
    const checkout = (name: string) => path.join(author.worktreePath, name);
    for (const name of ["api", "web"]) {
      yield* authorCommits(checkout(name), `feat: add the ${name} export`);
    }
    yield* world.endRun(author.runId, "completed");
    yield* drainFactory;
    const reviewer = yield* awaitedRun(author.deliveryId);
    yield* factory.submitReview({ threadId: reviewer.threadId, review: workspaceReview });
    yield* world.endRun(reviewer.runId, "completed");
    yield* drainFactory;
    const state = yield* stateOf(author.deliveryId);
    const head = (name: string) =>
      state.receipts.at(-1)?.repositories?.find((each) => each.path === name)?.headSha ??
      assert.fail(`No verified head in ${name}.`);
    return {
      ...author,
      checkout,
      branch: state.branch,
      heads: { api: head("api"), web: head("web") },
    };
  });

/** Where the branch points in the owner's checkout of a repository and on its own origin. */
const repositoryTips = (world: World, name: string, branch: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const checkout = path.join(world.root, name);
    const local = yield* git(checkout, [
      "for-each-ref",
      "--format=%(objectname)",
      `refs/heads/${branch}`,
    ]);
    const remote = yield* git(checkout, ["ls-remote", "origin", `refs/heads/${branch}`]);
    return { local: local || null, remote: remote.split("\t")[0] || null };
  });

/** What became of the branch in each repository, as clients are sent it. */
const repositoryCleanupsOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(service, (factory) => factory.get(deliveryId)).pipe(
    Effect.map((delivery) =>
      Object.fromEntries(
        (toFactoryDelivery(Option.getOrThrow(delivery)).repositories ?? []).map(
          ({ path, branchCleanup }) => [path, branchCleanup],
        ),
      ),
    ),
  );

/** The owner's checkout of a repository: its branch and whether anything in it changed. */
const ownerCheckout = (world: World, name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const checkout = path.join(world.root, name);
    return {
      branch: yield* git(checkout, ["branch", "--show-current"]),
      status: yield* git(checkout, ["status", "--porcelain"]),
    };
  });

describe("a merged delivery across several repositories", () => {
  it.live(
    "removes its workspace, and its branch here and on each origin, noted per repository",
    () =>
      inWorkspace(
        (world) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            const done = yield* reviewedWorkspace(world);
            assert.strictEqual((yield* stateOf(done.deliveryId)).status, "done");

            assert.isFalse(yield* world.exists(done.worktreePath));
            for (const name of ["api", "web"] as const) {
              assert.deepStrictEqual(yield* repositoryTips(world, name, done.branch), {
                local: null,
                remote: null,
              });
              assert.deepStrictEqual(yield* ownerCheckout(world, name), {
                branch: "main",
                status: "",
              });
            }
            assert.deepStrictEqual(yield* repositoryCleanupsOf(done.deliveryId), {
              api: { local: "deleted", remote: "deleted", sha: done.heads.api },
              web: { local: "deleted", remote: "deleted", sha: done.heads.web },
            });

            // The owner's own branch of that name, made since, is not the delivery's: a later
            // close-out in the project leaves it.
            const api = path.join(world.root, "api");
            yield* git(api, ["branch", done.branch, "main"]);
            const ownersTip = yield* git(api, ["rev-parse", done.branch]);
            const factory = yield* service;
            const next = yield* world.start;
            yield* factory.cancel(next.deliveryId);
            yield* drainFactory;
            yield* world.endRun(next.runId, "cancelled");
            yield* drainFactory;
            assert.strictEqual(yield* git(api, ["rev-parse", done.branch]), ownersTip);
          }).pipe(Effect.orDie),
        { merge: "automatic" },
      ),
  );

  it.live("keeps the workspace and the second's branch for an unpushed commit, saying why", () => {
    const logged: Array<string> = [];
    const logger = Logger.make(({ message }) => {
      logged.push((Array.isArray(message) ? message : [message]).map(String).join(" "));
    });
    return inWorkspace((world) =>
      Effect.gen(function* () {
        const factory = yield* service;
        const open = yield* reviewedWorkspace(world);
        assert.strictEqual((yield* stateOf(open.deliveryId)).status, "pr_open");
        yield* authorCommits(open.checkout("web"), "feat: one more thing", "export const y = 2;\n");
        const later = yield* git(open.checkout("web"), ["rev-parse", "HEAD"]);

        yield* factory.merge(open.deliveryId);
        yield* drainFactory;
        assert.strictEqual((yield* stateOf(open.deliveryId)).status, "done");

        assert.isTrue(yield* world.exists(open.worktreePath));
        assert.strictEqual(yield* git(open.checkout("web"), ["rev-parse", "HEAD"]), later);
        assert.include(
          logged,
          "factory kept an ended delivery's workspace: repository web: its remote lacks commits made in it",
        );
        // Checked out in the workspace it keeps, the branch stays in each, here and on origin.
        assert.deepStrictEqual(yield* repositoryTips(world, "web", open.branch), {
          local: later,
          remote: open.heads.web,
        });
        assert.deepStrictEqual(yield* repositoryTips(world, "api", open.branch), {
          local: open.heads.api,
          remote: open.heads.api,
        });
        assert.deepStrictEqual(yield* repositoryCleanupsOf(open.deliveryId), {
          api: { local: "kept", remote: "kept", reason: "checked_out" },
          web: { local: "kept", remote: "kept", reason: "checked_out" },
        });
        for (const name of ["api", "web"]) {
          assert.deepStrictEqual(yield* ownerCheckout(world, name), { branch: "main", status: "" });
        }

        // Once the owner took the workspace down, a later close-out tries each again: web's
        // branch here holds a commit nothing merged, so it alone stays.
        const path = yield* Path.Path;
        for (const name of ["api", "web"]) {
          yield* git(path.join(world.root, name), [
            "worktree",
            "remove",
            "--force",
            open.checkout(name),
          ]);
        }
        const next = yield* world.start;
        yield* factory.cancel(next.deliveryId);
        yield* drainFactory;
        yield* world.endRun(next.runId, "cancelled");
        yield* drainFactory;
        assert.deepStrictEqual(yield* repositoryTips(world, "api", open.branch), {
          local: null,
          remote: null,
        });
        assert.deepStrictEqual(yield* repositoryTips(world, "web", open.branch), {
          local: later,
          remote: null,
        });
        assert.deepStrictEqual(yield* repositoryCleanupsOf(open.deliveryId), {
          api: { local: "deleted", remote: "deleted", sha: open.heads.api },
          web: { local: "kept", remote: "deleted", sha: open.heads.web, reason: "unmerged" },
        });
      }).pipe(Effect.orDie),
    ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: true })));
  });
});
