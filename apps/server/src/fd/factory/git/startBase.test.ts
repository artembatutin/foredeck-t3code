import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { GitCommandError } from "@t3tools/contracts/git";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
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
import {
  deliveryBaseRef,
  itemWorkBaseRef,
  newWorkBaseRef,
  type ParentChainItem,
  type ReadParent,
} from "./startBase.ts";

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

const sourceId = WorkSourceId.make("6f0c1d2e-0000-4000-8000-000000000001");

/** A Jira item `key`, under `parent`. */
const jira = (key: string, parent: string | null): ParentChainItem => ({
  ref: { sourceId, itemId: WorkItemId.make(key) },
  kind: "jira",
  key,
  title: `Item ${key}`,
  parent: parent === null ? null : WorkItemId.make(parent),
});

/** Epic KEY-5 with tickets KEY-6 and KEY-7, story KEY-8 under the epic and sub-task KEY-9. */
const items = new Map(
  [
    jira("KEY-5", null),
    jira("KEY-6", "KEY-5"),
    jira("KEY-7", "KEY-5"),
    jira("KEY-8", "KEY-5"),
    jira("KEY-9", "KEY-8"),
  ].map((item) => [item.key, item]),
);

const read = (ref: { readonly itemId: string }) => {
  const found = items.get(ref.itemId);
  return found === undefined
    ? Effect.fail({ _tag: "WorkItemNotFound" } as const)
    : Effect.succeed(found);
};

const branches = { topLevelStart: "default", parentBranchPattern: "release/{key}" } as const;

const startItem = (cwd: string, key: string, readParent: ReadParent = read) =>
  itemWorkBaseRef({ cwd, branches, item: items.get(key)!, read: readParent });

