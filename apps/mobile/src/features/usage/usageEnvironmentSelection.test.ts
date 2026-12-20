import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { toggleUsageEnvironment, usageLimitsEmptyReason } from "./usageEnvironmentSelection";

const a = EnvironmentId.make("a");
const b = EnvironmentId.make("b");
const c = EnvironmentId.make("c");
const removed = EnvironmentId.make("removed");
const environments = [a, b, c].map((environmentId) => ({ environmentId }));

describe("usage environment selection", () => {
  it("can exclude an environment from all, then select all again", () => {
    const selected = toggleUsageEnvironment(null, environments, b);
    expect(selected).toEqual(new Set([a, c]));
    expect(toggleUsageEnvironment(selected, environments, b)).toBeNull();
  });

  it("does not count removed IDs toward selecting all current environments", () => {
    expect(toggleUsageEnvironment(new Set([a, removed]), environments, b)).toEqual(new Set([a, b]));
  });

  it("returns to all mode despite stale IDs when every current environment is selected", () => {
    expect(toggleUsageEnvironment(new Set([a, c, removed]), environments, b)).toBeNull();
  });

  it("includes newly connected environments only in all mode", () => {
    const expanded = [...environments, { environmentId: removed }];
    expect(toggleUsageEnvironment(null, expanded, a)).toEqual(new Set([b, c, removed]));
    expect(toggleUsageEnvironment(new Set([a, b, c]), expanded, a)).toEqual(new Set([b, c]));
  });
});

describe("usage limits empty reason", () => {
  it("says to connect one when there are no environments", () => {
    expect(usageLimitsEmptyReason(0, 0)).toBe("connect");
  });

  it("says to select one when environments exist but none is selected", () => {
    expect(usageLimitsEmptyReason(2, 0)).toBe("select");
  });

  it("says no provider reports limits when environments are selected", () => {
    expect(usageLimitsEmptyReason(2, 1)).toBe("no-limits");
  });
});
