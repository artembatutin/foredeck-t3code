import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  formatDiagnosticsDuration,
  resolveDiagnosticsLoadState,
} from "./DiagnosticsSettings.logic";

const runtime = vi.hoisted(() => ({ formattingLocale: "en" as string | undefined }));
vi.mock("../../i18n/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../i18n/runtime")>()),
  getFormattingLocale: () => runtime.formattingLocale,
}));

afterEach(() => {
  runtime.formattingLocale = "en";
});

describe("formatDiagnosticsDuration", () => {
  it("uses the app language's decimal separator", () => {
    runtime.formattingLocale = "de";
    expect(formatDiagnosticsDuration(1_500)).toBe("1,50 s");
    expect(formatDiagnosticsDuration(12_340)).toBe("12,3 s");
  });

  it("writes whole milliseconds in the locale's digits", () => {
    runtime.formattingLocale = "ar-EG";
    expect(formatDiagnosticsDuration(999.4)).toBe("٩٩٩ ms");
  });

  it("keeps rounding and drops an all-zero fraction", () => {
    expect(formatDiagnosticsDuration(999.4)).toBe("999 ms");
    expect(formatDiagnosticsDuration(1_999.6)).toBe("2 s");
    expect(formatDiagnosticsDuration(10_000)).toBe("10 s");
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
