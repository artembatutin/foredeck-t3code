import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as Factory from "./index.ts";
import {
  authorCommits,
  drainFactory,
  git,
  stateOf,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import { awaitedRun, passingReview } from "./testkit/followThrough.ts";

/**
 * A delivery across repositories whose workspace checks out a submodule: a change inside the
 * submodule is its own pull request, pushed to the submodule's own remote before the repository
 * that pins it, and linked with the others. A submodule the delivery leaves alone is left alone.
 */

const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];
const allowFile = ["-c", "protocol.file.allow=always"];

/** A repository with one commit, pushed to its own bare origin `<name>.git` beside the project. */
const seeded = (world: World, name: string, submodules: ReadonlyArray<string> = []) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parent = path.dirname(world.root);
    const origin = path.join(parent, `${name}.git`);
    const seed = path.join(parent, `${name}-seed`);
    yield* git(parent, ["init", "--bare", "-b", "main", origin]);
    yield* fileSystem.makeDirectory(seed);
    yield* git(seed, ["init", "-b", "main"]);
    yield* fileSystem.writeFileString(path.join(seed, `${name}.ts`), `export const ${name} = 1;\n`);
    for (const submodule of submodules) {
      yield* git(seed, [
        ...allowFile,
        "submodule",
        "--quiet",
        "add",
        path.join(parent, `${submodule}.git`),
        submodule,
      ]);
    }
    yield* git(seed, ["add", "-A"]);
    yield* git(seed, [...identity, "commit", "--no-verify", "-m", "chore: initial commit"]);
    yield* git(seed, ["push", "--quiet", origin, "main"]);
    return origin;
  }).pipe(Effect.orDie);

/** Pins `lib` (holding `inner` when `nested`) in the project's repository `web`, on its main. */
const addLib = (world: World, options: { readonly nested?: boolean } = {}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    if (options.nested === true) yield* seeded(world, "inner");
    const origin = yield* seeded(world, "lib", options.nested === true ? ["inner"] : []);
    const web = path.join(world.root, "web");
    yield* git(web, [...allowFile, "submodule", "--quiet", "add", origin, "lib"]);
    yield* git(web, [...identity, "commit", "--no-verify", "-m", "chore: add lib"]);
    yield* git(web, ["push", "--quiet", "origin", "main"]);
    return origin;
  }).pipe(Effect.orDie);

/** As the author is told: the change on the delivery's branch inside it, then the new pin. */
const commitInside = (checkout: string, branch: string, subject: string) =>
  Effect.gen(function* () {
    yield* git(checkout, ["switch", "--quiet", "-c", branch]);
    yield* authorCommits(checkout, subject, `export const changed = ${JSON.stringify(subject)};\n`);
    return yield* git(checkout, ["rev-parse", "HEAD"]);
  }).pipe(Effect.orDie);

const pin = (repository: string, submodule: string, subject: string) =>
  Effect.gen(function* () {
    yield* git(repository, ["add", submodule]);
    yield* git(repository, [...identity, "commit", "--no-verify", "-m", subject]);
  }).pipe(Effect.orDie);

/** Ends the author's run, then passes the one review with `paths` proving the criteria. */
const reviewPasses = (
  world: World,
  author: Pick<Effect.Success<World["start"]>, "deliveryId" | "runId">,
  paths: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const factory = yield* Factory.FactoryService.FactoryService;
    yield* world.endRun(author.runId, "completed");
    const reviewer = yield* awaitedRun(author.deliveryId);
    yield* factory.submitReview({
      threadId: reviewer.threadId,
      review: {
        ...passingReview(),
        acceptance: passingReview().acceptance.map((criterion) => ({ ...criterion, paths })),
      },
    });
    yield* world.endRun(reviewer.runId, "completed");
    yield* drainFactory;
  });

/** Where `branch` points on the bare origin at `origin`; empty when it holds none. */
const remoteTip = (world: World, origin: string, branch: string) =>
  git(world.root, ["ls-remote", origin, `refs/heads/${branch}`]).pipe(
    Effect.map((line) => line.split("\t")[0] ?? ""),
  );

const blockDetail = (state: Effect.Success<ReturnType<typeof stateOf>>) =>
  state.block?.reason === "effect_failed" ? state.block.detail : assert.fail("No failed effect.");

