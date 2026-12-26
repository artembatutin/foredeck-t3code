// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv, RELAY_AND_ACCOUNT_VARIABLES } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

const relayAndAccountValues = {
  T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_Y2xlcmsudDMuY29kZXMk",
  VITE_CLERK_PUBLISHABLE_KEY: "pk_test_Y2xlcmsudDMuY29kZXMk",
  EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_Y2xlcmsudDMuY29kZXMk",
  T3CODE_CLERK_JWT_TEMPLATE: "template",
  VITE_CLERK_JWT_TEMPLATE: "template",
  EXPO_PUBLIC_CLERK_JWT_TEMPLATE: "template",
  T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth",
  VITE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth",
  T3CODE_RELAY_URL: "https://relay.t3.codes",
  VITE_T3CODE_RELAY_URL: "https://relay.t3.codes",
  T3CODE_RELAY_CLIENT_OTLP_TRACES_URL: "https://traces.example.test/v1/traces",
  VITE_RELAY_OTLP_TRACES_URL: "https://traces.example.test/v1/traces",
  T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET: "relay",
  VITE_RELAY_OTLP_TRACES_DATASET: "relay",
  T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "token",
  VITE_RELAY_OTLP_TRACES_TOKEN: "token",
};

const asEnvFile = (values: Record<string, string>) =>
  Object.entries(values)
    .map(([name, value]) => `${name}=${value}\n`)
    .join("");

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "T3CODE_PORT=1\nT3CODE_MOBILE_OTLP_TRACES_URL=https://root.example.test\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "T3CODE_PORT=2\nT3CODE_MOBILE_OTLP_TRACES_URL=https://local.example.test\n",
    );

    expect(loadRepoEnv({ baseEnv: {}, repoRoot })).toMatchObject({
      T3CODE_PORT: "2",
      EXPO_PUBLIC_OTLP_TRACES_URL: "https://local.example.test",
    });
    expect(loadRepoEnv({ baseEnv: { T3CODE_PORT: "3" }, repoRoot }).T3CODE_PORT).toBe("3");
  });

  it("carries no relay or Clerk value from env files or the process into a build", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(NodePath.join(repoRoot, ".env"), asEnvFile(relayAndAccountValues));
    NodeFS.writeFileSync(NodePath.join(repoRoot, ".env.local"), asEnvFile(relayAndAccountValues));

    const env = loadRepoEnv({ baseEnv: relayAndAccountValues, repoRoot });

    expect(RELAY_AND_ACCOUNT_VARIABLES).toEqual(
      expect.arrayContaining(Object.keys(relayAndAccountValues)),
    );
    for (const name of Object.keys(relayAndAccountValues)) {
      expect(env, name).not.toHaveProperty(name);
    }
    expect(Object.values(env).join("\n")).not.toMatch(/clerk|relay\.t3\.codes|pk_test_/i);
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
