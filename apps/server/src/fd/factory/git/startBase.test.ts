import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";

import * as ServerConfig from "../../../config.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { STATUS_UPSTREAM_REFRESH_ENV } from "../../../vcs/GitVcsDriverCore.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import { deliveryBaseRef } from "./startBase.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-base-" })),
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
 * A remote with one commit on `main`, the project's checkout cloned from it and tracking
 * `origin/main`, and a second clone that lands work on the remote as a host merge would.
 */
const repositories = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-base-repo-" });
  const remote = path.join(root, "remote.git");
  const checkout = path.join(root, "checkout");
  const host = path.join(root, "host");
  yield* git(root, ["init", "--bare", "-b", "main", remote]);
  yield* git(root, ["clone", "--quiet", remote, host]);
  yield* git(host, ["checkout", "-b", "main"]);
  yield* commit(host, "chore: root");
  yield* git(host, ["push", "--quiet", "origin", "main"]);
  yield* git(root, ["clone", "--quiet", remote, checkout]);
  const merge = Effect.gen(function* () {
    yield* commit(host, "feat: merged on the host");
    yield* git(host, ["push", "--quiet", "origin", "main"]);
    return yield* git(host, ["rev-parse", "HEAD"]);
  });
  return { checkout, merge };
});

const head = (cwd: string) => git(cwd, ["rev-parse", "HEAD"]);

describe("deliveryBaseRef", () => {
  it.effect("starts from the freshly fetched remote branch when the checkout is behind", () =>
    Effect.gen(function* () {
      const { checkout, merge } = yield* repositories;
      const before = yield* head(checkout);
      const merged = yield* merge;

      const base = yield* deliveryBaseRef(checkout);
      assert.strictEqual(base, "refs/remotes/origin/main");
      assert.strictEqual(yield* git(checkout, ["rev-parse", base]), merged);
      // The checkout itself stays where it was.
      assert.strictEqual(yield* head(checkout), before);
      assert.strictEqual(yield* git(checkout, ["symbolic-ref", "HEAD"]), "refs/heads/main");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("starts from HEAD when the checkout matches its remote branch", () =>
    Effect.gen(function* () {
      const { checkout } = yield* repositories;
      assert.strictEqual(yield* deliveryBaseRef(checkout), "HEAD");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("starts from HEAD when the checkout has commits the remote lacks", () =>
    Effect.gen(function* () {
      const { checkout } = yield* repositories;
      yield* commit(checkout, "feat: local only");
      assert.strictEqual(yield* deliveryBaseRef(checkout), "HEAD");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("starts from HEAD when the checkout and its remote have diverged", () =>
    Effect.gen(function* () {
      const { checkout, merge } = yield* repositories;
      yield* merge;
      yield* commit(checkout, "feat: local only");
      assert.strictEqual(yield* deliveryBaseRef(checkout), "HEAD");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("starts from HEAD when the checkout's branch tracks no remote branch", () =>
    Effect.gen(function* () {
      const { checkout, merge } = yield* repositories;
      yield* git(checkout, ["checkout", "--quiet", "--no-track", "-b", "solo", "origin/main"]);
      yield* merge;
      yield* git(checkout, ["fetch", "--quiet", "origin"]);
      assert.strictEqual(yield* deliveryBaseRef(checkout), "HEAD");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("starts from HEAD when the fetch fails, even over a stale remote branch ahead", () =>
    Effect.gen(function* () {
      const { checkout, merge } = yield* repositories;
      yield* merge;
      // The remote-tracking branch is ahead from an earlier fetch; this start cannot reach it.
      yield* git(checkout, ["fetch", "--quiet", "origin"]);
      yield* git(checkout, ["remote", "set-url", "origin", "/nonexistent/remote.git"]);
      assert.strictEqual(yield* deliveryBaseRef(checkout), "HEAD");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("fetches without prompting for credentials", () =>
    Effect.gen(function* () {
      const { checkout, merge } = yield* repositories;
      yield* merge;
      const calls = yield* Ref.make<ReadonlyArray<GitVcsDriver.ExecuteGitInput>>([]);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const recording = GitVcsDriver.GitVcsDriver.of({
        ...driver,
        execute: (input) =>
          Effect.andThen(
            Ref.update(calls, (all) => [...all, input]),
            driver.execute(input),
          ),
      });

      yield* deliveryBaseRef(checkout).pipe(
        Effect.provideService(GitVcsDriver.GitVcsDriver, recording),
      );
      const fetches = (yield* Ref.get(calls)).filter(
        (input) => input.operation === "FactoryStartBase.fetch",
      );
      assert.strictEqual(fetches.length, 1);
      assert.deepStrictEqual(fetches[0]?.env, STATUS_UPSTREAM_REFRESH_ENV);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
