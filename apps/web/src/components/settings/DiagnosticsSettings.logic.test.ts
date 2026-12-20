import { describe, expect, it } from "vite-plus/test";

import {
  formatDiagnosticsDuration,
  formatShortProcessName,
  resolveDiagnosticsLoadState,
} from "./DiagnosticsSettings.logic";

describe("formatDiagnosticsDuration", () => {
  it("prints durations that round up to a second in seconds", () => {
    expect([999.4, 999.6, 1_000].map(formatDiagnosticsDuration)).toEqual(["999 ms", "1 s", "1 s"]);
  });
});

describe("formatShortProcessName", () => {
  it("keeps a character whole when a long process name is cut", () => {
    const name = formatShortProcessName(`/tmp/${"n".repeat(38)}😀tail-of-a-long-name`);
    expect(name).toBe(`${"n".repeat(38)}...`);
  });
});

describe("resolveDiagnosticsLoadState", () => {
  it("answers loading while the first read runs", () => {
    expect(resolveDiagnosticsLoadState({ isPending: true, error: null, hasData: false })).toBe(
      "loading",
    );
    expect(resolveDiagnosticsLoadState({ isPending: true, error: "Denied", hasData: false })).toBe(
      "loading",
    );
  });

  it("answers failed when a read failed before any data arrived", () => {
    expect(resolveDiagnosticsLoadState({ isPending: false, error: "Denied", hasData: false })).toBe(
      "failed",
    );
  });

  it("answers loaded whenever data is present", () => {
    for (const isPending of [true, false]) {
      for (const error of [null, "Denied"]) {
        expect(resolveDiagnosticsLoadState({ isPending, error, hasData: true })).toBe("loaded");
      }
    }
  });
});