describe("Factory with a change inside a submodule of a workspace", () => {
  it.live("opens its own pull request, published before the one that pins it", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const libOrigin = yield* addLib(world);
          const { deliveryId, runId, worktreePath } = yield* world.start;
          const { branch } = yield* stateOf(deliveryId);
          const web = path.join(worktreePath, "web");
          const lib = path.join(web, "lib");
          yield* git(web, [...allowFile, "submodule", "--quiet", "update", "--init", "lib"]);
          const inside = yield* commitInside(lib, branch, "feat: export more from lib");
          yield* pin(web, "lib", "chore: bump lib");
          yield* reviewPasses(world, { deliveryId, runId }, ["web/lib/export.ts"]);

          const opened = yield* stateOf(deliveryId);
          assert.isNull(opened.block);
          assert.strictEqual(opened.status, "pr_open");
          // Two pull requests: the submodule's first, so its commit was on its remote before
          // the push of the pin that names it.
          const created = world.pullRequestCalls.filter(
            ({ input }) => input.action === "create_pr",
          );
          assert.deepStrictEqual(
            created.map(({ input, head }) => ({ cwd: input.cwd, head })),
            [
              { cwd: lib, head: inside },
              { cwd: web, head: yield* git(web, ["rev-parse", "HEAD"]) },
            ],
          );
          assert.strictEqual(yield* remoteTip(world, libOrigin, branch), inside);
          // The pin web's remote holds names that very commit.
          const webOrigin = path.join(path.dirname(world.root), "web.git");
          assert.strictEqual(
            yield* git(webOrigin, ["rev-parse", `refs/heads/${branch}:lib`]),
            inside,
          );
          // Recorded with the rest: the submodule by its name, marked as web's.
          const webPullRequest =
            opened.repositories?.find(({ name }) => name === "web")?.pullRequest ??
            assert.fail("No pull request in web.");
          const [submodule] = opened.submodules ?? [];
          assert.deepInclude(submodule, { name: "web/lib", submoduleOf: "web" });
          const libPullRequest = submodule?.pullRequest ?? assert.fail("No pull request in lib.");
          // Each lists the other.
          assert.include(world.hostedPullRequestBody(libPullRequest.number), webPullRequest.url);
          assert.include(world.hostedPullRequestBody(webPullRequest.number), libPullRequest.url);
          // Its pipeline merges by itself, but not a submodule's: the owner merges them, and a
          // merge asked of Factory merges nothing, saying so.
          assert.deepStrictEqual(world.hostedMerges, []);
          yield* (yield* Factory.FactoryService.FactoryService)
            .merge(deliveryId)
            .pipe(Effect.orDie);
          yield* drainFactory;
          const held = yield* stateOf(deliveryId);
          assert.include(
            blockDetail(held),
            "Factory does not merge a pull request in a submodule yet, and this delivery opened one in submodule web/lib. Nothing was merged",
          );
          assert.deepStrictEqual(world.hostedMerges, []);
        }),
      { merge: "automatic", repositories: { names: ["web"] } },
    ),
  );

  it.live("opens one pull request for a change in its repository alone", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const libOrigin = yield* addLib(world);
          const { deliveryId, runId, worktreePath } = yield* world.start;
          const web = path.join(worktreePath, "web");
          yield* git(web, [...allowFile, "submodule", "--quiet", "update", "--init", "lib"]);
          yield* authorCommits(web, "feat: add the export button");
          yield* reviewPasses(world, { deliveryId, runId }, ["web/export.ts"]);

          const opened = yield* stateOf(deliveryId);
          assert.isNull(opened.block);
          assert.isNotNull(opened.pullRequest);
          assert.deepStrictEqual(
            world.pullRequestCalls.map(({ input }) => input.cwd),
            [web],
          );
          assert.isUndefined(opened.submodules);
          // Nothing reached the submodule's remote: it holds its main alone.
          assert.deepStrictEqual(
            (yield* git(world.root, ["ls-remote", "--heads", libOrigin]))
              .split("\n")
              .map((line) => line.split("\t")[1]),
            ["refs/heads/main"],
          );
        }),
      { repositories: { names: ["web"] } },
    ),
  );

  it.live("handles a submodule nested in one the same, innermost first", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          yield* addLib(world, { nested: true });
          const { deliveryId, runId, worktreePath } = yield* world.start;
          const { branch } = yield* stateOf(deliveryId);
          const web = path.join(worktreePath, "web");
          const lib = path.join(web, "lib");
          const inner = path.join(lib, "inner");
          yield* git(web, [
            ...allowFile,
            "submodule",
            "--quiet",
            "update",
            "--init",
            "--recursive",
          ]);
          const innerHead = yield* commitInside(inner, branch, "feat: export more from inner");
          yield* git(lib, ["switch", "--quiet", "-c", branch]);
          yield* pin(lib, "inner", "chore: bump inner");
          yield* pin(web, "lib", "chore: bump lib");
          yield* reviewPasses(world, { deliveryId, runId }, ["web/lib/inner/export.ts"]);

          const opened = yield* stateOf(deliveryId);
          assert.isNull(opened.block);
          assert.deepStrictEqual(
            world.pullRequestCalls
              .filter(({ input }) => input.action === "create_pr")
              .map(({ input }) => input.cwd),
            [inner, lib, web],
          );
          assert.deepStrictEqual(
            (opened.submodules ?? [])
              .map(({ name, submoduleOf }) => ({ name, submoduleOf }))
              .toSorted((a, b) => a.name.localeCompare(b.name)),
            [
              { name: "web/lib", submoduleOf: "web" },
              { name: "web/lib/inner", submoduleOf: "web/lib" },
            ],
          );
          assert.strictEqual(
            yield* remoteTip(world, path.join(path.dirname(world.root), "inner.git"), branch),
            innerHead,
          );
        }),
      { repositories: { names: ["web"] } },
    ),
  );

  it.live("blocks a changed submodule with no remote before publishing, naming it", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const libOrigin = yield* addLib(world);
          const { deliveryId, runId, worktreePath } = yield* world.start;
          const { branch } = yield* stateOf(deliveryId);
          const web = path.join(worktreePath, "web");
          const lib = path.join(web, "lib");
          yield* git(web, [...allowFile, "submodule", "--quiet", "update", "--init", "lib"]);
          yield* git(lib, ["remote", "remove", "origin"]);
          yield* commitInside(lib, branch, "feat: export more from lib");
          yield* pin(web, "lib", "chore: bump lib");
          yield* reviewPasses(world, { deliveryId, runId }, ["web/lib/export.ts"]);

          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.strictEqual(blocked.stage, "pr");
          assert.include(
            blockDetail(blocked),
            'Nothing was published: in repository web/lib, submodule "web/lib" holds commits to publish but has no remote Factory can push them to',
          );
          assert.deepStrictEqual(world.pullRequestCalls, []);
          assert.strictEqual(yield* remoteTip(world, libOrigin, branch), "");
          assert.strictEqual(
            yield* remoteTip(world, path.join(path.dirname(world.root), "web.git"), branch),
            "",
          );
        }),
      { repositories: { names: ["web"] } },
    ),
  );
});
