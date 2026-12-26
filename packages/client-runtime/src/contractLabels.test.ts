// oxlint-disable effecttsgo/node-builtin-import -- one case reads contractLabels.ts from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  RUN_STOPPED_BY_PROVIDER_REASON,
  RUN_STOPPED_BY_USER_REASON,
} from "@t3tools/contracts/orchestrationV2";
import { mSource } from "gt-i18n";
import type { M } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  browserImportFailureMessage,
  managedUpdatesMessage,
  runStopReasonLabel,
} from "./contractLabels.ts";

describe("runStopReasonLabel", () => {
  const german = ((message, options) => `de: ${mSource(message, options)}`) as M;

  it("translates the reasons the server writes when no one gave one", () => {
    expect(runStopReasonLabel(RUN_STOPPED_BY_USER_REASON, german)).toBe("de: Stopped by user");
    expect(runStopReasonLabel(RUN_STOPPED_BY_PROVIDER_REASON, german)).toBe(
      "de: Stopped by the provider",
    );
  });

  it("shows an agent's own reason as written", () => {
    expect(runStopReasonLabel("Stopped by an agent: tests pass", german)).toBe(
      "Stopped by an agent: tests pass",
    );
  });
});

describe("product name", () => {
  it("names Foredeck when an organization manages updates", () => {
    expect(managedUpdatesMessage("Example Corp")).toBe("Example Corp manages Foredeck updates.");
  });

  it("names Foredeck when a browser import needs Full Disk Access", () => {
    expect(browserImportFailureMessage("needsFullDiskAccess")).toBe(
      "Give Foredeck Full Disk Access in System Settings → Privacy & Security, then retry.",
    );
  });

  it("names the app from FOREDECK_PRODUCT_NAME, not T3 Code", () => {
    const source = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "contractLabels.ts"),
      "utf8",
    );
    expect(source).not.toContain("T3 Code");
    expect(source).toContain("FOREDECK_PRODUCT_NAME");
  });
});
