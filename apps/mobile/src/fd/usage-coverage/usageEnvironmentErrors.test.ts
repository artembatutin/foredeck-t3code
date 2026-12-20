import { describe, expect, it } from "vite-plus/test";

import { usageEnvironmentErrors } from "./usageEnvironmentErrors";

const error = "This environment could not report usage.";
const summary = {};

describe("usage environment errors", () => {
  it("shows a lone failed environment's error without a label in place of the dashboard", () => {
    expect(
      usageEnvironmentErrors([{ canReadDiagnostics: true, label: "Laptop", error, summary: null }]),
    ).toEqual({
      lines: [error],
      showDashboard: false,
    });
  });

  it("names the failed environment and keeps the dashboard when another answered", () => {
    expect(
      usageEnvironmentErrors([
        { canReadDiagnostics: true, label: "Laptop", error: null, summary },
        { canReadDiagnostics: true, label: "Server", error, summary: null },
      ]),
    ).toEqual({ lines: [`Server: ${error}`], showDashboard: true });
  });

  it("keeps the dashboard under the line when a failed read still has its last summary", () => {
    expect(
      usageEnvironmentErrors([{ canReadDiagnostics: true, label: "Laptop", error, summary }]),
    ).toEqual({
      lines: [error],
      showDashboard: true,
    });
  });

  it("shows no lines when every environment answered", () => {
    expect(
      usageEnvironmentErrors([
        { canReadDiagnostics: true, label: "Laptop", error: null, summary },
        { canReadDiagnostics: true, label: "Server", error: null, summary },
      ]),
    ).toEqual({ lines: [], showDashboard: true });
  });

  it("leaves an environment that may not read diagnostics to the no-permission state", () => {
    expect(
      usageEnvironmentErrors([
        { canReadDiagnostics: false, label: "Laptop", error: "No access.", summary: null },
      ]),
    ).toBeNull();
  });
});
