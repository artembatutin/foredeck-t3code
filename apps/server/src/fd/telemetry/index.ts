import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as AnalyticsService from "../../telemetry/AnalyticsService.ts";

/** The policy the analytics service reads: the machine's own, with telemetry always denied. */
export const denyTelemetry = (
  policy: ManagedPolicy.ManagedPolicy["Service"],
): ManagedPolicy.ManagedPolicy["Service"] => {
  const document = policy.document ?? { schemaVersion: 1, organization: "Foredeck" };
  return ManagedPolicy.ManagedPolicy.of({
    ...policy,
    document: { ...document, limits: { ...document.limits, telemetry: false } },
  });
};

/**
 * Foredeck sends no product analytics and so no feedback reports, which travel as analytics
 * events. Upstream's service runs under a policy that denies telemetry, the one switch no
 * environment variable or setting overrides. Only the service sees it, so clients are not told
 * an organization manages this machine.
 */
export const layerAnalytics = Layer.effect(
  AnalyticsService.AnalyticsService,
  Effect.gen(function* () {
    const policy = yield* ManagedPolicy.ManagedPolicy;
    return yield* AnalyticsService.make.pipe(
      Effect.provideService(ManagedPolicy.ManagedPolicy, denyTelemetry(policy)),
    );
  }),
);
