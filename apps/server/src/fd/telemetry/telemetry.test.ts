import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";
import * as HostProcess from "@t3tools/shared/HostProcess";

import type { ManagedPolicyDocument } from "@t3tools/contracts";

import * as ServerConfig from "../../config.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as AnalyticsService from "../../telemetry/AnalyticsService.ts";
import * as FdTelemetry from "./index.ts";

/** Runs what a turn, a connecting client and a feedback-eligible tool failure record, then flushes. */
const useTheApp = Effect.gen(function* () {
  const analytics = yield* AnalyticsService.AnalyticsService;
  const queued = [
    yield* analytics.record("client.turn.requested", { provider: "codex", surface: "web" }),
    yield* analytics.record(
      "agent.feedback",
      { kind: "bug", subject: "tool", userRequested: false, source: "tool-failure" },
      { anonymous: true },
    ),
  ];
  yield* analytics.recordOwners([{ source: "device", ownerId: "a".repeat(64) }], "client");
  yield* analytics.recordOwners([{ source: "connect", ownerId: "b".repeat(64) }], "server");
  yield* analytics.flush;
  yield* TestClock.adjust("5 minutes");
  return queued;
});

/** Every request the analytics service makes while the app is used, with Foredeck's composition. */
const requestsMade = (env: Readonly<Record<string, string>>, policy?: ManagedPolicyDocument) =>
  Effect.gen(function* () {
    const requests: Array<HttpClientRequest.HttpClientRequest> = [];
    const client = HttpClient.make((request) => {
      requests.push(request);
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })),
      );
    });
    const layer = FdTelemetry.layerAnalytics.pipe(
      Layer.provideMerge(
        ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-fd-telemetry-" }),
      ),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env))),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HttpClient.HttpClient, client),
          ManagedPolicy.layerTest(policy),
        ),
      ),
    );
    const queued = yield* useTheApp.pipe(
      Effect.provide(layer),
      Effect.provideService(HostProcess.Environment, { ...env }),
    );
    return { queued, urls: requests.map((request) => request.url) };
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Foredeck telemetry", (it) => {
  it.effect("sends nothing with default settings and no environment variables", () =>
    Effect.gen(function* () {
      const { queued, urls } = yield* requestsMade({});
      assert.deepEqual(urls, []);
      assert.deepEqual(queued, [false, false]);
    }),
  );

  it.effect("T3CODE_TELEMETRY_ENABLED cannot turn it back on", () =>
    Effect.gen(function* () {
      const { queued, urls } = yield* requestsMade({ T3CODE_TELEMETRY_ENABLED: "true" });
      assert.deepEqual(urls, []);
      assert.deepEqual(queued, [false, false]);
    }),
  );

  it.effect("a managed policy that allows telemetry cannot turn it back on", () =>
    Effect.gen(function* () {
      const { urls } = yield* requestsMade(
        { T3CODE_TELEMETRY_ENABLED: "true" },
        { schemaVersion: 1, organization: "Example Corp", limits: { telemetry: true } },
      );
      assert.deepEqual(urls, []);
    }),
  );

  it.effect("keeps the rest of the machine's own policy and tells clients nothing new", () =>
    Effect.gen(function* () {
      const policy = yield* ManagedPolicy.fromDocument("/test/policy.json", {
        schemaVersion: 1,
        organization: "Example Corp",
        limits: { webhookTasks: false, telemetry: true },
      });
      const denied = FdTelemetry.denyTelemetry(policy);
      assert.equal(ManagedPolicy.deniedBy(denied, "telemetry"), "Example Corp");
      assert.equal(ManagedPolicy.deniedBy(denied, "webhookTasks"), "Example Corp");
      assert.deepEqual(denied.summary, policy.summary);
    }),
  );
});
