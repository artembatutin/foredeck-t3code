import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryNextAttempt,
  type FactoryNextStatus,
} from "@t3tools/contracts/fd/factory";
import { workItemRefString } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { WorkService } from "../work-management/index.ts";
import * as FactoryService from "./FactoryService.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as FactoryStartSignals from "./FactoryStartSignals.ts";

/** How long Work stays quiet before its changes make one attempt for every project. */
export const WORK_CHANGE_DEBOUNCE = Duration.seconds(3);

/** A failed attempt's first wait before the project is tried again; each one in a row doubles it. */
const FAILED_RETRY_FIRST = Duration.seconds(30);
/** The longest wait between attempts of a project whose attempts keep failing. */
const FAILED_RETRY_MAX = Duration.minutes(15);

/**
 * Starts the Ready items labeled `FACTORY_AUTOPILOT_LABEL` of each project whose pipeline starts
 * automatically, through `startNext` and every hold it applies, whenever a start may have become
 * possible: on each `FactoryStartSignals` signal, after Work's changes, at boot, when a failed
 * item's wait ends, and after a failed attempt, with a growing wait. Nothing else polls or retries.
 */
export class FactoryAutoStart extends Context.Service<
  FactoryAutoStart,
  {
    /**
     * Repairs every project's items left in progress (`FactoryService.repairDrift`), tries every
     * project once, then follows Work's changes until the scope closes. The server calls it once
     * Factory's own boot recovery has finished.
     */
    readonly start: Effect.Effect<void, never, Scope.Scope>;
    /**
     * What the project's last attempt found and when it ended, held in memory only: none before
     * its first attempt since the server started.
     */
    readonly status: (projectId: ProjectId) => Effect.Effect<Option.Option<FactoryNextStatus>>;
    /** A counter that moves whenever an attempt's answer differs from its project's last one. */
    readonly statusChanges: Stream.Stream<number>;
  }
>()("t3/fd/factory/FactoryAutoStart") {}

/** An attempt's answer as clients see it: the facts its sentence needs, never a log path. */
const nextAttempt = (result: FactoryService.FactoryStartNextResult): FactoryNextAttempt => {
  switch (result.type) {
    case "started":
      return { type: "started" };
    case "nothing_ready":
      return {
        type: "nothing_ready",
        incomplete: result.incomplete,
        ...(result.holding === undefined ? {} : { holding: result.holding }),
      };
    case "at_limit":
      return { type: "at_limit", active: result.active, limit: result.limit };
    case "paused":
      return { type: "paused", reason: result.reason, stage: result.stage };
    case "main_failing":
      return { type: "main_failing" };
    case "main_checking":
      return { type: "main_checking", commit: result.commit };
    case "usage_limited":
      return { type: "usage_limited", resetAt: result.resetAt };
  }
};

const failedRetryWait = (failures: number) =>
  Duration.min(
    Duration.times(FAILED_RETRY_FIRST, 2 ** Math.min(failures - 1, 16)),
    FAILED_RETRY_MAX,
  );

