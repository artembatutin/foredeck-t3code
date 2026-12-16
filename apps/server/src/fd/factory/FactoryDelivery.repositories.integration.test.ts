import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistryMock from "../../provider/testUtils/providerRegistryMock.ts";
import { workBranchName } from "../work-management/index.ts";
import * as Factory from "./index.ts";
import * as FactoryEvidence from "./verify/FactoryEvidence.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import { launchWorkspace } from "./pipeline/stages/agent.ts";
import { git } from "./testkit/gitCommand.ts";
import {
  realTaskFolders,
  type Services,
  stateOf,
  verifyCommands,
  type World,
  withProject,
} from "./testkit/deliveryHarness.ts";

/**
 * A delivery in a project folder that holds several repositories, on the server's real stack with
 * core's real task folders: one workspace holds every repository, each a worktree on one branch.
 * Such a start is refused outside tests, so each case turns it on.
 */

const service = Factory.FactoryService.FactoryService;

const inSeveral = <A, E>(
  body: (world: World) => Effect.Effect<A, E, Services>,
  options: Parameters<typeof withProject>[2],
) =>
  withProject(verifyCommands.passes, body, options).pipe(
    Effect.provideService(Factory.FactoryService.SeveralRepositoryStartsForTests, true),
  );

const head = (cwd: string, ref = "HEAD") =>
  git(cwd, ["rev-parse", ref]).pipe(Effect.map((out) => out.trim()));

/** The checkout `cwd` is a worktree of, by its shared Git folder. */
const repositoryOf = (cwd: string) =>
  git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).pipe(
    Effect.map((out) => out.trim()),
  );

const realPath = (target: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) => fileSystem.realPath(target));

/** The item's branch name, as a new delivery of it first tries it. */
const itemBranch = (world: World) =>
  workBranchName({ kind: "markdown", ref: world.itemRef, title: world.itemTitle });

const startRefusal = (world: World) =>
  Effect.flatMap(service, (factory) => Effect.flip(factory.start({ itemRef: world.itemRef })));

