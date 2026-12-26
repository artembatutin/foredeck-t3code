import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as ModelManifest from "./ModelManifest.ts";

describe("ModelManifest service", () => {
  it.effect("answers from the bundled list with no HTTP client to download one", () =>
    Effect.gen(function* () {
      const service = yield* ModelManifest.ModelManifest;
      yield* service.refreshInBackground;
      for (const read of [
        service.current,
        service.refresh,
        service.forceRefresh,
        service.refreshOnDemand,
      ]) {
        assert.strictEqual(yield* read, ModelManifest.BUNDLED_MODEL_MANIFEST);
      }
    }).pipe(Effect.provide(ModelManifest.layer)),
  );
});
