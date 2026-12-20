import { ServerSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { secretProviderUses, secretProvidersNotice } from "./SecretsSettings.logic";

const personal = (reference: string) => ({ provider: "personal", reference });
const work = { provider: "work", reference: "op://Work/token" };

const settings = Schema.decodeSync(ServerSettings)({
  providerInstances: {
    antigravity_work: {
      driver: "antigravity",
      displayName: "Antigravity Work",
      environment: [
        { name: "API_TOKEN", value: "", secret: personal("op://a/env") },
        { name: "OTHER_TOKEN", value: "", secret: work },
      ],
    },
    codex_plain: {
      driver: "codex",
      environment: [{ name: "CODEX_TOKEN", value: "", secret: personal("op://c/env") }],
    },
  },
  sourceControlHosts: {
    github: { tokens: { "github.com": personal("op://gh"), "ghe.acme.test": work } },
  },
  usageLimitSources: {
    hub: { kind: "cliproxy", url: "https://hub.test", managementKey: personal("op://hub") },
  },
  easDeviceHosts: [
    { kind: "eas", id: "eas", label: "Expo Simulators", accessToken: personal("op://expo") },
  ],
  simlockDeviceHosts: [
    {
      kind: "simlock",
      id: "pool",
      label: "Simlock Pool",
      gatewayUrl: "https://simlock.test",
      agentToken: personal("op://simlock"),
    },
  ],
  cloudSpeechCredentials: { openai: personal("op://voice"), xai: "" },
});

it.each([
  [
    "personal",
    [
      "Antigravity Work · API_TOKEN",
      "Codex · CODEX_TOKEN",
      "GitHub · github.com",
      "https://hub.test · Management Key",
      "Expo Simulators · Access Token",
      "Simlock Pool · Agent Token",
      "Voice · OpenAI",
    ],
  ],
  ["work", ["Antigravity Work · OTHER_TOKEN", "GitHub · ghe.acme.test"]],
  ["unused", []],
])("lists what reads from secret provider %s", (providerId, uses) => {
  expect(secretProviderUses(settings, providerId).map((use) => use.label)).toEqual(uses);
});

it("says a read-only session can view secret providers but not change them", () => {
  expect(secretProvidersNotice({ accessKind: "read-only", projectScoped: false })).toEqual({
    note: "view-only",
    emptyDescription: false,
  });
});

it("keeps the project-scoped note for every access kind", () => {
  for (const accessKind of ["editable", "read-only", "loading", "unavailable", "error"] as const) {
    expect(secretProvidersNotice({ accessKind, projectScoped: true })).toEqual({
      note: "project-scoped",
      emptyDescription: true,
    });
  }
});

it("shows no note and the add instruction to an editable session", () => {
  expect(secretProvidersNotice({ accessKind: "editable", projectScoped: false })).toEqual({
    note: null,
    emptyDescription: true,
  });
});

it("shows nothing new while access is loading, unavailable or in error", () => {
  for (const accessKind of ["loading", "unavailable", "error"] as const) {
    expect(secretProvidersNotice({ accessKind, projectScoped: false }).note).toBeNull();
  }
});
