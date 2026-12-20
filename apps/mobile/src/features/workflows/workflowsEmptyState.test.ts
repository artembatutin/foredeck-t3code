import { describe, expect, it } from "vite-plus/test";

import { showsWorkflowsEmptyState } from "./workflowsEmptyState";

const failed = { loaded: false, failed: true, hasRuns: false };
const empty = { loaded: true, failed: false, hasRuns: false };
const loading = { loaded: false, failed: false, hasRuns: false };
const withRuns = { loaded: true, failed: false, hasRuns: true };

describe("showsWorkflowsEmptyState", () => {
  it("hides the empty state when the only environment failed to load", () => {
    expect(showsWorkflowsEmptyState([failed])).toBe(false);
  });

  it("shows the empty state when the only environment loaded with no runs", () => {
    expect(showsWorkflowsEmptyState([empty])).toBe(true);
  });

  it("hides the empty state when one environment is empty and another failed", () => {
    expect(showsWorkflowsEmptyState([empty, failed])).toBe(false);
    expect(showsWorkflowsEmptyState([failed, empty])).toBe(false);
  });

  it("hides the empty state while an environment is still loading", () => {
    expect(showsWorkflowsEmptyState([loading])).toBe(false);
  });

  it("hides the empty state when one environment has runs and another failed", () => {
    expect(showsWorkflowsEmptyState([withRuns, failed])).toBe(false);
  });
});
