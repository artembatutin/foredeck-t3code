import { assert, describe, it } from "@effect/vitest";
import { RunId, type ThreadId } from "@t3tools/contracts";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Factory from "./index.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import { toFactoryDelivery } from "./snapshot.ts";
import {
  drainFactory,
  instanceId,
  stateOf,
  threadProjection,
  verifyCommands,
  withProject,
} from "./testkit/deliveryHarness.ts";
import { threadShell } from "./testkit/followThrough.ts";
import { usageLimitFailure, withLimitSweep } from "./testkit/handoff.ts";

/**
 * A stage run that fails on its model's usage limit waits for the reset, on the server's real
 * stack: core's recovery continues it then, or the owner runs it on another model now.
 */

const service = Factory.FactoryService.FactoryService;

const snapshotOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(service, (factory) => factory.getForClient(deliveryId)).pipe(
    Effect.orDie,
    Effect.map((read) => toFactoryDelivery(Option.getOrThrow(read))),
  );

/** The reset `usageLimitFailure` reported for the run, as its error item holds it. */
const resetOf = (threadId: ThreadId, runId: RunId) =>
  Effect.map(threadShell(threadId), (shell) => {
    assert.strictEqual(shell.latestRunId, runId);
    return shell.usageLimitResetAt ?? assert.fail("The run reported no reset.");
  });

/** The run's failure taken as servers before usage-limit waits took it: a block. */
const blockAsBefore = (deliveryId: FactoryDeliveryId, threadId: ThreadId, runId: RunId) =>
  Effect.gen(function* () {
    const worker = yield* Factory.FactoryWorker.FactoryWorker;
    yield* worker
      .step(deliveryId, { type: "run.finished", threadId, runId, status: "failed" })
      .pipe(Effect.orDie);
    const { block } = yield* stateOf(deliveryId);
    assert.deepStrictEqual(block, { reason: "run_ended", threadId, runId, runStatus: "failed" });
  });

