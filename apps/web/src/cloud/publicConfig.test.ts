import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { hasCloudPublicConfig } from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("hasCloudPublicConfig", () => {
  it.each([
    [
      "a production key on its own domain",
      `pk_live_${btoa("clerk.example.com$")}`,
      "https://example.com",
    ],
    ["a development key on a private origin", "pk_test_example", "http://localhost:3773"],
  ])("stays off with Clerk and relay values built in: %s", (_name, key, origin) => {
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", key);
    vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
    vi.stubGlobal("window", { location: new URL(origin) });

    expect(hasCloudPublicConfig()).toBe(false);
  });

  it("stays off in the desktop app", () => {
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", `pk_live_${btoa("clerk.example.com$")}`);
    vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
    vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
    vi.stubGlobal("window", { location: new URL("file:///app/index.html"), desktopBridge: {} });

    expect(hasCloudPublicConfig()).toBe(false);
  });
});
