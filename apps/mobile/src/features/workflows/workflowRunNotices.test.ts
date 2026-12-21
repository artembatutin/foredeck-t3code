import { describe, expect, it } from "vite-plus/test";

import { showsResumeDenied, workflowRunStepsRetry } from "./workflowRunNotices";

describe("workflowRunStepsRetry", () => {
  it("offers a retry when the steps failed to load", () => {
    expect(workflowRunStepsRetry({ hasSteps: false, hasError: true, isPending: false })).toBe(
      "retry",
    );
  });

  it("shows the retry as running while the read runs again", () => {
    expect(workflowRunStepsRetry({ hasSteps: false, hasError: true, isPending: true })).toBe(
      "retrying",
    );
  });

  it("offers nothing while the steps load for the first time", () => {
    expect(workflowRunStepsRetry({ hasSteps: false, hasError: false, isPending: true })).toBe(null);
    expect(workflowRunStepsRetry({ hasSteps: false, hasError: false, isPending: false })).toBe(
      null,
    );
  });

  it("offers nothing once the steps are on screen", () => {
    expect(workflowRunStepsRetry({ hasSteps: true, hasError: false, isPending: false })).toBe(null);
    expect(workflowRunStepsRetry({ hasSteps: true, hasError: true, isPending: false })).toBe(null);
    expect(workflowRunStepsRetry({ hasSteps: true, hasError: true, isPending: true })).toBe(null);
  });
});

describe("showsResumeDenied", () => {
  it("says why Resume now is greyed when the connection may not operate runs", () => {
    expect(showsResumeDenied({ canOperate: false, retired: false })).toBe(true);
  });

  it("says nothing when the connection may operate runs", () => {
    expect(showsResumeDenied({ canOperate: true, retired: false })).toBe(false);
  });

  it("leaves a retired run to its own line, whether allowed or not", () => {
    expect(showsResumeDenied({ canOperate: true, retired: true })).toBe(false);
    expect(showsResumeDenied({ canOperate: false, retired: true })).toBe(false);
  });
});
