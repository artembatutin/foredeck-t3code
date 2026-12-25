import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { hostedAppUrlConfig } from "./publicConfig.ts";

const provideEnv = (env: Readonly<Record<string, string>>) =>
  Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })));

it.effect("rejects malformed or insecure hosted app URLs", () =>
  Effect.gen(function* () {
    for (const value of [
      "hosted.test",
      "http://hosted.test",
      "https://hosted.test/nested",
      "https://hosted.test?alias=true",
    ]) {
      const result = yield* hostedAppUrlConfig.pipe(
        provideEnv({ T3CODE_HOSTED_APP_URL: value }),
        Effect.result,
      );
      assert.isTrue(Result.isFailure(result), value);
    }
  }),
);

it.effect("links open the app itself unless a hosted app is configured", () =>
  Effect.gen(function* () {
    assert.strictEqual(yield* hostedAppUrlConfig.pipe(provideEnv({})), "t3code:/");
    assert.strictEqual(
      yield* hostedAppUrlConfig.pipe(provideEnv({ T3CODE_HOSTED_APP_URL: "https://hosted.test" })),
      "https://hosted.test",
    );
  }),
);
