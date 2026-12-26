import { type ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import { describe, expect, it } from "vite-plus/test";

import { managedTelemetryOffMessage } from "./managedPolicy";

const policy: ManagedPolicySummary = { organization: "Example Corp", lockedSettings: [] };

describe("managedTelemetryOffMessage", () => {
  it("says Foredeck sends no telemetry, with or without a policy", () => {
    expect(managedTelemetryOffMessage(undefined)).toBe("Foredeck sends no telemetry.");
    expect(managedTelemetryOffMessage({ ...policy, limits: { telemetry: false } })).toBe(
      "Foredeck sends no telemetry.",
    );
  });
});
