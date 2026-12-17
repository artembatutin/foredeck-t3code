import { EnvironmentAuthInvalidError } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { DPOP_UNKNOWN_HINT } from "../authorization/dpopFailure.ts";
import { RemoteEnvironmentAuthFetchError, RemoteEnvironmentAuthTimeoutError } from "../rpc/http.ts";
import { isHostCredentialRefusal, mapRemoteDpopEnvironmentError } from "./errors.ts";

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
