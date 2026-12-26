import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import { mSource } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
} from "./catalog.ts";
import { pullRequestRoutingConnectionKey } from "./pullRequestRoutingPermissions.ts";
import { BearerConnectionTarget, SshConnectionTarget } from "./model.ts";
import {
  connectionRouteAddress,
  connectionRouteId,
  connectionRouteKind,
  connectionRouteLabelText,
  credentialConnectionId,
  insertRoute,
  entryWithRoutes,
  mergeLearnedRoutes,
  isDirectUploadConnection,
  type ReportedEndpoint,
  routeKeepsItsHost,
  routesAfterRemoving,
  sendsTokenInClear,
  upsertRoute,
  usableRoutes,
} from "./routes.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");

function direct(id: string, httpBaseUrl: string): ConnectionRoute {
  return {
    target: new BearerConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "Desk",
      connectionId: id,
    }),
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: id,
        environmentId: ENVIRONMENT_ID,
        label: "Desk",
        httpBaseUrl,
        wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
      }),
    ),
  };
}

const SSH: ConnectionRoute = {
  target: new SshConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: "Desk",
    connectionId: "ssh",
  }),
  profile: Option.none(),
};
const LAN = direct("lan", "http://192.168.1.10:3773/");
const TAILNET = direct("tailnet", "https://desk.tail1234.ts.net/");
const PUBLIC = direct("public", "https://desk.example.com/");

function learned(id: string, httpBaseUrl: string): ConnectionRoute {
  const route = direct(id, httpBaseUrl);
  const profile = Option.getOrThrow(route.profile) as BearerConnectionProfile;
  return {
    target: route.target,
    profile: Option.some(new BearerConnectionProfile({ ...profile, learned: true })),
  };
}

