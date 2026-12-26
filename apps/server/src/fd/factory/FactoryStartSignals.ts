import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

type Attempt = (projectId: ProjectId) => Effect.Effect<void>;

/**
 * Signals that a project's next Ready item may now start, from the services below
 * `FactoryService`. One lane runs the attempt `FactoryAutoStart` installs; a project's signals
 * that arrive while its attempt waits make no second one. Before an install a signal does nothing.
 */
export class FactoryStartSignals extends Context.Service<
  FactoryStartSignals,
  {
    readonly signal: (projectId: ProjectId) => Effect.Effect<void>;
    /** Runs `attempt` for each signal from now until the scope closes. */
    readonly install: (attempt: Attempt) => Effect.Effect<void, never, Scope.Scope>;
    /** Resolves once every signal given so far has had its attempt. Tests await this. */
    readonly drain: Effect.Effect<void>;
  }
>()("t3/fd/factory/FactoryStartSignals") {}

const make = Effect.gen(function* () {
  let installed: Attempt | undefined;
  const waiting = new Set<ProjectId>();
  const lane = yield* makeDrainableWorker((projectId: ProjectId) =>
    Effect.suspend(() => {
      waiting.delete(projectId);
      return installed === undefined ? Effect.void : installed(projectId);
    }),
  );
  return FactoryStartSignals.of({
    signal: Effect.fn("FactoryStartSignals.signal")(function* (projectId) {
      if (waiting.has(projectId)) return;
      waiting.add(projectId);
      yield* lane.enqueue(projectId);
    }),
    install: Effect.fn("FactoryStartSignals.install")((attempt) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          installed = attempt;
        }),
        () =>
          Effect.sync(() => {
            if (installed === attempt) installed = undefined;
          }),
      ),
    ),
    drain: lane.drain,
  });
});

export const layer = Layer.effect(FactoryStartSignals, make);
