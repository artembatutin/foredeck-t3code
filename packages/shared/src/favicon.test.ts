import { describe, expect, it } from "@effect/vitest";

import { faviconUrlForOrigin, toolActivityFaviconUrl } from "./favicon.ts";

describe("faviconUrlForOrigin", () => {
  it.each([
    "https://github.com:8443/pingdotgg/t3code?private=query",
    "https://example.com/docs",
    "http://8.8.8.8/",
  ])("asks no favicon service or site for the public host %s", (origin) => {
    expect(faviconUrlForOrigin(origin, 64)).toBeNull();
  });

  it.each(["http://localhost:5173/app", "http://192.168.1.20/admin"])(
    "asks nothing for the link host %s either, since a link host carries no port or scheme",
    (origin) => {
      expect(faviconUrlForOrigin(origin)).toBeNull();
    },
  );

  // regression: #5838 no favicon request for missing or non-http origins
  it.each([null, "invalid URL", "file:///tmp/private"])(
    "rejects an invalid or unsupported origin %s",
    (origin) => {
      expect(faviconUrlForOrigin(origin)).toBeNull();
    },
  );
});

describe("toolActivityFaviconUrl", () => {
  it("requests no favicon from a public page, in either appearance", () => {
    expect(
      toolActivityFaviconUrl({ pageUrl: "https://example.com/docs/page?q=1" }, "light"),
    ).toBeNull();
    expect(toolActivityFaviconUrl({ pageUrl: "https://github.com/pingdotgg" }, "dark")).toBeNull();
  });

  it.each([
    ["http://localhost:5173/app", "http://localhost:5173/favicon.ico"],
    ["http://192.168.1.20/admin", "http://192.168.1.20/favicon.ico"],
    ["https://devbox.tail1234.ts.net/x", "https://devbox.tail1234.ts.net/favicon.ico"],
    ["http://[::1]:3000/", "http://[::1]:3000/favicon.ico"],
  ])("keeps the site's own favicon for the local or private page %s", (pageUrl, expected) => {
    expect(toolActivityFaviconUrl({ pageUrl }, "light")).toBe(expected);
    expect(toolActivityFaviconUrl({ pageUrl }, "dark")).toBe(expected);
  });

  it("drops provider-supplied public image URLs but keeps data and local ones", () => {
    expect(
      toolActivityFaviconUrl(
        { pageUrl: "https://example.com/docs", faviconUrl: "https://example.com/icon.png" },
        "light",
      ),
    ).toBeNull();
    expect(
      toolActivityFaviconUrl(
        { pageUrl: "https://example.com/docs", faviconUrlDark: "https://cdn.example.com/d.svg" },
        "dark",
      ),
    ).toBeNull();
    expect(
      toolActivityFaviconUrl(
        { pageUrl: "https://example.com/docs", faviconUrl: "data:image/png;base64,AAAA" },
        "light",
      ),
    ).toBe("data:image/png;base64,AAAA");
    expect(
      toolActivityFaviconUrl(
        { pageUrl: "http://localhost:3000/", faviconUrl: "http://localhost:3000/icon.png" },
        "light",
      ),
    ).toBe("http://localhost:3000/icon.png");
  });

  it("rejects extension URLs", () => {
    expect(
      toolActivityFaviconUrl(
        { pageUrl: "http://localhost:3000/", faviconUrl: "chrome-extension://example/_favicon/" },
        "light",
      ),
    ).toBe("http://localhost:3000/favicon.ico");
  });
});
