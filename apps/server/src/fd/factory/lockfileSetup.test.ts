import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveSetupCommand } from "./lockfileSetup.ts";

const checkout = (files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-lockfile-setup-" });
    for (const name of files) yield* fileSystem.writeFileString(path.join(root, name), "");
    return root;
  });

it.layer(NodeServices.layer)("the setup command a run uses", (it) => {
  describe.each([
    { files: ["package-lock.json"], expected: { executable: "npm", args: ["ci"] } },
    { files: ["npm-shrinkwrap.json"], expected: { executable: "npm", args: ["ci"] } },
    {
      files: ["pnpm-lock.yaml"],
      expected: { executable: "pnpm", args: ["install", "--frozen-lockfile"] },
    },
    {
      files: ["yarn.lock"],
      expected: { executable: "yarn", args: ["install", "--frozen-lockfile"] },
    },
    // Both lockfiles name one manager.
    {
      files: ["bun.lock", "bun.lockb"],
      expected: { executable: "bun", args: ["install", "--frozen-lockfile"] },
    },
  ])("with no command saved and $files", ({ files, expected }) => {
    it.effect("is the install of that lockfile's manager", () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* resolveSetupCommand(null, yield* checkout(files)), expected);
      }),
    );
  });

  it.effect("is none with lockfiles of two managers, or with none", () =>
    Effect.gen(function* () {
      const both = yield* checkout(["pnpm-lock.yaml", "package-lock.json"]);
      assert.isNull(yield* resolveSetupCommand(null, both));
      assert.isNull(yield* resolveSetupCommand(null, yield* checkout(["package.json"])));
    }),
  );

  it.effect("is the saved command whatever lockfile the checkout holds", () =>
    Effect.gen(function* () {
      const saved = { executable: "make", args: ["deps"] };
      assert.deepStrictEqual(
        yield* resolveSetupCommand(saved, yield* checkout(["package-lock.json"])),
        saved,
      );
    }),
  );
});
