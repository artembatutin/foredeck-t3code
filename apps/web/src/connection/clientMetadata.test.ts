import { describe, expect, it } from "vite-plus/test";

import { clientPresentationMetadata } from "./clientMetadata";

const identity = {
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  platform: "MacIntel",
  maxTouchPoints: 0,
};

describe("clientPresentationMetadata", () => {
  it("labels a desktop window Foredeck Desktop", () => {
    const metadata = clientPresentationMetadata({
      appVersion: "1.2.3",
      hosted: false,
      identity,
      desktopBridge: { getClientPlatform: () => "darwin" },
    });
    expect(metadata.label).toBe("Foredeck Desktop");
    expect(metadata.surface).toBe("desktop");
  });

  it("labels a browser Foredeck Web", () => {
    const metadata = clientPresentationMetadata({
      appVersion: "1.2.3",
      hosted: true,
      identity,
      desktopBridge: undefined,
    });
    expect(metadata.label).toBe("Foredeck Web");
    expect(metadata.surface).toBe("web");
  });
});