/** The remote's branches, by name, at their commits, as `remote` (a path) lists them. */
const remoteBranches = (remote: string) =>
  git(".", ["ls-remote", "--heads", remote]).pipe(
    Effect.map(
      (listed) =>
        new Map(
          listed
            .split("\n")
            .filter(Boolean)
            .map((line) => {
              const [commit = "", ref = ""] = line.split("\t");
              return [ref.replace(/^refs\/heads\//, ""), commit] as const;
            }),
        ),
    ),
  );

const configOf = (cwd: string, key: string) => git(cwd, ["config", "--get", key]);

describe("itemWorkBaseRef with a parent", () => {
  it.effect(
    "makes the parent's missing branch from the default branch, pushes it and starts there",
    () =>
      Effect.gen(function* () {
        const { root, remote, checkout, merge } = yield* repositories;
        const main = yield* merge;

        const base = yield* startItem(checkout, "KEY-6");
        assert.strictEqual(base, "refs/remotes/origin/release/KEY-5");
        // Pushed from the default branch's tip, tracked, and recording that base.
        assert.strictEqual((yield* remoteBranches(remote)).get("release/KEY-5"), main);
        assert.strictEqual(yield* configOf(checkout, "branch.release/KEY-5.remote"), "origin");
        assert.strictEqual(yield* configOf(checkout, "branch.release/KEY-5.t3-merge-base"), "main");
        assert.strictEqual(
          yield* configOf(checkout, "branch.release/KEY-5.t3-merge-base-ref"),
          "refs/remotes/origin/main",
        );

        // The child's own branch records the parent's as its base, so its pull request goes there.
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const path = yield* Path.Path;
        yield* driver.createWorktree({
          cwd: checkout,
          refName: base,
          newRefName: "feature/KEY-6-item-key-6",
          baseRefName: base,
          path: path.join(root, "key-6"),
        });
        assert.strictEqual(
          yield* driver.readBranchBase(checkout, "feature/KEY-6-item-key-6"),
          "release/KEY-5",
        );
        assert.strictEqual(yield* head(path.join(root, "key-6")), main);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "starts a second child from the remote parent branch, with what merged into it since",
    () =>
      Effect.gen(function* () {
        const { root, remote, checkout } = yield* repositories;
        yield* startItem(checkout, "KEY-6");
        // KEY-6's pull request merges into the parent's branch on the host.
        const host = (yield* Path.Path).join(root, "host");
        yield* git(host, ["fetch", "--quiet", "origin"]);
        yield* git(host, ["checkout", "--quiet", "-b", "release/KEY-5", "origin/release/KEY-5"]);
        yield* commit(host, "feat(KEY-6): merged into the epic");
        yield* git(host, ["push", "--quiet", "origin", "release/KEY-5"]);
        const merged = yield* head(host);

        const base = yield* startItem(checkout, "KEY-7");
        assert.strictEqual(base, "refs/remotes/origin/release/KEY-5");
        assert.strictEqual(yield* git(checkout, ["rev-parse", base]), merged);
        assert.strictEqual((yield* remoteBranches(remote)).get("release/KEY-5"), merged);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("keeps a local parent branch with commits the remote lacks, and one only local", () =>
    Effect.gen(function* () {
      const { checkout } = yield* repositories;
      yield* startItem(checkout, "KEY-6");
      yield* git(checkout, ["checkout", "--quiet", "release/KEY-5"]);
      yield* commit(checkout, "feat: not pushed yet");
      assert.strictEqual(yield* startItem(checkout, "KEY-7"), "refs/heads/release/KEY-5");

      // A branch named for story KEY-8 that only this checkout has is the story's.
      yield* git(checkout, ["branch", "release/KEY-8", "release/KEY-5"]);
      assert.strictEqual(yield* startItem(checkout, "KEY-9"), "refs/heads/release/KEY-8");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("starts a sub-task from its story's branch, made from its epic's branch", () =>
    Effect.gen(function* () {
      const { remote, checkout, merge } = yield* repositories;
      const main = yield* merge;

      const base = yield* startItem(checkout, "KEY-9");
      assert.strictEqual(base, "refs/remotes/origin/release/KEY-8");
      const onRemote = yield* remoteBranches(remote);
      assert.strictEqual(onRemote.get("release/KEY-5"), main);
      assert.strictEqual(onRemote.get("release/KEY-8"), main);
      assert.strictEqual(yield* configOf(checkout, "branch.release/KEY-5.t3-merge-base"), "main");
      assert.strictEqual(
        yield* configOf(checkout, "branch.release/KEY-8.t3-merge-base"),
        "release/KEY-5",
      );
      assert.strictEqual(
        yield* configOf(checkout, "branch.release/KEY-8.t3-merge-base-ref"),
        "refs/remotes/origin/release/KEY-5",
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("refuses, naming the parent and its branch, when the new branch cannot be pushed", () =>
    Effect.gen(function* () {
      const { remote, checkout } = yield* repositories;
      const fileSystem = yield* FileSystem.FileSystem;
      const hook = (yield* Path.Path).join(remote, "hooks", "pre-receive");
      yield* fileSystem.writeFileString(hook, "#!/bin/sh\nexit 1\n");
      yield* fileSystem.chmod(hook, 0o755);

      const refused = yield* Effect.flip(startItem(checkout, "KEY-6"));
      assert.strictEqual(refused._tag, "ParentBranchError");
      assert.include(refused.message, "KEY-5");
      assert.include(refused.message, "release/KEY-5");
      assert.notInclude(refused.message, " main");
      assert.isFalse((yield* remoteBranches(remote)).has("release/KEY-5"));
      // Nothing left behind for the next start to take for the parent's branch.
      assert.strictEqual(yield* git(checkout, ["branch", "--list", "release/KEY-5"]), "");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect.each(["ls-remote", "push"] as const)(
    "refuses, naming the parent and its branch, when %s times out, and leaves no branch",
    (command) =>
      Effect.gen(function* () {
        const { remote, checkout } = yield* repositories;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        // Git's own timeout: the command fails by error, not with an exit code.
        const timingOut = GitVcsDriver.GitVcsDriver.of({
          ...driver,
          execute: (input) =>
            input.args[0] === command && input.operation.startsWith("ProjectStartBase.parent")
              ? Effect.fail(
                  new GitCommandError({
                    operation: input.operation,
                    command: `git ${command}`,
                    cwd: input.cwd,
                    detail: "Git command timed out.",
                  }),
                )
              : driver.execute(input),
        });

        const refused = yield* Effect.flip(
          startItem(checkout, "KEY-6").pipe(
            Effect.provideService(GitVcsDriver.GitVcsDriver, timingOut),
          ),
        );
        assert.strictEqual(refused._tag, "ParentBranchError");
        assert.strictEqual(
          refused._tag === "ParentBranchError" ? refused.reason : undefined,
          command === "push" ? "push_failed" : "fetch_failed",
        );
        assert.include(refused.message, "parent KEY-5");
        assert.include(refused.message, "release/KEY-5");
        assert.notInclude(refused.message, "Top-level items start from");
        assert.isFalse((yield* remoteBranches(remote)).has("release/KEY-5"));
        // No unpushed branch is left for the next start to take for the parent's.
        assert.strictEqual(yield* git(checkout, ["branch", "--list", "release/KEY-5"]), "");
        assert.strictEqual(
          yield* startItem(checkout, "KEY-7"),
          "refs/remotes/origin/release/KEY-5",
        );
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("makes the parent's branch once when two children start together", () =>
    Effect.gen(function* () {
      const { remote, checkout } = yield* repositories;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const log = path.join(remote, "pushes.log");
      const hook = path.join(remote, "hooks", "post-receive");
      yield* fileSystem.writeFileString(hook, `#!/bin/sh\ncat >> "${log}"\n`);
      yield* fileSystem.chmod(hook, 0o755);

      const [first, second] = yield* Effect.all(
        [startItem(checkout, "KEY-6"), startItem(checkout, "KEY-7")],
        { concurrency: "unbounded" },
      );
      assert.strictEqual(first, "refs/remotes/origin/release/KEY-5");
      assert.strictEqual(second, first);
      const pushes = (yield* fileSystem.readFileString(log)).split("\n").filter(Boolean);
      assert.strictEqual(pushes.length, 1);
      assert.match(pushes[0] ?? "", / refs\/heads\/release\/KEY-5$/);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("refuses a parent it cannot read, a loop, and more than five levels", () =>
    Effect.gen(function* () {
      const { remote, checkout } = yield* repositories;
      const unreadable = yield* Effect.flip(
        startItem(checkout, "KEY-6", () => Effect.fail({ _tag: "WorkUnavailable" } as const)),
      );
      assert.strictEqual(unreadable._tag, "ParentBranchError");
      assert.include(unreadable.message, "parent KEY-5 could not be read");
      assert.include(unreadable.message, "release/KEY-5");

      const looping = (ref: { readonly itemId: string }) =>
        Effect.succeed(jira(ref.itemId, ref.itemId === "KEY-5" ? "KEY-6" : "KEY-5"));
      const loop = yield* Effect.flip(startItem(checkout, "KEY-6", looping));
      assert.include(loop.message, "loop back to KEY-6");

      const deep = (ref: { readonly itemId: string }) =>
        Effect.succeed(jira(ref.itemId, `KEY-${Number(ref.itemId.slice(4)) - 1}`));
      const tooDeep = yield* Effect.flip(startItem(checkout, "KEY-6", deep));
      assert.include(tooDeep.message, "more than 5 levels");
      // Nothing was made for any of them.
      assert.deepStrictEqual([...(yield* remoteBranches(remote)).keys()], ["main"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("starts an item with no parent where the setting says", () =>
    Effect.gen(function* () {
      const { checkout } = yield* repositories;
      assert.strictEqual(yield* startItem(checkout, "KEY-5"), "refs/remotes/origin/main");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

/** `startItem` as a repository of a project of several starts: it makes no parent branch. */
const startInWorkspace = (cwd: string, key: string) =>
  itemWorkBaseRef({ cwd, branches, item: items.get(key)!, read, parentBranches: "existing" });

describe("itemWorkBaseRef across the repositories of one project", () => {
  it.effect(
    "starts each from the parent's branch where it exists, and makes it only where work is published",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const [alpha, beta, gamma] = yield* Effect.all([repositories, repositories, repositories]);
        const all = [alpha, beta, gamma];
        const hasParentBranch = (remote: string) =>
          Effect.map(remoteBranches(remote), (listed) => listed.has("release/KEY-5"));

        // KEY-6 starts in every repository: none has the epic's branch, so each starts from its
        // own base and nothing is made.
        for (const { checkout } of all) {
          assert.strictEqual(
            yield* startInWorkspace(checkout, "KEY-6"),
            "refs/remotes/origin/main",
          );
        }
        for (const { remote } of all) assert.isFalse(yield* hasParentBranch(remote));

        // KEY-6 changed alpha only: publishing makes the branch there, from main, and lands on it.
        assert.strictEqual(
          yield* startItem(alpha.checkout, "KEY-6"),
          "refs/remotes/origin/release/KEY-5",
        );
        const alphaHost = path.join(alpha.root, "host");
        yield* git(alphaHost, ["fetch", "--quiet", "origin"]);
        yield* git(alphaHost, [
          "checkout",
          "--quiet",
          "-b",
          "release/KEY-5",
          "origin/release/KEY-5",
        ]);
        yield* commit(alphaHost, "feat(KEY-6): merged into the epic");
        yield* git(alphaHost, ["push", "--quiet", "origin", "release/KEY-5"]);
        const merged = yield* head(alphaHost);
        assert.isFalse(yield* hasParentBranch(beta.remote));

        // KEY-7 starts on the epic's branch in alpha, with KEY-6 on it, and from main elsewhere.
        const alphaBase = yield* startInWorkspace(alpha.checkout, "KEY-7");
        assert.strictEqual(alphaBase, "refs/remotes/origin/release/KEY-5");
        assert.strictEqual(yield* git(alpha.checkout, ["rev-parse", alphaBase]), merged);
        assert.strictEqual(
          yield* startInWorkspace(beta.checkout, "KEY-7"),
          "refs/remotes/origin/main",
        );
        assert.strictEqual(
          yield* startInWorkspace(gamma.checkout, "KEY-7"),
          "refs/remotes/origin/main",
        );

        // KEY-7 changed alpha and beta: beta's branch is made now, from main, recording main.
        assert.strictEqual(yield* startItem(alpha.checkout, "KEY-7"), alphaBase);
        assert.strictEqual(
          yield* startItem(beta.checkout, "KEY-7"),
          "refs/remotes/origin/release/KEY-5",
        );
        assert.strictEqual(
          (yield* remoteBranches(beta.remote)).get("release/KEY-5"),
          (yield* remoteBranches(beta.remote)).get("main"),
        );
        assert.strictEqual(
          yield* configOf(beta.checkout, "branch.release/KEY-5.t3-merge-base"),
          "main",
        );
        // The epic's branch in alpha keeps what landed on it.
        assert.strictEqual((yield* remoteBranches(alpha.remote)).get("release/KEY-5"), merged);
        // No child changed gamma: its remote never gets the epic's branch.
        assert.isFalse(yield* hasParentBranch(gamma.remote));
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("starts from a grandparent's branch while the parent's does not exist yet", () =>
    Effect.gen(function* () {
      const { remote, checkout } = yield* repositories;
      // KEY-6 made the epic's branch; KEY-9's story KEY-8 has none yet.
      assert.strictEqual(yield* startItem(checkout, "KEY-6"), "refs/remotes/origin/release/KEY-5");
      assert.strictEqual(
        yield* startInWorkspace(checkout, "KEY-9"),
        "refs/remotes/origin/release/KEY-5",
      );
      assert.isFalse((yield* remoteBranches(remote)).has("release/KEY-8"));
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