describe("connection routes", () => {
  it("classifies direct routes by address", () => {
    expect(connectionRouteKind(LAN)).toBe("lan");
    // Tailscale, Cloudflare WARP and Mesh, and other VPNs share 100.64.0.0/10.
    expect(connectionRouteKind(direct("ip", "http://100.101.102.103:3773/"))).toBe("vpn");
    expect(connectionRouteLabelText(direct("mesh", "http://100.96.0.1:3773/"))).toBe("VPN");
    expect(connectionRouteKind(TAILNET)).toBe("tailnet");
    expect(connectionRouteKind(PUBLIC)).toBe("public");
    expect(connectionRouteKind(direct("lo", "http://127.0.0.1:3773/"))).toBe("loopback");
    expect(connectionRouteKind(direct("ts6", "http://[fd7a:115c:a1e0::1]:3773/"))).toBe("tailnet");
    expect(connectionRouteLabelText(direct("ts-ip", "http://[fd7a:115c:a1e0::1]:3773/"))).toBe(
      "Tailscale",
    );
    expect(connectionRouteLabelText(direct("ts-serve", "https://box.tail1234.ts.net/"))).toBe(
      "Tailscale HTTPS",
    );
    expect(connectionRouteLabelText(SSH)).toBe("SSH");
  });
  it("knows which addresses reach the same machine on every network", () => {
    const tailnetIp = direct("ts-ip", "http://100.101.102.103:3773/");
    const profile = Option.getOrThrow(tailnetIp.profile) as BearerConnectionProfile;
    const marked = {
      target: tailnetIp.target,
      profile: Option.some(new BearerConnectionProfile({ ...profile, network: "tailscale" })),
    };
    expect(routeKeepsItsHost(PUBLIC)).toBe(true);
    expect(routeKeepsItsHost(direct("ts-tls", "https://desk.tail1234.ts.net/"))).toBe(true);
    expect(routeKeepsItsHost(direct("lo", "http://127.0.0.1:3773/"))).toBe(true);
    // With Tailscale down, a plain http tailnet address can reach another host:
    // carrier networks use 100.64.0.0/10 too, and nothing proves who answers.
    expect(routeKeepsItsHost(direct("ts", "http://desk.tail1234.ts.net:3773/"))).toBe(false);
    expect(routeKeepsItsHost(marked)).toBe(false);
    expect(routeKeepsItsHost(tailnetIp)).toBe(false);
    expect(routeKeepsItsHost(LAN)).toBe(false);
    expect(routeKeepsItsHost(direct("http", "http://desk.example.com/"))).toBe(false);
    expect(routeKeepsItsHost(SSH)).toBe(false);
  });

  it("takes large uploads on direct loopback, LAN and Tailscale routes", () => {
    const connection = (route: ConnectionRoute, httpBaseUrl: string) => ({
      target: route.target,
      httpBaseUrl,
    });
    const direct = (httpBaseUrl: string) => isDirectUploadConnection(connection(LAN, httpBaseUrl));
    expect(direct("http://127.0.0.1:3773/")).toBe(true);
    expect(direct("https://desk.tail1234.ts.net/")).toBe(true);
    expect(direct("http://100.101.102.103:3773/")).toBe(true);
    expect(direct("http://192.168.1.10:3773/")).toBe(true);
    expect(direct("http://desk:3773/")).toBe(true);
    expect(direct("https://desk.example.com/")).toBe(false);
    expect(isDirectUploadConnection(connection(LAN, "https://desk.example.com/"), true)).toBe(true);
    // A tunnel's address says nothing about the path the bytes take.
    expect(isDirectUploadConnection(connection(SSH, "http://127.0.0.1:3773/"), true)).toBe(false);
    expect(isDirectUploadConnection(null)).toBe(false);
  });

  it("translates the Tailscale HTTPS label", () => {
    const resolve: M = (encodedMsg, options) => {
      const english = mSource(encodedMsg, options);
      return `[${english}]` as typeof english;
    };
    expect(connectionRouteLabelText(TAILNET, resolve)).toBe("[Tailscale HTTPS]");
    expect(
      connectionRouteLabelText(direct("ts", "http://desk.tail1234.ts.net:3773/"), resolve),
    ).toBe("Tailscale");
  });

  it("places a new route after faster kinds and ahead of slower ones", () => {
    expect(insertRoute([PUBLIC], LAN)).toEqual([LAN, PUBLIC]);
    expect(insertRoute([LAN, PUBLIC], TAILNET)).toEqual([LAN, TAILNET, PUBLIC]);
    expect(insertRoute([TAILNET], LAN)).toEqual([LAN, TAILNET]);
    expect(insertRoute([LAN, TAILNET], PUBLIC)).toEqual([LAN, TAILNET, PUBLIC]);
    const nas = direct("nas", "http://nas.lan:3773/");
    expect(insertRoute([TAILNET], nas)).toEqual([nas, TAILNET]);
  });

  it("keeps a user's order when a saved route is replaced", () => {
    const repaired = direct("lan", "http://192.168.1.11:3773/");
    expect(upsertRoute([PUBLIC, LAN], repaired)).toEqual([PUBLIC, repaired]);
  });

  it("puts a newly paired route ahead of saved routes of the same kind", () => {
    const pasted = direct("lan-2", "http://192.168.1.11:3773/");
    expect(upsertRoute([LAN, TAILNET], pasted)).toEqual([pasted, LAN, TAILNET]);
  });
});

