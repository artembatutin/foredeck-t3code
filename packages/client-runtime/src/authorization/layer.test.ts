import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  type ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts/environment";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as RpcHttp from "../rpc/http.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as DpopSigner from "./dpopSigner.ts";
import * as RemoteEnvironmentAuthorization from "./service.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  type ConnectionCredential,
  DpopConnectionCredential,
} from "../connection/catalog.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import { BearerConnectionTarget } from "../connection/model.ts";
import * as ConnectionProfileStore from "../connection/profileStore.ts";
import * as ConnectionResolver from "../connection/resolver.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const ENDPOINT = {
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
};
const DESCRIPTOR = {
  environmentId: ENVIRONMENT_ID,
  label: "Remote environment",
  platform: {
    os: "linux",
    arch: "x64",
  },
  serverVersion: "0.0.0-test",
  capabilities: {
    repositoryIdentity: true,
  },
};
type RecordedResponse = Response | ((init: RequestInit) => Response | Promise<Response>);

function recordedFetch(responses: ReadonlyArray<RecordedResponse>, descriptor?: object) {
  const calls: Array<readonly [RequestInfo | URL, RequestInit]> = [];
  let responseIndex = 0;
  const fetchFn = ((input, init) => {
    calls.push([input, init ?? {}]);
    if (descriptor !== undefined && String(input).endsWith("/.well-known/t3/environment")) {
      return Promise.resolve(Response.json(descriptor));
    }
    const response = responses[responseIndex++];
    return response === undefined
      ? Promise.reject(new Error(`Unexpected fetch call to ${String(input)}`))
      : Promise.resolve(typeof response === "function" ? response(init ?? {}) : response);
  }) satisfies typeof fetch;
  return { calls, fetchFn };
}

const websocketTicket = (ticket: string) =>
  Response.json({
    ticket,
    expiresAt: "2026-06-06T01:00:00.000Z",
  });

const accessToken = (token: string, scope = AuthStandardClientScopes.join(" ")) =>
  Response.json({
    access_token: token,
    issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
    token_type: "DPoP",
    expires_in: 3_600,
    scope,
  });

const authInvalid = () =>
  Response.json(
    {
      _tag: "EnvironmentAuthInvalidError",
      code: "auth_invalid",
      reason: "invalid_credential",
      traceId: "trace-auth-invalid",
    },
    { status: 401 },
  );

const DIRECT = { connectionId: "direct-1", httpBaseUrl: ENDPOINT.httpBaseUrl };
const LEARNED_LAN = {
  httpBaseUrl: "http://192.168.1.10:3773/",
  wsBaseUrl: "ws://192.168.1.10:3773/",
};

const dpopCredential = (
  token: string,
  expiresAtEpochMs = Number.MAX_SAFE_INTEGER,
): readonly [string, ConnectionCredential] => [
  DIRECT.connectionId,
  new DpopConnectionCredential({ accessToken: token, expiresAtEpochMs }),
];

const authorizeLearnedLan = Effect.gen(function* () {
  const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
  return yield* remote.authorizeDirectDpop({
    expectedEnvironmentId: ENVIRONMENT_ID,
    connectionId: DIRECT.connectionId,
    ...LEARNED_LAN,
  });
});

const storedAccessToken = Effect.gen(function* () {
  const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
  const stored = Option.getOrThrow(yield* credentials.get(DIRECT.connectionId));
  return stored._tag === "DpopConnectionCredential" ? stored.accessToken : null;
});

