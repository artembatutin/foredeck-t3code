import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { toggleUsageEnvironment, usageLimitsEmptyReason } from "./usageEnvironmentSelection";

const a = EnvironmentId.make("a");
const b = EnvironmentId.make("b");
const c = EnvironmentId.make("c");
const environments = [a, b, c].map((environmentId) => ({ environmentId }));

describe("usage environment selection", () => {
  it("can exclude an environment from all, then select all again", () => {
    const selected = toggleUsageEnvironment(null, environments, b);
    expect(selected).toEqual(new Set([a, c]));
    expect(toggleUsageEnvironment(selected, environments, b)).toBeNull();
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
