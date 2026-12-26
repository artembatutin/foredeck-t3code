import type { OtlpEndpointCheckInput, OtlpEndpointCheckResult } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class OtlpEndpointCheck extends Context.Service<
  OtlpEndpointCheck,
  {
    readonly check: (input: OtlpEndpointCheckInput) => Effect.Effect<OtlpEndpointCheckResult>;
  }
>()("t3/observability/OtlpEndpointCheck") {}

/**
 * Foredeck exports no telemetry, so it never posts to an OTLP endpoint, not even an empty probe
 * to a URL a client names. Servers stop advertising the check, so clients offer no Test.
 */
export const layer = Layer.succeed(
  OtlpEndpointCheck,
  OtlpEndpointCheck.of({
    check: Effect.fn("OtlpEndpointCheck.check")((_input: OtlpEndpointCheckInput) =>
      Effect.succeed({ _tag: "Unreachable", timedOut: false } as const),
    ),
  }),
);
