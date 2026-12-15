import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthStandardClientScopes, EnvironmentHttpApi } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { vi } from "vite-plus/test";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../../auth/http.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import {
  CLOUD_LINKED_USER_ID,
  CLOUD_MINT_PUBLIC_KEY,
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../../cloud/config.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerHttp from "../../http.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as NoConnect from "./index.ts";

class NoConnectTestApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.auth)
  .add(EnvironmentHttpApi.groups.connect) {}

const RELAY_URL = "https://relay.t3.codes";

/** What an earlier T3 Connect link left in the state directory. */
const earlierLink = {
  [RELAY_URL_SECRET]: RELAY_URL,
  [RELAY_ISSUER_SECRET]: RELAY_URL,
  [RELAY_ENVIRONMENT_CREDENTIAL_SECRET]: "environment-credential",
  [CLOUD_MINT_PUBLIC_KEY]: "mint-public-key",
  [CLOUD_LINKED_USER_ID]: "user_1",
  [PUBLISH_AGENT_ACTIVITY_SECRET]: "true",
  "cloud-endpoint-runtime-config": JSON.stringify({
    tunnelName: "box",
    tunnelToken: "tunnel-token",
    hostname: "box.t3coderelay.com",
  }),
  "cloud-cli-desired-link": "true",
};

const at = (path: string, init?: RequestInit) => new Request(`http://127.0.0.1${path}`, init);

it.live("a server with an earlier relay link pairs devices and never calls the relay", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-no-connect-test-" });
    const layerConfig = ServerConfig.layerTest(process.cwd(), baseDir);
    const encode = (value: string) => new TextEncoder().encode(value);
    yield* Effect.gen(function* () {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      for (const [name, value] of Object.entries(earlierLink)) {
        yield* secrets.set(name, encode(value));
      }
    }).pipe(Effect.provide(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))));

    const outbound: Array<string> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      outbound.push(input instanceof Request ? input.url : String(input));
      return Promise.reject(new Error("no outbound requests in this test"));
    });

    let auth: EnvironmentAuth.EnvironmentAuth["Service"] | undefined;
    const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(Sqlite.layerMemory),
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(ServerEnvironment.layerIdentity),
    );
    const layerRoutes = Layer.mergeAll(
      Layer.effectDiscard(
        EnvironmentAuth.EnvironmentAuth.pipe(
          Effect.tap((service) =>
            Effect.sync(() => {
              auth = service;
            }),
          ),
        ),
      ),
      HttpApiBuilder.layer(NoConnectTestApi).pipe(
        Layer.provide(AuthHttp.layer),
        Layer.provide(NoConnect.layer),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
        Layer.provide(ServerHttp.layerApiBodyLimit),
      ),
    ).pipe(
      Layer.provideMerge(layerEnvironmentAuth),
      Layer.provide(layerConfig),
      Layer.provideMerge(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );

    const random = yield* SecureRandom.SecureRandom;
    const context = Context.make(SecureRandom.SecureRandom, random);
    yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (web) =>
        Effect.gen(function* () {
          const handle = (request: Request) => Effect.promise(() => web.handler(request, context));
          // The first request builds the routes, as a starting server does.
          yield* handle(at("/api/auth/session"));

          const pairing = yield* auth!.issuePairingCredential({
            scopes: [...AuthStandardClientScopes],
          });
          const paired = yield* handle(
            at("/api/auth/browser-session", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ credential: pairing.credential }),
            }),
          );
          expect(paired.status).toBe(200);
          expect(yield* Effect.promise(() => paired.json())).toMatchObject({
            authenticated: true,
          });
          const cookie = paired.headers.getSetCookie()[0]!.split(";", 1)[0]!;

          const session = yield* handle(at("/api/auth/session", { headers: { cookie } }));
          expect(yield* Effect.promise(() => session.json())).toMatchObject({
            authenticated: true,
          });

          // A client asking about the old link, or to check the tunnel, is refused.
          const linkState = yield* handle(at("/api/connect/link-state", { headers: { cookie } }));
          expect(linkState.status).toBe(403);
          const reachability = yield* handle(
            at("/api/connect/reachability", { method: "POST", headers: { cookie } }),
          );
          expect(reachability.status).toBe(403);
        }),
      (web) => Effect.promise(() => web.dispose()),
    );

    expect(outbound).toEqual([]);
    // The stored link stays as it was: readable, never rewritten or cleared.
    const relayUrl = yield* Effect.gen(function* () {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      return yield* secrets.get(RELAY_URL_SECRET);
    }).pipe(Effect.provide(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))));
    expect(Option.map(relayUrl, (bytes) => new TextDecoder().decode(bytes))).toEqual(
      Option.some(RELAY_URL),
    );
  }).pipe(
    Effect.ensuring(Effect.sync(() => vi.restoreAllMocks())),
    Effect.scoped,
    Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
);
