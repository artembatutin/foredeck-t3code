// oxlint-disable effecttsgo/node-builtin-import -- one case reads hostFreeze.ts from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { hostFreezeNotice } from "./hostFreeze.ts";

const stall = (loadAverage: number, cpuCount: number) => ({
  detectedAt: "2026-11-29T00:00:00.000Z",
  durationMs: 5000,
  loadAverage,
  cpuCount,
});

describe("hostFreezeNotice", () => {
  it("says core, not cores, for a single-core host", () => {
    expect(hostFreezeNotice("vps", stall(2.1, 1))).toEqual({
      title: "vps froze for 5s",
      description: "Its CPU is overloaded (load 2 on 1 core).",
    });
  });

  it("says cores for a multi-core host", () => {
    expect(hostFreezeNotice("box", stall(9.4, 4))?.description).toBe(
      "Its CPU is overloaded (load 9 on 4 cores).",
    );
  });

  it("names Foredeck when a busy host's load is not over its cores", () => {
    expect(hostFreezeNotice("box", stall(1, 4))?.description).toBe(
      "Foredeck on box was too busy to answer.",
    );
  });

  it("names the app from FOREDECK_PRODUCT_NAME, not T3 Code", () => {
    const source = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "hostFreeze.ts"), "utf8");
    expect(source).not.toContain("T3 Code");
    expect(source).toContain("FOREDECK_PRODUCT_NAME");
  });
});
