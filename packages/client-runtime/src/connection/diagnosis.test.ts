// @effect-diagnostics nodeBuiltinImport:off - one case reads diagnosis.ts from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { EnvironmentAuthInvalidError } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { connectionDiagnosisText, presentConnectionDiagnosis } from "./diagnosis.ts";
import { credentialMissingError, mapRemoteEnvironmentError } from "./errors.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionTransientError,
  type ConnectionAttemptError,
  type SupervisorConnectionState,
} from "./model.ts";
import { RemoteEnvironmentAuthFetchError } from "../rpc/http.ts";

const backoff = (lastFailure: ConnectionAttemptError): SupervisorConnectionState => ({
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  network: "online",
  phase: "backoff",
  attempt: 3,
  lastFailure,
  retryAt: Date.UTC(2026, 9, 19, 12, 0, 30),
});

const unreachable = mapRemoteEnvironmentError(
  new RemoteEnvironmentAuthFetchError({ message: "Failed to fetch", cause: new TypeError() }),
);

const diagnose = (state: SupervisorConnectionState) =>
  presentConnectionDiagnosis({ hostLabel: "Mac mini", state });

const results = (state: SupervisorConnectionState) =>
  diagnose(state)?.hops.map((hop) => `${hop.hop}:${hop.result}`);

describe("presentConnectionDiagnosis", () => {
  it("blames the host when it did not answer", () => {
    expect(diagnose(backoff(unreachable))?.headline).toBe("Foredeck on Mac mini did not answer");
    expect(results(backoff(unreachable))).toEqual(["device:ok", "server:failed"]);
  });

  it("stops at this device when its saved credential is gone", () => {
    const state = backoff(credentialMissingError("bearer-1"));
    expect(diagnose(state)?.headline).toBe("This device could not prepare the connection");
    expect(results(state)).toEqual(["device:failed", "server:unchecked"]);
    expect(diagnose(state)?.steps).toContain("Restart Foredeck on this device.");
  });

  it("reports this device as offline before any other hop", () => {
    const state = { ...backoff(unreachable), network: "offline" as const };
    expect(diagnose(state)?.headline).toBe("This device is offline");
    expect(results(state)?.[0]).toBe("device:failed");
  });

  it("tells a host that refused this device's login to pair again, not to start Foredeck", () => {
    const failure = mapRemoteEnvironmentError(
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        traceId: "trace-1",
      }),
    );
    const steps = diagnose(backoff(failure))?.steps.join(" ");
    expect(steps).not.toContain("Make sure Foredeck is running");
    expect(steps).toMatch(/pair it again/i);
  });

  it("does not report hops as working when the failure names none", () => {
    const failure = new ConnectionTransientError({
      reason: "timeout",
      detail: "Mac mini did not respond during connection setup.",
    });
    expect(results(backoff(failure))).toEqual(["device:unchecked", "server:failed"]);
  });
});

describe("connectionDiagnosisText", () => {
  it("names Foredeck in its first line", () => {
    const diagnosis = diagnose(backoff(unreachable));
    if (diagnosis === null) throw new Error("expected a diagnosis");
    expect(connectionDiagnosisText("Mac mini", diagnosis)).toMatch(
      /^Foredeck connection to Mac mini: Foredeck on Mac mini did not answer\n/,
    );
  });
});

describe("diagnosis.ts product name", () => {
  it("names the app from FOREDECK_PRODUCT_NAME, not T3 Code", () => {
    const source = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "diagnosis.ts"), "utf8");
    expect(source).not.toContain("T3 Code");
    expect(source).toContain("FOREDECK_PRODUCT_NAME");
  });
});
