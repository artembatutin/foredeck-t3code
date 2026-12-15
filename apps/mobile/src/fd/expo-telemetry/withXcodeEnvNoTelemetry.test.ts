import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { compileModsAsync } from "expo/config-plugins";
import { afterEach, expect, it } from "vite-plus/test";

import withXcodeEnvNoTelemetry from "./withXcodeEnvNoTelemetry.cjs";

const TEMPLATE = "# Xcode script phase environment\nexport NODE_BINARY=$(command -v node)\n";

const projectRoots: string[] = [];

afterEach(() => {
  for (const root of projectRoots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

async function prebuildXcodeEnv(xcodeEnv: string | null, runs = 1) {
  const projectRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "xcode-env-"));
  projectRoots.push(projectRoot);
  const xcodeEnvPath = NodePath.join(projectRoot, "ios/.xcode.env");
  NodeFS.mkdirSync(NodePath.dirname(xcodeEnvPath), { recursive: true });
  if (xcodeEnv !== null) NodeFS.writeFileSync(xcodeEnvPath, xcodeEnv);
  for (let run = 0; run < runs; run++) {
    await compileModsAsync(withXcodeEnvNoTelemetry({ name: "Foredeck", slug: "t3-code" }), {
      projectRoot,
      platforms: ["ios"],
    });
  }
  return NodeFS.readFileSync(xcodeEnvPath, "utf8");
}

it("adds the opt-out after the template's own exports", async () => {
  expect(await prebuildXcodeEnv(TEMPLATE)).toBe(`${TEMPLATE}export EXPO_NO_TELEMETRY=1\n`);
});

it("ends an unterminated last line before adding the opt-out", async () => {
  expect(await prebuildXcodeEnv("export NODE_BINARY=node")).toBe(
    "export NODE_BINARY=node\nexport EXPO_NO_TELEMETRY=1\n",
  );
});

it("writes the opt-out when the template has no .xcode.env", async () => {
  expect(await prebuildXcodeEnv(null)).toBe("export EXPO_NO_TELEMETRY=1\n");
});

it("adds the opt-out once when prebuild runs again", async () => {
  expect(await prebuildXcodeEnv(TEMPLATE, 2)).toBe(`${TEMPLATE}export EXPO_NO_TELEMETRY=1\n`);
});