const make = Effect.gen(function* () {
  const factory = yield* FactoryService.FactoryService;
  const settings = yield* FactorySettings.FactorySettings;
  const signals = yield* FactoryStartSignals.FactoryStartSignals;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const work = yield* WorkService.WorkService;
  const statuses = yield* Ref.make(new Map<ProjectId, FactoryNextStatus>());
  const statusEpoch = yield* SubscriptionRef.make(0);
  // One wake-up per project: for the first skipped item whose wait ends, or for the project's
  // retry after a failed attempt, whichever comes first.
  const retries = yield* FiberMap.make<ProjectId>();
  // Failed attempts in a row, by project; a success or a signal not from its retry ends the run.
  const failures = new Map<ProjectId, number>();
  // Projects whose retry has just signalled, so their next attempt keeps the growing wait.
  const retrying = new Set<ProjectId>();

  const record = Effect.fn("FactoryAutoStart.record")(function* (
    projectId: ProjectId,
    attempt: FactoryNextAttempt,
    retryAtMillis?: number,
  ) {
    const now = yield* DateTime.now;
    const finishedAt = DateTime.formatIso(now);
    const notStarted = yield* factory.notStarted(projectId);
    const overlapping = yield* factory.overlapping(projectId);
    const status: FactoryNextStatus = {
      attempt,
      finishedAt,
      ...(notStarted.length === 0 ? {} : { notStarted }),
      ...(overlapping.length === 0 ? {} : { overlapping }),
    };
    const changed = yield* Ref.modify(statuses, (current) => {
      const previous = current.get(projectId);
      const next = new Map(current).set(projectId, status);
      return [
        JSON.stringify([previous?.attempt, previous?.notStarted, previous?.overlapping]) !==
          JSON.stringify([attempt, status.notStarted, status.overlapping]),
        next,
      ] as const;
    });
    if (changed) yield* SubscriptionRef.update(statusEpoch, (epoch) => epoch + 1);
    const firstRetry = Math.min(
      ...notStarted.map(({ retryAt }) => Date.parse(retryAt)),
      retryAtMillis ?? Infinity,
    );
    if (!Number.isFinite(firstRetry)) return yield* FiberMap.remove(retries, projectId);
    const wait = Duration.millis(Math.max(0, firstRetry - DateTime.toEpochMillis(now)));
    yield* FiberMap.run(
      retries,
      projectId,
      Effect.sleep(wait).pipe(
        Effect.andThen(Effect.sync(() => retrying.add(projectId))),
        Effect.andThen(signals.signal(projectId)),
      ),
    );
  });

  /** Counts a failed attempt, tells clients when the next one is, and sets its retry. */
  const failed = Effect.fn("FactoryAutoStart.failed")(function* (projectId: ProjectId) {
    const count = (failures.get(projectId) ?? 0) + 1;
    failures.set(projectId, count);
    const retryAt = DateTime.addDuration(yield* DateTime.now, failedRetryWait(count));
    yield* record(
      projectId,
      { type: "failed", retryAt: DateTime.formatIso(retryAt) },
      DateTime.toEpochMillis(retryAt),
    );
  });

  /** A project its owner starts has no answer to show and nothing to retry. */
  const forget = Effect.fn("FactoryAutoStart.forget")(function* (projectId: ProjectId) {
    failures.delete(projectId);
    yield* FiberMap.remove(retries, projectId);
    const removed = yield* Ref.modify(statuses, (current) => {
      if (!current.has(projectId)) return [false, current] as const;
      const next = new Map(current);
      next.delete(projectId);
      return [true, next] as const;
    });
    if (removed) yield* SubscriptionRef.update(statusEpoch, (epoch) => epoch + 1);
  });

  /** Starts the project's next items until one does not start. Never fails. */
  const attempt = Effect.fn("FactoryAutoStart.attempt")(
    function* (projectId: ProjectId) {
      // A signal from anything but the project's retry may mean the fault has cleared.
      if (!retrying.delete(projectId)) failures.delete(projectId);
      const { pipeline } = yield* settings.get(projectId);
      if (pipeline.start !== "automatic") return yield* forget(projectId);
      while (true) {
        // No ceiling, as when the owner starts an item from Work: the setting is their standing
        // start, and the project's roles and modes apply.
        const result = yield* factory.startNext({ projectId, label: FACTORY_AUTOPILOT_LABEL });
        if (result.type !== "started") {
          failures.delete(projectId);
          yield* record(projectId, nextAttempt(result));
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
              }).pipe(
                Effect.andThen(failed(projectId)),
                // The retry is only lost when its own bookkeeping fails; the log says why.
                Effect.catchCause((recordCause) =>
                  Cause.hasInterruptsOnly(recordCause)
                    ? Effect.interrupt
                    : Effect.logWarning("factory could not set its retry", recordCause),
                ),
              ),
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

  // At boot, before any start: an item a delivery left in progress while no server ran.
  const repairEveryProject = projects.list().pipe(
    Effect.flatMap((rows) =>
      Effect.forEach(rows, ({ projectId }) => factory.repairDrift(projectId), { discard: true }),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("factory could not list projects to check their items", cause),
    ),
  );

  yield* signals.install(attempt);

  return FactoryAutoStart.of({
    status: Effect.fn("FactoryAutoStart.status")(function* (projectId) {
      return Option.fromNullishOr((yield* Ref.get(statuses)).get(projectId));
    }),
    statusChanges: SubscriptionRef.changes(statusEpoch),
    start: Effect.forkScoped(
      // The first value is the epoch on subscribe, not a change.
      work.subscribeRefreshes.pipe(
        Stream.drop(1),
        Stream.debounce(WORK_CHANGE_DEBOUNCE),
        Stream.runForEach(() => signalEveryProject),
      ),
    ).pipe(Effect.andThen(repairEveryProject), Effect.andThen(signalEveryProject)),
  });
});

export const layer = Layer.effect(FactoryAutoStart, make);
