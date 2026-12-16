// @effect-diagnostics nodeBuiltinImport:off
import type * as NodeFS from "node:fs";
import * as NodeModule from "node:module";

import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

class TreeRemovalError extends Schema.TaggedError<TreeRemovalError>()("TreeRemovalError", {
  cause: Schema.Defect(),
}) {}

/**
 * Deletes a folder and everything in it. Inside Electron, which runs the desktop app's server,
 * `node:fs` treats every `.asar` file as a folder: deleting a checkout whose dependencies hold one
 * (Electron's own `default_app.asar`) stops partway and leaves a worktree nothing can remove.
 * `original-fs` is Electron's unpatched copy, and exists only there.
 */
export const removeTree = (fileSystem: FileSystem.FileSystem, target: string) =>
  process.versions.electron === undefined
    ? fileSystem.remove(target, { recursive: true })
    : Effect.tryPromise({
        try: () => {
          const disk = NodeModule.createRequire(import.meta.url)("original-fs") as typeof NodeFS;
          return disk.promises.rm(target, { recursive: true });
        },
        catch: (cause) => new TreeRemovalError({ cause }),
      });