describe("learned routes", () => {
  const lanOnly: ConnectionCatalogEntry = { ...LAN, enabled: true };
  const ids = (routes: ReadonlyArray<ConnectionRoute> | null) =>
    routes?.map((route) => connectionRouteId(route.target)) ?? null;

  const LEARNABLE = {
    lan: { kind: "lan", httpBaseUrl: "http://192.168.1.20:3773/" },
    tailnet: { kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" },
    unmarked: { kind: "lan", httpBaseUrl: "http://100.96.0.1:3773/" },
    https: { kind: "tailnet", httpBaseUrl: "https://mac.tail1234.ts.net/" },
    loopback: { kind: "loopback", httpBaseUrl: "http://127.0.0.1:3773/" },
  } as const;
  // The address a phone is paired over decides which of the machine's others it can use.
  it.each([
    {
      pairedOver: "http://192.168.1.10:3773",
      allowInsecure: true,
      learns: ["lan", "tailnet", "unmarked", "https"],
    },
    { pairedOver: "http://100.100.1.2:3773", allowInsecure: true, learns: ["tailnet", "https"] },
    {
      pairedOver: "http://mac.tail9.ts.net:3773",
      allowInsecure: true,
      learns: ["tailnet", "https"],
    },
    { pairedOver: "https://desk.tail9.ts.net", allowInsecure: true, learns: ["tailnet", "https"] },
    { pairedOver: "https://desk.tail9.ts.net", allowInsecure: false, learns: ["https"] },
  ] as const)(
    "paired over $pairedOver (plain HTTP allowed: $allowInsecure) learns $learns",
    ({ pairedOver, allowInsecure, learns }) => {
      const paired = direct("paired", `${pairedOver}/`);
      const ownKind = pairedOver.includes("192.168.") ? "lan" : "tailnet";
      const routes = mergeLearnedRoutes({
        entry: { ...paired, enabled: true },
        activeRoute: paired,
        reported: [{ kind: ownKind, httpBaseUrl: `${pairedOver}/` }, ...Object.values(LEARNABLE)],
        allowInsecure,
      })!;
      const added = routes.filter((route) => connectionRouteId(route.target) !== "paired");
      expect(added.map((route) => connectionRouteAddress(route)).toSorted()).toEqual(
        learns.map((name) => LEARNABLE[name].httpBaseUrl).toSorted(),
      );
      for (const route of added) {
        expect(credentialConnectionId(connectionRouteId(route.target))).toBe("paired");
      }
      // Every learned address can be used: none waits for a token it may not send.
      expect(usableRoutes(entryWithRoutes({ ...paired, enabled: true }, routes))).toEqual(routes);
    },
  );

  const learn = (
    entry: ConnectionCatalogEntry,
    activeRoute: ConnectionRoute,
    reported: ReadonlyArray<ReportedEndpoint>,
  ) => mergeLearnedRoutes({ entry, activeRoute, reported, allowInsecure: true });
  const learnedId = (origin: string, credential = "lan") =>
    `learned:${ENVIRONMENT_ID}:${origin}@${credential}`;

  it("replaces a learned LAN address when the server reports a new one", () => {
    const first = learn(lanOnly, LAN, [{ httpBaseUrl: "http://192.168.1.11:3773/" }])!;
    expect(ids(first)).toEqual(["lan", learnedId("http://192.168.1.11:3773")]);
    const moved = learn(entryWithRoutes(lanOnly, first), LAN, [
      { httpBaseUrl: "http://10.0.0.42:3773/" },
    ]);
    expect(ids(moved)).toEqual(["lan", learnedId("http://10.0.0.42:3773")]);
  });

  it("keeps a learned route where the user moved it while the server reports it", () => {
    const lan = { httpBaseUrl: "http://192.168.1.11:3773/" };
    const first = learn(lanOnly, LAN, [lan])!;
    const reordered = entryWithRoutes(lanOnly, [first[1]!, first[0]!]);
    expect(learn(reordered, LAN, [lan])).toBeNull();
    const next = learn(reordered, LAN, [lan, { httpBaseUrl: "http://100.101.102.103:3773/" }]);
    expect(ids(next)).toEqual([
      learnedId("http://192.168.1.11:3773"),
      "lan",
      learnedId("http://100.101.102.103:3773"),
    ]);
  });

  it("labels a learned address Tailscale only while the server reports it as tailnet", () => {
    const tailscale = { kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" };
    const mesh = { kind: "lan", httpBaseUrl: "http://100.96.0.1:3773/" };
    const first = learn(lanOnly, LAN, [tailscale, mesh])!;
    expect(first.map((route) => connectionRouteLabelText(route))).toEqual([
      "LAN",
      "Tailscale",
      "VPN",
    ]);

    const relabelled = [{ ...tailscale, kind: "lan" }, mesh];
    const corrected = learn(entryWithRoutes(lanOnly, first), LAN, relabelled)!;
    expect(ids(corrected)).toEqual(ids(first));
    expect(corrected.map((route) => connectionRouteLabelText(route))).toEqual([
      "LAN",
      "VPN",
      "VPN",
    ]);
    expect(learn(entryWithRoutes(lanOnly, corrected), LAN, relabelled)).toBeNull();
  });
  it("leaves user routes alone and does not learn an address already saved", () => {
    const entry = entryWithRoutes(lanOnly, [LAN, TAILNET]);
    expect(learn(entry, TAILNET, [{ httpBaseUrl: "http://192.168.1.10:3773" }])).toBeNull();
    expect(learn(entry, TAILNET, [])).toBeNull();
  });

  it("learns nothing over SSH, which has no token to share", () => {
    const entry = entryWithRoutes(lanOnly, [LAN, SSH]);
    expect(learn(entry, SSH, [{ httpBaseUrl: "http://192.168.1.11:3773/" }])).toBeNull();
  });

  it("keeps borrowing the paired token when learning over a learned route", () => {
    const tailnet = { kind: "tailnet", httpBaseUrl: "http://100.101.102.103:3773/" };
    const first = learn(lanOnly, LAN, [tailnet])!;
    const next = learn(entryWithRoutes(lanOnly, first), first[1]!, [
      tailnet,
      { httpBaseUrl: "http://192.168.1.11:3773/" },
    ]);
    expect(ids(next)).toEqual([
      "lan",
      learnedId("http://192.168.1.11:3773"),
      learnedId("http://100.101.102.103:3773"),
    ]);
  });

  it("drops a stale plain HTTP route borrowing an HTTPS-paired token while another route is active", () => {
    const lanOrigin = "http://10.0.0.42:3773";
    const stale = learned(learnedId(lanOrigin, "public"), `${lanOrigin}/`);
    const entry = entryWithRoutes(lanOnly, [stale, PUBLIC, LAN]);
    expect(sendsTokenInClear([stale, PUBLIC, LAN], stale)).toBe(true);
    expect(ids(usableRoutes(entry))).toEqual(["public", "lan"]);
    const routes = learn(entry, LAN, [{ kind: "lan", httpBaseUrl: `${lanOrigin}/` }]);
    // The stale route is gone; the address is learned again with the token paired over HTTP.
    expect(ids(routes)).toEqual([learnedId(lanOrigin, "lan"), "public", "lan"]);
  });

  it("keeps plain HTTP routes that don't borrow the active HTTPS-paired token", () => {
    const lanOrigin = "http://10.0.0.42:3773";
    const overLan = learned(learnedId(lanOrigin), `${lanOrigin}/`);
    const entry = entryWithRoutes(lanOnly, [overLan, LAN, PUBLIC]);
    expect(learn(entry, PUBLIC, [{ kind: "lan", httpBaseUrl: `${lanOrigin}/` }])).toBeNull();
  });

  it("removes learned routes along with the route whose credential they borrow", () => {
    const routes = learn(entryWithRoutes(lanOnly, [LAN, PUBLIC]), LAN, [
      { httpBaseUrl: "https://desk.tail1234.ts.net/" },
    ])!;
    expect(ids(routesAfterRemoving(routes, "lan"))).toEqual(["public"]);
    expect(ids(routesAfterRemoving(routes, "public"))).toEqual([
      "lan",
      learnedId("https://desk.tail1234.ts.net"),
    ]);
  });

  it("keeps pull request routing trust when a route is learned", () => {
    const routes = learn(lanOnly, LAN, [{ httpBaseUrl: "http://100.101.102.103:3773/" }])!;
    expect(pullRequestRoutingConnectionKey(entryWithRoutes(lanOnly, routes))).toBe(
      pullRequestRoutingConnectionKey(lanOnly),
    );
  });

  it("saves a scheme change on the same host as a new address", () => {
    const first = learn(lanOnly, LAN, [{ httpBaseUrl: "http://desk.local:3773/" }])!;
    const moved = learn(entryWithRoutes(lanOnly, first), LAN, [
      { httpBaseUrl: "https://desk.local:3773/" },
    ])!;
    expect(moved.map(connectionRouteAddress)).toEqual([
      "http://192.168.1.10:3773/",
      "https://desk.local:3773/",
    ]);
  });
});
