import type { ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import { workItemRefString } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { WorkService } from "../work-management/index.ts";
import * as FactoryService from "./FactoryService.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as FactoryStartSignals from "./FactoryStartSignals.ts";

/** How long Work stays quiet before its changes make one attempt for every project. */
export const WORK_CHANGE_DEBOUNCE = Duration.seconds(3);

/**
 * Starts the Ready items labeled `FACTORY_AUTOPILOT_LABEL` of each project whose pipeline starts
 * automatically, through `startNext` and every hold it applies, whenever a start may have become
 * possible: on each `FactoryStartSignals` signal, after Work's changes, and once at boot. An
 * attempt that starts nothing waits for the next of those; nothing polls or retries.
 */
export class FactoryAutoStart extends Context.Service<
  FactoryAutoStart,
  {
    /**
     * Tries every project once, then follows Work's changes until the scope closes. The server
     * calls it once Factory's own boot recovery has finished.
     */
    readonly start: Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/fd/factory/FactoryAutoStart") {}

const make = Effect.gen(function* () {
  const factory = yield* FactoryService.FactoryService;
  const settings = yield* FactorySettings.FactorySettings;
  const signals = yield* FactoryStartSignals.FactoryStartSignals;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const work = yield* WorkService.WorkService;

  /** Starts the project's next items until one does not start. Never fails. */
  const attempt = Effect.fn("FactoryAutoStart.attempt")(
    function* (projectId: ProjectId) {
      const { pipeline } = yield* settings.get(projectId);
      if (pipeline.start !== "automatic") return;
      while (true) {
        // No ceiling, as when the owner starts an item from Work: the setting is their standing
        // start, and the project's roles and modes apply.
        const result = yield* factory.startNext({ projectId, label: FACTORY_AUTOPILOT_LABEL });
        if (result.type !== "started") {
          yield* Effect.logInfo("factory started no next item by itself", {
            projectId,
            result: result.type,
          });
          return;
        }
        yield* Effect.logInfo("factory started the next item by itself", {
          projectId,
          deliveryId: result.delivery.deliveryId,
          item: workItemRefString(result.delivery.itemRef),
        });
      }
    },
    (effect, projectId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("factory could not start the next item by itself", {
                projectId,
                cause,
              }),
        ),
      ),
  );

  const signalEveryProject = projects.list().pipe(
    Effect.flatMap((rows) =>
      Effect.forEach(rows, ({ projectId }) => signals.signal(projectId), { discard: true }),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("factory could not list projects to start their next items", cause),
    ),
  );

  yield* signals.install(attempt);

  return FactoryAutoStart.of({
    start: Effect.forkScoped(
      // The first value is the epoch on subscribe, not a change.
      work.subscribeRefreshes.pipe(
        Stream.drop(1),
        Stream.debounce(WORK_CHANGE_DEBOUNCE),
        Stream.runForEach(() => signalEveryProject),
      ),
    ).pipe(Effect.andThen(signalEveryProject)),
  });
});

export const layer = Layer.effect(FactoryAutoStart, make);