describe("Factory delivery in a project of several repositories", () => {
  it.live("gives the author every repository as a worktree on one branch, with each baseline", () =>
    inSeveral(
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const fileSystem = yield* FileSystem.FileSystem;
          const api = path.join(world.root, "api");
          const web = path.join(world.root, "web");
          // Items start from the checkout here, and web's has a commit its remote lacks.
          yield* fileSystem.writeFileString(path.join(web, "LOCAL.md"), "# Local\n");
          yield* git(web, ["add", "-A"]);
          yield* git(web, [
            "-c",
            "user.name=Grace Hopper",
            "-c",
            "user.email=grace@example.com",
            "commit",
            "--no-verify",
            "-m",
            "docs: add local notes",
          ]);
          const starts = { api: yield* head(api), web: yield* head(web) };
          assert.notStrictEqual(starts.web, yield* head(web, "origin/main"));

          const { deliveryId, threadId, worktreePath } = yield* world.start;
          const state = yield* stateOf(deliveryId);

          // The author's thread works in one folder that holds both repositories' worktrees.
          const { thread } = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadRecords(
            threadId,
            [],
          );
          assert.strictEqual(thread.worktreePath, worktreePath);
          assert.notStrictEqual(yield* realPath(worktreePath), yield* realPath(world.root));
          for (const [name, repository] of [
            ["api", api],
            ["web", web],
          ] as const) {
            const checkout = path.join(worktreePath, name);
            assert.strictEqual(
              (yield* git(checkout, ["branch", "--show-current"])).trim(),
              state.branch,
            );
            assert.strictEqual(
              yield* realPath(yield* repositoryOf(checkout)),
              yield* realPath(path.join(repository, ".git")),
            );
            assert.strictEqual(yield* head(checkout), starts[name]);
          }

          // Each repository with its base and the commit its worktree began at; no single one.
          assert.deepStrictEqual(state.repositories, [
            { path: api, baseRef: "HEAD", baseline: starts.api },
            { path: web, baseRef: "HEAD", baseline: starts.web },
          ]);
          assert.strictEqual(state.baseline, null);
          assert.strictEqual(state.worktreePath, worktreePath);
        }),
      { repositories: { names: ["api", "web"] } },
    ),
  );

  it.live("starts each repository from its own default branch, freshly fetched", () =>
    inSeveral(
      (world) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const api = path.join(world.root, "api");
          const web = path.join(world.root, "web");
          // Someone else pushed to web's default branch since this checkout last fetched.
          const elsewhere = path.join(path.dirname(world.root), "web-elsewhere");
          yield* git(path.dirname(world.root), [
            "clone",
            "--quiet",
            path.join(path.dirname(world.root), "web.git"),
            elsewhere,
          ]);
          yield* fileSystem.writeFileString(path.join(elsewhere, "NEWS.md"), "# News\n");
          yield* git(elsewhere, ["add", "-A"]);
          yield* git(elsewhere, [
            "-c",
            "user.name=Grace Hopper",
            "-c",
            "user.email=grace@example.com",
            "commit",
            "--no-verify",
            "-m",
            "docs: add news",
          ]);
          yield* git(elsewhere, ["push", "--quiet", "origin", "main"]);
          const pushed = yield* head(elsewhere);
          const local = yield* head(web);
          assert.notStrictEqual(pushed, local);

          const { deliveryId, worktreePath } = yield* world.start;
          const state = yield* stateOf(deliveryId);
          assert.deepStrictEqual(state.repositories, [
            { path: api, baseRef: "refs/remotes/origin/main", baseline: yield* head(api) },
            { path: web, baseRef: "refs/remotes/origin/main", baseline: pushed },
          ]);
          assert.strictEqual(yield* head(path.join(worktreePath, "web")), pushed);
          // The checkout itself is left as it was.
          assert.strictEqual(yield* head(web), local);
        }),
      { repositories: { names: ["api", "web"] }, topLevelStart: "default" },
    ),
  );

  it.live("gives every repository the next free branch name when the second holds the first", () =>
    inSeveral(
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const branch = itemBranch(world);
          // A thread started from the item outside Factory left its branch in web only.
          yield* git(path.join(world.root, "web"), ["branch", branch]);

          const { deliveryId, worktreePath } = yield* world.start;
          const state = yield* stateOf(deliveryId);
          assert.strictEqual(state.branch, `${branch}-2`);
          for (const name of ["api", "web"]) {
            assert.strictEqual(
              (yield* git(path.join(worktreePath, name), ["branch", "--show-current"])).trim(),
              `${branch}-2`,
            );
          }
        }),
      { repositories: { names: ["api", "web"] } },
    ),
  );

  it.live("opens every later thread in the same workspace", () =>
    inSeveral(
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const { deliveryId, worktreePath } = yield* world.start;
          const stored = yield* Effect.flatMap(FactoryDeliveryStore.FactoryDeliveryStore, (store) =>
            store.get(deliveryId),
          ).pipe(Effect.map((found) => (found._tag === "Some" ? found.value : assert.fail())));
          // Whichever role comes next (a reviewer, a resumed author), it works in that folder.
          const workspace = launchWorkspace(stored.state);
          assert.deepStrictEqual(workspace, { type: "existing_worktree", worktreePath });

          // Factory keeps its thread effects private; built here over the same server.
          const effects = yield* Effect.provide(
            Effect.service(Factory.FactoryThreadEffects.FactoryThreadEffects),
            Factory.FactoryThreadEffects.layer.pipe(
              Layer.provide(FactoryEvidence.layer),
              Layer.provide(realTaskFolders),
              Layer.provide(ProviderRegistryMock.layer()),
              Layer.provide(Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({})),
            ),
            { local: true },
          );
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const heads = [
            { path: path.join(world.root, "api"), baseline: yield* head(`${worktreePath}/api`) },
            { path: path.join(world.root, "web"), baseline: yield* head(`${worktreePath}/web`) },
          ];
          for (const [id, role] of [
            [40, "planner"],
            [41, "author"],
          ] as const) {
            const later = yield* effects.launchThread(stored, {
              id,
              type: "launch_thread",
              role,
              workspace,
            });
            assert.strictEqual(later.worktreePath, worktreePath);
            assert.deepStrictEqual(later.repositoryBaselines, heads);
            const { thread } = yield* projections.getThreadRecords(later.threadId, []);
            assert.strictEqual(thread.worktreePath, worktreePath);
          }
        }),
      { repositories: { names: ["api", "web"] } },
    ),
  );

  it.live(
    "refuses more repositories than a workspace holds, naming the count and the way out",
    () =>
      inSeveral(
        (world) =>
          Effect.gen(function* () {
            const error = yield* startRefusal(world);
            assert.strictEqual(error._tag, "FactoryTooManyRepositoriesError");
            assert.strictEqual(
              error.message,
              "Nothing started: the project holds 9 repositories, more than the 8 one delivery's workspace holds by default. List those to leave out under \"ignoreRepositories\" in the project's t3.json.",
            );
            assert.deepStrictEqual(
              yield* Effect.flatMap(FactoryDeliveryStore.FactoryDeliveryStore, (store) =>
                store.listByItem(world.itemRef),
              ),
              [],
            );
          }),
        { repositories: { names: ["r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9"] } },
      ),
  );

  it.live("refuses a repository with no commit, naming it", () =>
    inSeveral(
      (world) =>
        Effect.gen(function* () {
          const error = yield* startRefusal(world);
          assert.strictEqual(error._tag, "FactoryRepositoryUnreadyError");
          assert.strictEqual(
            error.message,
            "Nothing started: the project's repository web has no commit yet, so a delivery has nothing to start it from. Commit to it, then deliver again.",
          );
        }),
      { repositories: { names: ["api", "web"], bare: ["web"] } },
    ),
  );

  it.live("refuses a repository with no remote, naming it", () =>
    inSeveral(
      (world) =>
        Effect.gen(function* () {
          const error = yield* startRefusal(world);
          assert.strictEqual(error._tag, "FactoryRepositoryUnreadyError");
          assert.strictEqual(
            error.message,
            "Nothing started: the project's repository api has no Git remote, and Factory needs one to open its pull request. Add one with `git remote add origin <url>`, push its main branch, then deliver again.",
          );
        }),
      { repositories: { names: ["api", "web"], local: ["api"] } },
    ),
  );
});
