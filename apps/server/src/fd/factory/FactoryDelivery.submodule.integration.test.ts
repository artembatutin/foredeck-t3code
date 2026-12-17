import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  authorCommits,
  drainFactory,
  git,
  stateOf,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import { awaitedRun, passingReview, reviewPasses } from "./testkit/followThrough.ts";
import * as Factory from "./index.ts";

/**
 * A commit made inside a submodule exists only on this machine, and Factory pushes none, so a
 * branch that points a submodule at one is never published, in a project of one repository or of
 * several. A submodule moved to, or added at, a commit its own remote holds publishes as before.
 */

const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];
const allowFile = ["-c", "protocol.file.allow=always"];

/** Adds the submodule `lib`, from its own bare origin with one commit, to `repository`'s main. */
const addSubmodule = (world: World, repository: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = path.dirname(world.root);
    const origin = path.join(parent, "lib.git");
    const seed = path.join(parent, "lib-seed");
    yield* git(parent, ["init", "--bare", "-b", "main", origin]);
    yield* fileSystem.makeDirectory(seed);
    yield* git(seed, ["init", "-b", "main"]);
    yield* fileSystem.writeFileString(path.join(seed, "lib.ts"), "export const lib = 1;\n");
    yield* git(seed, ["add", "-A"]);
    yield* git(seed, [...identity, "commit", "--no-verify", "-m", "chore: initial commit"]);
    yield* git(seed, ["push", "--quiet", origin, "main"]);
    yield* git(repository, [...allowFile, "submodule", "--quiet", "add", origin, "lib"]);
    yield* git(repository, [...identity, "commit", "--no-verify", "-m", "chore: add lib"]);
    yield* git(repository, ["push", "--quiet", "origin", "main"]);
    return origin;
  }).pipe(Effect.orDie);

/** As the author would: a commit inside the checkout's `lib`, then the checkout points at it. */
const commitInSubmodule = (checkout: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const lib = path.join(checkout, "lib");
    yield* git(checkout, [...allowFile, "submodule", "--quiet", "update", "--init", "lib"]);
    yield* authorCommits(lib, "feat: export more from lib", "export const more = 1;\n");
    const inside = yield* git(lib, ["rev-parse", "HEAD"]);
    yield* git(checkout, ["add", "lib"]);
    yield* git(checkout, [...identity, "commit", "--no-verify", "-m", "chore: bump lib"]);
    return inside;
  }).pipe(Effect.orDie);

const blockDetail = (state: Effect.Success<ReturnType<typeof stateOf>>) =>
  state.block?.reason === "effect_failed" ? state.block.detail : assert.fail("No failed effect.");

describe("Factory with a commit made inside a submodule", () => {
  it.live("blocks before publishing anything in a project of one repository, naming it", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const libOrigin = yield* addSubmodule(world, world.root);
        const { deliveryId, runId, worktreePath } = yield* world.start;
        yield* authorCommits(worktreePath, "feat: add the export button");
        const inside = yield* commitInSubmodule(worktreePath);
        yield* world.endRun(runId, "completed");
        yield* reviewPasses(world, deliveryId);
        yield* drainFactory;

        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.strictEqual(blocked.stage, "pr");
        assert.isNull(blocked.pullRequest);
        assert.strictEqual(
          blockDetail(blocked),
          "Factory could not open the pull request. Nothing was published: its commits move submodule \"lib\" to a commit made inside it, which Factory cannot publish yet. Push the submodule's commit from its own repository and point the branch at it there, or take the submodule's change off the branch, then Resume; or cancel this delivery.",
        );
        // Nothing went out: no pull request, no branch on the origin, no commit in lib's.
        assert.deepStrictEqual(world.pullRequestCalls, []);
        assert.strictEqual(yield* git(world.root, ["ls-remote", "origin", blocked.branch]), "");
        assert.notInclude(yield* git(world.root, ["ls-remote", libOrigin]), inside);
      }),
    ),
  );

  it.live("blocks before publishing in any repository of a workspace, naming both", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const factory = yield* Factory.FactoryService.FactoryService;
          yield* addSubmodule(world, path.join(world.root, "web"));
          const { deliveryId, runId, worktreePath } = yield* world.start;
          yield* authorCommits(path.join(worktreePath, "api"), "feat: add the export endpoint");
          yield* commitInSubmodule(path.join(worktreePath, "web"));
          yield* world.endRun(runId, "completed");
          const reviewer = yield* awaitedRun(deliveryId);
          yield* factory.submitReview({
            threadId: reviewer.threadId,
            review: {
              ...passingReview(),
              acceptance: passingReview().acceptance.map((criterion) => ({
                ...criterion,
                paths: ["api/export.ts"],
              })),
            },
          });
          yield* world.endRun(reviewer.runId, "completed");
          yield* drainFactory;

          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.include(
            blockDetail(blocked),
            'Nothing was published: in repository web, its commits move submodule "lib" to a commit made inside it, which Factory cannot publish yet.',
          );
          // Judged before the first push: not even the other repository's went out.
          assert.deepStrictEqual(world.pullRequestCalls, []);
          for (const name of ["api", "web"]) {
            assert.strictEqual(
              yield* git(path.join(world.root, name), ["ls-remote", "origin", blocked.branch]),
              "",
            );
          }
        }),
      { repositories: { names: ["api", "web"] } },
    ),
  );

  it.live("publishes a move of a submodule to a commit its remote already holds", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        yield* addSubmodule(world, world.root);
        const { deliveryId, runId, worktreePath } = yield* world.start;
        yield* authorCommits(worktreePath, "feat: add the export button");
        yield* commitInSubmodule(worktreePath);
        // As after `git submodule update --remote`: the commit is on lib's remote already.
        yield* git(path.join(worktreePath, "lib"), ["push", "--quiet", "origin", "HEAD:main"]);
        yield* world.endRun(runId, "completed");
        yield* reviewPasses(world, deliveryId);
        yield* drainFactory;

        const published = yield* stateOf(deliveryId);
        assert.isNull(published.block);
        assert.isNotNull(published.pullRequest);
        assert.notStrictEqual(
          yield* git(world.root, ["ls-remote", "origin", published.branch]),
          "",
        );
      }),
    ),
  );

  it.live("publishes a submodule the branch adds at a commit its remote holds", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const libOrigin = yield* addSubmodule(world, world.root);
        yield* git(world.root, ["rm", "--quiet", "lib"]);
        yield* git(world.root, [...identity, "commit", "--no-verify", "-m", "chore: drop lib"]);
        yield* git(world.root, ["push", "--quiet", "origin", "main"]);
        const { deliveryId, runId, worktreePath } = yield* world.start;
        yield* authorCommits(worktreePath, "feat: add the export button");
        yield* git(worktreePath, [...allowFile, "submodule", "--quiet", "add", libOrigin, "lib"]);
        yield* git(worktreePath, [...identity, "commit", "--no-verify", "-m", "chore: add lib"]);
        yield* world.endRun(runId, "completed");
        yield* reviewPasses(world, deliveryId);
        yield* drainFactory;

        const published = yield* stateOf(deliveryId);
        assert.isNull(published.block);
        assert.isNotNull(published.pullRequest);
      }),
    ),
  );
});
