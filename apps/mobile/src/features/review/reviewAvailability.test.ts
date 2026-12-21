import { describe, expect, it } from "vite-plus/test";

import { reviewRetryState } from "./reviewAvailability";

const failedEmptySection = {
  hasError: true,
  hasSelectedSection: true,
  hasSelectedDiff: false,
  isPending: false,
};

describe("reviewRetryState", () => {
  it("offers Try again for a selected section whose read failed with no diff", () => {
    expect(reviewRetryState(failedEmptySection)).toBe("retry");
  });

  it("disables Try again while the read runs", () => {
    expect(reviewRetryState({ ...failedEmptySection, isPending: true })).toBe("retrying");
  });

  it("offers nothing without an error", () => {
    expect(reviewRetryState({ ...failedEmptySection, hasError: false })).toBeNull();
    expect(
      reviewRetryState({ ...failedEmptySection, hasError: false, isPending: true }),
    ).toBeNull();
  });

  it("offers nothing when a cached diff is on screen", () => {
    expect(reviewRetryState({ ...failedEmptySection, hasSelectedDiff: true })).toBeNull();
  });

  it("offers nothing without a selected section", () => {
    expect(reviewRetryState({ ...failedEmptySection, hasSelectedSection: false })).toBeNull();
  });
});
