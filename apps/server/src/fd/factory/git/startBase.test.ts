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
import * as SourceControlProviderRegistry from "../../../sourceControl/SourceControlProviderRegistry.ts";
import { deliveryBaseRef, newWorkBaseRef } from "./startBase.ts";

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
  return { root, remote, checkout, merge };
});

const head = (cwd: string) => git(cwd, ["rev-parse", "HEAD"]);

const checkoutRule = (cwd: string) => newWorkBaseRef({ cwd, topLevelStart: "checkout" });
const defaultRule = (cwd: string) => newWorkBaseRef({ cwd, topLevelStart: "default" });

/** A host that names `branch` as the default branch of every repository it is asked about. */
const hostNaming = (branch: string) =>
  SourceControlProviderRegistry.SourceControlProviderRegistry.of({
    resolve: () => Effect.succeed({ getDefaultBranch: () => Effect.succeed(branch) }),
  } as unknown as SourceControlProviderRegistry.SourceControlProviderRegistry["Service"]);

describe("newWorkBaseRef with the default branch", () => {
  it.effect("starts from the fetched default branch while the checkout is on another branch", () =>
    Effect.gen(function* () {
      const { root, checkout, merge } = yield* repositories;
      yield* git(checkout, ["checkout", "--quiet", "-b", "feature/elsewhere"]);
      yield* commit(checkout, "feat: work in progress");
      const before = yield* head(checkout);
      const merged = yield* merge;

      const base = yield* defaultRule(checkout);
      assert.strictEqual(base, "refs/remotes/origin/main");
      assert.strictEqual(yield* git(checkout, ["rev-parse", base]), merged);
      // The checkout itself stays where it was.
      assert.strictEqual(yield* head(checkout), before);
      assert.strictEqual(
        yield* git(checkout, ["symbolic-ref", "HEAD"]),
        "refs/heads/feature/elsewhere",
      );

      // A branch started there records the default branch as its base, so its pull request
      // targets it.
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const path = yield* Path.Path;
      yield* driver.createWorktree({
        cwd: checkout,
        refName: base,
        newRefName: "feature/fd-1-new-work",
        baseRefName: base,
        path: path.join(root, "worktree"),
      });
      assert.strictEqual(yield* driver.readBranchBase(checkout, "feature/fd-1-new-work"), "main");
      assert.strictEqual(
        yield* git(checkout, ["config", "--get", "branch.feature/fd-1-new-work.t3-merge-base-ref"]),
        "refs/remotes/origin/main",
      );
      assert.strictEqual(yield* head(path.join(root, "worktree")), merged);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("starts from the default branch when the checkout is ahead of its remote", () =>
    Effect.gen(function* () {
      const { checkout } = yield* repositories;
      const remoteMain = yield* head(checkout);
      yield* commit(checkout, "feat: local only");

      const base = yield* defaultRule(checkout);
      assert.strictEqual(base, "refs/remotes/origin/main");
      assert.strictEqual(yield* git(checkout, ["rev-parse", base]), remoteMain);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("starts from the branch the host names over the remote's HEAD", () =>
    Effect.gen(function* () {
      const { root, remote, checkout } = yield* repositories;
      const host = (yield* Path.Path).join(root, "host");
      yield* git(host, ["checkout", "--quiet", "-b", "trunk"]);
      const trunk = yield* commit(host, "feat: on trunk").pipe(Effect.andThen(head(host)));
      yield* git(host, ["push", "--quiet", "origin", "trunk"]);
      assert.include(
        yield* git(checkout, ["ls-remote", "--symref", remote, "HEAD"]),
        "ref: refs/heads/main\tHEAD",
      );

      const base = yield* defaultRule(checkout).pipe(
        Effect.provideService(
          SourceControlProviderRegistry.SourceControlProviderRegistry,
          hostNaming("trunk"),
        ),
      );
      assert.strictEqual(base, "refs/remotes/origin/trunk");
      assert.strictEqual(yield* git(checkout, ["rev-parse", base]), trunk);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("refuses the start when the default branch cannot be fetched", () =>
    Effect.gen(function* () {
      const { checkout, merge } = yield* repositories;
      yield* merge;
      // A remote branch from an earlier fetch is there; this start cannot refresh it.
      yield* git(checkout, ["fetch", "--quiet", "origin"]);
      yield* git(checkout, ["remote", "set-url", "origin", "/nonexistent/remote.git"]);

      const refused = yield* Effect.flip(defaultRule(checkout));
      assert.strictEqual(refused._tag, "ProjectStartBaseError");
      assert.strictEqual(refused.reason, "fetch_failed");
      assert.include(refused.message, '"Top-level items start from"');

      // Nor when the host names the branch but the fetch fails.
      const named = yield* Effect.flip(
        defaultRule(checkout).pipe(
          Effect.provideService(
            SourceControlProviderRegistry.SourceControlProviderRegistry,
            hostNaming("main"),
          ),
        ),
      );
      assert.strictEqual(named.reason, "fetch_failed");
      assert.strictEqual(named.branch, "main");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("refuses the start when the repository has no remote", () =>
    Effect.gen(function* () {
      const { checkout } = yield* repositories;
      yield* git(checkout, ["remote", "remove", "origin"]);
      const refused = yield* Effect.flip(defaultRule(checkout));
      assert.strictEqual(refused.reason, "no_remote");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

describe("newWorkBaseRef with the checkout", () => {
  it.effect("keeps today's rule: behind, ahead, no upstream and a failed fetch", () =>
    Effect.gen(function* () {
      const behind = yield* repositories;
      const merged = yield* behind.merge;
      const base = yield* checkoutRule(behind.checkout);
      assert.strictEqual(base, "refs/remotes/origin/main");
      assert.strictEqual(yield* git(behind.checkout, ["rev-parse", base]), merged);

      const ahead = yield* repositories;
      yield* commit(ahead.checkout, "feat: local only");
      assert.strictEqual(yield* checkoutRule(ahead.checkout), "HEAD");

      const solo = yield* repositories;
      yield* git(solo.checkout, ["checkout", "--quiet", "--no-track", "-b", "solo", "origin/main"]);
      yield* solo.merge;
      yield* git(solo.checkout, ["fetch", "--quiet", "origin"]);
      assert.strictEqual(yield* checkoutRule(solo.checkout), "HEAD");

      const offline = yield* repositories;
      yield* offline.merge;
      yield* git(offline.checkout, ["fetch", "--quiet", "origin"]);
      yield* git(offline.checkout, ["remote", "set-url", "origin", "/nonexistent/remote.git"]);
      assert.strictEqual(yield* checkoutRule(offline.checkout), "HEAD");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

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
