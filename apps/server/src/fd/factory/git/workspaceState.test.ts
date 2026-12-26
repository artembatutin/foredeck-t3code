// oxlint-disable-next-line effecttsgo/node-builtin-import -- the expected digest, computed independently of the module.
import * as NodeCrypto from "node:crypto";

import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../../config.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import { explicitBare } from "../testkit/gitCommand.ts";
import { readWorktreeState } from "./worktreeState.ts";
import {
  evaluateWorkspaceSettle,
  readWorkspaceBranchFacts,
  readWorkspaceChangedPaths,
  readWorkspaceState,
} from "./workspaceState.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-workspace-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(PlatformNodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);

const branch = "feature/item-7";
const ada = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const driver = yield* GitVcsDriver.GitVcsDriver;
    const result = yield* Effect.flatMap(explicitBare(cwd, args), (args) =>
      driver.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 }),
    );
    return result.stdout.trim();
  });

const commitFile = (cwd: string, name: string, contents: string, message: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.writeFileString(path.join(cwd, name), contents);
    yield* git(cwd, ["add", name]);
    yield* git(cwd, [...ada, "commit", "--no-verify", "--no-gpg-sign", "-m", message]);
    return yield* git(cwd, ["rev-parse", "HEAD"]);
  });

/** A workspace folder holding repositories `a` and `b`, each with a baseline and `branch` checked out. */
const makeWorkspace = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-workspace-" });
  const repository = (name: string) =>
    Effect.gen(function* () {
      const cwd = path.join(root, name);
      yield* fileSystem.makeDirectory(cwd);
      yield* git(cwd, ["init", "-b", "main"]);
      const baselineSha = yield* commitFile(cwd, "README.md", `${name}\n`, "chore: baseline");
      yield* git(cwd, ["switch", "-c", branch]);
      return { path: cwd, baselineSha };
    });
  return { root, a: yield* repository("a"), b: yield* repository("b"), fileSystem, path };
});

it.layer(layer)("readWorkspaceState", (it) => {
  it.effect("gives two repositories one identity that any commit changes and order does not", () =>
    Effect.gen(function* () {
      const { a, b } = yield* makeWorkspace;
      const first = yield* readWorkspaceState([a.path, b.path]);
      assert.strictEqual((yield* readWorkspaceState([b.path, a.path])).headSha, first.headSha);
      assert.strictEqual((yield* readWorkspaceState([b.path, a.path])).tree, first.tree);
      assert.match(first.headSha, /^[0-9a-f]{64}$/);
      assert.match(first.tree, /^[0-9a-f]{64}$/);
      assert.isTrue(first.clean);
      assert.notStrictEqual(first.headSha, a.baselineSha);
      assert.notStrictEqual(first.headSha, b.baselineSha);

      const expected = NodeCrypto.createHash("sha256");
      for (const repository of [a, b])
        expected.update(`${repository.path}\0${repository.baselineSha}\n`);
      assert.strictEqual(first.headSha, expected.digest("hex"));
      assert.deepStrictEqual(
        first.repositories.map(({ path, headSha }) => [path, headSha]),
        [
          [a.path, a.baselineSha],
          [b.path, b.baselineSha],
        ],
      );

      yield* commitFile(a.path, "a.txt", "a\n", "feat: a");
      const afterA = yield* readWorkspaceState([a.path, b.path]);
      assert.notStrictEqual(afterA.headSha, first.headSha);
      assert.notStrictEqual(afterA.tree, first.tree);

      yield* commitFile(b.path, "b.txt", "b\n", "feat: b");
      const afterB = yield* readWorkspaceState([a.path, b.path]);
      assert.notStrictEqual(afterB.headSha, afterA.headSha);
      assert.notStrictEqual(afterB.tree, afterA.tree);

      assert.notStrictEqual((yield* readWorkspaceState([a.path])).headSha, afterB.headSha);
    }),
  );

  it.effect("is unclean when one repository has an untracked file", () =>
    Effect.gen(function* () {
      const { a, b, fileSystem, path } = yield* makeWorkspace;
      yield* fileSystem.writeFileString(path.join(b.path, "notes.txt"), "draft\n");
      const state = yield* readWorkspaceState([a.path, b.path]);
      assert.isFalse(state.clean);
      assert.deepStrictEqual(
        state.repositories.map(({ path, clean }) => [path, clean]),
        [
          [a.path, true],
          [b.path, false],
        ],
      );
    }),
  );

  it.effect("fails naming the path of a repository that is gone or unreadable", () =>
    Effect.gen(function* () {
      const { root, a, b, fileSystem, path } = yield* makeWorkspace;
      yield* fileSystem.remove(b.path, { recursive: true });
      const missing = yield* Effect.flip(readWorkspaceState([a.path, b.path]));
      assert.strictEqual(missing._tag, "FactoryWorktreeMissingError");
      assert.include(missing.message, b.path);

      const plain = path.join(root, "plain");
      yield* fileSystem.makeDirectory(plain);
      yield* git(plain, ["init", "-b", "main"]);
      const unreadable = yield* Effect.flip(readWorkspaceState([a.path, plain]));
      assert.strictEqual(unreadable._tag, "FactoryBranchReadError");
      assert.include(unreadable.message, plain);
    }),
  );

  it.effect("returns Git's own commit and tree for one repository", () =>
    Effect.gen(function* () {
      const { a } = yield* makeWorkspace;
      yield* commitFile(a.path, "a.txt", "a\n", "feat: a");
      const state = yield* readWorkspaceState([a.path]);
      const single = yield* readWorktreeState(a.path);
      assert.deepStrictEqual(
        { headSha: state.headSha, tree: state.tree, clean: state.clean },
        single,
      );
      assert.strictEqual(state.headSha, yield* git(a.path, ["rev-parse", "HEAD"]));
      assert.strictEqual(state.tree, yield* git(a.path, ["rev-parse", "HEAD^{tree}"]));
    }),
  );
});

