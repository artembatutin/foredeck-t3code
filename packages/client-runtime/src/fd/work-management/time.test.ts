import { describe, expect, it } from "@effect/vitest";
import type { WorkTimeTracking } from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";

import { workLocalDay, workTimeProgress, workTimeStartedAt } from "./time.ts";

const time = (overrides: Partial<WorkTimeTracking>): WorkTimeTracking => ({
  originalEstimate: null,
  originalEstimateSeconds: null,
  timeSpent: null,
  timeSpentSeconds: null,
  remaining: null,
  remainingSeconds: null,
  logs: [],
  logsTruncated: false,
  ...overrides,
});

describe("workTimeProgress", () => {
  it("measures what was spent against what was spent and what is left", () => {
    expect(workTimeProgress(time({ timeSpentSeconds: 3 * 3600, remainingSeconds: 5 * 3600 }))).toBe(
      3 / 8,
    );
  });

  it("measures against the estimate when nothing tells what is left, and fills when over", () => {
    expect(
      workTimeProgress(time({ timeSpentSeconds: 3600, originalEstimateSeconds: 4 * 3600 })),
    ).toBe(0.25);
    expect(workTimeProgress(time({ timeSpentSeconds: 3600, remainingSeconds: 0 }))).toBe(1);
  });

  it("shows no bar for an item with no time at all", () => {
    expect(workTimeProgress(time({}))).toBeNull();
  });
});

describe("workTimeStartedAt", () => {
  it("starts on the chosen local day at the current time of day", () => {
    const local = DateTime.makeZonedUnsafe(
      { year: 2026, month: 12, day: 10, hour: 15, minute: 42 },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    );
    const now = DateTime.toDateUtc(local);
    expect(workLocalDay(now)).toBe("2026-12-10");
    const started = DateTime.makeZonedUnsafe(workTimeStartedAt("2026-12-08", now), {
      timeZone: DateTime.zoneMakeLocal(),
    });
    expect(DateTime.toParts(started)).toMatchObject({
      year: 2026,
      month: 12,
      day: 8,
      hour: 15,
      minute: 42,
    });
  });
});
