import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  DpopConnectionCredential,
  SshConnectionProfile,
} from "../connection/catalog.ts";
import {
  BearerConnectionTarget,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  SshConnectionTarget,
} from "../connection/model.ts";
import {
  PullRequestRoutingPermissions,
  makePullRequestRoutingPermissions,
} from "../connection/pullRequestRoutingPermissions.ts";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  catalogRoutes,
  lastConnectedRoutesFromCatalog,
  setRoutesInCatalog,
  registerConnectionInCatalog,
  removeConnectionFromCatalog,
  setConnectionEnabledInCatalog,
  setConnectionPinnedInCatalog,
  setLastConnectedRouteInCatalog,
} from "./storageDocument.ts";

const decodeConnectionCatalogDocument = Schema.decodeUnknownEffect(ConnectionCatalogDocument);

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const decodeCatalogDocument = Schema.decodeUnknownSync(ConnectionCatalogDocument);
const encodeCatalogDocument = Schema.encodeSync(ConnectionCatalogDocument);

const BEARER_TARGET = new BearerConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Remote",
  connectionId: "bearer-1",
});
const BEARER_PROFILE = new BearerConnectionProfile({
  connectionId: BEARER_TARGET.connectionId,
  environmentId: ENVIRONMENT_ID,
  label: BEARER_TARGET.label,
  httpBaseUrl: "https://remote.example.test",
  wsBaseUrl: "wss://remote.example.test",
});
const BEARER_CREDENTIAL = new BearerConnectionCredential({
  token: "bearer-token",
});
const TAILNET_TARGET = new BearerConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Remote",
  connectionId: "bearer-tailnet",
});
const TAILNET_PROFILE = new BearerConnectionProfile({
  connectionId: TAILNET_TARGET.connectionId,
  environmentId: ENVIRONMENT_ID,
  label: TAILNET_TARGET.label,
  httpBaseUrl: "http://100.101.102.103:3773/",
  wsBaseUrl: "ws://100.101.102.103:3773/",
});
const TAILNET_REGISTRATION = new BearerConnectionRegistration({
  target: TAILNET_TARGET,
  profile: TAILNET_PROFILE,
  credential: new DpopConnectionCredential({
    accessToken: "dpop-token",
    expiresAtEpochMs: 1_000_000,
  }),
});

