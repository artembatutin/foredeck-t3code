import { assert, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts/server";
import { FOREDECK_UPDATES_MESSAGE } from "@t3tools/shared/fd/updates";
import * as Effect from "effect/Effect";
import { afterEach, vi } from "vite-plus/test";

import * as NpmRelease from "./npmRelease.ts";

afterEach(() => vi.restoreAllMocks());

it.effect.each(["latest", "nightly", "0.1.5-nightly.20261030.1"])(
  "answers %s without asking npm or its registry",
  (spec) =>
    Effect.gen(function* () {
      const fetch = vi.spyOn(globalThis, "fetch");
      const npmRelease = yield* NpmRelease.NpmRelease;
      const error = yield* Effect.flip(npmRelease.get({ spec }));
      assert.instanceOf(error, ServerNpmReleaseError);
      assert.equal(error.reason, FOREDECK_UPDATES_MESSAGE);
      assert.equal(fetch.mock.calls.length, 0);
    }).pipe(Effect.provide(NpmRelease.layer)),
);
