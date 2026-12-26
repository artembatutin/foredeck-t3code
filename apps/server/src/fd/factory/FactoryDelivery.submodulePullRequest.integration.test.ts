import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { PullRequestOperationError } from "@t3tools/contracts/pullRequest";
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
import { awaitedRun, linkOf, passingReview, syncPullRequest } from "./testkit/followThrough.ts";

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
        }),
      { repositories: { names: ["web"] } },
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

  it.live(
    "pins the squash-merged commit, verified again, before the repository that pins it merges",
    () =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            const libOrigin = yield* addLib(world);
            const webOrigin = path.join(path.dirname(world.root), "web.git");
            const { deliveryId, runId, worktreePath } = yield* world.start;
            const { branch } = yield* stateOf(deliveryId);
            const web = path.join(worktreePath, "web");
            const lib = path.join(web, "lib");
            yield* git(web, [...allowFile, "submodule", "--quiet", "update", "--init", "lib"]);
            const inside = yield* commitInside(lib, branch, "feat: export more from lib");
            yield* pin(web, "lib", "chore: bump lib");
            const reviewedWeb = yield* git(web, ["rev-parse", "HEAD"]);
            yield* reviewPasses(world, { deliveryId, runId }, ["web/lib/export.ts"]);

            const done = yield* stateOf(deliveryId);
            assert.isNull(done.block);
            assert.strictEqual(done.status, "done");
            const libPullRequest =
              done.submodules?.[0]?.pullRequest ?? assert.fail("No pull request in lib.");
            const webPullRequest =
              done.repositories?.find(({ name }) => name === "web")?.pullRequest ??
              assert.fail("No pull request in web.");
            // The squash gave lib's work another commit on its main, which web pins from then on.
            const squashed = yield* git(libOrigin, ["rev-parse", "main"]);
            assert.notStrictEqual(squashed, inside);
            const pinned = yield* git(webOrigin, ["rev-parse", "main:lib"]);
            assert.strictEqual(pinned, squashed);
            assert.include((yield* git(libOrigin, ["rev-list", "main"])).split("\n"), pinned);
            // Web's new pin is one commit on its reviewed head, on the delivery's branch, and web
            // merged at that commit, after lib.
            const pinCommit = yield* git(webOrigin, ["rev-parse", `refs/heads/${branch}`]);
            assert.strictEqual(yield* git(webOrigin, ["rev-parse", `${pinCommit}^`]), reviewedWeb);
            assert.strictEqual(yield* git(webOrigin, ["rev-parse", `${pinCommit}:lib`]), squashed);
            assert.deepStrictEqual(world.hostedMerges, [
              { number: libPullRequest.number, expectedHeadSha: inside },
              { number: webPullRequest.number, expectedHeadSha: pinCommit },
            ]);
            // Verified again with the new pin, but not reviewed again: lib holds what was reviewed.
            assert.lengthOf(done.receipts, 2);
            assert.strictEqual(
              done.receipts[1]?.repositories?.find(({ path: name }) => name === "web/lib")?.headSha,
              squashed,
            );
            assert.strictEqual(done.reviewRound, 1);
            // Lib's branch outlived web's merge: Factory deleted it at no point.
            assert.strictEqual(yield* remoteTip(world, libOrigin, branch), inside);
          }),
        { merge: "automatic", mergesInto: "squash", repositories: { names: ["web"] } },
      ),
  );

  it.live(
    "reviews the workspace again when the merged commit holds files that were not reviewed",
    () =>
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
            yield* commitInside(lib, branch, "feat: export more from lib");
            yield* pin(web, "lib", "chore: bump lib");
            // Lib's main moves on after the review, so its squash holds that commit too.
            const other = path.join(path.dirname(world.root), "lib-other");
            yield* git(path.dirname(world.root), ["clone", "--quiet", libOrigin, other]);
            const fileSystem = yield* FileSystem.FileSystem;
            yield* fileSystem.writeFileString(
              path.join(other, "other.ts"),
              "export const other = 1;\n",
            );
            yield* git(other, ["add", "-A"]);
            yield* git(other, [...identity, "commit", "--no-verify", "-m", "feat: something else"]);
            yield* git(other, ["push", "--quiet", "origin", "HEAD:main"]);
            yield* reviewPasses(world, { deliveryId, runId }, ["web/lib/export.ts"]);

            const reviewing = yield* stateOf(deliveryId);
            assert.isNull(reviewing.block);
            assert.strictEqual(reviewing.stage, "review");
            assert.strictEqual(reviewing.reviewRound, 2);
            assert.lengthOf(reviewing.receipts, 2);
            // Lib merged; web waits for the review of its new pin.
            assert.lengthOf(world.hostedMerges, 1);
            assert.strictEqual(reviewing.submodules?.[0]?.pullRequest?.outcome, "merged");
          }),
        { merge: "automatic", mergesInto: "squash", repositories: { names: ["web"] } },
      ),
  );

  it.live(
    "commits nothing and verifies nothing again when a merge commit keeps the pinned one",
    () =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            const libOrigin = yield* addLib(world);
            const webOrigin = path.join(path.dirname(world.root), "web.git");
            const { deliveryId, runId, worktreePath } = yield* world.start;
            const { branch } = yield* stateOf(deliveryId);
            const web = path.join(worktreePath, "web");
            const lib = path.join(web, "lib");
            yield* git(web, [...allowFile, "submodule", "--quiet", "update", "--init", "lib"]);
            const inside = yield* commitInside(lib, branch, "feat: export more from lib");
            yield* pin(web, "lib", "chore: bump lib");
            const reviewedWeb = yield* git(web, ["rev-parse", "HEAD"]);
            yield* reviewPasses(world, { deliveryId, runId }, ["web/lib/export.ts"]);

            const done = yield* stateOf(deliveryId);
            assert.isNull(done.block);
            assert.strictEqual(done.status, "done");
            // Lib's main holds the pinned commit itself, so web merged its reviewed head as it was.
            assert.include((yield* git(libOrigin, ["rev-list", "main"])).split("\n"), inside);
            assert.strictEqual(
              yield* git(webOrigin, ["rev-parse", `refs/heads/${branch}`]),
              reviewedWeb,
            );
            assert.strictEqual(yield* git(webOrigin, ["rev-parse", "main:lib"]), inside);
            assert.deepStrictEqual(
              world.hostedMerges.map(({ expectedHeadSha }) => expectedHeadSha),
              [inside, reviewedWeb],
            );
            assert.lengthOf(done.receipts, 1);
          }),
        { merge: "automatic", mergesInto: "merge", repositories: { names: ["web"] } },
      ),
  );

  it.live("leaves the repository unmerged when its submodule does not merge, naming both", () =>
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
          world.hostMergeAnswers.push(
            Effect.fail(
              new PullRequestOperationError({
                operation: "runAction",
                detail: "Required status check is expected.",
              }),
            ),
          );
          yield* reviewPasses(world, { deliveryId, runId }, ["web/lib/export.ts"]);

          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          const libPullRequest =
            blocked.submodules?.[0]?.pullRequest ?? assert.fail("No pull request in lib.");
          const webPullRequest =
            blocked.repositories?.find(({ name }) => name === "web")?.pullRequest ??
            assert.fail("No pull request in web.");
          const detail = blockDetail(blocked);
          assert.include(detail, `#${libPullRequest.number} in repository web/lib was not merged:`);
          assert.include(detail, `Not tried: #${webPullRequest.number} in repository web.`);
          // Only lib's merge was asked for, and nothing landed.
          assert.deepStrictEqual(world.hostedMerges, [
            { number: libPullRequest.number, expectedHeadSha: inside },
          ]);
          assert.notInclude((yield* git(libOrigin, ["rev-list", "main"])).split("\n"), inside);
        }),
      { merge: "automatic", mergesInto: "squash", repositories: { names: ["web"] } },
    ),
  );

  it.live(
    "pins a nested submodule's merged commit up to the repository at the top, innermost first",
    () =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            yield* addLib(world, { nested: true });
            const parent = path.dirname(world.root);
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
            yield* commitInside(inner, branch, "feat: export more from inner");
            yield* git(lib, ["switch", "--quiet", "-c", branch]);
            yield* pin(lib, "inner", "chore: bump inner");
            yield* pin(web, "lib", "chore: bump lib");
            yield* reviewPasses(world, { deliveryId, runId }, ["web/lib/inner/export.ts"]);

            const done = yield* stateOf(deliveryId);
            assert.isNull(done.block);
            assert.strictEqual(done.status, "done");
            // Each merged innermost first, and each pin web's main names is on its submodule's main.
            const innerMain = yield* git(path.join(parent, "inner.git"), ["rev-parse", "main"]);
            const libMain = yield* git(path.join(parent, "lib.git"), ["rev-parse", "main"]);
            assert.strictEqual(
              yield* git(path.join(parent, "lib.git"), ["rev-parse", "main:inner"]),
              innerMain,
            );
            assert.strictEqual(
              yield* git(path.join(parent, "web.git"), ["rev-parse", "main:lib"]),
              libMain,
            );
            assert.lengthOf(world.hostedMerges, 3);
            // Inner's merge moved two pins in one round, lib's merge web's in another.
            assert.lengthOf(done.receipts, 3);
            assert.strictEqual(done.reviewRound, 1);
          }),
        { merge: "automatic", mergesInto: "squash", repositories: { names: ["web"] } },
      ),
  );

  /**
   * A host whose queue takes lib's merge in: the delivery waits, then lib merges, its watch
   * reports it, and Factory asks for web's merge again, pinning lib's squashed commit first. With
   * `moveWebMain`, web's main gains a commit before lib's merge lands.
   */
  const queuedLibMerge = (world: World, options: { readonly moveWebMain: boolean }) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fileSystem = yield* FileSystem.FileSystem;
      const libOrigin = yield* addLib(world);
      const webOrigin = path.join(path.dirname(world.root), "web.git");
      const { deliveryId, runId, worktreePath, threadId } = yield* world.start;
      const { branch } = yield* stateOf(deliveryId);
      const web = path.join(worktreePath, "web");
      const lib = path.join(web, "lib");
      yield* git(web, [...allowFile, "submodule", "--quiet", "update", "--init", "lib"]);
      const inside = yield* commitInside(lib, branch, "feat: export more from lib");
      yield* pin(web, "lib", "chore: bump lib");
      const reviewedWeb = yield* git(web, ["rev-parse", "HEAD"]);
      yield* reviewPasses(world, { deliveryId, runId }, ["web/lib/export.ts"]);

      // Lib's merge is only queued, so web's waits for it.
      const queued = yield* stateOf(deliveryId);
      assert.isNull(queued.block);
      assert.strictEqual(queued.status, "pr_open");
      const libPullRequest =
        queued.submodules?.[0]?.pullRequest ?? assert.fail("No pull request in lib.");
      const webPullRequest =
        queued.repositories?.find(({ name }) => name === "web")?.pullRequest ??
        assert.fail("No pull request in web.");
      assert.deepStrictEqual(world.hostedMerges, [
        { number: libPullRequest.number, expectedHeadSha: inside },
      ]);

      let movedMain: string | null = null;
      if (options.moveWebMain) {
        const other = path.join(path.dirname(world.root), "web-other");
        yield* git(path.dirname(world.root), ["clone", "--quiet", webOrigin, other]);
        yield* fileSystem.writeFileString(
          path.join(other, "other.ts"),
          "export const other = 1;\n",
        );
        yield* git(other, ["add", "-A"]);
        yield* git(other, [...identity, "commit", "--no-verify", "-m", "feat: something else"]);
        yield* git(other, ["push", "--quiet", "origin", "HEAD:main"]);
        movedMain = yield* git(other, ["rev-parse", "HEAD"]);
      }

      yield* world.landQueuedMerge(libPullRequest.number);
      yield* syncPullRequest(
        threadId,
        yield* linkOf(threadId, libPullRequest.number, libPullRequest.url),
        "merged",
      );
      yield* drainFactory;

      const squashed = yield* git(libOrigin, ["rev-parse", "main"]);
      assert.notStrictEqual(squashed, inside);
      const webHead = yield* git(webOrigin, ["rev-parse", `refs/heads/${branch}`]);
      return {
        state: yield* stateOf(deliveryId),
        inside,
        reviewedWeb,
        squashed,
        webHead,
        webOrigin,
        movedMain,
        libPullRequest,
        webPullRequest,
      };
    });

  it.live("asks for web's merge again once lib's queued merge lands, pinning it first", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const merged = yield* queuedLibMerge(world, { moveWebMain: false });
          assert.isNull(merged.state.block);
          // One pin commit on web's reviewed head, verified, then web's merge at it.
          const { webOrigin } = merged;
          assert.strictEqual(
            yield* git(webOrigin, ["rev-parse", `${merged.webHead}^`]),
            merged.reviewedWeb,
          );
          assert.strictEqual(
            yield* git(webOrigin, ["rev-parse", `${merged.webHead}:lib`]),
            merged.squashed,
          );
          assert.lengthOf(merged.state.receipts, 2);
          assert.deepStrictEqual(world.hostedMerges, [
            { number: merged.libPullRequest.number, expectedHeadSha: merged.inside },
            { number: merged.webPullRequest.number, expectedHeadSha: merged.webHead },
          ]);
        }),
      {
        merge: "automatic",
        mergesInto: "squash",
        queuesMerges: true,
        repositories: { names: ["web"] },
      },
    ),
  );

  it.live("brings in web's base that moved while lib's merge was queued before web merges", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const merged = yield* queuedLibMerge(world, { moveWebMain: true });
          assert.isNull(merged.state.block);
          const { webOrigin } = merged;
          // Once lib merged, web's moved main is checked again: brought in by a refresh round,
          // then lib's new pin committed on it, each verified, and web merged at that commit.
          const [, refreshed] = (yield* git(webOrigin, [
            "rev-list",
            "--parents",
            "-n",
            "1",
            merged.webHead,
          ])).split(" ");
          assert.strictEqual(
            yield* git(webOrigin, ["rev-list", "--parents", "-n", "1", refreshed ?? ""]),
            `${refreshed} ${merged.reviewedWeb} ${merged.movedMain}`,
          );
          assert.strictEqual(
            yield* git(webOrigin, ["rev-parse", `${merged.webHead}:lib`]),
            merged.squashed,
          );
          assert.lengthOf(merged.state.receipts, 3);
          assert.deepStrictEqual(world.hostedMerges, [
            { number: merged.libPullRequest.number, expectedHeadSha: merged.inside },
            { number: merged.webPullRequest.number, expectedHeadSha: merged.webHead },
          ]);
        }),
      {
        merge: "automatic",
        mergesInto: "squash",
        queuesMerges: true,
        repositories: { names: ["web"] },
      },
    ),
  );
});
