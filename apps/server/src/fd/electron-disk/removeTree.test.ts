// @effect-diagnostics nodeBuiltinImport:off - Runs the delete inside a real Electron process.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { assert, it } from "@effect/vitest";

/** The desktop app's Electron; null where its binary was not downloaded. */
const electron = (() => {
  try {
    const desktop = NodeURL.fileURLToPath(
      new URL("../../../../desktop/package.json", import.meta.url),
    );
    const binary: unknown = NodeModule.createRequire(desktop)("electron");
    return typeof binary === "string" && NodeFS.existsSync(binary) ? binary : null;
  } catch {
    return null;
  }
})();

it.skipIf(electron === null)("deletes a checkout whose dependencies hold an asar archive", () => {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fd-remove-tree-"));
  try {
    const resources = NodePath.join(
      electron!.split("node_modules/electron/dist")[0]!,
      "node_modules/electron/dist",
    );
    const archive = NodeFS.readdirSync(resources, { recursive: true, encoding: "utf8" }).find(
      (file) => file.endsWith("default_app.asar"),
    );
    assert.isDefined(archive);
    const checkout = NodePath.join(folder, "checkout");
    NodeFS.mkdirSync(NodePath.join(checkout, "node_modules"), { recursive: true });
    NodeFS.copyFileSync(
      NodePath.join(resources, archive!),
      NodePath.join(checkout, "node_modules", "default_app.asar"),
    );
    const moduleUrl = new URL("./removeTree.ts", import.meta.url).href;
    const run = (body: string) =>
      NodeChildProcess.execFileSync(
        electron!,
        ["--experimental-strip-types", "--input-type=module", "--eval", body],
        {
          // Packages resolve from here.
          cwd: NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          encoding: "utf8",
          stdio: "pipe",
        },
      );
    const target = JSON.stringify(checkout);
    // Electron's own `fs` is what leaves it half deleted; without this the next step proves nothing.
    assert.include(
      run(
        `import fs from "node:fs/promises"; await fs.rm(${target}, { recursive: true }).then(() => console.log("deleted"), (error) => console.log(error.code));`,
      ),
      "ENOTEMPTY",
    );
    run(
      `import * as Effect from "effect/Effect"; import { removeTree } from ${JSON.stringify(moduleUrl)}; await Effect.runPromise(removeTree(null, ${target}));`,
    );
    assert.isFalse(NodeFS.existsSync(checkout));
  } finally {
    NodeFS.rmSync(folder, { recursive: true, force: true });
  }
});
