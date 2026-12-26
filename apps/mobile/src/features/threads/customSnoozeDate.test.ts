import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { applySnoozePickerDate, customSnoozeDateRange } from "./customSnoozeDate";

describe("custom snooze calendar conversion", () => {
  it("applies Compose's UTC calendar day while retaining the local time", () => {
    const date = new Date(2026, 8, 16, 23, 45);
    const next = applySnoozePickerDate(date, new Date("2026-09-20T00:00:00Z"));
    expect([
      next.getFullYear(),
      next.getMonth(),
      next.getDate(),
      next.getHours(),
      next.getMinutes(),
    ]).toEqual([2026, 8, 20, 23, 45]);
    expect(date.getDate()).toBe(16);
  });
});

describe("custom snooze wheel range", () => {
  it("starts the range at the given opening time and leaves it open-ended", () => {
    const openedAt = new Date(2026, 11, 21, 9, 15, 30);
    const range = customSnoozeDateRange(openedAt);
    expect(range).toEqual({ start: openedAt });
    expect(range).not.toHaveProperty("end");
  });

  it("passes the range to the iOS wheel date picker", () => {
    const source = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "CustomSnoozeSheet.tsx"),
      "utf8",
    );
    const picker = source.slice(source.indexOf("<DatePicker"));
    expect(picker.slice(0, picker.indexOf("/>"))).toContain("range=");
  });
});
