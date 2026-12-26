import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { FOREDECK_UPDATES_MESSAGE } from "@t3tools/shared/fd/updates";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopState from "../../app/DesktopState.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../../ipc/channels.ts";
import * as DesktopUpdates from "../../updates/DesktopUpdates.ts";
import { createInitialDesktopUpdateState } from "../../updates/updateMachine.ts";

/**
 * Foredeck's desktop updates: always off, whatever feed a build bakes into app-update.yml or a
 * managed policy names. It never touches electron-updater, so no check, poll or download runs.
 */
const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const desktopState = yield* DesktopState.DesktopState;
  const electronWindow = yield* ElectronWindow.ElectronWindow;

  const state: DesktopUpdateState = {
    ...createInitialDesktopUpdateState(
      environment.appVersion,
      environment.runtimeInfo,
      environment.defaultDesktopSettings.updateChannel,
    ),
    message: FOREDECK_UPDATES_MESSAGE,
  };
  const getState = Effect.succeed(state);
  const emitState = electronWindow.sendAll(IpcChannels.UPDATE_STATE_CHANNEL, state);
  const refused = Effect.succeed({ accepted: false, completed: false, state });
  const unchecked = Effect.succeed({ checked: false, state });
  const notInstalled = Effect.succeed({ accepted: false, completed: false, failed: false, state });

  return DesktopUpdates.DesktopUpdates.of({
    getState,
    isActionActive: Effect.succeed(false),
    isInstallActive: Effect.succeed(false),
    subscribe: Effect.succeed({ latest: state, changes: Stream.never }),
    emitState,
    disabledReason: Effect.succeedSome(FOREDECK_UPDATES_MESSAGE),
    configure: Ref.set(desktopState.canInstallUpdates, false).pipe(Effect.andThen(emitState)),
    setChannel: Effect.fn("ForedeckDesktopUpdates.setChannel")(function* (channel) {
      return yield* new DesktopUpdates.DesktopUpdateChannelManagedError({
        channel,
        policyMessage: FOREDECK_UPDATES_MESSAGE,
      });
    }),
    check: Effect.fn("ForedeckDesktopUpdates.check")(() => unchecked),
    download: refused,
    install: refused,
    installPrepared: Effect.fn("ForedeckDesktopUpdates.installPrepared")(() => notInstalled),
  });
});

export const layer = Layer.effect(DesktopUpdates.DesktopUpdates, make);
