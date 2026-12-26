import { describe, expect, it } from "vite-plus/test";

import { viewOnlyProviderStatus } from "./provider-status";

const provider = (
  enabled: boolean,
  installed: boolean,
  status: "authenticated" | "unauthenticated" | "unknown",
) => ({ enabled, installed, auth: { status } });

describe("viewOnlyProviderStatus", () => {
  it("says a provider that is not enabled is turned off, though signed in and installed", () => {
    expect(viewOnlyProviderStatus(provider(false, true, "authenticated"))).toBe("turnedOff");
  });

  it("says an enabled, authenticated provider is signed in", () => {
    expect(viewOnlyProviderStatus(provider(true, true, "authenticated"))).toBe("signedIn");
  });

  it("says an enabled provider that is neither authenticated nor installed is not installed", () => {
    expect(viewOnlyProviderStatus(provider(true, false, "unauthenticated"))).toBe("notInstalled");
  });

  it("says an enabled, installed provider that is not authenticated is not signed in", () => {
    expect(viewOnlyProviderStatus(provider(true, true, "unauthenticated"))).toBe("notSignedIn");
    expect(viewOnlyProviderStatus(provider(true, true, "unknown"))).toBe("notSignedIn");
  });
});
