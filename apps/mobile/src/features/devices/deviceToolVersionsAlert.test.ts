import {
  deviceToolUpdateOwnership,
  deviceToolUpdatePolicy,
  deviceToolVersionLabels,
} from "@t3tools/client-runtime/state/device";
import type { DeviceServiceState } from "@t3tools/contracts/device";
import * as Cause from "effect/Cause";
import { mSource } from "gt-react-native";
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
  it("opens by naming the Foredeck server as the owner of tool versions", () => {
    const { message } = deviceToolVersionsAlert(state, "local", mSource);
    expect(
      message.startsWith("This environment's Foredeck server chooses device tool versions"),
    ).toBe(true);
    expect(message).toContain("Foredeck server");
    expect(message).not.toContain("T3");
  });

  it("offers the check only when the server supports inspection", () => {
    expect(
      deviceToolVersionsAlert({ ...state, supportsToolInspection: true }, "local", mSource)
        .canCheck,
    ).toBe(true);
    expect(deviceToolVersionsAlert(state, "local", mSource).canCheck).toBe(false);
    expect(
      deviceToolVersionsAlert({ ...state, supportsToolInspection: false }, "local", mSource)
        .canCheck,
    ).toBe(false);
  });

  it("carries the host's inspection error", () => {
    const failed = {
      ...state,
      hosts: [{ ...state.hosts[0]!, toolInspectionError: "ssh: connection refused" }],
    };
    expect(deviceToolVersionsAlert(failed, "local", mSource).message).toContain(
      "ssh: connection refused",
    );
  });

  it("ends with a failed check's message without its class name", () => {
    const { message } = deviceToolVersionsAlert(
      state,
      "local",
      mSource,
      Cause.fail(new Error("host unreachable")),
    );
    expect(message.endsWith("\nhost unreachable")).toBe(true);
    expect(message).not.toContain("Error:");
  });

  it("says the connection dropped for an interrupted check", () => {
    expect(
      deviceToolVersionsAlert(state, "local", mSource, Cause.interrupt()).message.endsWith(
        "\nThe connection dropped before this finished.",
      ),
    ).toBe(true);
  });

  it("says the request failed for a failed check without a message", () => {
    expect(
      deviceToolVersionsAlert(state, "local", mSource, Cause.fail(new Error(""))).message.endsWith(
        "\nThe environment request failed.",
      ),
    ).toBe(true);
  });

  it("ends with the host's inspection error without a failed check", () => {
    const failed = {
      ...state,
      hosts: [{ ...state.hosts[0]!, toolInspectionError: "ssh: connection refused" }],
    };
    expect(
      deviceToolVersionsAlert(failed, "local", mSource).message.endsWith(
        "\nssh: connection refused",
      ),
    ).toBe(true);
  });

  it("says once that versions were not checked for a host without versions", () => {
    const { message } = deviceToolVersionsAlert(state, "local", mSource);
    expect(message).not.toContain("check versions");
    expect(message.split("have not been checked").length - 1).toBe(1);
    expect(message).toBe(
      mSource(deviceToolUpdateOwnership) + "\n\nDevice tool versions have not been checked.\n",
    );
  });

  it("keeps the update policy for a host with versions", () => {
    const tools = {
      hub: { installedVersions: ["1.0.0"], requiredVersion: "1.0.0", runningVersion: "1.0.0" },
      agent: { installedVersions: ["0.9.0"], requiredVersion: "1.0.0", runningVersion: null },
    };
    const checked = { ...state, hosts: [{ ...state.hosts[0]!, tools }] };
    const { message } = deviceToolVersionsAlert(checked, "local", mSource);
    expect(message).toBe(
      mSource(deviceToolUpdateOwnership) +
        "\n\n" +
        deviceToolUpdatePolicy(tools, mSource) +
        "\n\n" +
        deviceToolVersionLabels(tools, mSource).join("\n") +
        "\n",
    );
  });
});
