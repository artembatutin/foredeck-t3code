import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
const buildEnv = vi.hoisted(() => ({ tracing: {} as Record<string, string> }));
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    // app.config.ts copies the env into process.env, where undefined would become "undefined".
    ...(process.env.T3CODE_RELAY_URL ? { T3CODE_RELAY_URL: process.env.T3CODE_RELAY_URL } : {}),
    ...buildEnv.tracing,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  buildEnv.tracing = {};
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["development", "com.t3tools.t3code.dev"],
  ["preview", "com.t3tools.t3code.preview"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it.each([
  ["without tracing values", {}],
  [
    "with tracing values in the build environment",
    {
      EXPO_PUBLIC_OTLP_TRACES_URL: "https://traces.example.com/v1/traces",
      EXPO_PUBLIC_OTLP_TRACES_DATASET: "mobile-traces",
      EXPO_PUBLIC_OTLP_TRACES_TOKEN: "xaat-secret",
    },
  ],
])("resolves no connection tracing URL or token %s", async (_name, tracing) => {
  buildEnv.tracing = tracing;
  const config = await loadConfig("production");
  expect(config.extra).not.toHaveProperty("observability");
  const resolved = JSON.stringify(config);
  expect(resolved).not.toMatch(/axiom|traces\.example\.com|mobile-traces|xaat-secret|v1\/traces/);
});

it("sends no crash or error reports, even when a relay is built in", async () => {
  vi.stubEnv("T3CODE_RELAY_URL", "https://relay.test");
  const config = await loadConfig("production");
  const plugins = (config.plugins ?? []).map((plugin) =>
    Array.isArray(plugin) ? plugin[0] : plugin,
  );
  expect(plugins.filter((name) => String(name).includes("observe"))).toEqual([]);
  expect(config.extra?.eas).not.toHaveProperty("observe");
  expect(JSON.stringify(config)).not.toContain("/v1/mobile/observe");
});

it("leaves no app source importing expo-observe", () => {
  const sources = (
    NodeFS.readdirSync(NodePath.join(import.meta.dirname, "src"), {
      recursive: true,
    }) as string[]
  ).filter((file) => /\.(ts|tsx|js|jsx)$/.test(file));
  const importers = sources.filter((file) =>
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, "src", file), "utf8").includes(
      "expo-observe",
    ),
  );
  expect(importers).toEqual([]);
});

it("builds in no account sign-in or relay URL, even with their keys in the build environment", async () => {
  vi.stubEnv("T3CODE_RELAY_URL", "https://relay.test");
  buildEnv.tracing = {
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_example",
    EXPO_PUBLIC_CLERK_JWT_TEMPLATE: "relay",
    EXPO_PUBLIC_CLERK_GOOGLE_WEB_CLIENT_ID: "google-web-client",
  };
  const config = await loadConfig("production");
  const plugins = (config.plugins ?? []).map((plugin) =>
    Array.isArray(plugin) ? plugin[0] : plugin,
  );
  expect(plugins.filter((name) => String(name).includes("clerk"))).toEqual([]);
  expect(config.extra).not.toHaveProperty("clerk");
  expect(config.extra).not.toHaveProperty("relay");
  expect(JSON.stringify(config.extra)).not.toMatch(/pk_test_example|google-web-client|relay\.test/);
});

it("leaves no app source signing in to an account or registering with the relay", () => {
  const sources = (
    NodeFS.readdirSync(NodePath.join(import.meta.dirname, "src"), {
      recursive: true,
    }) as string[]
  ).filter((file) => /\.(ts|tsx|js|jsx)$/.test(file) && !/\.test\.tsx?$/.test(file));
  const importers = sources.filter((file) =>
    /@clerk\/|\.registerDevice\(|\.registerLiveActivity\(|getDevicePushTokenAsync/.test(
      NodeFS.readFileSync(NodePath.join(import.meta.dirname, "src", file), "utf8"),
    ),
  );
  expect(importers).toEqual([]);
});

it("offers only widgets that the app fills from local data", async () => {
  const config = await loadConfig("production");
  const widgetsPlugin = (config.plugins ?? []).find(
    (plugin) => Array.isArray(plugin) && plugin[0] === "expo-widgets",
  ) as [string, { readonly widgets: ReadonlyArray<{ readonly name: string }> }] | undefined;
  // Only the relay fed the Agent Activity widget, so it would show a stale or empty state.
  expect(widgetsPlugin?.[1].widgets.map((widget) => widget.name)).toEqual(["SubscriptionUsage"]);
});
