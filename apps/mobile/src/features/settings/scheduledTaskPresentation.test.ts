import { describe, expect, it } from "vite-plus/test";

import {
  formatNextScheduledTaskRun,
  formatScheduledTaskRunStatus,
} from "./scheduledTaskPresentation";

describe("formatNextScheduledTaskRun", () => {
  it("names the rounded unit for a run later today", () => {
    const now = new Date(2026, 10, 3, 10, 0, 0).getTime();
    const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
    expect(formatNextScheduledTaskRun(at(59), now)).toBe("Next run in 59 minutes");
    expect(formatNextScheduledTaskRun(at(59.5), now)).toBe("Next run in 1 hour");
    expect(formatNextScheduledTaskRun(at(150), now)).toBe("Next run in 3 hours");
  });
});

describe("formatScheduledTaskRunStatus", () => {
  it("uses the web's words and leaves a failure with an error to its error line", () => {
    const status = (lastRunStatus: "never" | "running" | "succeeded" | "failed", error?: string) =>
      formatScheduledTaskRunStatus({ lastRunStatus, lastRunError: error ?? null });
    expect(status("never")).toBeNull();
    expect(status("running")).toBe("Running");
    expect(status("succeeded")).toBe("Succeeded");
    expect(status("failed")).toBe("Failed");
    expect(status("failed", "boom")).toBeNull();
  });
});
