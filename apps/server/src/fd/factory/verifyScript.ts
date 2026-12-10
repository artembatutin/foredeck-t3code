import type { FactoryCommand } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { lockfilesIn, PACKAGE_MANAGERS } from "./lockfileSetup.ts";

/** The most `package.json` Factory reads, far past any real one. */
const PACKAGE_JSON_BYTES_MAX = 1024 * 1024;

/** The script names a project's own verify is found by, most specific first. */
const VERIFY_SCRIPTS = ["verify", "check", "test"] as const;

export const decodePackageJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ scripts: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) }),
  ),
);

/**
 * `package.json` at `root` as text: absent, or not a regular bounded file inside the checkout. A
 * symlink out of the checkout is someone else's file, and nothing here should read it.
 */
export const readPackageJson = Effect.fn("verifyScript.readPackageJson")(
  function* (root: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(root, "package.json");
    if (!(yield* fileSystem.exists(file))) return { type: "absent" } as const;
    const [real, realRoot] = yield* Effect.all([
      fileSystem.realPath(file),
      fileSystem.realPath(root),
    ]);
    const info = yield* fileSystem.stat(real);
    if (
      !real.startsWith(`${realRoot}${path.sep}`) ||
      info.type !== "File" ||
      info.size > BigInt(PACKAGE_JSON_BYTES_MAX)
    ) {
      return { type: "unreadable" } as const;
    }
    return { type: "text", text: yield* fileSystem.readFileString(real) } as const;
  },
  Effect.orElseSucceed(() => ({ type: "unreadable" }) as const),
);

/**
 * The verify command a run uses: the saved one, or with none saved the project's own script named
 * verify, check or test, in that order, run by the package manager of the checkout at `root`'s
 * lockfile (npm without one), as discovery proposes it. None without such a script; a preset for
 * another toolchain is only ever offered, never chosen.
 */
export const resolveVerifyCommand = Effect.fn("verifyScript.resolveVerifyCommand")(function* (
  saved: FactoryCommand | null,
  root: string,
) {
  if (saved !== null) return saved;
  const read = yield* readPackageJson(root);
  if (read.type !== "text") return null;
  const parsed = decodePackageJson(read.text);
  if (Option.isNone(parsed)) return null;
  const scripts = parsed.value.scripts ?? {};
  const name = VERIFY_SCRIPTS.find(
    (candidate) => Object.hasOwn(scripts, candidate) && typeof scripts[candidate] === "string",
  );
  if (name === undefined) return null;
  const lockfiles = yield* lockfilesIn(root);
  const manager = PACKAGE_MANAGERS.find((candidate) =>
    candidate.lockfiles.some((lockfile) => lockfiles.includes(lockfile)),
  );
  return { executable: manager?.name ?? "npm", args: ["run", name] } satisfies FactoryCommand;
});
