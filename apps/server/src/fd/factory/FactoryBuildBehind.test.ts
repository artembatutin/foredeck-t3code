import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { factoryChangesBehind, readBuildCommit } from "./FactoryBuildBehind.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-build-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(GitVcsDriver.GitVcsDriver, (driver) =>
    driver.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 }),
  ).pipe(Effect.map((result) => result.stdout.trim()));

const commit = (cwd: string, message: string) =>
  git(cwd, [
    "-c",
    "user.name=Ada Lovelace",
    "-c",
    "user.email=ada@example.com",
    "commit",
    "--no-verify",
    "--no-gpg-sign",
    "--allow-empty",
    "-m",
    message,
  ]);

/**
 * A remote whose `main` holds the build's commit, a checkout tracking `origin/main`, and a host
 * clone that lands commits on the remote; the checkout fetches them as its last fetch.
 */
const repositories = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-build-repo-" });
  const remote = path.join(root, "remote.git");
  const checkout = path.join(root, "checkout");
  const host = path.join(root, "host");
  yield* git(root, ["init", "--bare", "-b", "main", remote]);
  yield* git(root, ["clone", "--quiet", remote, host]);
  yield* git(host, ["checkout", "-b", "main"]);
  yield* commit(host, "chore: root");
  yield* git(host, ["push", "--quiet", "origin", "main"]);
  yield* git(root, ["clone", "--quiet", remote, checkout]);
  const build = yield* git(host, ["rev-parse", "HEAD"]);
  const land = (file: string | undefined) =>
    Effect.gen(function* () {
      if (file !== undefined) {
        yield* fileSystem.makeDirectory(path.join(host, path.dirname(file)), { recursive: true });
        yield* fileSystem.writeFileString(path.join(host, file), `${file}\n`);
        yield* git(host, ["add", "--", file]);
      }
      yield* commit(host, `feat: change ${file ?? "nothing"}`);
      yield* git(host, ["push", "--quiet", "origin", "main"]);
      yield* git(checkout, ["fetch", "--quiet", "origin"]);
    });
  return { checkout, build, land };
});

describe("factoryChangesBehind", () => {
  it.effect("counts the base branch's commits since the build that change Factory", () =>
    Effect.gen(function* () {
      const { checkout, build, land } = yield* repositories;
      yield* land("apps/server/src/fd/factory/FactoryWorker.ts");
      yield* land("apps/web/src/index.ts");
      yield* land("apps/server/src/fd/factory/git/remote.ts");

      assert.strictEqual(yield* factoryChangesBehind(checkout, Option.some(build)), 2);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("is zero when the build is behind only in changes outside Factory", () =>
    Effect.gen(function* () {
      const { checkout, build, land } = yield* repositories;
      yield* land("apps/web/src/index.ts");
      yield* land(undefined);

      assert.strictEqual(yield* factoryChangesBehind(checkout, Option.some(build)), 0);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("is zero when the build is the base branch's latest commit", () =>
    Effect.gen(function* () {
      const { checkout, land } = yield* repositories;
      yield* land("apps/server/src/fd/factory/FactoryWorker.ts");
      const latest = yield* git(checkout, ["rev-parse", "origin/main"]);

      assert.strictEqual(yield* factoryChangesBehind(checkout, Option.some(latest)), 0);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("is zero when the build commit is unknown or not in the project's history", () =>
    Effect.gen(function* () {
      const { checkout, land } = yield* repositories;
      yield* land("apps/server/src/fd/factory/FactoryWorker.ts");

      assert.strictEqual(yield* factoryChangesBehind(checkout, Option.none()), 0);
      assert.strictEqual(
        yield* factoryChangesBehind(
          checkout,
          Option.some("0123456789abcdef0123456789abcdef01234567"),
        ),
        0,
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

describe("readBuildCommit", () => {
  it.effect("reads the nearest app package.json's build commit, none without one", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-build-app-" });
      const dist = path.join(root, "apps/server/dist");
      yield* fileSystem.makeDirectory(dist, { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(root, "apps/server/package.json"),
        JSON.stringify({ name: "t3" }),
      );
      assert.isTrue(Option.isNone(yield* readBuildCommit(dist)));

      yield* fileSystem.writeFileString(
        path.join(root, "package.json"),
        JSON.stringify({ name: "t3code", t3codeCommitHash: "8f638a079fabcdef" }),
      );
      assert.deepStrictEqual(yield* readBuildCommit(dist), Option.some("8f638a079fabcdef"));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
