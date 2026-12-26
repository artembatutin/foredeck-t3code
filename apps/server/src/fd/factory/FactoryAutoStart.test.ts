/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_AUTOPILOT_LABEL,
  FactoryDeliveryId,
  type FactoryNotStarted,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, type WorkItemRef, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { WorkService } from "../work-management/index.ts";
import * as FactoryAutoStart from "./FactoryAutoStart.ts";
import * as FactoryService from "./FactoryService.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as FactoryStartSignals from "./FactoryStartSignals.ts";

const alpha = ProjectId.make("project-alpha");
const beta = ProjectId.make("project-beta");

const decode = Schema.decodeUnknownSync(FactoryProjectSettings);
const automatic = decode({ pipeline: { start: "automatic" } });
const byOwner = decode({ pipeline: { start: "owner" } });

type Result = FactoryService.FactoryStartNextResult;

const started = (n: number): Result => ({
  type: "started",
  delivery: {
    deliveryId: FactoryDeliveryId.make(`00000000-0000-4000-8000-00000000000${n}`),
    itemRef: {
      sourceId: WorkSourceId.make("11111111-1111-4111-8111-111111111111"),
      itemId: WorkItemId.make(`fd-${n}`),
    },
  } as FactoryService.FactoryDeliveryWithRuns,
});

/**
 * The auto start over fakes: alpha starts automatically and beta does not, unless
 * `automaticProjects` says otherwise; `results` answers `startNext` in turn, each call in `calls`.
 * `notStarted` and `overlapping` are what Factory passes over or puts last, for every project.
 */
const world = (
  results: Array<Result | "fails" | Deferred.Deferred<void>> = [],
  automaticProjects: Array<ProjectId> = [alpha],
  notStarted: Array<FactoryNotStarted> = [],
  overlapping: Array<WorkItemRef> = [],
) =>
  Effect.gen(function* () {
    const calls = yield* Queue.unbounded<{ projectId: ProjectId; label?: string | undefined }>();
    const epoch = yield* SubscriptionRef.make(0);
    const order: Array<string> = [];
    const layer = FactoryAutoStart.layer.pipe(
      Layer.provideMerge(FactoryStartSignals.layer),
      Layer.provide(
        Layer.mock(FactoryService.FactoryService)({
          repairDrift: (projectId) => Effect.sync(() => void order.push(`repair ${projectId}`)),
          startNext: (input) =>
            Effect.sync(() => order.push(`start ${input.projectId}`)).pipe(
              Effect.andThen(
                Queue.offer(calls, { projectId: input.projectId, label: input.label }),
              ),
              Effect.andThen(
                Effect.suspend(() => {
                  const next = results.shift();
                  const nothing: Result = { type: "nothing_ready", incomplete: false };
                  if (next === "fails") return Effect.die(new Error("storage failed"));
                  if (next === undefined) return Effect.succeed(nothing);
                  return "type" in next
                    ? Effect.succeed(next)
                    : Effect.as(Deferred.await(next), nothing);
                }),
              ),
            ),
          notStarted: () => Effect.sync(() => [...notStarted]),
          overlapping: () => Effect.sync(() => [...overlapping]),
        }),
      ),
      Layer.provide(
        Layer.mock(FactorySettings.FactorySettings)({
          get: (projectId) =>
            Effect.succeed(automaticProjects.includes(projectId) ? automatic : byOwner),
        }),
      ),
      Layer.provide(
        Layer.mock(ProjectStore.ProjectStoreV2)({
          list: () =>
            Effect.succeed([
              { projectId: alpha },
              { projectId: beta },
            ] as unknown as ReadonlyArray<ProjectStore.ProjectRow>),
        }),
      ),
      Layer.provide(
        Layer.mock(WorkService.WorkService)({
          subscribeRefreshes: SubscriptionRef.changes(epoch),
        }),
      ),
    );
    const context = yield* Layer.build(layer);
    const signals = Layer.succeedContext(context);
    const services = yield* Effect.provide(
      Effect.all({
        autoStart: FactoryAutoStart.FactoryAutoStart,
        signals: FactoryStartSignals.FactoryStartSignals,
      }),
      signals,
    );
    const takenCalls = Queue.clear(calls);
    return { ...services, calls: takenCalls, take: Queue.take(calls), epoch, order };
  });

