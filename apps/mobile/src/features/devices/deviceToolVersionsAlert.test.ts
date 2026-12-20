import type { DeviceServiceState } from "@t3tools/contracts";
import { mFallback } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import { deviceToolVersionsAlert } from "./deviceToolVersionsAlert";

const state: DeviceServiceState = {
  hosts: [
    {
      id: "local",
      kind: "local",
      label: "Local",
      platforms: [],
      hubInstalled: true,
      agentDeviceInstalled: true,
    },
  ],
  hostStatus: "ready",
  hostStatuses: {},
  devices: [],
  sessions: [],
  onboardingCompleted: true,
  agentAccessEnabled: true,
  hubBasePath: "/api/device-hub",
  revision: 1,
};

describe("deviceToolVersionsAlert", () => {
  it("offers the check only when the server supports inspection", () => {
    expect(
      deviceToolVersionsAlert({ ...state, supportsToolInspection: true }, "local", mFallback)
        .canCheck,
    ).toBe(true);
    expect(deviceToolVersionsAlert(state, "local", mFallback).canCheck).toBe(false);
    expect(
      deviceToolVersionsAlert({ ...state, supportsToolInspection: false }, "local", mFallback)
        .canCheck,
    ).toBe(false);
  });

  it("carries the host's inspection error", () => {
    const failed = {
      ...state,
      hosts: [{ ...state.hosts[0]!, toolInspectionError: "ssh: connection refused" }],
    };
    expect(deviceToolVersionsAlert(failed, "local", mFallback).message).toContain(
      "ssh: connection refused",
    );
  });

  it("carries a failed check's text", () => {
    expect(
      deviceToolVersionsAlert(state, "local", mFallback, "Device hub is not reachable").message,
    ).toContain("Device hub is not reachable");
  });

  it("says versions have not been checked for a host without versions", () => {
    const { message } = deviceToolVersionsAlert(state, "local", mFallback);
    expect(message).toContain("Versions have not been checked.");
    expect(message).toContain("Device tool versions have not been checked.");
  });
});
