import { DpopSigner } from "@t3tools/client-runtime/authorization";
import { afterEach, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { connectionAtomRuntime } from "../connection/runtime";
import * as Runtime from "./runtime";

/** An IndexedDB holding one store, recording what is opened and which key is read and written. */
function stubKeyStorage() {
  const calls: string[] = [];
  const saved = new Map<string, unknown>();
  const request = (result: unknown) => {
    const target = Object.assign(new EventTarget(), { result, error: null });
    queueMicrotask(() => target.dispatchEvent(new Event("success")));
    return target;
  };
  const database = Object.assign(new EventTarget(), {
    close: () => undefined,
    transaction: (store: string) => {
      const transaction = Object.assign(new EventTarget(), {
        error: null,
        objectStore: () => ({
          get: (id: string) => {
            calls.push(`get ${store}/${id}`);
            return request(saved.get(id));
          },
          put: (value: unknown, id: string) => {
            calls.push(`put ${store}/${id}`);
            saved.set(id, value);
            queueMicrotask(() => transaction.dispatchEvent(new Event("complete")));
          },
        }),
      });
      return transaction;
    },
  });
  vi.stubGlobal("indexedDB", {
    open: (name: string, version: number) => {
      calls.push(`open ${name}@${version}`);
      return request(database);
    },
  });
  return calls;
}

const signedProof = Effect.gen(function* () {
  // Pairing looks it up the same way, so a missing signer fails nothing but this.
  const signer = Option.getOrThrow(yield* Effect.serviceOption(DpopSigner.DpopSigner));
  return yield* signer.createProof({ method: "POST", url: "https://studio.example.com/token" });
});

const expectProof = (proof: string) => expect(proof).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);

afterEach(() => vi.unstubAllGlobals());

it.effect("provides the DPoP signer, keyed by the key earlier releases saved", () =>
  Effect.gen(function* () {
    const calls = stubKeyStorage();

    expectProof(yield* signedProof.pipe(Effect.provide(Runtime.layer)));

    expect(calls).toEqual([
      "open t3code:cloud-auth@1",
      "get keys/relay-dpop-proof-key",
      "open t3code:cloud-auth@1",
      "put keys/relay-dpop-proof-key",
    ]);
  }),
);

it.effect("provides the DPoP signer to the connection runtime", () =>
  Effect.gen(function* () {
    vi.stubGlobal("window", new EventTarget());
    stubKeyStorage();
    const registry = yield* Effect.acquireRelease(
      Effect.sync(() => AtomRegistry.make()),
      (open) => Effect.sync(() => open.dispose()),
    );
    const context = yield* AtomRegistry.getResult(registry, connectionAtomRuntime);
    expectProof(yield* signedProof.pipe(Effect.provide(Layer.succeedContext(context))));
  }),
);
