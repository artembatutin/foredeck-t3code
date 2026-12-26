import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { vi } from "vite-plus/test";

import { resolveServerConfig } from "../../cli/config.ts";
import * as ServerConfig from "../../config.ts";
import { deriveServerPaths } from "../../config.ts";
import * as Observability from "../../observability/Observability.ts";
import * as ResourceAttribution from "../../resourceTelemetry/ResourceAttribution.ts";

/** Every export variable and setting a user could set. */
const exportEnvironment = {
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.example.com:4318",
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://collector.example.com:4318/v1/traces",
  T3CODE_OTLP_TRACES_URL: "http://collector.example.com:4318/v1/traces",
  T3CODE_OTLP_METRICS_URL: "http://collector.example.com:4318/v1/metrics",
  T3CODE_OTLP_LOGS_URL: "http://collector.example.com:4318/v1/logs",
  T3CODE_TELEMETRY_ENABLED: "true",
};

const tracedRequest = Effect.gen(function* () {
  yield* Effect.logWarning("request handled");
  yield* Metric.update(Metric.counter("t3_fd_requests_total"), 1);
}).pipe(Effect.withSpan("ws.rpc.request"));

it.layer(NodeServices.layer)("Foredeck sends no traces, metrics or logs", (it) => {
  it.effect("a traced request sends nothing, whatever OTLP values are set", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fd-no-export-" });
      const { settingsPath } = yield* deriveServerPaths(baseDir, undefined);
      yield* fs.makeDirectory(path.dirname(settingsPath), { recursive: true });
      yield* fs.writeFileString(
        settingsPath,
        `${JSON.stringify({
          observability: {
            otlpTracesUrl: "http://settings.example.com:4318/v1/traces",
            otlpMetricsUrl: "http://settings.example.com:4318/v1/metrics",
            otlpLogsUrl: "http://settings.example.com:4318/v1/logs",
          },
        })}\n`,
      );

      const config = yield* resolveServerConfig(
        {
          mode: Option.some("web"),
          port: Option.some(4889),
          host: Option.some("127.0.0.1"),
          baseDir: Option.some(baseDir),
          cwd: Option.none(),
          devUrl: Option.none(),
          noBrowser: Option.some(true),
          bootstrapFd: Option.none(),
          autoBootstrapProjectFromCwd: Option.none(),
          logWebSocketEvents: Option.none(),
          tailscaleServeEnabled: Option.none(),
          tailscaleServePort: Option.none(),
          lan: Option.none(),
        },
        Option.none(),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: exportEnvironment })),
            NetService.layer,
          ),
        ),
      );

      const fetchFn = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }));
      const globalFetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => new Response(null, { status: 200 }));
      try {
        yield* tracedRequest.pipe(
          Layer.effectDiscard,
          Layer.provide(Layer.succeed(HostProcess.Environment, { ...exportEnvironment })),
          Layer.provideMerge(Observability.layer),
          Layer.provide(ResourceAttribution.layer),
          Layer.provide(ServerConfig.layer(config)),
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchFn)),
          Layer.build,
          // Closing the scope flushes every exporter's queued batch.
          Effect.scoped,
        );

        expect(fetchFn).not.toHaveBeenCalled();
        expect(globalFetch).not.toHaveBeenCalled();
      } finally {
        globalFetch.mockRestore();
      }
    }),
  );
});