it.layer(layer)("workspace changes and settle", (it) => {
  it.effect("reads changed paths per repository against its own baseline", () =>
    Effect.gen(function* () {
      const { a, b } = yield* makeWorkspace;
      const head = yield* commitFile(a.path, "a.txt", "a\n", "feat: a");
      const changed = yield* readWorkspaceChangedPaths([
        { ...b, headSha: b.baselineSha },
        { ...a, headSha: head },
      ]);
      assert.deepStrictEqual(changed, [
        { path: a.path, changedPaths: ["a.txt"] },
        { path: b.path, changedPaths: [] },
      ]);
    }),
  );

  it.effect("settles with a commit in one repository and the other unchanged", () =>
    Effect.gen(function* () {
      const { a, b } = yield* makeWorkspace;
      yield* commitFile(b.path, "b.txt", "b\n", "feat: b");
      const facts = yield* readWorkspaceBranchFacts([a, b]);
      assert.deepStrictEqual(evaluateWorkspaceSettle(facts, branch), { status: "settled" });
    }),
  );

  it.effect("does not settle with a commit in no repository", () =>
    Effect.gen(function* () {
      const { a, b } = yield* makeWorkspace;
      const evaluation = evaluateWorkspaceSettle(yield* readWorkspaceBranchFacts([a, b]), branch);
      assert.strictEqual(evaluation.status, "repairable");
      assert.deepStrictEqual(
        evaluation.status === "settled" ? [] : evaluation.problems.map(({ rule }) => rule),
        ["no_new_commit"],
      );
    }),
  );

  it.effect("does not settle with uncommitted work in the unchanged repository", () =>
    Effect.gen(function* () {
      const { a, b, fileSystem, path } = yield* makeWorkspace;
      yield* commitFile(b.path, "b.txt", "b\n", "feat: b");
      yield* fileSystem.writeFileString(path.join(a.path, "README.md"), "edited\n");
      const evaluation = evaluateWorkspaceSettle(yield* readWorkspaceBranchFacts([a, b]), branch);
      assert.deepStrictEqual(
        evaluation.status === "settled" ? [] : evaluation.problems.map(({ rule }) => rule),
        ["dirty_worktree"],
      );
    }),
  );
});
