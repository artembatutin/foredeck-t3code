// @effect-diagnostics nodeBuiltinImport:off - one case reads errors.ts from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { EnvironmentAuthInvalidError, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { DPOP_UNKNOWN_HINT } from "../authorization/dpopFailure.ts";
import { RemoteEnvironmentAuthFetchError, RemoteEnvironmentAuthTimeoutError } from "../rpc/http.ts";
import {
  environmentMismatchError,
  isHostCredentialRefusal,
  mapRemoteDpopEnvironmentError,
} from "./errors.ts";

const refusedCredential = (dpopFailureReason?: "time_window") =>
  mapRemoteDpopEnvironmentError(
    new EnvironmentAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_credential",
      ...(dpopFailureReason === undefined ? {} : { dpopFailureReason }),
      traceId: "trace-1",
    }),
  );

describe("mapRemoteDpopEnvironmentError", () => {
  it.each([
    [
      new RemoteEnvironmentAuthFetchError({
        message: "Failed to fetch remote environment endpoint.",
        cause: new TypeError("Failed to fetch"),
      }),
      "network",
    ],
    [
      new RemoteEnvironmentAuthTimeoutError({
        requestUrl: "https://environment.example.test",
        timeoutMs: 10_000,
      }),
      "timeout",
    ],
  ] as const)("retries a host that cannot be reached: $0._tag", (error, reason) => {
    expect(mapRemoteDpopEnvironmentError(error)).toMatchObject({
      _tag: "ConnectionTransientError",
      reason,
      detail: error.message,
      hop: "server",
    });
  });

  it("keeps a host's clock refusal apart from a refused pairing", () => {
    const mapped = refusedCredential("time_window");
    expect(mapped).toMatchObject({ hop: "server", failureCause: "clock_skew" });
    expect(isHostCredentialRefusal(mapped)).toBe(false);
  });

  it("presents clock skew as one possible cause when the host names none", () => {
    const mapped = refusedCredential();
    expect(mapped).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      detail: `The environment credential is invalid. ${DPOP_UNKNOWN_HINT}`,
      traceId: "trace-1",
    });
    expect(isHostCredentialRefusal(mapped)).toBe(true);
  });
});

describe("environmentMismatchError", () => {
  it("names Foredeck when the address runs a different install", () => {
    const error = environmentMismatchError({
      expected: EnvironmentId.make("env-expected"),
      actual: EnvironmentId.make("env-actual"),
    });
    expect(error.detail).toBe(
      "This address now runs a different Foredeck install (env-actual, not env-expected). Remove this connection and add it again.",
    );
  });

  it("names the app from FOREDECK_PRODUCT_NAME, not T3 Code", () => {
    const source = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "errors.ts"), "utf8");
    expect(source).not.toContain("T3 Code");
    expect(source).toContain("FOREDECK_PRODUCT_NAME");
  });
});
