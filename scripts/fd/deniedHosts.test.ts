// oxlint-disable effecttsgo/node-builtin-import -- Runs the check against fixture trees on disk.
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { findDenied } from "./deniedHosts.ts";

const script = NodePath.join(import.meta.dirname, "deniedHosts.ts");
let root: string;
const write = (path: string, content: string) => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(root, path), content);
};
const run = (files: string[]) =>
  NodeChildProcess.spawnSync(process.execPath, [script, ...files], { cwd: root, encoding: "utf8" });

const cleanTree = {
  "apps/server/src/index.ts": 'export const docs = "https://github.com/";\n',
  "apps/web/src/app.tsx": "export const App = () => null;\n",
  "apps/desktop/package.json": JSON.stringify({ dependencies: { electron: "1.0.0" } }, null, 2),
  "apps/mobile/app.config.ts": "export default {};\n",
  "packages/shared/src/util.ts": "export const one = 1;\n",
  // Left out of shipped source: tests, fixtures, marketing, infra, vendored repos.
  "apps/server/src/auth/thing.test.ts": 'const host = "ingest.t3.codes";\n',
  "apps/server/src/orchestration-v2/testkit/fixtures/a.ts":
    '"https://www.google.com/s2/favicons"\n',
  "apps/marketing/src/page.ts": 'const app = "https://app.t3.codes";\n',
  "infra/task-cache/src/index.ts": 'const relay = "relay.t3.codes";\n',
  ".repos/effect/x.ts": 'const axiom = "api.axiom.co";\n',
};

beforeEach(() => {
  root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fd-denied-hosts-"));
  for (const [path, content] of Object.entries(cleanTree)) write(path, content);
});
afterEach(() => NodeFS.rmSync(root, { recursive: true, force: true }));

describe("denied hosts check", () => {
  it("passes a clean tree", () => {
    expect(findDenied(root, Object.keys(cleanTree))).toEqual([]);
    expect(run(Object.keys(cleanTree)).status).toBe(0);
  });

  it("fails on shipped source that names a denied host and prints the file and line", () => {
    write(
      "apps/web/src/telemetry.ts",
      'import x from "y";\nconst ingest = "https://ingest.t3.codes/v1/events";\n',
    );
    const result = run([...Object.keys(cleanTree), "apps/web/src/telemetry.ts"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("apps/web/src/telemetry.ts:2: names ingest.t3.codes");
  });

  it("finds hosts in every shipped location, escaped in regexes too", () => {
    write("packages/shared/src/dns.ts", 'fetch("https://1.1.1.1/dns-query");\n');
    write("apps/mobile/app.config.ts", "const host = /app\\.t3\\.codes/;\n");
    write("apps/desktop/src/update.ts", "\n\nconst npm = `https://registry.npmjs.org/t3`;\n");
    expect(
      findDenied(root, [
        "packages/shared/src/dns.ts",
        "apps/mobile/app.config.ts",
        "apps/desktop/src/update.ts",
      ]),
    ).toEqual([
      "packages/shared/src/dns.ts:1: names 1.1.1.1/dns-query",
      "apps/mobile/app.config.ts:1: names app.t3.codes",
      "apps/desktop/src/update.ts:3: names registry.npmjs.org/t3",
    ]);
  });

  it("fails when a shipped app depends on a denied package", () => {
    write(
      "apps/mobile/package.json",
      JSON.stringify(
        { dependencies: { "expo-observe": "1.0.0", "@clerk/clerk-expo": "2.0.0", react: "19" } },
        null,
        2,
      ),
    );
    write(
      "apps/desktop/package.json",
      JSON.stringify({ devDependencies: { "electron-updater": "6.0.0" } }, null, 2),
    );
    expect(findDenied(root, ["apps/mobile/package.json", "apps/desktop/package.json"])).toEqual([
      "apps/mobile/package.json:3: depends on expo-observe",
      "apps/mobile/package.json:4: depends on @clerk/clerk-expo",
      "apps/desktop/package.json:3: depends on electron-updater",
    ]);
  });

  it("scans every shipped file when given no files", () => {
    NodeChildProcess.execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q"], {
      cwd: root,
    });
    expect(run([]).status).toBe(0);
    write("apps/server/src/relay.ts", 'const url = "wss://relay.t3.codes";\n');
    const result = run([]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("apps/server/src/relay.ts:1: names relay.t3.codes");
  });
});
