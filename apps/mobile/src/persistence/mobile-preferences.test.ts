/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { vi } from "vite-plus/test";

vi.mock("expo-secure-store", () => ({ getItemAsync: async () => null }));

import * as MobileDatabase from "./mobile-database";
import * as MobilePreferences from "./mobile-preferences";
import * as MobileSecureStorage from "./mobile-secure-storage";

it.effect("loads preferences that still hold the removed account and device keys", () =>
  Effect.gen(function* () {
    const store = yield* MobilePreferences.MobilePreferencesStore;
    expect(yield* store.load).toEqual({ language: "fr" });
  }).pipe(
    Effect.provide(
      MobilePreferences.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            MobileSecureStorage.layer,
            Layer.mock(MobileDatabase.MobileDatabase)({
              loadPreferencesJson: Effect.succeedSome({
                payload: JSON.stringify({
                  language: "fr",
                  connectDevicesSeenThrough: { host: 1 },
                  connectOnboardingOptOutAccounts: ["account"],
                }),
                updatedAt: 1,
              }),
            }),
          ),
        ),
      ),
    ),
  ),
);
