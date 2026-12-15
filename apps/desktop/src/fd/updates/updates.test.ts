import { assert, describe, it } from "@effect/vitest";
import { FOREDECK_UPDATES_MESSAGE } from "@t3tools/shared/fd/updates";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopState from "../../app/DesktopState.ts";
import * as DesktopUpdates from "../../updates/DesktopUpdates.ts";
import { flushCallbacks, makeHarness } from "../../updates/updatesTestHarness.ts";
import * as ForedeckDesktopUpdates from "./index.ts";

// What electron-builder writes into the app's resources when a build names a repository.
const upstreamFeed =
  "provider: github\nowner: pingdotgg\nrepo: t3code\nupdaterCacheDirName: t3code-updater\n";

describe("Foredeck desktop updates", () => {
  it.effect("never checks a feed baked in at build time or named by a policy", () => {
    const harness = makeHarness({
      updatesLayer: ForedeckDesktopUpdates.layer,
      appUpdateYml: upstreamFeed,
      policy: {
        mode: "auto",
        feedUrl: "https://updates.example.test/t3code",
        allowNightly: true,
        message: "Example Corp manages updates.",
      },
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        // Past the startup check and two four-hour polls.
        yield* TestClock.adjust("9 hours");
        yield* flushCallbacks;

        const check = yield* updates.check("menu");
        const download = yield* updates.download;
        const install = yield* updates.install;

        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.deepStrictEqual(harness.feedUrls(), []);
        assert.equal(harness.listenerCount(), 0);
        assert.isFalse(check.checked);
        assert.isFalse(download.accepted);
        assert.isFalse(install.accepted);

        const state = yield* updates.getState;
        assert.isFalse(state.enabled);
        assert.equal(state.status, "disabled");
        assert.equal(state.message, FOREDECK_UPDATES_MESSAGE);
        assert.isTrue(harness.sentStates.every((sent) => !sent.enabled));
        assert.isFalse(yield* Ref.get((yield* DesktopState.DesktopState).canInstallUpdates));
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("refuses a track switch, so no other release track is ever followed", () => {
    const harness = makeHarness({ updatesLayer: ForedeckDesktopUpdates.layer });

    return Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      const error = yield* Effect.flip(updates.setChannel("nightly"));
      assert.instanceOf(error, DesktopUpdates.DesktopUpdateChannelManagedError);
      assert.include(error.message, FOREDECK_UPDATES_MESSAGE);
      assert.equal(harness.checkCount(), 0);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });
});