describe("ConnectionCatalogDocument", () => {
  it.effect("persists explicit GitHub trust and forgets it when a connection is removed", () =>
    Effect.gen(function* () {
      let document = EMPTY_CONNECTION_CATALOG_DOCUMENT;
      const entry = { target: BEARER_TARGET, profile: Option.some(BEARER_PROFILE), enabled: true };
      const storage = {
        read: Effect.sync(() => document.githubRoutingPermissions ?? []),
        write: (githubRoutingPermissions: NonNullable<typeof document.githubRoutingPermissions>) =>
          Effect.gen(function* () {
            document = yield* decodeConnectionCatalogDocument({
              ...document,
              githubRoutingPermissions,
            }).pipe(Effect.orDie);
          }),
      };
      const permissions = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* permissions.get(entry)).toBe("off");
      yield* permissions.set(entry, "read");
      const restarted = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* restarted.get(entry)).toBe("read");

      const changedEndpoint = {
        ...entry,
        profile: Option.some(
          new BearerConnectionProfile({
            ...BEARER_PROFILE,
            httpBaseUrl: "https://different.example.test",
          }),
        ),
      };
      expect(yield* restarted.get(changedEndpoint)).toBe("off");
      expect(
        yield* restarted.get({
          ...entry,
          profile: Option.some(
            new BearerConnectionProfile({
              ...BEARER_PROFILE,
              wsBaseUrl: "wss://different.example.test",
            }),
          ),
        }),
      ).toBe("off");
      expect(
        yield* restarted.get({
          target: TAILNET_TARGET,
          profile: Option.some(TAILNET_PROFILE),
          enabled: true,
        }),
      ).toBe("off");
      yield* restarted.set(entry, "read-write");
      expect(yield* restarted.get(entry)).toBe("read-write");
      yield* restarted.forget(ENVIRONMENT_ID);
      expect(yield* restarted.get(entry)).toBe("off");
      const afterRemoval = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* afterRemoval.get(entry)).toBe("off");

      yield* permissions.set(entry, "read");
      document = removeConnectionFromCatalog(document, ENVIRONMENT_ID);
      const afterCatalogRemoval = yield* makePullRequestRoutingPermissions(storage);
      expect(yield* afterCatalogRemoval.get(entry)).toBe("off");
    }),
  );

  it.effect("requires explicit trust for primary, paired, and SSH connections independently", () =>
    Effect.gen(function* () {
      const permissions = yield* makePullRequestRoutingPermissions({
        read: Effect.succeed([]),
        write: () => Effect.void,
      });
      const entries = [
        {
          target: new PrimaryConnectionTarget({
            environmentId: ENVIRONMENT_ID,
            label: "Local",
            httpBaseUrl: "http://localhost:3000",
            wsBaseUrl: "ws://localhost:3000",
          }),
          profile: Option.none(),
          enabled: true,
        },
        { target: TAILNET_TARGET, profile: Option.some(TAILNET_PROFILE), enabled: true },
        {
          enabled: true,
          target: new SshConnectionTarget({
            environmentId: ENVIRONMENT_ID,
            label: "SSH",
            connectionId: "ssh-1",
          }),
          profile: Option.some(
            new SshConnectionProfile({
              environmentId: ENVIRONMENT_ID,
              label: "SSH",
              connectionId: "ssh-1",
              target: { alias: "work", hostname: "work.example.test", username: "maria", port: 22 },
            }),
          ),
        },
      ];
      for (const entry of entries) {
        expect(yield* permissions.get(entry)).toBe("off");
        yield* permissions.set(entry, "read");
        expect(yield* permissions.get(entry)).toBe("read");
        yield* permissions.set(entry, "off");
        expect(yield* permissions.get(entry)).toBe("off");
      }
    }),
  );

  it.effect("does not enable GitHub routing when permission persistence fails", () =>
    Effect.gen(function* () {
      const entry = { target: BEARER_TARGET, profile: Option.some(BEARER_PROFILE), enabled: true };
      expect(yield* (yield* PullRequestRoutingPermissions).get(entry)).toBe("off");
      const permissions = yield* makePullRequestRoutingPermissions({
        read: Effect.succeed([]),
        write: () =>
          Effect.fail(
            new ConnectionTransientError({
              reason: "remote-unavailable",
              detail: "storage unavailable",
            }),
          ),
      });
      yield* permissions.set(entry, "read-write").pipe(Effect.flip);
      expect(yield* permissions.get(entry)).toBe("off");
    }),
  );

  it("replaces obsolete connection metadata when another address is registered", () => {
    const first = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );
    const second = registerConnectionInCatalog(first, TAILNET_REGISTRATION);

    expect(second.targets).toEqual([TAILNET_TARGET]);
    expect(second.profiles).toEqual([TAILNET_PROFILE]);
    expect(second.credentials).toEqual([
      { connectionId: TAILNET_TARGET.connectionId, credential: TAILNET_REGISTRATION.credential },
    ]);
  });

  it("removes every catalog record owned by an explicit disconnect", () => {
    const registered = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );

    expect(removeConnectionFromCatalog(registered, ENVIRONMENT_ID)).toEqual(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
    );
  });

  it.each([
    ["listed before", true],
    ["listed after", false],
  ])("keeps a paired Tailscale environment with saved relay routes %s it", (_name, relayFirst) => {
    const other = EnvironmentId.make("environment-relay-only");
    const learnedId = `learned:${ENVIRONMENT_ID}:http://192.168.1.10:3773`;
    const tailnet = {
      target: { ...TAILNET_TARGET },
      profile: { ...TAILNET_PROFILE },
      credential: {
        connectionId: TAILNET_TARGET.connectionId,
        credential: {
          _tag: "DpopConnectionCredential",
          accessToken: "dpop-token",
          expiresAtEpochMs: 1_000_000,
        },
      },
    };
    const relayTargets = [
      { _tag: "RelayConnectionTarget", environmentId: ENVIRONMENT_ID, label: "Remote" },
      { _tag: "RelayConnectionTarget", environmentId: other, label: "Relay only" },
      {
        _tag: "BearerConnectionTarget",
        environmentId: ENVIRONMENT_ID,
        label: "Remote",
        connectionId: learnedId,
      },
    ];
    const relayProfile = {
      _tag: "BearerConnectionProfile",
      environmentId: ENVIRONMENT_ID,
      label: "Remote",
      connectionId: learnedId,
      httpBaseUrl: "http://192.168.1.10:3773/",
      wsBaseUrl: "ws://192.168.1.10:3773/",
      learned: true,
      authorization: "t3-connect",
    };
    const decoded = decodeCatalogDocument({
      schemaVersion: 1,
      targets: relayFirst ? [...relayTargets, tailnet.target] : [tailnet.target, ...relayTargets],
      profiles: relayFirst ? [relayProfile, tailnet.profile] : [tailnet.profile, relayProfile],
      credentials: [tailnet.credential],
      disabledEnvironmentIds: [other],
      remoteDpopTokens: [
        {
          environmentId: ENVIRONMENT_ID,
          accountId: "account",
          label: "Remote",
          endpoint: {
            httpBaseUrl: "https://remote.example.test",
            wsBaseUrl: "wss://remote.example.test",
            providerKind: "cloudflare_tunnel",
          },
          accessToken: "old-relay-token",
          expiresAtEpochMs: 1_000_000,
          dpopThumbprint: "thumbprint",
        },
      ],
    });

    expect(decoded).toEqual({
      schemaVersion: 1,
      targets: [TAILNET_TARGET],
      profiles: [TAILNET_PROFILE],
      credentials: [
        { connectionId: TAILNET_TARGET.connectionId, credential: TAILNET_REGISTRATION.credential },
      ],
      disabledEnvironmentIds: [],
      pinnedEnvironmentIds: [],
    });
    const encoded = encodeCatalogDocument(decoded);
    expect(encoded).toEqual({
      schemaVersion: 1,
      targets: [tailnet.target],
      profiles: [tailnet.profile],
      credentials: [tailnet.credential],
      disabledEnvironmentIds: [],
      pinnedEnvironmentIds: [],
      remoteDpopTokens: [],
    });
    expect(decodeCatalogDocument(encoded)).toEqual(decoded);
  });

  it("decodes a document written before the disabled list existed", () => {
    const decoded = decodeCatalogDocument({
      schemaVersion: 1,
      targets: [],
      profiles: [],
      credentials: [],
      remoteDpopTokens: [],
    });

    expect(decoded.disabledEnvironmentIds).toEqual([]);
    expect(decoded.pinnedEnvironmentIds).toEqual([]);
  });

  it("pins saved and platform environments without touching records, and clears pin on removal", () => {
    const platformId = EnvironmentId.make("platform-1");
    const registered = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );

    const pinned = setConnectionPinnedInCatalog(registered, ENVIRONMENT_ID, true);
    expect(pinned.pinnedEnvironmentIds).toEqual([ENVIRONMENT_ID]);
    expect(pinned.targets).toEqual(registered.targets);
    expect(pinned.credentials).toEqual(registered.credentials);
    expect(setConnectionPinnedInCatalog(pinned, ENVIRONMENT_ID, true)).toBe(pinned);

    const withPlatform = setConnectionPinnedInCatalog(pinned, platformId, true);
    expect(withPlatform.pinnedEnvironmentIds).toEqual([ENVIRONMENT_ID, platformId]);

    expect(
      setConnectionPinnedInCatalog(withPlatform, platformId, false).pinnedEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);
    expect(
      registerConnectionInCatalog(
        pinned,
        new BearerConnectionRegistration({
          target: BEARER_TARGET,
          profile: BEARER_PROFILE,
          credential: BEARER_CREDENTIAL,
        }),
      ).pinnedEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);
    expect(removeConnectionFromCatalog(withPlatform, ENVIRONMENT_ID).pinnedEnvironmentIds).toEqual([
      platformId,
    ]);
  });

  it("switches a saved environment off and back on without touching its records", () => {
    const registered = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );

    const disabled = setConnectionEnabledInCatalog(registered, ENVIRONMENT_ID, false);
    expect(disabled.disabledEnvironmentIds).toEqual([ENVIRONMENT_ID]);
    expect(disabled.targets).toEqual(registered.targets);
    expect(disabled.credentials).toEqual(registered.credentials);
    expect(
      setConnectionEnabledInCatalog(disabled, ENVIRONMENT_ID, false).disabledEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);

    expect(
      setConnectionEnabledInCatalog(disabled, ENVIRONMENT_ID, true).disabledEnvironmentIds,
    ).toEqual([]);
    expect(
      registerConnectionInCatalog(
        disabled,
        new BearerConnectionRegistration({
          target: BEARER_TARGET,
          profile: BEARER_PROFILE,
          credential: BEARER_CREDENTIAL,
        }),
      ).disabledEnvironmentIds,
    ).toEqual([ENVIRONMENT_ID]);
    expect(removeConnectionFromCatalog(disabled, ENVIRONMENT_ID).disabledEnvironmentIds).toEqual(
      [],
    );
  });

  it("keeps every route of an environment and drops only a removed route's records", () => {
    const withBearer = registerConnectionInCatalog(
      EMPTY_CONNECTION_CATALOG_DOCUMENT,
      new BearerConnectionRegistration({
        target: BEARER_TARGET,
        profile: BEARER_PROFILE,
        credential: BEARER_CREDENTIAL,
      }),
    );
    const withBoth = registerConnectionInCatalog(withBearer, TAILNET_REGISTRATION, [
      BEARER_TARGET,
      TAILNET_TARGET,
    ]);
    expect(catalogRoutes(withBoth, ENVIRONMENT_ID)).toEqual([BEARER_TARGET, TAILNET_TARGET]);
    expect(withBoth.credentials).toHaveLength(2);

    const tailnetOnly = setRoutesInCatalog(withBoth, ENVIRONMENT_ID, [TAILNET_TARGET]);
    expect(tailnetOnly.targets).toEqual([TAILNET_TARGET]);
    expect(tailnetOnly.profiles).toEqual([TAILNET_PROFILE]);
    expect(tailnetOnly.credentials).toEqual([
      { connectionId: TAILNET_TARGET.connectionId, credential: TAILNET_REGISTRATION.credential },
    ]);
  });

  it("keeps an environment's position in the catalog when its routes change", () => {
    const other = new BearerConnectionTarget({
      connectionId: "bearer-2",
      environmentId: EnvironmentId.make("environment-2"),
      label: "Other",
    });
    const document = {
      ...EMPTY_CONNECTION_CATALOG_DOCUMENT,
      targets: [TAILNET_TARGET, other],
    };
    expect(
      setRoutesInCatalog(document, ENVIRONMENT_ID, [BEARER_TARGET, TAILNET_TARGET]).targets,
    ).toEqual([BEARER_TARGET, TAILNET_TARGET, other]);
  });

  it("remembers the last connected route and prunes it when removed or cleared", () => {
    const withRoutes = registerConnectionInCatalog(
      registerConnectionInCatalog(
        EMPTY_CONNECTION_CATALOG_DOCUMENT,
        new BearerConnectionRegistration({
          target: BEARER_TARGET,
          profile: BEARER_PROFILE,
          credential: BEARER_CREDENTIAL,
        }),
      ),
      TAILNET_REGISTRATION,
      [BEARER_TARGET, TAILNET_TARGET],
    );

    const tailnet = TAILNET_TARGET.connectionId;
    const remembered = setLastConnectedRouteInCatalog(withRoutes, ENVIRONMENT_ID, tailnet);
    expect(lastConnectedRoutesFromCatalog(remembered).get(ENVIRONMENT_ID)).toBe(tailnet);
    expect(setLastConnectedRouteInCatalog(remembered, ENVIRONMENT_ID, tailnet)).toBe(remembered);
    expect(setLastConnectedRouteInCatalog(remembered, ENVIRONMENT_ID, "missing-route")).toBe(
      remembered,
    );

    // Dropping the remembered route clears its entry; keeping it preserves it.
    expect(
      lastConnectedRoutesFromCatalog(
        setRoutesInCatalog(remembered, ENVIRONMENT_ID, [TAILNET_TARGET]),
      ).get(ENVIRONMENT_ID),
    ).toBe(tailnet);
    expect(
      lastConnectedRoutesFromCatalog(
        setRoutesInCatalog(remembered, ENVIRONMENT_ID, [BEARER_TARGET]),
      ).get(ENVIRONMENT_ID),
    ).toBeUndefined();

    // Clearing explicitly or removing the environment forgets it.
    expect(
      lastConnectedRoutesFromCatalog(
        setLastConnectedRouteInCatalog(remembered, ENVIRONMENT_ID, null),
      ).get(ENVIRONMENT_ID),
    ).toBeUndefined();
    expect(
      lastConnectedRoutesFromCatalog(removeConnectionFromCatalog(remembered, ENVIRONMENT_ID)).get(
        ENVIRONMENT_ID,
      ),
    ).toBeUndefined();
  });
});