const makeHarness = Effect.fn("TestRemoteAuthorization.makeHarness")(function* (input: {
  readonly responses: ReadonlyArray<RecordedResponse>;
  /** Answers every descriptor read, so it does not shift `responses`. */
  readonly descriptor?: object;
  readonly credentials?: ReadonlyArray<readonly [string, ConnectionCredential]>;
  readonly directWebSocketHeaders?: boolean;
}) {
  const proofInputs = yield* Ref.make<
    ReadonlyArray<{
      readonly method: string;
      readonly url: string;
      readonly accessToken?: string;
    }>
  >([]);
  const fetch = recordedFetch(input.responses, input.descriptor);
  const credentialPuts = yield* Queue.unbounded<ConnectionCredential>();
  const credentials = new Map(input.credentials);
  const signer = DpopSigner.DpopSigner.of({
    thumbprint: Effect.succeed("thumbprint-1"),
    createProof: (proofInput) =>
      Ref.update(proofInputs, (current) => [...current, proofInput]).pipe(
        Effect.as(`proof:${proofInput.url}`),
      ),
  });
  const authLayer = RemoteEnvironmentAuthorization.layerWithOptions(
    input.directWebSocketHeaders === true ? { directWebSocketHeaders: true } : {},
  );
  const layer = authLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        RpcHttp.layerRemoteHttpClient(fetch.fetchFn),
        Layer.succeed(DpopSigner.DpopSigner, signer),
        Layer.succeed(ConnectionCredentialStore.ConnectionCredentialStore, {
          get: (connectionId) =>
            Effect.sync(() => Option.fromUndefinedOr(credentials.get(connectionId))),
          put: (connectionId, credential) =>
            Effect.sync(() => void credentials.set(connectionId, credential)).pipe(
              Effect.andThen(Queue.offer(credentialPuts, credential)),
              Effect.asVoid,
            ),
          remove: (connectionId) => Effect.sync(() => void credentials.delete(connectionId)),
        }),
        Layer.succeed(
          ClientCapabilities.ClientPresentation,
          ClientCapabilities.ClientPresentation.of({
            metadata: {
              label: "T3 Code Test",
              deviceType: "mobile",
              os: "test",
            },
          }),
        ),
      ),
    ),
  );
  return { layer, proofInputs, fetch, credentialPuts };
});

const requestsTo = (harness: Effect.Success<ReturnType<typeof makeHarness>>, path: string) =>
  harness.fetch.calls.filter(([url]) => String(url).endsWith(path)).length;

const prepareDirectBearer = Effect.fn("TestRemoteAuthorization.prepareDirectBearer")(function* (
  harness: Effect.Success<ReturnType<typeof makeHarness>>,
  times: number,
) {
  const target = new BearerConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: DESCRIPTOR.label,
    connectionId: "direct-1",
  });
  const entry = {
    target,
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: target.connectionId,
        environmentId: ENVIRONMENT_ID,
        label: target.label,
        httpBaseUrl: ENDPOINT.httpBaseUrl,
        wsBaseUrl: ENDPOINT.wsBaseUrl,
      }),
    ),
    enabled: true,
  };
  const unused = () => Effect.die("unused");
  const layer = ConnectionResolver.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        harness.layer,
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- an unexpected call must fail the test
        Layer.succeed(ConnectionProfileStore.ConnectionProfileStore, {
          get: unused,
          put: unused,
          remove: unused,
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- an unexpected call must fail the test
        Layer.succeed(ConnectionCredentialStore.ConnectionCredentialStore, {
          get: () => Effect.succeedSome(new BearerConnectionCredential({ token: "bearer-token" })),
          put: unused,
          remove: unused,
        }),
        Layer.succeed(ClientCapabilities.PrimaryEnvironmentAuth, {
          bearerToken: Effect.succeedNone,
        }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- an unexpected call must fail the test
        Layer.succeed(ClientCapabilities.SshEnvironmentGateway, {
          provision: unused,
          prepare: unused,
          disconnect: unused,
        }),
      ),
    ),
  );
  const resolver = yield* ConnectionResolver.ConnectionResolver.pipe(Effect.provide(layer));
  return yield* Effect.forEach(Array.from({ length: times }), () =>
    resolver.prepare(entry).pipe(Effect.result),
  );
});

