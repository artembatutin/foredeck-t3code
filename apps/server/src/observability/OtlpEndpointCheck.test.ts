import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { DEFAULT_SIGNAL_EXPORT } from "@t3tools/shared/observability";
import * as OtelEnvironment from "@t3tools/shared/otelEnvironment";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { describe } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as OtlpEndpointCheck from "./OtlpEndpointCheck.ts";

interface PostedRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal: AbortSignal;
}

const checkWith = (
  status: number | null,
  overrides: Partial<ServerConfig.ServerConfig["Service"]> = {},
  httpClientLayer?: Layer.Layer<HttpClient.HttpClient>,
) => {
  const requests: Array<PostedRequest> = [];
  const httpClient = HttpClient.make((request, _url, signal) => {
    requests.push({
      url: request.url,
      headers: request.headers,
      body: request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "",
      signal,
    });
    return status === null
      ? Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
        )
      : Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status })));
  });
  const configLayer = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return ServerConfig.make({ ...config, ...overrides });
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-otlp-check-" })));
  const layer = OtlpEndpointCheck.layer.pipe(
    Layer.provide(httpClientLayer ?? Layer.succeed(HttpClient.HttpClient, httpClient)),
    Layer.provide(configLayer),
    Layer.provide(NodeServices.layer),
  );
  return { requests, layer };
};

const check = (input: Parameters<OtlpEndpointCheck.OtlpEndpointCheck["Service"]["check"]>[0]) =>
  Effect.gen(function* () {
    const service = yield* OtlpEndpointCheck.OtlpEndpointCheck;
    return yield* service.check(input);
  });

describe("OtlpEndpointCheck", () => {
  it.effect("posts nothing to a running, saved or other endpoint", () => {
    const signalExport = { ...DEFAULT_SIGNAL_EXPORT, headers: { "x-api-key": "secret" } };
    const { requests, layer } = checkWith(200, {
      otlpTracesUrl: "https://collector.example.com/v1/traces",
      otlpMetricsUrl: "https://collector.example.com/v1/metrics",
      otlpLogsUrl: "https://collector.example.com/v1/logs",
      otlpTracesExport: signalExport,
      otlpMetricsExport: signalExport,
      otlpLogsExport: signalExport,
      otelEnvironment: OtelEnvironment.none,
    });
    return Effect.gen(function* () {
      for (const signal of ["traces", "metrics", "logs"] as const) {
        for (const url of [
          `https://collector.example.com/v1/${signal}`,
          "https://elsewhere.example.com/collect",
          `http://127.0.0.1:4318/v1/${signal}`,
        ]) {
          assert.deepStrictEqual(yield* check({ signal, url }), {
            _tag: "Unreachable",
            timedOut: false,
          });
        }
      }
      assert.lengthOf(requests, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("opens no connection to a reachable receiver", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const received: Array<string> = [];
        const server = yield* HttpServer.HttpServer;
        yield* server.serve(
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            received.push(request.url);
            return HttpServerResponse.empty({ status: 200 });
          }),
        );
        if (!NetAddress.isInetAddress(server.address)) {
          return yield* Effect.die(new Error("Expected a TCP address"));
        }
        const url = `http://127.0.0.1:${server.address.port}/v1/traces`;
        const { layer } = checkWith(200, {}, FetchHttpClient.layer);
        const result = yield* check({ signal: "traces", url }).pipe(Effect.provide(layer));

        assert.strictEqual(result._tag, "Unreachable");
        assert.deepStrictEqual(received, []);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
});
