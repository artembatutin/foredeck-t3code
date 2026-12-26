/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
/// <reference types="node" />

import * as NodeCrypto from "node:crypto";

import { DpopSigner } from "@t3tools/client-runtime/authorization";
import { verifyDpopProof } from "@t3tools/shared/dpop";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { afterAll, expect, it, vi } from "vite-plus/test";

const secureStore = vi.hoisted(() => new Map<string, string>());

vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  getRandomBytes: (byteCount: number) => new Uint8Array(NodeCrypto.randomBytes(byteCount)),
  digest: async (algorithm: string, data: Uint8Array) =>
    new Uint8Array(NodeCrypto.createHash(algorithm).update(data).digest()).buffer,
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => secureStore.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    secureStore.set(key, value);
  },
}));
vi.mock("expo", async () => {
  const { createNodeDpopKeysModule } = await import("../connection/dpop.testing");
  const dpopKeys = createNodeDpopKeysModule();
  return { requireNativeModule: () => dpopKeys };
});
vi.mock("./protectedData", () => ({
  isProtectedDataAvailableSync: () => true,
  whenProtectedDataAvailable: async () => {},
}));
vi.mock("../persistence/layer", async () => ({ layer: (await import("effect/Layer")).empty }));
vi.mock("../native/nativeWebSocket", async () => ({
  layer: (await import("effect/Layer")).empty,
}));

import { runtime } from "./runtime";

afterAll(() => {
  vi.useRealTimers();
  return runtime.dispose();
});

// Pairing reads the signer as an optional service and falls back to a plain bearer token.
it("gives pairing a signer backed by the phone's saved key", async () => {
  vi.setSystemTime(1_000_000);
  const url = "http://100.82.53.91:3773/oauth/token";
  const signer = await runtime.runPromise(Effect.serviceOption(DpopSigner.DpopSigner));
  if (Option.isNone(signer)) throw new Error("The app runtime provides no DPoP signer.");

  const [proof, thumbprint] = await runtime.runPromise(
    Effect.all([signer.value.createProof({ method: "POST", url }), signer.value.thumbprint]),
  );

  expect([...secureStore.keys()]).toEqual(["t3code.cloud.dpop-proof-key"]);
  expect(
    verifyDpopProof({
      proof,
      method: "POST",
      url,
      nowEpochSeconds: 1_000,
      expectedThumbprint: thumbprint,
    }),
  ).toMatchObject({ ok: true });
});
