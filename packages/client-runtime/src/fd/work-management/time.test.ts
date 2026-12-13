import { describe, expect, it } from "@effect/vitest";
import type { WorkTimeTracking } from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";

import {
  workDurationLabel,
  workLocalDay,
  workTimeFigure,
  workTimeOverEstimate,
  workTimeProgress,
  workTimeStartedAt,
} from "./time.ts";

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
  it("measures what was logged against the original estimate, whatever is left", () => {
    const logged = { timeSpentSeconds: 3600, originalEstimateSeconds: 4 * 3600 };
    expect(workTimeProgress(time(logged))).toBe(0.25);
    expect(workTimeProgress(time({ ...logged, remainingSeconds: 2 * 3600 }))).toBe(0.25);
    expect(workTimeProgress(time({ ...logged, remainingSeconds: 0 }))).toBe(0.25);
  });

  it("fills when what was logged passes the estimate", () => {
    expect(
      workTimeProgress(time({ timeSpentSeconds: 5 * 3600, originalEstimateSeconds: 4 * 3600 })),
    ).toBe(1);
  });

  it("shows no bar without an original estimate", () => {
    expect(workTimeProgress(time({}))).toBeNull();
    expect(workTimeProgress(time({ timeSpentSeconds: 3600 }))).toBeNull();
    expect(workTimeProgress(time({ timeSpentSeconds: 3600, remainingSeconds: 3600 }))).toBeNull();
    expect(
      workTimeProgress(time({ timeSpentSeconds: 3600, originalEstimateSeconds: 0 })),
    ).toBeNull();
  });
});

describe("workTimeOverEstimate", () => {
  it("holds only once what was logged exceeds the original estimate", () => {
    const estimate = { originalEstimateSeconds: 4 * 3600 };
    expect(workTimeOverEstimate(time({ ...estimate, timeSpentSeconds: 5 * 3600 }))).toBe(true);
    expect(workTimeOverEstimate(time({ ...estimate, timeSpentSeconds: 4 * 3600 }))).toBe(false);
    expect(workTimeOverEstimate(time({ timeSpentSeconds: 5 * 3600 }))).toBe(false);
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

describe("workDurationLabel", () => {
  it("reads minutes under an hour, then hours and minutes", () => {
    expect(workDurationLabel(0)).toBe("0m");
    expect(workDurationLabel(900)).toBe("15m");
    expect(workDurationLabel(3_600)).toBe("1h");
    expect(workDurationLabel(5_400)).toBe("1h 30m");
    expect(workDurationLabel(4 * 3_600)).toBe("4h");
    expect(workDurationLabel(28_800)).toBe("8h");
  });

  it("falls back to the source's words only without seconds", () => {
    expect(workTimeFigure(900, "0.25h")).toBe("15m");
    expect(workTimeFigure(null, "1d")).toBe("1d");
    expect(workTimeFigure(null, null)).toBeNull();
  });
});