describe("a stage run that hits a usage limit", () => {
  it.live("waits for the reset instead of blocking, with the reset in its snapshot", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* usageLimitFailure(author.threadId, author.runId, { resetInMinutes: 59 * 60 });
        yield* drainFactory;
        const resetAt = yield* resetOf(author.threadId, author.runId);

        const state = yield* stateOf(author.deliveryId);
        assert.strictEqual(state.status, "running");
        assert.isNull(state.block);
        assert.deepStrictEqual(state.awaiting, {
          type: "run",
          threadId: author.threadId,
          runId: author.runId,
        });
        const snapshot = yield* snapshotOf(author.deliveryId);
        assert.deepStrictEqual(snapshot.limitWait, {
          resetAt,
          instanceId,
          model: snapshot.limitWait?.model ?? assert.fail("No model was recorded."),
        });
        // Nothing is asked of the owner while it waits.
        assert.isUndefined(snapshot.needsYou);
        // Core's recovery is armed to continue it at the reset, whatever the owner's setting.
        const recovery = (yield* threadShell(author.threadId)).limitRecovery;
        assert.strictEqual(recovery?.runId, author.runId);
        assert.strictEqual(recovery?.resetAt, resetAt);
        assert.isTrue(recovery?.autoResume);
      }),
    ),
  );

  it.live("continues at the reset through core's recovery, without the owner", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        // The owner's setting does not resume limited threads: Factory arms its own stage's.
        withLimitSweep(
          (sweep) =>
            Effect.gen(function* () {
              const author = yield* world.start;
              yield* usageLimitFailure(author.threadId, author.runId);
              yield* drainFactory;
              assert.strictEqual((yield* stateOf(author.deliveryId)).status, "running");

              // The reset has passed: the sweep resumes the run, as it would at the reset.
              yield* sweep;
              yield* drainFactory;
              const resumed = (yield* threadProjection(author.threadId)).runs.at(-1);
              assert.strictEqual(resumed?.usageLimitContinuationOfRunId, author.runId);
              const state = yield* stateOf(author.deliveryId);
              assert.strictEqual(state.status, "running");
              assert.deepStrictEqual(state.awaiting, {
                type: "run",
                threadId: author.threadId,
                runId: resumed?.id ?? RunId.make("none"),
              });
              assert.isUndefined((yield* snapshotOf(author.deliveryId)).limitWait);
            }),
          { autoResume: false },
        ),
      { automaticTurnGate: true },
    ),
  );

  it.live("holds new deliveries on the limited model, and names the limit", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* usageLimitFailure(author.threadId, author.runId, { resetInMinutes: 59 * 60 });
        yield* drainFactory;
        const resetAt = yield* resetOf(author.threadId, author.runId);
        const factory = yield* service;

        const held = yield* factory.startNext({ projectId: world.projectId }).pipe(Effect.orDie);
        assert.deepStrictEqual(held, { type: "usage_limited", resetAt });
        const overview = yield* factory.projectOverview(world.projectId).pipe(Effect.orDie);
        assert.deepStrictEqual(Option.getOrUndefined(overview.holding), {
          type: "usage_limited",
          resetAt,
        });

        // Another model's limit holds nothing a new delivery would start on.
        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        const state = yield* stateOf(author.deliveryId);
        const limitWait = state.limitWait ?? assert.fail("The delivery does not wait.");
        yield* store
          .update(author.deliveryId, {
            ...state,
            limitWait: { ...limitWait, model: `${limitWait.model}-other` },
          })
          .pipe(Effect.orDie);
        const next = yield* factory.startNext({ projectId: world.projectId }).pipe(Effect.orDie);
        assert.notStrictEqual(next.type, "usage_limited");
      }),
    ),
  );

  it.live("runs the waiting stage on the model the owner picks, for this delivery only", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        const factory = yield* service;
        const modelSelection = { instanceId, model: "other-model" };
        // Refused while nothing waits on a limit.
        const refused = yield* factory
          .runOnModel({ deliveryId: author.deliveryId, modelSelection })
          .pipe(Effect.flip);
        assert.strictEqual(refused._tag, "FactoryRunOnModelRefusedError");

        yield* usageLimitFailure(author.threadId, author.runId, { resetInMinutes: 59 * 60 });
        yield* drainFactory;
        yield* factory
          .runOnModel({ deliveryId: author.deliveryId, modelSelection })
          .pipe(Effect.orDie);
        yield* drainFactory;

        const continued = (yield* threadProjection(author.threadId)).runs.at(-1);
        assert.strictEqual(continued?.manualContinuationOfRunId, author.runId);
        assert.strictEqual(continued?.modelSelection.model, "other-model");
        const state = yield* stateOf(author.deliveryId);
        assert.strictEqual(state.status, "running");
        assert.deepStrictEqual(state.awaiting, {
          type: "run",
          threadId: author.threadId,
          runId: continued?.id ?? RunId.make("none"),
        });
        assert.isUndefined((yield* snapshotOf(author.deliveryId)).limitWait);
      }),
    ),
  );

  it.live("leaves Cancel working on a waiting delivery", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* usageLimitFailure(author.threadId, author.runId, { resetInMinutes: 59 * 60 });
        yield* drainFactory;
        const cancelled = yield* Effect.flatMap(service, (factory) =>
          factory.cancel(author.deliveryId),
        ).pipe(Effect.orDie);
        assert.strictEqual(cancelled.state.status, "cancelled");
        assert.isUndefined(toFactoryDelivery(cancelled).limitWait);
      }),
    ),
  );

  it.live("turns a block stored before waits into a wait on Resume", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* usageLimitFailure(author.threadId, author.runId, { resetInMinutes: 59 * 60 });
        yield* drainFactory;
        yield* blockAsBefore(author.deliveryId, author.threadId, author.runId);
        const runsBefore = (yield* threadProjection(author.threadId)).runs.length;

        const resumed = yield* Effect.flatMap(service, (factory) =>
          factory.resume(author.deliveryId),
        ).pipe(Effect.orDie);
        yield* drainFactory;
        assert.strictEqual(resumed.state.status, "running");
        assert.isNull(resumed.state.block);
        assert.strictEqual(
          toFactoryDelivery(resumed).limitWait?.resetAt,
          yield* resetOf(author.threadId, author.runId),
        );
        // Nothing ran again: it would only fail on the same limit.
        assert.strictEqual((yield* threadProjection(author.threadId)).runs.length, runsBefore);
      }),
    ),
  );

  it.live("turns a block stored before waits into a wait at boot", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* usageLimitFailure(author.threadId, author.runId, { resetInMinutes: 59 * 60 });
        yield* drainFactory;
        yield* blockAsBefore(author.deliveryId, author.threadId, author.runId);
        assert.strictEqual((yield* stateOf(author.deliveryId)).status, "blocked");

        yield* world.rebuild(
          Effect.gen(function* () {
            yield* drainFactory;
            const state = yield* stateOf(author.deliveryId);
            assert.strictEqual(state.status, "running");
            assert.isNull(state.block);
            assert.strictEqual(state.limitWait?.runId, author.runId);
          }),
        );
      }),
    ),
  );
});
