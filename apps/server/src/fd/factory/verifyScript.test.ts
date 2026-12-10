import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveVerifyCommand } from "./verifyScript.ts";

/** A checkout holding `files`, by name, with their text. */
const checkout = (files: Record<string, string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-verify-script-" });
    for (const [name, text] of Object.entries(files)) {
      yield* fileSystem.writeFileString(path.join(root, name), text);
    }
    return root;
  });

const scripts = (names: ReadonlyArray<string>) =>
  JSON.stringify({ scripts: Object.fromEntries(names.map((name) => [name, `echo ${name}`])) });

describe("resolveVerifyCommand", () => {
  it.effect("with none saved, runs the script named verify, check or test, in that order", () =>
    Effect.gen(function* () {
      for (const [names, chosen] of [
        [["test", "check", "verify", "lint"], "verify"],
        [["test", "lint", "check"], "check"],
        [["lint", "test"], "test"],
      ] as const) {
        const root = yield* checkout({ "package.json": scripts(names) });
        assert.deepStrictEqual(yield* resolveVerifyCommand(null, root), {
          executable: "npm",
          args: ["run", chosen],
        });
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("runs the script with the package manager of the checkout's lockfile", () =>
    Effect.gen(function* () {
      const root = yield* checkout({ "package.json": scripts(["check"]), "pnpm-lock.yaml": "" });
      assert.deepStrictEqual(yield* resolveVerifyCommand(null, root), {
        executable: "pnpm",
        args: ["run", "check"],
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps a saved command when the checkout also has a verify script", () =>
    Effect.gen(function* () {
      const root = yield* checkout({ "package.json": scripts(["verify"]) });
      const saved = { executable: "vp", args: ["run", "fd:check"] };
      assert.deepStrictEqual(yield* resolveVerifyCommand(saved, root), saved);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("finds none without such a script, and never picks a preset for the owner", () =>
    Effect.gen(function* () {
      for (const files of [
        {},
        { "package.json": scripts(["lint", "build"]) },
        { "package.json": JSON.stringify({ scripts: { test: 1 } }) },
        { "package.json": "{ not json" },
        { "Cargo.toml": "[package]", Makefile: "test:\n\ttrue\n" },
      ]) {
        const root = yield* checkout(files);
        assert.isNull(yield* resolveVerifyCommand(null, root));
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
