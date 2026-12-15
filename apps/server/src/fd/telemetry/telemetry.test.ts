import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../../config.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as AnalyticsService from "../../telemetry/AnalyticsService.ts";

// Everything upstream's sender read to switch itself on and to find its ingest.
const telemetryEnv = {
  T3CODE_TELEMETRY_ENABLED: "true",
  T3CODE_TELEMETRY_HOST: "http://localhost",
  T3CODE_TELEMETRY_KEY: "test-key",
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Foredeck telemetry", (it) => {
  it.effect(
    "sends no events or feedback reports and writes no install id, even with telemetry on",
    () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = [];
        const client = HttpClient.make((request) => {
          requests.push(request);
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })),
          );
        });
        const layer = AnalyticsService.layer.pipe(
          Layer.provideMerge(
            ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-fd-telemetry-" }),
          ),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(telemetryEnv))),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(HttpClient.HttpClient, client),
              ManagedPolicy.layerTest({
                schemaVersion: 1,
                organization: "Example Corp",
                limits: { telemetry: true },
              }),
            ),
          ),
        );
        const { queued, installIdWritten } = yield* Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          const queued = [
            yield* analytics.record("client.turn.requested", { provider: "codex", surface: "web" }),
            yield* analytics.record(
              "agent.feedback",
              { kind: "bug", subject: "tool", userRequested: true, source: "mcp" },
              { anonymous: true },
            ),
          ];
          yield* analytics.recordOwners([{ source: "device", ownerId: "a".repeat(64) }], "client");
          yield* analytics.flush;
          yield* TestClock.adjust("5 minutes");
          const { anonymousIdPath } = yield* ServerConfig.ServerConfig;
          const installIdWritten = yield* (yield* FileSystem.FileSystem).exists(anonymousIdPath);
          return { queued, installIdWritten };
        }).pipe(
          Effect.provide(layer),
          Effect.provideService(HostProcess.Environment, { ...telemetryEnv }),
        );

        assert.deepEqual(
          requests.map((request) => request.url),
          [],
        );
        assert.deepEqual(queued, [false, false]);
        assert.isFalse(installIdWritten);
      }),
  );

  it.effect("the server's source holds no analytics ingest, project key or feedback tool", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const src = path.resolve(import.meta.dirname, "../..");
      const files = (yield* fileSystem.readDirectory(src, { recursive: true })).filter((file) =>
        /\.[cm]?[jt]sx?$/u.test(file),
      );
      assert.isAbove(files.length, 100);
      const offending: Array<string> = [];
      for (const file of files) {
        const text = yield* fileSystem.readFileString(path.join(src, file));
        // Written as patterns so this file does not match itself.
        if (
          /ingest\.t3\.codes/u.test(text) ||
          /phc_[A-Za-z0-9]{20,}/u.test(text) ||
          /Tool\.make\(\s*"t3_feedback"/u.test(text)
        ) {
          offending.push(file);
        }
      }
      assert.deepEqual(offending, []);
    }),
  );
});
