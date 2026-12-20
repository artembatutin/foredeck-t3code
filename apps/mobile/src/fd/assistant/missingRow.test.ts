import { describe, expect, it } from "vite-plus/test";

import { missingRowState } from "./missingRow";

describe("missingRowState", () => {
  it("says not connected when nothing was read and the environment is not connected", () => {
    expect(missingRowState({ overviewRead: false, connected: false, failed: false })).toBe(
      "notConnected",
    );
    expect(missingRowState({ overviewRead: false, connected: false, failed: true })).toBe(
      "notConnected",
    );
  });

  it("says the read failed when nothing was read and the connected read failed", () => {
    expect(missingRowState({ overviewRead: false, connected: true, failed: true })).toBe("failed");
  });

  it("says loading when nothing was read, connected and nothing failed", () => {
    expect(missingRowState({ overviewRead: false, connected: true, failed: false })).toBe(
      "loading",
    );
  });

  it("says not listed once an overview was read, whatever the connection or last read", () => {
    for (const connected of [true, false]) {
      for (const failed of [true, false]) {
        expect(missingRowState({ overviewRead: true, connected, failed })).toBe("notListed");
      }
    }
  });
});