describe("RemoteEnvironmentAuthorization", () => {
  it.effect.each([
    { label: "mints a WebSocket ticket by default", directWebSocketHeaders: false },
    {
      label: "sends Bearer headers when directWebSocketHeaders is enabled",
      directWebSocketHeaders: true,
    },
  ])("prepares a cold direct bearer connection ($label)", ({ directWebSocketHeaders }) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        responses: [
          Response.json({
            ...DESCRIPTOR,
            orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
          }),
          ...(directWebSocketHeaders ? [] : [websocketTicket("cold-ticket")]),
        ],
        ...(directWebSocketHeaders ? { directWebSocketHeaders: true } : {}),
      });

      const [prepared] = yield* prepareDirectBearer(harness, 1);

      expect(prepared).toMatchObject({
        _tag: "Success",
        success: directWebSocketHeaders
          ? {
              socketUrl: expect.stringContaining(`${ENDPOINT.wsBaseUrl}/ws?`),
              socketHeaders: { authorization: "Bearer bearer-token" },
            }
          : { socketUrl: expect.stringContaining("wsTicket=cold-ticket") },
      });
      if (directWebSocketHeaders && prepared?._tag === "Success") {
        expect(prepared.success.socketUrl).not.toContain("wsTicket=");
      }
      expect(harness.fetch.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(
        directWebSocketHeaders
          ? ["/.well-known/t3/environment"]
          : ["/.well-known/t3/environment", "/api/auth/websocket-ticket/rpc"],
      );
    }),
  );

  it.effect("renews an expired direct DPoP token with the host and keeps the renewal", () =>
    Effect.gen(function* () {
      const renewal = (init: RequestInit) => {
        const fields = new URLSearchParams(
          init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init.body),
        );
        expect(fields.get("subject_token")).toBe("expired-direct-token");
        expect(fields.get("subject_token_type")).toBe(
          "urn:ietf:params:oauth:token-type:access_token",
        );
        // The renewal inherits the paired grant.
        expect(fields.get("scope")).toBeNull();
        return accessToken("renewed-direct-token");
      };
      const harness = yield* makeHarness({
        responses: [renewal, websocketTicket("direct-ticket")],
        descriptor: DESCRIPTOR,
        credentials: [
          [
            "direct-1",
            new DpopConnectionCredential({
              accessToken: "expired-direct-token",
              expiresAtEpochMs: 0,
            }),
          ],
        ],
      });

      const [authorized, stored] = yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
        const authorized = yield* remote.authorizeDirectDpop({
          expectedEnvironmentId: ENVIRONMENT_ID,
          connectionId: "direct-1",
          httpBaseUrl: ENDPOINT.httpBaseUrl,
          wsBaseUrl: ENDPOINT.wsBaseUrl,
        });
        return [authorized, yield* credentials.get("direct-1")] as const;
      }).pipe(Effect.provide(harness.layer));

      expect(authorized.socketUrl).toContain("wsTicket=direct-ticket");
      expect(authorized.httpAuthorization).toMatchObject({
        _tag: "Dpop",
        accessToken: "renewed-direct-token",
        directConnection: { connectionId: "direct-1", httpBaseUrl: ENDPOINT.httpBaseUrl },
      });
      expect(Option.getOrThrow(stored)).toMatchObject({
        _tag: "DpopConnectionCredential",
        accessToken: "renewed-direct-token",
      });
      expect((yield* Ref.get(harness.proofInputs)).map((proof) => proof.url)).toEqual([
        `${ENDPOINT.httpBaseUrl}/oauth/token`,
        `${ENDPOINT.httpBaseUrl}/api/auth/websocket-ticket/rpc`,
        `${ENDPOINT.httpBaseUrl}/ws`,
      ]);
    }),
  );

  it.effect("renews another direct host while the first host is unresponsive", () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<Response>();
      const first = { connectionId: "direct-1", httpBaseUrl: ENDPOINT.httpBaseUrl };
      const second = { connectionId: "direct-2", httpBaseUrl: "https://other.example.test" };
      const harness = yield* makeHarness({
        responses: [
          () => {
            started.resolve();
            return release.promise;
          },
          () => accessToken("renewed-second-token"),
        ],
        credentials: [first, second].map(({ connectionId }) => [
          connectionId,
          new DpopConnectionCredential({ accessToken: connectionId, expiresAtEpochMs: 0 }),
        ]),
      });

      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const pending = yield* remote.authorizeDirectDpopHttp(first).pipe(Effect.forkScoped);
        yield* Effect.promise(() => started.promise);
        const healthy = yield* remote
          .authorizeDirectDpopHttp(second)
          .pipe(Effect.timeoutOption("1 second"), Effect.forkScoped);
        yield* TestClock.adjust("1 second");
        expect(yield* Fiber.join(healthy)).toMatchObject({
          _tag: "Some",
          value: { accessToken: "renewed-second-token" },
        });
        release.resolve(accessToken("renewed-first-token"));
        expect((yield* Fiber.join(pending)).accessToken).toBe("renewed-first-token");
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(harness.layer, TestClock.layer())));
    }),
  );

  it.effect("reuses a matching descriptor a check just read, once, while fresh", () =>
    Effect.gen(function* () {
      const descriptor = {
        ...DESCRIPTOR,
        orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
      } as ExecutionEnvironmentDescriptor;
      const harness = yield* makeHarness({
        responses: [
          websocketTicket("reused"),
          ...Array.from({ length: 4 }, () => [
            Response.json(descriptor),
            websocketTicket("fresh"),
          ]).flat(),
          websocketTicket("reused over plain HTTP"),
          Response.json(descriptor),
          websocketTicket("fresh"),
        ],
      });

      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const authorizeAt = (httpBaseUrl: string) =>
          remote.authorizeBearer({
            expectedEnvironmentId: ENVIRONMENT_ID,
            httpBaseUrl,
            wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
            bearerToken: "bearer-token",
            connectionMethod: "direct",
          });
        const authorize = authorizeAt(ENDPOINT.httpBaseUrl);
        const remember = (value: Option.Option<ExecutionEnvironmentDescriptor>) =>
          remote.rememberCheckedDescriptor(ENDPOINT.httpBaseUrl, value, true);

        yield* remember(Option.some(descriptor));
        yield* authorize;
        // Used once.
        yield* authorize;
        // Stale.
        yield* remember(Option.some(descriptor));
        yield* TestClock.adjust("6 seconds");
        yield* authorize;
        // A mismatch reads again, so a host back on the right environment is not blocked.
        yield* remember(Option.some({ ...descriptor, environmentId: "other" as never }));
        yield* authorize;
        // A failed check drops an older match.
        yield* remember(Option.some(descriptor));
        yield* remember(Option.none());
        yield* authorize;
        // Plain HTTP is no reason to read again where the address keeps its host.
        yield* remote.rememberCheckedDescriptor(
          "http://127.0.0.1:3773",
          Option.some(descriptor),
          true,
        );
        yield* authorizeAt("http://127.0.0.1:3773");
        // After a network change, a plain LAN address can belong to another machine.
        yield* remote.rememberCheckedDescriptor(
          "http://192.168.1.2:3773",
          Option.some(descriptor),
          false,
        );
        yield* authorizeAt("http://192.168.1.2:3773");
      }).pipe(Effect.provide(harness.layer));

      expect(harness.fetch.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
        "/api/auth/websocket-ticket/rpc",
        ...Array.from({ length: 4 }, () => [
          "/.well-known/t3/environment",
          "/api/auth/websocket-ticket/rpc",
        ]).flat(),
        "/api/auth/websocket-ticket/rpc",
        "/.well-known/t3/environment",
        "/api/auth/websocket-ticket/rpc",
      ]);
    }),
  );

  it.effect("blocks a warm direct bearer prepare when the environment changes identity", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        responses: [
          Response.json({
            ...DESCRIPTOR,
            orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
          }),
          websocketTicket("first-ticket"),
          Response.json({
            ...DESCRIPTOR,
            environmentId: "another-environment",
            orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
          }),
        ],
      });

      const [first, second] = yield* prepareDirectBearer(harness, 2);

      expect(first?._tag).toBe("Success");
      expect(second).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "ConnectionBlockedError", reason: "configuration" },
      });
      expect(
        harness.fetch.calls.filter(([url]) =>
          String(url).endsWith("/api/auth/websocket-ticket/rpc"),
        ),
      ).toHaveLength(1);
    }),
  );
  it.effect("validates a fresh bearer descriptor while issuing fresh websocket tickets", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        responses: [
          Response.json(DESCRIPTOR),
          websocketTicket("first-ticket"),
          Response.json(DESCRIPTOR),
          websocketTicket("second-ticket"),
        ],
      });

      const [first, second] = yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const authorize = () =>
          remote.authorizeBearer({
            expectedEnvironmentId: ENVIRONMENT_ID,
            httpBaseUrl: ENDPOINT.httpBaseUrl,
            wsBaseUrl: ENDPOINT.wsBaseUrl,
            bearerToken: "bearer-token",
            connectionMethod: "direct",
          });
        return [yield* authorize(), yield* authorize()] as const;
      }).pipe(Effect.provide(harness.layer));

      expect(first.socketUrl).toContain("wsTicket=first-ticket");
      expect(second.socketUrl).toContain("wsTicket=second-ticket");
      expect(
        harness.fetch.calls.filter(([url]) => String(url).endsWith("/.well-known/t3/environment")),
      ).toHaveLength(2);
      expect(
        harness.fetch.calls.filter(([url]) =>
          String(url).endsWith("/api/auth/websocket-ticket/rpc"),
        ),
      ).toHaveLength(2);
    }),
  );

  it.effect("gives up on a silent loopback or LAN address sooner than on a remote one", () =>
    Effect.gen(function* () {
      const silent = () => new Promise<Response>(() => {});
      const harness = yield* makeHarness({ responses: [silent, silent, silent] });

      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const authorizeAt = (httpBaseUrl: string, connectionMethod: "direct" | "ssh" = "direct") =>
          remote
            .authorizeBearer({
              expectedEnvironmentId: ENVIRONMENT_ID,
              httpBaseUrl,
              wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
              bearerToken: "bearer-token",
              connectionMethod,
            })
            .pipe(Effect.flip, Effect.forkChild);
        const lan = yield* authorizeAt("http://192.168.1.2:3773");
        const tailnet = yield* authorizeAt("http://100.101.102.103:3773");
        // An SSH forward listens on loopback but reaches a remote host.
        const forwarded = yield* authorizeAt("http://127.0.0.1:4010", "ssh");

        yield* TestClock.adjust("3 seconds");
        expect(lan.pollUnsafe()).toBeDefined();
        expect(tailnet.pollUnsafe()).toBeUndefined();
        expect(forwarded.pollUnsafe()).toBeUndefined();
        expect(yield* Fiber.join(lan)).toMatchObject({
          _tag: "ConnectionTransientError",
          reason: "timeout",
        });

        yield* TestClock.adjust("7 seconds");
        expect(tailnet.pollUnsafe()).toBeDefined();
        expect(forwarded.pollUnsafe()).toBeDefined();
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("sends an unexpired paired token to a learned address without renewing it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        credentials: [dpopCredential("paired-token")],
        responses: [Response.json(DESCRIPTOR), websocketTicket("lan-ticket")],
      });

      const authorized = yield* authorizeLearnedLan.pipe(Effect.provide(harness.layer));

      expect(authorized.httpBaseUrl).toBe(LEARNED_LAN.httpBaseUrl);
      expect(authorized.socketUrl).toMatch(/^ws:\/\/192\.168\.1\.10:3773\/ws\?/);
      const params = new URL(authorized.socketUrl).searchParams;
      expect(params.get("wsTicket")).toBe("lan-ticket");
      expect(params.get("connectionMethod")).toBe("direct");
      expect(authorized.descriptor).toMatchObject({ environmentId: ENVIRONMENT_ID });
      expect(harness.fetch.calls.map(([url]) => String(url))).toEqual([
        "http://192.168.1.10:3773/.well-known/t3/environment",
        "http://192.168.1.10:3773/api/auth/websocket-ticket/rpc",
      ]);
    }),
  );

  it.effect("keeps the paired token when the host cannot issue a ticket", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        credentials: [dpopCredential("paired-token")],
        descriptor: DESCRIPTOR,
        responses: [
          () => Promise.reject(new TypeError("fetch failed")),
          new Response("endpoint unavailable", { status: 503 }),
        ],
      });

      yield* Effect.gen(function* () {
        const unreachable = yield* authorizeLearnedLan.pipe(Effect.flip);
        expect(unreachable).toMatchObject({ _tag: "ConnectionTransientError", hop: "server" });
        const unavailable = yield* authorizeLearnedLan.pipe(Effect.flip);
        expect(unavailable).toMatchObject({ _tag: "ConnectionTransientError", hop: "server" });
        expect(yield* storedAccessToken).toBe("paired-token");
      }).pipe(Effect.provide(harness.layer));

      expect(requestsTo(harness, "/oauth/token")).toBe(0);
    }),
  );

  it.effect("sends no token to a direct address that answers as another machine", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        // Expired, so a renewal would also leak it.
        credentials: [dpopCredential("paired-token", 0)],
        responses: [
          Response.json({ ...DESCRIPTOR, environmentId: EnvironmentId.make("someone-else") }),
        ],
      });

      yield* Effect.gen(function* () {
        const error = yield* authorizeLearnedLan.pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "ConnectionBlockedError", reason: "configuration" });
        expect(yield* storedAccessToken).toBe("paired-token");
      }).pipe(Effect.provide(harness.layer));

      expect(harness.fetch.calls.map(([url]) => String(url))).toEqual([
        "http://192.168.1.10:3773/.well-known/t3/environment",
      ]);
    }),
  );

  it.effect("renews a live socket's token in the minute before each expiry", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        credentials: [dpopCredential("paired-token", 3_600_000)],
        responses: [
          () => Promise.reject(new TypeError("network down")),
          accessToken("renewed-1"),
          accessToken("renewed-2"),
        ],
      });

      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        yield* remote
          .renewDpopBeforeExpiry({ expiresAtEpochMs: 3_600_000, directConnection: DIRECT })
          .pipe(Effect.forkScoped);
        yield* TestClock.adjust(3_540_000 - 1);
        expect(harness.fetch.calls).toHaveLength(0);
        // The first try hits a network blip, and the retry 5 s later succeeds.
        yield* TestClock.adjust(1);
        expect(harness.fetch.calls).toHaveLength(1);
        yield* TestClock.adjust(5_000);
        expect(yield* Queue.take(harness.credentialPuts)).toMatchObject({
          accessToken: "renewed-1",
        });
        // Renewed at 0:59:05, so the next renewal is at 1:58:05.
        yield* TestClock.adjust(7_085_000 - 3_545_000 - 1);
        expect(harness.fetch.calls).toHaveLength(2);
        yield* TestClock.adjust(1);
        expect(yield* Queue.take(harness.credentialPuts)).toMatchObject({
          accessToken: "renewed-2",
        });
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(harness.layer, TestClock.layer())));
    }),
  );

  it.effect("keeps renewing a direct socket after a failed renewal past token expiry", () =>
    Effect.gen(function* () {
      let markLoopRenewal = () => {};
      const loopRenewed = new Promise<void>((resolve) => (markLoopRenewal = resolve));
      const connection = { connectionId: "direct-1", httpBaseUrl: ENDPOINT.httpBaseUrl };
      const harness = yield* makeHarness({
        responses: [
          () => Promise.reject(new TypeError("network down")),
          () => {
            markLoopRenewal();
            return accessToken("renewed-direct-token");
          },
        ],
        credentials: [
          [
            "direct-1",
            new DpopConnectionCredential({ accessToken: "direct-token", expiresAtEpochMs: 1_000 }),
          ],
        ],
      });

      const renewed = yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        yield* remote
          .renewDpopBeforeExpiry({
            expiresAtEpochMs: 1_000,
            directConnection: connection,
          })
          .pipe(Effect.forkScoped);
        // The first try, at 5 s, is already past the token's expiry and fails.
        yield* TestClock.adjust(5_000);
        // The host keeps a direct socket for its session's window, so the loop tries again.
        yield* TestClock.adjust(60_000);
        yield* Effect.promise(() => loopRenewed);
        // Waits behind the loop's renewal and reads what it stored, with no request of its own.
        return yield* remote.authorizeDirectDpopHttp(connection);
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(harness.layer, TestClock.layer())));

      expect(renewed.accessToken).toBe("renewed-direct-token");
    }),
  );

  it.effect("renews a token the host refuses before its expiry, once", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        credentials: [dpopCredential("refused-token")],
        descriptor: DESCRIPTOR,
        responses: [
          authInvalid(),
          accessToken("replacement-token"),
          websocketTicket("replacement-ticket"),
          authInvalid(),
          accessToken("also-refused-token"),
          authInvalid(),
        ],
      });

      yield* Effect.gen(function* () {
        const authorized = yield* authorizeLearnedLan;
        expect(authorized.socketUrl).toContain("wsTicket=replacement-ticket");
        expect(yield* storedAccessToken).toBe("replacement-token");
        expect(requestsTo(harness, "/oauth/token")).toBe(1);

        // A host that refuses the renewed token too is not asked a third time.
        const refused = yield* authorizeLearnedLan.pipe(Effect.flip);
        expect(refused).toMatchObject({
          _tag: "ConnectionBlockedError",
          reason: "authentication",
          hop: "server",
        });
        expect(requestsTo(harness, "/oauth/token")).toBe(2);
        expect(requestsTo(harness, "/api/auth/websocket-ticket/rpc")).toBe(4);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("does not renew again when a late request rejects an already replaced token", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        credentials: [dpopCredential("paired-token")],
        responses: [accessToken("replacement-token")],
      });
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const first = yield* remote.authorizeDirectDpopHttp(DIRECT, "paired-token");
        const late = yield* remote.authorizeDirectDpopHttp(DIRECT, "paired-token");
        expect(first.accessToken).toBe("replacement-token");
        expect(late).toEqual(first);
      }).pipe(Effect.provide(harness.layer));

      expect(harness.fetch.calls).toHaveLength(1);
    }),
  );

  it.effect("shares one in-flight renewal between concurrent HTTP requests", () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<Response>();
      const harness = yield* makeHarness({
        credentials: [dpopCredential("expired-token", 0)],
        responses: [
          () => {
            started.resolve();
            return release.promise;
          },
        ],
      });
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const requests = yield* Effect.all(
          Array.from({ length: 6 }, () => remote.authorizeDirectDpopHttp(DIRECT)),
          { concurrency: "unbounded" },
        ).pipe(Effect.forkChild);
        yield* Effect.promise(() => started.promise);
        release.resolve(accessToken("shared-token"));
        expect((yield* Fiber.join(requests)).map((result) => result.accessToken)).toEqual(
          Array(6).fill("shared-token"),
        );
      }).pipe(Effect.provide(harness.layer));

      expect(harness.fetch.calls).toHaveLength(1);
    }),
  );

  it.effect("renews on a later request after a failed renewal", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        credentials: [dpopCredential("expired-token", 0)],
        responses: [
          () => Promise.reject(new TypeError("network down")),
          accessToken("renewed-token"),
        ],
      });
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        expect(yield* remote.authorizeDirectDpopHttp(DIRECT).pipe(Effect.flip)).toMatchObject({
          _tag: "ConnectionTransientError",
          reason: "network",
        });
        expect((yield* remote.authorizeDirectDpopHttp(DIRECT)).accessToken).toBe("renewed-token");
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("renews for a waiting request when the one renewing is interrupted", () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<void>();
      const harness = yield* makeHarness({
        credentials: [dpopCredential("expired-token", 0)],
        responses: [
          () => {
            started.resolve();
            return new Promise<Response>(() => {});
          },
          accessToken("renewed-token"),
        ],
      });
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const renewing = yield* remote.authorizeDirectDpopHttp(DIRECT).pipe(Effect.forkChild);
        yield* Effect.promise(() => started.promise);
        const waiting = yield* remote
          .authorizeDirectDpopHttp(DIRECT)
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Fiber.interrupt(renewing);
        expect((yield* Fiber.join(waiting)).accessToken).toBe("renewed-token");
      }).pipe(Effect.provide(harness.layer));
    }),
  );
});
