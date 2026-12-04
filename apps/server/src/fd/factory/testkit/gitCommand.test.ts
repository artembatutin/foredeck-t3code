import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../../config.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import { git } from "./gitCommand.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provide(ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "fd-test-git-" })),
  Layer.provideMerge(NodeServices.layer),
  Layer.provide(NodeCrypto.layer),
);

it.layer(layer)("a test's git command", (it) => {
  it.effect("fails with Git's own message, exit code and arguments", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-test-git-" });
      yield* git(cwd, ["init", "-b", "main"]);
      yield* fileSystem.writeFileString(`${cwd}/.git/index.lock`, "");

      const failure = yield* Effect.flip(git(cwd, ["add", "-A"]));

      if (failure._tag !== "TestGitFailed") return assert.fail(failure.message);
      assert.strictEqual(failure.exitCode, 128);
      assert.deepStrictEqual(failure.args, ["add", "-A"]);
      assert.include(failure.message, "git add -A exited 128");
      assert.include(failure.message, "index.lock': File exists.");
    }).pipe(Effect.scoped),
  );

  it.effect("returns trimmed stdout when Git succeeds", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-test-git-" });
      yield* git(cwd, ["init", "-b", "main"]);
      assert.strictEqual(yield* git(cwd, ["symbolic-ref", "--short", "HEAD"]), "main");
    }).pipe(Effect.scoped),
  );
});