/** Lets the forked Work subscription run up to its next wait. */
const settle = Effect.gen(function* () {
  for (let turn = 0; turn < 50; turn += 1) yield* Effect.yieldNow;
});

describe("FactoryAutoStart", () => {
  it.effect("tries each project once at start, starting only where the setting is on", () =>
    Effect.gen(function* () {
      const { autoStart, signals, calls } = yield* world();
      yield* autoStart.start;
      yield* signals.drain;
      assert.deepStrictEqual(yield* calls, [{ projectId: alpha, label: FACTORY_AUTOPILOT_LABEL }]);
      // Following Work is not a change of it.
      yield* settle;
      yield* TestClock.adjust(FactoryAutoStart.WORK_CHANGE_DEBOUNCE);
      yield* settle;
      yield* signals.drain;
      assert.deepStrictEqual(yield* calls, []);
    }).pipe(Effect.scoped),
  );

  it.effect("repairs every project's items left in progress at start, before any start", () =>
    Effect.gen(function* () {
      const { autoStart, signals, order } = yield* world();
      yield* autoStart.start;
      yield* signals.drain;
      assert.deepStrictEqual(order, [`repair ${alpha}`, `repair ${beta}`, `start ${alpha}`]);
    }).pipe(Effect.scoped),
  );

  it.effect("starts again after each start until one does not start", () =>
    Effect.gen(function* () {
      const { signals, calls } = yield* world([started(1), started(2)]);
      yield* signals.signal(alpha);
      yield* signals.drain;
      assert.lengthOf(yield* calls, 3);
    }).pipe(Effect.scoped),
  );

  it.effect("never overlaps attempts, and a burst during one makes one more", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const { signals, calls, take } = yield* world([gate]);
      yield* signals.signal(alpha);
      yield* take;
      for (let burst = 0; burst < 3; burst += 1) yield* signals.signal(alpha);
      yield* settle;
      assert.deepStrictEqual(yield* calls, [], "an attempt overlapped the running one");
      yield* Deferred.succeed(gate, undefined);
      yield* signals.drain;
      assert.lengthOf(yield* calls, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("logs a failed attempt, and the next signal still tries", () =>
    Effect.gen(function* () {
      const { signals, calls } = yield* world(["fails"]);
      yield* signals.signal(alpha);
      yield* signals.drain;
      yield* signals.signal(alpha);
      yield* signals.drain;
      assert.lengthOf(yield* calls, 2);
    }).pipe(Effect.scoped),
  );

  it.effect("says only the failing project's attempt failed, until an attempt answers again", () =>
    Effect.gen(function* () {
      const { autoStart, signals } = yield* world(
        [
          { type: "at_limit", active: 1, limit: 1 },
          { type: "nothing_ready", incomplete: true },
          "fails",
          { type: "nothing_ready", incomplete: false },
        ],
        [alpha, beta],
      );
      const status = (projectId: ProjectId) =>
        autoStart.status(projectId).pipe(Effect.map(Option.getOrNull));
      const changes = yield* Queue.unbounded<number>();
      yield* autoStart.statusChanges.pipe(
        Stream.runForEach((value) => Queue.offer(changes, value)),
        Effect.forkScoped,
      );
      assert.strictEqual(yield* Queue.take(changes), 0);
      yield* signals.signal(alpha);
      yield* signals.drain;
      yield* signals.signal(beta);
      yield* signals.drain;
      yield* settle;
      assert.deepStrictEqual(yield* Queue.clear(changes), [1, 2]);

      yield* signals.signal(alpha);
      yield* signals.drain;
      yield* settle;
      // The test clock starts at 0: the first retry waits its first delay.
      assert.deepStrictEqual((yield* status(alpha))?.attempt, {
        type: "failed",
        retryAt: "1970-01-01T00:00:30.000Z",
      });
      assert.deepStrictEqual(yield* Queue.clear(changes), [3]);
      assert.deepStrictEqual((yield* status(beta))?.attempt, {
        type: "nothing_ready",
        incomplete: true,
      });

      yield* signals.signal(alpha);
      yield* signals.drain;
      assert.deepStrictEqual((yield* status(alpha))?.attempt, {
        type: "nothing_ready",
        incomplete: false,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("says the attempt failed when it fails after starting items", () =>
    Effect.gen(function* () {
      const { autoStart, signals } = yield* world([
        { type: "at_limit", active: 1, limit: 1 },
        started(1),
        "fails",
      ]);
      yield* signals.signal(alpha);
      yield* signals.drain;
      assert.isTrue(Option.isSome(yield* autoStart.status(alpha)));
      yield* signals.signal(alpha);
      yield* signals.drain;
      assert.strictEqual(
        (yield* autoStart.status(alpha).pipe(Effect.map(Option.getOrNull)))?.attempt.type,
        "failed",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("tries a failed project again by itself, and starts its item", () =>
    Effect.gen(function* () {
      const { autoStart, signals, calls } = yield* world(["fails", started(1)]);
      yield* signals.signal(alpha);
      yield* signals.drain;
      assert.lengthOf(yield* calls, 1);

      // Nothing signals: only the clock moves.
      yield* settle;
      yield* TestClock.adjust(Duration.seconds(29));
      yield* settle;
      yield* signals.drain;
      assert.lengthOf(yield* calls, 0);
      yield* TestClock.adjust(Duration.seconds(1));
      yield* settle;
      yield* signals.drain;
      // The start, then the attempt that finds nothing more.
      assert.lengthOf(yield* calls, 2);
      assert.deepStrictEqual(
        (yield* autoStart.status(alpha).pipe(Effect.map(Option.getOrNull)))?.attempt,
        { type: "nothing_ready", incomplete: false },
      );

      // A success sets no further retry.
      yield* TestClock.adjust(Duration.hours(2));
      yield* settle;
      yield* signals.drain;
      assert.lengthOf(yield* calls, 0);
    }).pipe(Effect.scoped),
  );

  it.effect("waits twice as long after each failure in a row, up to its limit", () =>
    Effect.gen(function* () {
      const { autoStart, signals, calls } = yield* world(Array(8).fill("fails"));
      yield* signals.signal(alpha);
      yield* signals.drain;
      yield* calls;
      const waits: Array<number> = [];
      let now = 0;
      for (let failure = 1; failure <= 7; failure += 1) {
        const status = yield* autoStart.status(alpha).pipe(Effect.map(Option.getOrNull));
        if (status?.attempt.type !== "failed") return assert.fail(JSON.stringify(status));
        const retryAt = Date.parse(status.attempt.retryAt);
        waits.push((retryAt - now) / 1000);
        yield* settle;
        yield* TestClock.adjust(Duration.millis(retryAt - now));
        now = retryAt;
        yield* settle;
        yield* signals.drain;
        assert.lengthOf(yield* calls, 1);
      }
      assert.deepStrictEqual(waits, [30, 60, 120, 240, 480, 900, 900]);
    }).pipe(Effect.scoped),
  );

  it.effect("starts the wait over on another signal, with one retry per project", () =>
    Effect.gen(function* () {
      const { autoStart, signals, calls } = yield* world(["fails", "fails", "fails"]);
      yield* signals.signal(alpha);
      yield* signals.drain;
      yield* settle;
      yield* TestClock.adjust(Duration.seconds(30));
      yield* settle;
      yield* signals.drain;
      assert.lengthOf(yield* calls, 2);
      // The retry failed too, so the next one waits a minute.
      const retryAt = (yield* autoStart.status(alpha).pipe(Effect.map(Option.getOrNull)))?.attempt;
      assert.deepStrictEqual(retryAt, { type: "failed", retryAt: "1970-01-01T00:01:30.000Z" });

      // Ten seconds later something else signals and fails: the wait is the first one again, and
      // it replaces the retry set before it.
      yield* TestClock.adjust(Duration.seconds(10));
      yield* signals.signal(alpha);
      yield* signals.drain;
      assert.lengthOf(yield* calls, 1);
      assert.deepStrictEqual(
        (yield* autoStart.status(alpha).pipe(Effect.map(Option.getOrNull)))?.attempt,
        { type: "failed", retryAt: "1970-01-01T00:01:10.000Z" },
      );
      yield* settle;
      yield* TestClock.adjust(Duration.seconds(30));
      yield* settle;
      yield* signals.drain;
      assert.lengthOf(yield* calls, 1);
      yield* TestClock.adjust(Duration.seconds(20));
      yield* settle;
      yield* signals.drain;
      assert.lengthOf(yield* calls, 0, "a replaced retry still ran");
    }).pipe(Effect.scoped),
  );

  it.effect("stops retrying once the project's start is no longer automatic", () =>
    Effect.gen(function* () {
      const automaticProjects = [alpha];
      const { autoStart, signals, calls } = yield* world(["fails", "fails"], automaticProjects);
      yield* signals.signal(alpha);
      yield* signals.drain;
      yield* calls;
      assert.strictEqual(
        (yield* autoStart.status(alpha).pipe(Effect.map(Option.getOrNull)))?.attempt.type,
        "failed",
      );

      automaticProjects.length = 0;
      yield* settle;
      yield* TestClock.adjust(Duration.seconds(30));
      yield* settle;
      yield* signals.drain;
      assert.lengthOf(yield* calls, 0);
      assert.isTrue(Option.isNone(yield* autoStart.status(alpha)));

      // Turned on again, nothing was left waiting to try it.
      automaticProjects.push(alpha);
      yield* TestClock.adjust(Duration.hours(2));
      yield* settle;
      yield* signals.drain;
      assert.lengthOf(yield* calls, 0);
    }).pipe(Effect.scoped),
  );

  it.effect("tries once Work has been quiet for the debounce, however many changes came", () =>
    Effect.gen(function* () {
      const { autoStart, signals, calls, take, epoch } = yield* world();
      yield* autoStart.start;
      yield* signals.drain;
      yield* calls;
      yield* settle;

      for (let change = 1; change <= 3; change += 1) {
        yield* SubscriptionRef.set(epoch, change);
        yield* settle;
        yield* TestClock.adjust(Duration.seconds(1));
        yield* settle;
      }
      yield* signals.drain;
      assert.deepStrictEqual(yield* calls, [], "tried before Work was quiet");

      yield* TestClock.adjust(FactoryAutoStart.WORK_CHANGE_DEBOUNCE);
      assert.deepStrictEqual(yield* take, { projectId: alpha, label: FACTORY_AUTOPILOT_LABEL });
      yield* settle;
      yield* signals.drain;
      yield* TestClock.adjust(FactoryAutoStart.WORK_CHANGE_DEBOUNCE);
      yield* settle;
      yield* signals.drain;
      assert.deepStrictEqual(yield* calls, []);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps each project's last answer, replacing only that project's", () =>
    Effect.gen(function* () {
      const { autoStart, signals } = yield* world(
        [
          { type: "at_limit", active: 1, limit: 1 },
          { type: "nothing_ready", incomplete: true },
          started(1),
          { type: "paused", reason: "verify_failed", stage: "verify", items: ["fd-1", "fd-2"] },
        ],
        [alpha, beta],
      );
      const status = (projectId: ProjectId) =>
        autoStart.status(projectId).pipe(Effect.map(Option.getOrNull));
      const changes = yield* Queue.unbounded<number>();
      yield* autoStart.statusChanges.pipe(
        Stream.runForEach((value) => Queue.offer(changes, value)),
        Effect.forkScoped,
      );
      assert.strictEqual(yield* Queue.take(changes), 0);
      assert.isNull(yield* status(alpha));

      yield* signals.signal(alpha);
      yield* signals.drain;
      assert.deepStrictEqual((yield* status(alpha))?.attempt, {
        type: "at_limit",
        active: 1,
        limit: 1,
      });
      assert.isNull(yield* status(beta));

      yield* signals.signal(beta);
      yield* signals.drain;
      assert.deepStrictEqual((yield* status(beta))?.attempt, {
        type: "nothing_ready",
        incomplete: true,
      });
      assert.deepStrictEqual((yield* status(alpha))?.attempt.type, "at_limit");

      // The start before it is not an answer; the paused attempt's items stay on the server.
      yield* signals.signal(alpha);
      yield* signals.drain;
      assert.deepStrictEqual((yield* status(alpha))?.attempt, {
        type: "paused",
        reason: "verify_failed",
        stage: "verify",
      });
      assert.deepStrictEqual((yield* status(beta))?.attempt.type, "nothing_ready");
      yield* settle;
      assert.deepStrictEqual(yield* Queue.clear(changes), [1, 2, 3]);

      // The same answer again changes nothing a client follows.
      yield* signals.signal(beta);
      yield* signals.drain;
      assert.deepStrictEqual((yield* status(beta))?.attempt, {
        type: "nothing_ready",
        incomplete: false,
      });
      yield* signals.signal(beta);
      yield* signals.drain;
      yield* settle;
      assert.deepStrictEqual(yield* Queue.clear(changes), [4]);
    }).pipe(Effect.scoped),
  );

  it.effect("shows the items an attempt passed over, and tries again when their wait ends", () =>
    Effect.gen(function* () {
      const skipped: FactoryNotStarted = {
        itemRef: {
          sourceId: WorkSourceId.make("11111111-1111-4111-8111-111111111111"),
          itemId: WorkItemId.make("fd-1"),
        },
        key: "fd-1",
        reason: "branch",
        failures: 1,
        // A minute after the test clock's start.
        retryAt: "1970-01-01T00:01:00.000Z",
      };
      const notStarted = [skipped];
      const { autoStart, signals, calls } = yield* world([], [alpha], notStarted);
      yield* signals.signal(alpha);
      yield* signals.drain;
      assert.lengthOf(yield* calls, 1);
      assert.deepStrictEqual(
        (yield* autoStart.status(alpha).pipe(Effect.map(Option.getOrNull)))?.notStarted,
        [skipped],
      );

      // Nothing else signals, yet the item is tried once its wait ends.
      yield* settle;
      yield* TestClock.adjust(Duration.seconds(59));
      yield* settle;
      yield* signals.drain;
      assert.lengthOf(yield* calls, 0);
      notStarted.length = 0;
      yield* TestClock.adjust(Duration.seconds(1));
      yield* settle;
      yield* signals.drain;
      assert.lengthOf(yield* calls, 1);
      assert.isUndefined(
        (yield* autoStart.status(alpha).pipe(Effect.map(Option.getOrNull)))?.notStarted,
      );
    }).pipe(Effect.scoped),
  );

  it.effect(
    "shows the items an attempt put last for overlapping files, and announces a change",
    () =>
      Effect.gen(function* () {
        const later: WorkItemRef = {
          sourceId: WorkSourceId.make("11111111-1111-4111-8111-111111111111"),
          itemId: WorkItemId.make("fd-2"),
        };
        const overlapping = [later];
        const { autoStart, signals } = yield* world([], [alpha], [], overlapping);
        const status = autoStart.status(alpha).pipe(Effect.map(Option.getOrNull));
        yield* signals.signal(alpha);
        yield* signals.drain;
        assert.deepStrictEqual((yield* status)?.overlapping, [later]);
        const changes = yield* Queue.unbounded<number>();
        yield* Stream.runForEach(autoStart.statusChanges, (epoch) =>
          Queue.offer(changes, epoch),
        ).pipe(Effect.forkScoped);
        yield* settle;
        yield* Queue.clear(changes);

        // The running delivery merged: nothing overlaps, and clients hear it.
        overlapping.length = 0;
        yield* signals.signal(alpha);
        yield* signals.drain;
        yield* settle;
        assert.isUndefined((yield* status)?.overlapping);
        assert.lengthOf(yield* Queue.clear(changes), 1);
      }).pipe(Effect.scoped),
  );

  it.effect("keeps no answer for a project whose pipeline its owner starts", () =>
    Effect.gen(function* () {
      const { autoStart, signals } = yield* world();
      yield* signals.signal(beta);
      yield* signals.drain;
      assert.isTrue(Option.isNone(yield* autoStart.status(beta)));
    }).pipe(Effect.scoped),
  );
});
