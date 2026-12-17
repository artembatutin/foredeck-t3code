import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthWorkReadScope,
  AuthWorkWriteScope,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import {
  FactoryDeliveryId,
  type FactoryDeliveryStatus,
  FactoryProjectSettings,
  type FactoryVerifyReceipt,
} from "@t3tools/contracts/fd/factory";
import {
  type WorkItemDetail,
  WorkItemId,
  type WorkItemRef,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as FactoryChildren from "./FactoryChildren.ts";
import * as FactoryPlanning from "./FactoryPlanning.ts";
import * as FactoryPullRequest from "./FactoryPullRequest.ts";
import * as FactoryRecord from "./FactoryRecord.ts";
import * as FactoryReview from "./FactoryReview.ts";
import * as FactoryService from "./FactoryService.ts";
import * as FactorySettings from "./FactorySettings.ts";
import * as FactoryThreadEffects from "./FactoryThreadEffects.ts";
import * as FactoryWorkComments from "./FactoryWorkComments.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import * as FactoryBranchCleanup from "./FactoryBranchCleanup.ts";
import * as FactoryMainCheck from "./FactoryMainCheck.ts";
import * as Factory from "./index.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import * as FactoryStageRunStore from "./persistence/FactoryStageRunStore.ts";
import { advance } from "./pipeline/engine.ts";
import { type FactoryEvent, queuedDeliveryState } from "./pipeline/state.ts";
import * as FactoryVerifyRunner from "./verify/FactoryVerifyRunner.ts";
import {
  authorCommits,
  drainFactory,
  drainOrchestration,
  ended,
  fakePullRequest,
  git,
  runReached,
  stateOf as harnessStateOf,
  threadProjection,
  verifyCommands,
  withProject,
  type World as HarnessWorld,
} from "./testkit/deliveryHarness.ts";
import { endTurnOnly, providerTurnRunning } from "./testkit/familyThreads.ts";
import {
  awaitedRun,
  linkOf,
  openSingle,
  syncPullRequest,
  threadShell,
  wakeThread,
} from "./testkit/followThrough.ts";
import { requireRoleModel } from "./testkit/roleModel.ts";

const projectId = ProjectId.make("project-alpha");
/** `workBranchName` of the item below. */
const itemBranch = "feature/fd-aaaaaa-add-the-export-button";
const sourceId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const itemRef: WorkItemRef = { sourceId, itemId: WorkItemId.make("fd-aaaaaa") };
// FactoryService reads only these fields of the item.
const item = {
  ref: itemRef,
  kind: "markdown",
  key: "fd-aaaaaa",
  title: "Add the export button",
} as unknown as WorkItemDetail;

const receipt: FactoryVerifyReceipt = {
  version: 1,
  headSha: "a".repeat(40),
  tree: "c".repeat(40),
  startedAt: "2026-10-24T10:00:00.000Z",
  finishedAt: "2026-10-24T10:01:00.000Z",
  code: 0,
  timedOut: false,
  durationMs: 60_000,
  command: { executable: "vp", args: ["test", "run"] },
  settingsHash: "settings-1",
  platform: "darwin-arm64",
  logPath: "/t3/userdata/fd-factory/delivery-1/verify-1.log",
  outputHash: "output-1",
};

/** What the fakes are told and what they saw. */
interface World {
  /** Each author launch, by delivery. */
  readonly launches: Array<FactoryDeliveryId>;
  /** Each interrupt Factory asked for: of a run, or of whatever its thread still runs. */
  readonly interrupts: Array<{ readonly threadId: ThreadId; readonly runId?: RunId }>;
  /** The branch of each base check, in order. */
  readonly checkedBranches: Array<string>;
  /** Runs inside the next base check only, before its answer. */
  onCheck: Effect.Effect<void> | null;
  /** While set, a launch waits for it before reporting. */
  launchGate: Deferred.Deferred<void> | null;
  /** While set, a verify run waits for it before reporting `verifyReceipt`. */
  verifyGate: Deferred.Deferred<void> | null;
  verifyStarted: Deferred.Deferred<void> | null;
  verifyReceipt: FactoryVerifyReceipt;
}

const threadOf = (deliveryId: FactoryDeliveryId) => ThreadId.make(`thread-${deliveryId}`);
const runOf = (deliveryId: FactoryDeliveryId) => RunId.make(`run-${deliveryId}`);

const fakes = (world: World) =>
  Layer.mergeAll(
    Layer.mock(WorkService.WorkService)({
      canonicalRef: (ref) => Effect.succeed(ref),
      resolveSource: () =>
        Effect.succeed({
          stored: { sourceId, projectId },
        } as unknown as WorkService.ResolvedSource),
      getItem: () => Effect.succeed(item),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      get: (id) =>
        Effect.succeedSome({
          projectId: id,
          workspaceRoot: "/projects/alpha",
        } as unknown as ProjectStore.ProjectRow),
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      checkWorktreeBase: ({ workspaceStrategy }) =>
        Effect.suspend(() => {
          if (workspaceStrategy.type === "worktree") {
            world.checkedBranches.push(workspaceStrategy.branch ?? "");
          }
          const gate = world.onCheck ?? Effect.void;
          world.onCheck = null;
          return gate;
        }),
    }),
    // Each delivery's author gets its own thread: one thread can hold one active stage attempt.
    Layer.mock(FactoryThreadEffects.FactoryThreadEffects)({
      requireRoleModel,
      launchThread: (delivery) =>
        Effect.gen(function* () {
          world.launches.push(delivery.deliveryId);
          if (world.launchGate !== null) yield* Deferred.await(world.launchGate);
          return {
            threadId: threadOf(delivery.deliveryId),
            runId: runOf(delivery.deliveryId),
            worktreePath: `/worktrees/${delivery.deliveryId}`,
            baseline: "b".repeat(40),
          };
        }),
      runEnded: () => Effect.succeedNone,
      interruptRun: (_delivery, run) => Effect.sync(() => void world.interrupts.push(run)),
    }),
    Layer.mock(FactoryVerifyRunner.FactoryVerifyRunner)({
      run: () =>
        Effect.gen(function* () {
          if (world.verifyStarted !== null) yield* Deferred.succeed(world.verifyStarted, undefined);
          if (world.verifyGate !== null) yield* Deferred.await(world.verifyGate);
          return {
            type: "receipt",
            receipt: world.verifyReceipt,
            evidencePath: "/t3/verify-1.json",
          } as const;
        }),
    }),
    // Nothing here is reviewed, records an approval or opens a pull request; the real stack
    // below cancels a review.
    Layer.mock(FactoryReview.FactoryReview)({}),
    Layer.mock(FactoryChildren.FactoryChildren)({}),
    Layer.mock(FactoryPlanning.FactoryPlanning)({}),
    Layer.mock(FactoryRecord.FactoryRecord)({}),
    Layer.mock(FactoryPullRequest.FactoryPullRequest)({}),
    // The project has an `origin`, and no ref holds the item's branch name, so a start keeps it.
    Layer.mock(GitVcsDriver.GitVcsDriver)({
      execute: ({ args }) =>
        Effect.succeed({
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdout: args[0] === "remote" ? "origin\n" : "",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        }),
    }),
  );

/** The service and the real worker on in-memory SQLite, with everything outside Factory faked. */
const withWorld = <A, E, R>(body: (world: World) => Effect.Effect<A, E, R>) => {
  const world: World = {
    launches: [],
    interrupts: [],
    checkedBranches: [],
    onCheck: null,
    launchGate: null,
    verifyGate: null,
    verifyStarted: null,
    verifyReceipt: receipt,
  };
  const layer = FactoryService.layer.pipe(
    Layer.provideMerge(
      FactoryWorker.layer.pipe(
        Layer.provide(Layer.mock(FactoryMainCheck.FactoryMainCheck)({})),
        Layer.provide(Layer.mock(FactoryBranchCleanup.FactoryBranchCleanup)({})),
      ),
    ),
    // Transition comments are posted in FactoryWorkComments.test.ts; none is posted here.
    Layer.provide(Layer.mock(FactoryWorkComments.FactoryWorkComments)({ post: () => Effect.void })),
    Layer.provide(fakes(world)),
    Layer.provideMerge(FactorySettings.layer),
    Layer.provideMerge(Factory.layerPersistence),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );
  return body(world).pipe(Effect.provide(layer), Effect.scoped);
};

const decodeSettings = Schema.decodeUnknownSync(FactoryProjectSettings);
const isStopRefused = Schema.is(FactoryService.FactoryStopRefusedError);
const isCancelRefused = Schema.is(FactoryService.FactoryCancelRefusedError);
const isDeliveryNotFound = Schema.is(FactoryService.FactoryDeliveryNotFoundError);
const isReviewRefused = Schema.is(FactoryService.FactoryReviewRefusedError);
const isReviewInvalid = Schema.is(FactoryService.FactoryReviewInvalidError);
const isDeliveryActive = Schema.is(FactoryDeliveryStore.FactoryDeliveryActive);

const useVerify = Effect.flatMap(FactorySettings.FactorySettings, (settings) =>
  settings.set(
    projectId,
    decodeSettings({
      verifyCommand: { executable: "vp", args: ["test", "run"] },
      // The test repository starts deliveries from its checkout, as before the branch settings.
      branches: { topLevelStart: "checkout" },
    }),
  ),
);

const service = FactoryService.FactoryService;
const drain = Effect.flatMap(FactoryWorker.FactoryWorker, (worker) => worker.drain);
const stop = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(service, (factory) => factory.stop(deliveryId));
const cancel = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(service, (factory) => factory.cancel(deliveryId));
const stepThread = (event: Extract<FactoryEvent, { readonly type: "run.finished" }>) =>
  Effect.flatMap(FactoryWorker.FactoryWorker, (worker) => worker.stepThread(event));

/** Starts a delivery of the item and waits until it awaits its author's first run. */
const started = Effect.gen(function* () {
  yield* useVerify;
  const { deliveryId } = yield* Effect.flatMap(service, (factory) => factory.start({ itemRef }));
  yield* drain;
  return deliveryId;
});
const stateOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryDeliveryStore.FactoryDeliveryStore, (store) => store.get(deliveryId)).pipe(
    Effect.map((delivery) => Option.getOrThrow(delivery).state),
  );
/** The delivery's row and stage attempts exactly as SQLite holds them. */
const rowsOf = (deliveryId: FactoryDeliveryId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      delivery: yield* sql`SELECT * FROM fd_factory_deliveries WHERE delivery_id = ${deliveryId}`,
      attempts: yield* sql`SELECT * FROM fd_factory_stage_runs WHERE delivery_id = ${deliveryId}`,
    };
  });
const attemptsOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryStageRunStore.FactoryStageRunStore, (runs) =>
    runs.listByDelivery(deliveryId),
  ).pipe(Effect.map((attempts) => attempts.map(({ stage, outcome }) => [stage, outcome])));

/** Moves a stored delivery to `status`, awaiting nothing, as the engine or its owner would. */
const storeStatus = (deliveryId: FactoryDeliveryId, status: FactoryDeliveryStatus) =>
  Effect.gen(function* () {
    const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
    const current = Option.getOrThrow(yield* store.get(deliveryId));
    yield* store.update(deliveryId, { ...current.state, status, awaiting: null });
  });

const authorEnd = (
  deliveryId: FactoryDeliveryId,
  status: Extract<FactoryEvent, { readonly type: "run.finished" }>["status"],
) =>
  ({
    type: "run.finished",
    threadId: threadOf(deliveryId),
    runId: runOf(deliveryId),
    status,
  }) as const;

/**
 * A delivery whose verify (effect 3) is running until `release`: stored as a previous step left
 * it, with its author's run completed and its settle check (2) due, then settled.
 */
const verifying = (world: World) =>
  Effect.gen(function* () {
    yield* useVerify;
    const gate = yield* Deferred.make<void>();
    world.verifyGate = gate;
    world.verifyStarted = yield* Deferred.make<void>();
    const deliveryId = FactoryDeliveryId.make("delivery-verifying");
    const events: ReadonlyArray<FactoryEvent> = [
      { type: "start" },
      {
        type: "thread.launched",
        effectId: 1,
        threadId: threadOf(deliveryId),
        runId: runOf(deliveryId),
        worktreePath: `/worktrees/${deliveryId}`,
        baseline: "b".repeat(40),
      },
      authorEnd(deliveryId, "completed"),
    ];
    const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
    yield* store.insert({
      deliveryId,
      projectId,
      itemRef,
      state: events.reduce(
        (state, event) => advance(state, event).delivery,
        queuedDeliveryState({ branch: "feature/fd-aaaaaa", baseRef: "HEAD" }),
      ),
    });
    const runs = yield* FactoryStageRunStore.FactoryStageRunStore;
    yield* runs.append({ deliveryId, stage: "author", threadId: threadOf(deliveryId) });
    const worker = yield* FactoryWorker.FactoryWorker;
    yield* worker.step(deliveryId, {
      type: "settle.checked",
      effectId: 2,
      result: { status: "settled" },
    });
    yield* Deferred.await(world.verifyStarted);
    return { deliveryId, release: Deferred.succeed(gate, undefined) };
  });

describe("FactoryService.stop", () => {
  it.effect("stores a running delivery as stopping and issues nothing", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const deliveryId = yield* started;
        const before = yield* stateOf(deliveryId);

        const stopped = yield* stop(deliveryId);
        yield* drain;

        assert.deepStrictEqual(stopped.state, { ...before, status: "stopping" });
        assert.deepStrictEqual(yield* stateOf(deliveryId), stopped.state);
        // The author's turn goes on: nothing was launched, interrupted or recorded.
        assert.deepStrictEqual(world.launches, [deliveryId]);
        assert.deepStrictEqual(world.interrupts, []);
        assert.deepStrictEqual(yield* attemptsOf(deliveryId), [["author", null]]);
      }),
    ),
  );

  it.effect("makes a second stop a no-op that writes nothing", () =>
    withWorld(() =>
      Effect.gen(function* () {
        const deliveryId = yield* started;
        yield* stop(deliveryId);
        const before = yield* rowsOf(deliveryId);
        // A write now would move updated_at.
        yield* TestClock.adjust("1 minute");

        const again = yield* stop(deliveryId);
        yield* drain;

        assert.strictEqual(again.state.status, "stopping");
        assert.deepStrictEqual(yield* rowsOf(deliveryId), before);
      }),
    ),
  );

  it.effect.each([
    "queued",
    "stopped",
    "blocked",
    "approved",
    "pr_open",
    "done",
    "cancelled",
  ] as const)("refuses to stop a %s delivery, naming its status, and changes nothing", (status) =>
    withWorld(() =>
      Effect.gen(function* () {
        const deliveryId = yield* started;
        yield* storeStatus(deliveryId, status);
        const before = yield* rowsOf(deliveryId);
        yield* TestClock.adjust("1 minute");

        const error = yield* Effect.flip(stop(deliveryId));
        yield* drain;

        if (!isStopRefused(error)) {
          return assert.fail(`Expected a refused stop, got ${error._tag}.`);
        }
        assert.strictEqual(error.deliveryId, deliveryId);
        assert.strictEqual(error.status, status);
        assert.include(error.message, `is ${status}`);
        assert.deepStrictEqual(yield* rowsOf(deliveryId), before);
      }),
    ),
  );

  it.effect("stops a failed verify before its repair round and records the verify failed", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const evidence = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-stop-" });
        const logPath = path.join(evidence, "verify-1.log");
        yield* fileSystem.writeFileString(logPath, "one check failed\n");
        world.verifyReceipt = { ...receipt, code: 1, logPath };
        const { deliveryId, release } = yield* verifying(world);

        yield* stop(deliveryId);
        yield* release;
        yield* drain;

        const state = yield* stateOf(deliveryId);
        assert.strictEqual(state.status, "stopped");
        assert.strictEqual(state.checkpoint, "repair");
        assert.strictEqual(state.stage, "verify");
        assert.deepStrictEqual(state.receipts, [world.verifyReceipt]);
        assert.strictEqual(state.fingerprints.length, 1);
        assert.deepStrictEqual(state.rounds, { fix: 0, review: 0 });
        // Verify judged the commit: its attempt failed, and no repair turn was sent.
        assert.deepStrictEqual(yield* attemptsOf(deliveryId), [
          ["author", "passed"],
          ["verify", "failed"],
        ]);
      }),
    ),
  );

  it.effect("waits for a step in progress, then judges the status that step left", () =>
    withWorld(() =>
      Effect.gen(function* () {
        const deliveryId = yield* started;
        const worker = yield* FactoryWorker.FactoryWorker;
        // The run's failure is being decided and stored under the delivery's lock.
        const decided = yield* Deferred.make<void>();
        const gate = yield* Deferred.make<void>();
        const ending = yield* Effect.forkChild(
          worker.stepWith(deliveryId, () =>
            Deferred.succeed(decided, undefined).pipe(
              Effect.andThen(Deferred.await(gate)),
              Effect.as({ event: authorEnd(deliveryId, "failed"), value: undefined }),
            ),
          ),
        );
        yield* Deferred.await(decided);
        let stopReturned = false;
        const stopping = yield* Effect.forkChild(
          Effect.exit(stop(deliveryId)).pipe(
            Effect.tap(() => Effect.sync(() => (stopReturned = true))),
          ),
        );
        for (let turn = 0; turn < 50; turn += 1) yield* Effect.yieldNow;
        assert.isFalse(stopReturned);

        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(ending);
        const exit = yield* Fiber.join(stopping);

        // The stop saw the blocked delivery the run's end left, not the running one before it.
        assert.isTrue(Exit.isFailure(exit));
        assert.strictEqual((yield* stateOf(deliveryId)).status, "blocked");
      }),
    ),
  );

  it.effect("refuses to stop or cancel a delivery that does not exist", () =>
    withWorld(() =>
      Effect.gen(function* () {
        const unknown = FactoryDeliveryId.make("delivery-unknown");
        assert.isTrue(isDeliveryNotFound(yield* Effect.flip(stop(unknown))));
        assert.isTrue(isDeliveryNotFound(yield* Effect.flip(cancel(unknown))));
      }),
    ),
  );
});

describe("FactoryService.cancel", () => {
  it.effect("cancels a running delivery, interrupts its run and takes no later end", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const deliveryId = yield* started;

        const cancelled = yield* cancel(deliveryId);
        yield* drain;

        assert.strictEqual(cancelled.state.status, "cancelled");
        assert.isNull(cancelled.state.awaiting);
        assert.deepStrictEqual(yield* stateOf(deliveryId), cancelled.state);
        assert.deepStrictEqual(world.interrupts, [
          { threadId: threadOf(deliveryId), runId: runOf(deliveryId) },
        ]);
        assert.deepStrictEqual(yield* attemptsOf(deliveryId), [["author", "cancelled"]]);

        // The interrupted run's end, or a completion that raced it, changes nothing.
        const before = yield* rowsOf(deliveryId);
        yield* TestClock.adjust("1 minute");
        yield* stepThread(authorEnd(deliveryId, "interrupted"));
        yield* stepThread(authorEnd(deliveryId, "completed"));
        yield* drain;
        assert.deepStrictEqual(yield* rowsOf(deliveryId), before);
        assert.deepStrictEqual(world.launches, [deliveryId]);
      }),
    ),
  );

  it.effect("interrupts the run a launch reports after its delivery was cancelled", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        world.launchGate = yield* Deferred.make<void>();
        yield* useVerify;
        const { deliveryId } = yield* Effect.flatMap(service, (factory) =>
          factory.start({ itemRef }),
        );

        // The author's launch is still preparing when the owner cancels.
        const cancelled = yield* cancel(deliveryId);
        assert.strictEqual(cancelled.state.status, "cancelled");
        assert.deepStrictEqual(world.interrupts, []);

        yield* Deferred.succeed(world.launchGate, undefined);
        yield* drain;

        // The delivery took none of the launch, and the turn it started is interrupted.
        const state = yield* stateOf(deliveryId);
        assert.deepStrictEqual(state, cancelled.state);
        assert.deepStrictEqual(state.threads, {});
        assert.deepStrictEqual(world.interrupts, [
          { threadId: threadOf(deliveryId), runId: runOf(deliveryId) },
        ]);
      }),
    ),
  );

  it.effect("takes no verify result that arrives after the cancel", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const { deliveryId, release } = yield* verifying(world);

        const cancelled = yield* cancel(deliveryId);
        // Verify is the server's command, not an agent turn, and is not stopped. The author's
        // thread is asked to stop whatever it still runs, naming no run.
        assert.deepStrictEqual(world.interrupts, [{ threadId: threadOf(deliveryId) }]);
        const before = yield* rowsOf(deliveryId);
        yield* TestClock.adjust("1 minute");

        yield* release;
        yield* drain;

        assert.deepStrictEqual(yield* rowsOf(deliveryId), before);
        assert.deepStrictEqual((yield* stateOf(deliveryId)).receipts, cancelled.state.receipts);
        assert.deepStrictEqual(yield* attemptsOf(deliveryId), [
          ["author", "passed"],
          ["verify", "cancelled"],
        ]);
      }),
    ),
  );

  it.effect.each(["queued", "stopped", "blocked", "pr_open"] as const)(
    "cancels a %s delivery awaiting nothing, asking its threads to stop what they run",
    (status) =>
      withWorld((world) =>
        Effect.gen(function* () {
          const deliveryId = yield* started;
          yield* storeStatus(deliveryId, status);

          const cancelled = yield* cancel(deliveryId);
          yield* drain;

          assert.strictEqual(cancelled.state.status, "cancelled");
          assert.deepStrictEqual(yield* stateOf(deliveryId), cancelled.state);
          // It awaits no run, so none is named: the thread stops whatever it still runs.
          assert.deepStrictEqual(world.interrupts, [{ threadId: threadOf(deliveryId) }]);
        }),
      ),
  );

  it.effect("interrupts the reviewer of a review its submissions blocked mid-turn", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        // Two invalid submissions blocked the review while the reviewer's turn still runs.
        const deliveryId = FactoryDeliveryId.make("delivery-review-blocked");
        const author = threadOf(deliveryId);
        const reviewer = ThreadId.make("thread-reviewer");
        const reviewRun = RunId.make("run-reviewer");
        const invalid = {
          type: "review.submitted",
          round: 1,
          threadId: reviewer,
          runId: reviewRun,
          judgment: { type: "invalid", problems: ["The verdict is missing."] },
        } as const;
        const events: ReadonlyArray<FactoryEvent> = [
          { type: "start" },
          {
            type: "thread.launched",
            effectId: 1,
            threadId: author,
            runId: runOf(deliveryId),
            worktreePath: `/worktrees/${deliveryId}`,
            baseline: "b".repeat(40),
          },
          authorEnd(deliveryId, "completed"),
          { type: "settle.checked", effectId: 2, result: { status: "settled" } },
          { type: "command.finished", effectId: 3, outcome: { type: "receipt", receipt } },
          {
            type: "thread.launched",
            effectId: 4,
            threadId: reviewer,
            runId: reviewRun,
            worktreePath: `/worktrees/${deliveryId}`,
            baseline: receipt.headSha,
          },
          invalid,
          invalid,
        ];
        const state = events.reduce(
          (current, event) => advance(current, event).delivery,
          queuedDeliveryState({ branch: "feature/fd-aaaaaa", baseRef: "HEAD" }),
        );
        assert.strictEqual(state.status, "blocked");
        assert.isNull(state.awaiting);
        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        yield* store.insert({ deliveryId, projectId, itemRef, state });

        yield* cancel(deliveryId);
        yield* drain;

        assert.deepStrictEqual(world.interrupts, [{ threadId: author }, { threadId: reviewer }]);
      }),
    ),
  );

  it.effect.each(["done", "cancelled"] as const)(
    "refuses to cancel a %s delivery and changes nothing",
    (status) =>
      withWorld((world) =>
        Effect.gen(function* () {
          const deliveryId = yield* started;
          yield* storeStatus(deliveryId, status);
          const before = yield* rowsOf(deliveryId);
          yield* TestClock.adjust("1 minute");

          const error = yield* Effect.flip(cancel(deliveryId));
          yield* drain;

          if (!isCancelRefused(error)) {
            return assert.fail(`Expected a refused cancel, got ${error._tag}.`);
          }
          assert.strictEqual(error.deliveryId, deliveryId);
          assert.strictEqual(error.status, status);
          assert.deepStrictEqual(yield* rowsOf(deliveryId), before);
          assert.deepStrictEqual(world.interrupts, []);
        }),
      ),
  );
});

describe("starts of one item", () => {
  it.effect("chooses a start's branch only once an earlier start of the item is stored", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        // Launches stay preparing until the test lets them report.
        world.launchGate = yield* Deferred.make<void>();
        const startItem = Effect.flatMap(service, (factory) => factory.start({ itemRef }));
        // The first start has chosen its branch and is checking its base.
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        world.onCheck = Deferred.succeed(reached, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );
        const first = yield* Effect.forkChild(startItem);
        yield* Deferred.await(reached);

        // A second start of the item waits for it instead of choosing from what is stored now.
        let secondReturned = false;
        const second = yield* Effect.forkChild(
          Effect.exit(startItem).pipe(Effect.tap(() => Effect.sync(() => (secondReturned = true)))),
        );
        for (let turn = 0; turn < 100; turn += 1) yield* Effect.yieldNow;
        assert.isFalse(secondReturned);
        assert.deepStrictEqual(world.checkedBranches, [itemBranch]);

        yield* Deferred.succeed(release, undefined);
        const stored = yield* Fiber.join(first);
        const refused = yield* Fiber.join(second);
        // It then found the first delivery active.
        if (!Exit.isFailure(refused)) return assert.fail("The second start was stored too.");
        assert.isTrue(isDeliveryActive(Cause.squash(refused.cause)));

        // Cancelled while its launch still prepares, the first keeps its branch, and the next
        // start of the item takes one of its own; both launches then report.
        yield* cancel(stored.deliveryId);
        const next = yield* startItem;
        assert.strictEqual(stored.state.branch, itemBranch);
        assert.strictEqual(next.state.branch, `${itemBranch}-2`);
        yield* Deferred.succeed(world.launchGate, undefined);
        yield* drain;

        assert.deepStrictEqual(world.launches, [stored.deliveryId, next.deliveryId]);
        assert.deepStrictEqual((yield* stateOf(next.deliveryId)).awaiting, {
          type: "run",
          threadId: threadOf(next.deliveryId),
          runId: runOf(next.deliveryId),
        });
        const cancelled = yield* stateOf(stored.deliveryId);
        assert.strictEqual(cancelled.status, "cancelled");
        assert.strictEqual(cancelled.branch, itemBranch);
        assert.deepStrictEqual(world.interrupts, [
          { threadId: threadOf(stored.deliveryId), runId: runOf(stored.deliveryId) },
        ]);
      }),
    ),
  );
});

/** The passing review the reviewer would have submitted, had the delivery not been cancelled. */
const passingReview = {
  verdict: "pass",
  findings: [],
  acceptance: [
    {
      criterion: 1,
      requirement: "Users can export the visible rows.",
      status: "verified",
      evidence: "The button exports.",
      paths: ["export.ts"],
    },
  ],
  missing_evidence: [],
};

/** The commit `branch` holds on the project's remote; empty when it holds no such branch. */
const remoteHead = (world: { readonly root: string }, branch: string) =>
  git(world.root, ["ls-remote", "origin", `refs/heads/${branch}`]).pipe(
    Effect.map((line) => line.split("\t")[0] ?? ""),
  );

/**
 * Starts a delivery of the item, has its author commit `subject`, runs `beforeCancel` in its
 * worktree, cancels it and lets it settle.
 */
/** A project whose cancelled deliveries push their branch. */
const pushesOnCancel = { cleanup: { onCancel: "push" } } as const;

const cancelledWithCommit = <E = never, R = never>(
  world: HarnessWorld,
  subject: string,
  beforeCancel?: (worktreePath: string) => Effect.Effect<unknown, E, R>,
) =>
  Effect.gen(function* () {
    const factory = yield* Factory.FactoryService.FactoryService;
    const author = yield* world.start;
    yield* authorCommits(author.worktreePath, subject);
    const head = yield* git(author.worktreePath, ["rev-parse", "HEAD"]);
    if (beforeCancel !== undefined) yield* beforeCancel(author.worktreePath);
    const { state } = yield* factory.cancel(author.deliveryId);
    yield* drainFactory;
    yield* world.endRun(author.runId, "cancelled");
    yield* drainFactory;
    const { worktreePath } = author;
    return { deliveryId: author.deliveryId, branch: state.branch, head, state, worktreePath };
  }).pipe(Effect.orDie);

describe("stop and cancel on the server's real stack", () => {
  it.live("cancels a delivery that started its item: the item goes back to todo", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const reader: WorkActor = {
            id: "test:reader",
            grants: [AuthWorkReadScope],
            label: "reader",
          };
          const work = yield* WorkService.WorkService;
          const factory = yield* Factory.FactoryService.FactoryService;
          const status = work
            .getItem(reader, { ref: world.itemRef })
            .pipe(Effect.map((item) => item.status));
          const author = yield* world.start;
          assert.strictEqual(yield* status, "in_progress");

          yield* factory.cancel(author.deliveryId);
          yield* drainFactory;
          assert.strictEqual(yield* status, "todo");
          assert.strictEqual((yield* harnessStateOf(author.deliveryId)).status, "cancelled");
        }),
      { autoStart: true },
    ).pipe(Effect.orDie),
  );

  describe("cancelled while its first thread launches", () => {
    const writer: WorkActor = {
      id: "test:writer",
      grants: [AuthWorkReadScope, AuthWorkWriteScope],
      label: "writer",
    };

    /**
     * Starts a delivery whose first launch waits on `go`, runs `during` there, then cancels. The
     * launch waits inside its Work link by default, or before Factory writes the link.
     */
    const cancelledMidLaunch = (
      during: (
        work: WorkService.WorkService["Service"],
        ref: WorkItemRef,
      ) => Effect.Effect<unknown>,
      held: "linked" | "before-link" = "linked",
    ) => {
      const hold = {
        entered: Deferred.makeUnsafe<void>(),
        go: Deferred.makeUnsafe<void>(),
      };
      return withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const work = yield* WorkService.WorkService;
            const factory = yield* Factory.FactoryService.FactoryService;
            const { deliveryId } = yield* factory.start({ itemRef: world.itemRef });
            yield* Deferred.await(hold.entered);
            yield* during(work, world.itemRef);

            yield* factory.cancel(deliveryId);
            yield* Deferred.succeed(hold.go, undefined);
            yield* drainFactory;
            yield* drainOrchestration;
            yield* drainFactory;
            const item = yield* work.getItem(writer, { ref: world.itemRef });
            const { links } = yield* work.listLinks(writer, { ref: world.itemRef });
            return {
              status: item.status,
              autoStarted: links.filter((link) => link.snapshot.autoStarted).length,
              linked: links.length,
              delivery: (yield* harnessStateOf(deliveryId)).status,
            };
          }),
        {
          autoStart: true,
          work: (service) => ({
            ...service,
            linkLaunch: (input, launch) =>
              held === "linked"
                ? service.linkLaunch(
                    input,
                    Deferred.succeed(hold.entered, undefined).pipe(
                      Effect.andThen(Deferred.await(hold.go)),
                      Effect.andThen(launch),
                    ),
                  )
                : Deferred.succeed(hold.entered, undefined).pipe(
                    Effect.andThen(Deferred.await(hold.go)),
                    Effect.andThen(service.linkLaunch(input, launch)),
                  ),
          }),
        },
      ).pipe(Effect.orDie);
    };

    it.live("leaves the item at todo once the launch finishes, with no auto-started link", () =>
      Effect.gen(function* () {
        const ended = yield* cancelledMidLaunch(() => Effect.void);
        assert.strictEqual(ended.delivery, "cancelled");
        assert.isAbove(ended.linked, 0);
        assert.strictEqual(ended.status, "todo");
        assert.strictEqual(ended.autoStarted, 0);
      }),
    );

    it.live("leaves the item at todo when the cancel comes before the launch links it", () =>
      Effect.gen(function* () {
        const ended = yield* cancelledMidLaunch(() => Effect.void, "before-link");
        assert.strictEqual(ended.delivery, "cancelled");
        assert.isAbove(ended.linked, 0);
        assert.strictEqual(ended.status, "todo");
        assert.strictEqual(ended.autoStarted, 0);
      }),
    );

    it.live("leaves an item someone moved during the launch where they put it", () =>
      Effect.gen(function* () {
        const ended = yield* cancelledMidLaunch((work, ref) =>
          work.setStatus(writer, { ref, status: "in_progress" }).pipe(Effect.orDie),
        );
        assert.strictEqual(ended.delivery, "cancelled");
        assert.strictEqual(ended.status, "in_progress");
        assert.strictEqual(ended.autoStarted, 0);
      }),
    );
  });

  it.live("stops after the author's step: the branch settles and nothing is verified", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* Factory.FactoryService.FactoryService;
        const author = yield* world.start;
        const stopping = yield* factory.stop(author.deliveryId);
        assert.strictEqual(stopping.state.status, "stopping");

        yield* authorCommits(author.worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");

        const state = yield* harnessStateOf(author.deliveryId);
        assert.strictEqual(state.status, "stopped");
        assert.strictEqual(state.checkpoint, "verify");
        assert.isNull(state.awaiting);
        assert.deepStrictEqual(state.receipts, []);
        const path = yield* Path.Path;
        const evidence = world.evidenceDir(author.deliveryId);
        assert.isFalse(yield* world.exists(path.join(evidence, "verify-1.log")));
        assert.isFalse(yield* world.exists(path.join(evidence, "verify-1.json")));
        // The author's turn was never interrupted: it ended on its own.
        assert.deepStrictEqual(world.provider.interrupted, []);
      }),
    ).pipe(Effect.orDie),
  );

  it.live("stops during review: the review is taken and the delivery stops before record", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* Factory.FactoryService.FactoryService;
        const author = yield* world.start;
        yield* authorCommits(author.worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");
        const { awaiting } = yield* harnessStateOf(author.deliveryId);
        if (awaiting?.type !== "run") return assert.fail("The reviewer is not running.");
        assert.strictEqual(yield* runReached(awaiting.runId, ["starting", ...ended]), "starting");
        yield* drainOrchestration;

        yield* factory.stop(author.deliveryId);
        const accepted = yield* factory.submitReview({
          threadId: awaiting.threadId,
          review: passingReview,
        });
        assert.strictEqual(accepted.review.round, 1);
        yield* world.endRun(awaiting.runId, "completed");

        const state = yield* harnessStateOf(author.deliveryId);
        assert.strictEqual(state.status, "stopped");
        assert.strictEqual(state.checkpoint, "record");
        assert.strictEqual(state.stage, "review");
        assert.deepStrictEqual(
          state.reviews.map(({ round, source }) => [round, source]),
          [[1, "mcp"]],
        );
        // Nothing was approved or published.
        const path = yield* Path.Path;
        assert.isFalse(
          yield* world.exists(
            path.join(world.evidenceDir(author.deliveryId), "approval-item.json"),
          ),
        );
        assert.deepStrictEqual(world.pullRequestCalls, []);
        assert.deepStrictEqual(world.provider.interrupted, []);
      }),
    ).pipe(Effect.orDie),
  );

  it.live("cancels mid-review: the reviewer stops, its run and review change nothing", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const factory = yield* Factory.FactoryService.FactoryService;
          const author = yield* world.start;
          yield* authorCommits(author.worktreePath, "feat: add the export button");
          yield* world.endRun(author.runId, "completed");
          const reviewing = yield* harnessStateOf(author.deliveryId);
          assert.strictEqual(reviewing.stage, "review");
          if (reviewing.awaiting?.type !== "run")
            return assert.fail("The reviewer is not running.");
          const reviewer = reviewing.awaiting;
          assert.strictEqual(yield* runReached(reviewer.runId, ["starting", ...ended]), "starting");
          yield* drainOrchestration;
          const authored = yield* git(author.worktreePath, ["rev-parse", "HEAD"]);

          const cancelled = yield* factory.cancel(author.deliveryId);
          assert.strictEqual(cancelled.state.status, "cancelled");
          yield* drainOrchestration;
          // The reviewer's turn was asked to stop, through the thread's own interrupt.
          const reviewTurn = world.provider.started.find((turn) => turn.runId === reviewer.runId);
          assert.deepStrictEqual(
            world.provider.interrupted.map(({ providerTurnId }) => providerTurnId),
            [`provider-turn:${reviewTurn?.attemptId}`],
          );

          // The worktree stays while the reviewer still works in it.
          assert.isTrue(yield* fileSystem.exists(author.worktreePath));
          assert.deepStrictEqual(world.worktreeRemovals, []);

          // Its run then completes anyway, and its review arrives: neither changes the delivery.
          yield* world.endRun(reviewer.runId, "completed");
          const refused = yield* Effect.flip(
            factory.submitReview({ threadId: reviewer.threadId, review: passingReview }),
          );
          if (!isReviewRefused(refused)) {
            return assert.fail(`Expected a refused review, got ${refused._tag}.`);
          }
          assert.strictEqual(refused.reason, "not_reviewer");
          yield* drainFactory;
          assert.deepStrictEqual(yield* harnessStateOf(author.deliveryId), cancelled.state);
          // No pull request: the cancel only pushed the branch.
          assert.deepStrictEqual(
            world.pullRequestCalls.map(({ input }) => [input.action, input.expectedHeadSha]),
            [["push", authored]],
          );

          // Its threads stopped and its branch on origin, the clean worktree goes, once; the branch
          // and the author's commit stay.
          assert.isFalse(yield* fileSystem.exists(author.worktreePath));
          assert.deepStrictEqual(world.worktreeRemovals, [
            { cwd: world.root, path: author.worktreePath },
          ]);
          assert.strictEqual(
            yield* git(world.root, ["rev-parse", `refs/heads/${cancelled.state.branch}`]),
            authored,
          );

          // Cancelled once, the delivery refuses another cancel.
          const again = yield* Effect.flip(factory.cancel(author.deliveryId));
          assert.isTrue(isCancelRefused(again));

          // A new delivery of the item starts over: its author launches on a branch and worktree
          // of its own, from the project's HEAD, and the cancelled delivery's work stays as it was.
          const restart = yield* world.start;
          assert.notStrictEqual(restart.deliveryId, author.deliveryId);
          const restarted = yield* harnessStateOf(restart.deliveryId);
          assert.strictEqual(restarted.status, "running");
          assert.strictEqual(restarted.stage, "author");
          assert.strictEqual(restarted.branch, `${cancelled.state.branch}-2`);
          assert.notStrictEqual(restart.worktreePath, author.worktreePath);
          assert.strictEqual(
            yield* git(restart.worktreePath, ["branch", "--show-current"]),
            restarted.branch,
          );
          assert.strictEqual(
            yield* git(restart.worktreePath, ["rev-parse", "HEAD"]),
            yield* git(world.root, ["rev-parse", "main"]),
          );
          assert.notStrictEqual(restarted.baseline, authored);
          assert.strictEqual(
            world.provider.started.filter((turn) => turn.threadId === restart.threadId).length,
            1,
          );
          assert.strictEqual(
            yield* git(world.root, ["rev-parse", `refs/heads/${cancelled.state.branch}`]),
            authored,
          );
          assert.deepStrictEqual(yield* harnessStateOf(author.deliveryId), cancelled.state);
        }),
      pushesOnCancel,
    ).pipe(Effect.orDie),
  );

  it.live("cancels a review its submissions blocked: the reviewer's turn is interrupted", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* Factory.FactoryService.FactoryService;
        const author = yield* world.start;
        yield* authorCommits(author.worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");
        const { awaiting } = yield* harnessStateOf(author.deliveryId);
        if (awaiting?.type !== "run") return assert.fail("The reviewer is not running.");
        assert.strictEqual(yield* runReached(awaiting.runId, ["starting", ...ended]), "starting");
        yield* drainOrchestration;

        // Two invalid submissions block the delivery while the reviewer's turn goes on.
        for (const blocks of [false, true]) {
          const invalid = yield* Effect.flip(
            factory.submitReview({ threadId: awaiting.threadId, review: { verdict: "maybe" } }),
          );
          if (!isReviewInvalid(invalid)) return assert.fail(`Got ${invalid._tag}.`);
          assert.strictEqual(invalid.blocked, blocks);
        }
        const blocked = yield* harnessStateOf(author.deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.strictEqual(blocked.block?.reason, "invalid_submission");
        assert.isNull(blocked.awaiting);
        const reviewerRun = (yield* threadProjection(awaiting.threadId)).runs.find(
          (run) => run.id === awaiting.runId,
        );
        assert.strictEqual(reviewerRun?.status, "running");

        yield* factory.cancel(author.deliveryId);
        yield* drainOrchestration;

        // Only the reviewer was still working; the author's thread runs nothing.
        const reviewTurn = world.provider.started.find((turn) => turn.runId === awaiting.runId);
        assert.deepStrictEqual(
          world.provider.interrupted.map(({ providerTurnId }) => providerTurnId),
          [`provider-turn:${reviewTurn?.attemptId}`],
        );
        yield* world.endRun(awaiting.runId, "cancelled");
        assert.strictEqual((yield* harnessStateOf(author.deliveryId)).status, "cancelled");
      }),
    ).pipe(Effect.orDie),
  );

  it.live(
    "keeps a reviewer that launched after the cancel busy, through a restart, until it ends",
    () => {
      // The reviewer's launch, its thread and run made, waits here to report until the cancel landed.
      const hold: {
        readonly reached: Deferred.Deferred<ThreadId>;
        readonly release: Deferred.Deferred<void>;
        author: ThreadId | null;
      } = { reached: Deferred.makeUnsafe(), release: Deferred.makeUnsafe(), author: null };
      return withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const factory = yield* Factory.FactoryService.FactoryService;
            const author = yield* world.start;
            hold.author = author.threadId;
            yield* authorCommits(author.worktreePath, "feat: add the export button");
            yield* endTurnOnly(world, author.runId);
            const reviewerThread = yield* Deferred.await(hold.reached);
            // The reviewer's turn starts on its provider before the delivery is cancelled.
            const [reviewerRun] = (yield* threadProjection(reviewerThread)).runs;
            if (reviewerRun === undefined) return assert.fail("The reviewer's launch made no run.");
            assert.strictEqual(
              yield* runReached(reviewerRun.id, ["starting", ...ended]),
              "starting",
            );
            yield* drainOrchestration;
            yield* providerTurnRunning(reviewerThread);
            // Core refuses every interrupt Factory asks the reviewer's thread for.
            world.factoryDispatch.beforeInterrupt = (input) =>
              input.threadId === reviewerThread
                ? Effect.die("Core refused the interrupt.")
                : Effect.void;
            const cancelled = yield* factory.cancel(author.deliveryId);
            assert.strictEqual(cancelled.state.status, "cancelled");
            yield* Deferred.succeed(hold.release, undefined);
            yield* drainFactory;
            yield* drainOrchestration;

            // The launch went through anyway: the cancelled delivery took none of it, and its run
            // goes on, since core refused the interrupt Factory sent it.
            const turn =
              world.provider.started.find((candidate) => candidate.threadId === reviewerThread) ??
              assert.fail("The reviewer's launch started no turn.");
            assert.strictEqual(
              FactoryThreadEffects.launchDeliveryId(reviewerThread),
              author.deliveryId,
            );
            assert.deepStrictEqual(yield* harnessStateOf(author.deliveryId), cancelled.state);
            assert.isUndefined(cancelled.state.threads.reviewer);
            assert.deepStrictEqual(world.provider.interrupted, []);
            assert.strictEqual(
              (yield* threadProjection(reviewerThread)).runs.find((run) => run.id === turn.runId)
                ?.status,
              "running",
            );
            const activity = factory.activity(author.deliveryId);
            const busy = {
              phase: "terminal",
              busy: true,
              deferred: false,
              backgroundWaits: 0,
              unknown: false,
            } as const;
            assert.deepStrictEqual(yield* activity, busy);

            // A rebuilt Factory, with nothing of it in memory, reads it from core's records.
            yield* world.rebuild(
              Effect.gen(function* () {
                const rebuilt = yield* Factory.FactoryService.FactoryService;
                assert.deepStrictEqual(yield* rebuilt.activity(author.deliveryId), busy);
                yield* world.endRun(turn.runId, "completed");
                assert.deepStrictEqual(yield* rebuilt.activity(author.deliveryId), {
                  ...busy,
                  busy: false,
                });
              }),
            );
          }),
        {
          work: (service) => ({
            ...service,
            linkLaunch: (input, launch) =>
              hold.author !== null && input.threadId !== hold.author
                ? service
                    .linkLaunch(input, launch)
                    .pipe(
                      Effect.tap(() =>
                        Deferred.succeed(hold.reached, input.threadId).pipe(
                          Effect.andThen(Deferred.await(hold.release)),
                        ),
                      ),
                    )
                : service.linkLaunch(input, launch),
          }),
        },
      ).pipe(Effect.orDie);
    },
  );

  it.live("starts over on a branch of its own after a cancel during the author's launch", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const factory = yield* Factory.FactoryService.FactoryService;
        // The first delivery is cancelled before its author's launch has reported.
        const first = yield* factory.start({ itemRef: world.itemRef });
        const cancelled = yield* factory.cancel(first.deliveryId);
        assert.strictEqual(cancelled.state.status, "cancelled");
        yield* drainFactory;
        yield* drainOrchestration;

        // The launch made the first delivery's branch and worktree anyway; they stay its own.
        const firstThread = ThreadId.make(`factory-thread:${first.deliveryId}:1`);
        const firstShell = yield* threadProjection(firstThread);
        const firstWorktree = firstShell.thread.worktreePath;
        if (firstWorktree === null) return assert.fail("The first launch made no worktree.");
        assert.strictEqual(
          yield* git(firstWorktree, ["branch", "--show-current"]),
          cancelled.state.branch,
        );
        // And its author's run was interrupted before the delivery could take any of it.
        assert.strictEqual(firstShell.runs.length, 1);
        assert.isTrue(
          firstShell.runs.every(
            (run) => run.status === "interrupted" || run.status === "cancelled",
          ),
        );
        assert.deepStrictEqual(yield* harnessStateOf(first.deliveryId), cancelled.state);

        // A new delivery launches on a branch and worktree of its own.
        const next = yield* world.start;
        const nextState = yield* harnessStateOf(next.deliveryId);
        assert.strictEqual(nextState.branch, `${cancelled.state.branch}-2`);
        assert.notStrictEqual(next.worktreePath, firstWorktree);
        assert.strictEqual(
          yield* git(next.worktreePath, ["branch", "--show-current"]),
          nextState.branch,
        );
        assert.isTrue(yield* fileSystem.exists(firstWorktree));
        assert.strictEqual(
          yield* git(firstWorktree, ["branch", "--show-current"]),
          cancelled.state.branch,
        );
      }),
    ).pipe(Effect.orDie),
  );
  it.live("pushes a cancelled delivery's unpushed commit to its branch on origin, once", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const factory = yield* Factory.FactoryService.FactoryService;
          const author = yield* world.start;
          yield* authorCommits(author.worktreePath, "feat: add the export button");
          const authored = yield* git(author.worktreePath, ["rev-parse", "HEAD"]);

          const cancelled = yield* factory.cancel(author.deliveryId);
          assert.strictEqual(cancelled.state.status, "cancelled");
          yield* drainFactory;
          yield* world.endRun(author.runId, "cancelled");
          yield* drainFactory;

          const branch = cancelled.state.branch;
          assert.deepStrictEqual(
            world.pullRequestCalls.map(({ input, branch }) => [
              input.action,
              input.expectedHeadSha,
              branch,
            ]),
            [["push", authored, branch]],
          );
          assert.strictEqual(yield* remoteHead(world, branch), authored);
          assert.deepStrictEqual(yield* harnessStateOf(author.deliveryId), cancelled.state);
        }),
      pushesOnCancel,
    ).pipe(Effect.orDie),
  );

  it.live("pushes nothing for a cancelled delivery whose branch has no commit of its own", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const factory = yield* Factory.FactoryService.FactoryService;
          const empty = yield* world.start;
          const cancelled = yield* factory.cancel(empty.deliveryId);
          yield* drainFactory;
          yield* world.endRun(empty.runId, "cancelled");
          assert.strictEqual(yield* remoteHead(world, cancelled.state.branch), "");

          // The item's next delivery, cancelled with a commit, pushes its own branch and no other.
          const next = yield* cancelledWithCommit(world, "feat: add the export button");
          assert.deepStrictEqual(
            world.pullRequestCalls.map(({ input, branch }) => [input.action, branch]),
            [["push", next.branch]],
          );
          assert.strictEqual(yield* remoteHead(world, next.branch), next.head);
          assert.strictEqual(yield* remoteHead(world, cancelled.state.branch), "");
        }),
      pushesOnCancel,
    ).pipe(Effect.orDie),
  );

  it.live("pushes nothing the publication checks refuse, and the delivery stays cancelled", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const refused = yield* cancelledWithCommit(
            world,
            "feat: add the export button with Claude",
          );
          assert.strictEqual(yield* remoteHead(world, refused.branch), "");
          assert.strictEqual((yield* harnessStateOf(refused.deliveryId)).status, "cancelled");
          assert.deepStrictEqual(yield* harnessStateOf(refused.deliveryId), refused.state);

          // The item's next delivery, whose commit complies, pushes its own branch and no other.
          const next = yield* cancelledWithCommit(world, "feat: add the export button");
          assert.deepStrictEqual(
            world.pullRequestCalls.map(({ input, branch }) => [input.action, branch]),
            [["push", next.branch]],
          );
          assert.strictEqual(yield* remoteHead(world, next.branch), next.head);
          assert.strictEqual(yield* remoteHead(world, refused.branch), "");
        }),
      pushesOnCancel,
    ).pipe(Effect.orDie),
  );

  it.live("removes a cancelled delivery's clean worktree once its branch is on origin", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const cancelled = yield* cancelledWithCommit(world, "feat: add the export button");
          assert.strictEqual(yield* remoteHead(world, cancelled.branch), cancelled.head);
          assert.deepStrictEqual(world.worktreeRemovals, [
            { cwd: world.root, path: cancelled.worktreePath },
          ]);
          assert.isFalse(yield* world.exists(cancelled.worktreePath));
          // The local branch stays, at the author's commit, and the delivery stays cancelled.
          assert.strictEqual(
            yield* git(world.root, ["rev-parse", `refs/heads/${cancelled.branch}`]),
            cancelled.head,
          );
          assert.deepStrictEqual(yield* harnessStateOf(cancelled.deliveryId), cancelled.state);
        }),
      pushesOnCancel,
    ).pipe(Effect.orDie),
  );

  it.live("removes a cancelled delivery's worktree in which nothing was committed", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* Factory.FactoryService.FactoryService;
        const empty = yield* world.start;
        const start = yield* git(empty.worktreePath, ["rev-parse", "HEAD"]);
        const cancelled = yield* factory.cancel(empty.deliveryId);
        yield* drainFactory;
        yield* world.endRun(empty.runId, "cancelled");
        yield* drainFactory;

        assert.deepStrictEqual(world.worktreeRemovals, [
          { cwd: world.root, path: empty.worktreePath },
        ]);
        assert.isFalse(yield* world.exists(empty.worktreePath));
        // The local branch stays at the commit it started from; the remote never had it.
        assert.strictEqual(
          yield* git(world.root, ["rev-parse", `refs/heads/${cancelled.state.branch}`]),
          start,
        );
        assert.strictEqual(yield* remoteHead(world, cancelled.state.branch), "");
        assert.deepStrictEqual(yield* harnessStateOf(empty.deliveryId), cancelled.state);
      }),
    ).pipe(Effect.orDie),
  );

  it.live("keeps a worktree in which nothing was committed but a file is untracked", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const factory = yield* Factory.FactoryService.FactoryService;
        const empty = yield* world.start;
        yield* fileSystem.writeFileString(
          path.join(empty.worktreePath, "notes.txt"),
          "not committed\n",
        );
        const cancelled = yield* factory.cancel(empty.deliveryId);
        yield* drainFactory;
        yield* world.endRun(empty.runId, "cancelled");
        yield* drainFactory;

        assert.deepStrictEqual(world.worktreeRemovals, []);
        assert.isTrue(yield* world.exists(path.join(empty.worktreePath, "notes.txt")));
        assert.deepStrictEqual(yield* harnessStateOf(empty.deliveryId), cancelled.state);
      }),
    ).pipe(Effect.orDie),
  );

  it.live("removes a cancelled delivery's worktree whose head only its local branch holds", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const cancelled = yield* cancelledWithCommit(world, "feat: add the export button");
        assert.deepStrictEqual(world.pullRequestCalls, []);
        assert.strictEqual(yield* remoteHead(world, cancelled.branch), "");
        assert.deepStrictEqual(world.worktreeRemovals, [
          { cwd: world.root, path: cancelled.worktreePath },
        ]);
        assert.strictEqual(
          yield* git(world.root, ["rev-parse", `refs/heads/${cancelled.branch}`]),
          cancelled.head,
        );
        assert.deepStrictEqual(yield* harnessStateOf(cancelled.deliveryId), cancelled.state);
      }),
    ).pipe(Effect.orDie),
  );

  it.live("keeps a cancelled delivery's worktree with an uncommitted change", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dirty = yield* cancelledWithCommit(world, "feat: add the export button", (cwd) =>
            fileSystem.writeFileString(path.join(cwd, "notes.txt"), "not committed\n"),
          );
          // Its branch reached origin; only the change keeps it.
          assert.strictEqual(yield* remoteHead(world, dirty.branch), dirty.head);
          const next = yield* cancelledWithCommit(world, "feat: add the export button");

          assert.isTrue(yield* world.exists(path.join(dirty.worktreePath, "notes.txt")));
          assert.deepStrictEqual(world.worktreeRemovals, [
            { cwd: world.root, path: next.worktreePath },
          ]);
          assert.deepStrictEqual(yield* harnessStateOf(dirty.deliveryId), dirty.state);
        }),
      pushesOnCancel,
    ).pipe(Effect.orDie),
  );

  it.live("leaves a delivery cancelled when its worktree's removal fails", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        // Git refuses to remove a locked worktree.
        const locked = yield* cancelledWithCommit(world, "feat: add the export button", (cwd) =>
          git(world.root, ["worktree", "lock", "--reason", "kept by a test", cwd]),
        );
        // Tried, at the cancel and again when its run ended, and refused each time.
        assert.isNotEmpty(world.worktreeRemovals);
        for (const removal of world.worktreeRemovals) {
          assert.deepStrictEqual(removal, { cwd: world.root, path: locked.worktreePath });
        }
        assert.isTrue(yield* world.exists(locked.worktreePath));
        assert.strictEqual(locked.state.status, "cancelled");
        assert.deepStrictEqual(yield* harnessStateOf(locked.deliveryId), locked.state);
        assert.strictEqual(
          yield* git(world.root, ["rev-parse", `refs/heads/${locked.branch}`]),
          locked.head,
        );
      }),
    ).pipe(Effect.orDie),
  );

  it.live(
    "keeps the local branch of a closed-out delivery whose later commit could not be pushed",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId, worktreePath, state } = yield* openSingle(world);
          const approved = state.receipts.at(-1)?.headSha ?? assert.fail("No receipt.");
          // A commit after the merge that the publication checks refuse: the close-out cannot
          // push it, so only the local branch holds the clean worktree's head.
          yield* authorCommits(
            worktreePath,
            "fix: keep the export button enabled with Claude",
            "export const x = 2;\n",
          );
          const later = yield* git(worktreePath, ["rev-parse", "HEAD"]);

          yield* syncPullRequest(
            threadId,
            yield* linkOf(threadId, fakePullRequest.number),
            "merged",
          );

          assert.strictEqual((yield* harnessStateOf(deliveryId)).status, "done");
          assert.strictEqual(yield* remoteHead(world, state.branch), approved);
          assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
          assert.strictEqual(
            yield* git(world.root, ["rev-parse", `refs/heads/${state.branch}`]),
            later,
          );
        }),
      ).pipe(Effect.orDie),
  );

  it.live("pushes a commit made after the merge when the delivery closes out", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId, worktreePath, state } = yield* openSingle(world);
        const approved = state.receipts.at(-1)?.headSha ?? assert.fail("No receipt.");
        assert.strictEqual(yield* remoteHead(world, state.branch), approved);
        yield* authorCommits(
          worktreePath,
          "fix: keep the export button enabled",
          "export const x = 2;\n",
        );
        const later = yield* git(worktreePath, ["rev-parse", "HEAD"]);
        const before = world.pullRequestCalls.length;

        yield* syncPullRequest(threadId, yield* linkOf(threadId, fakePullRequest.number), "merged");

        assert.strictEqual((yield* harnessStateOf(deliveryId)).status, "done");
        assert.deepStrictEqual(
          world.pullRequestCalls
            .slice(before)
            .map(({ input }) => [input.action, input.expectedHeadSha]),
          [["push", later]],
        );
        assert.strictEqual(yield* remoteHead(world, state.branch), later);
        // Its head now on origin, the clean worktree goes by the same rule as a cancel's.
        assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
        assert.isFalse(yield* world.exists(worktreePath));
        assert.strictEqual(
          yield* git(world.root, ["rev-parse", `refs/heads/${state.branch}`]),
          later,
        );
      }),
    ).pipe(Effect.orDie),
  );
});

describe("a done delivery's kept worktree on the server's real stack", () => {
  /** A done delivery whose reviewer thread was working in its worktree at the close-out. */
  const doneWhileReviewerWorks = (world: HarnessWorld) =>
    Effect.gen(function* () {
      const opened = yield* openSingle(world);
      const own = yield* world.ownerTurn(opened.reviewer, "Check the export once more.");
      yield* syncPullRequest(
        opened.threadId,
        yield* linkOf(opened.threadId, fakePullRequest.number),
        "merged",
      );
      const done = yield* harnessStateOf(opened.deliveryId);
      assert.strictEqual(done.status, "done");
      // The reviewer's turn keeps the worktree at the close-out.
      assert.deepStrictEqual(world.worktreeRemovals, []);
      assert.isTrue(yield* world.exists(opened.worktreePath));
      const approved = opened.state.receipts.at(-1)?.headSha ?? assert.fail("No receipt.");
      return { ...opened, own, done, approved };
    });

  it.live("removes the worktree once the reviewer's run that kept it has ended", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, worktreePath, state, own, done, approved } =
          yield* doneWhileReviewerWorks(world);

        assert.strictEqual(yield* world.endRun(own, "completed"), "completed");
        assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
        assert.isFalse(yield* world.exists(worktreePath));
        assert.strictEqual(
          yield* git(world.root, ["rev-parse", `refs/heads/${state.branch}`]),
          approved,
        );
        assert.deepStrictEqual(yield* harnessStateOf(deliveryId), done);
      }),
    ).pipe(Effect.orDie),
  );

  it.live("keeps the worktree when the run left an uncommitted change in it", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { worktreePath, own } = yield* doneWhileReviewerWorks(world);
        const notes = path.join(worktreePath, "notes.txt");
        yield* fileSystem.writeFileString(notes, "not committed\n");

        assert.strictEqual(yield* world.endRun(own, "completed"), "completed");
        assert.deepStrictEqual(world.worktreeRemovals, []);
        assert.strictEqual(yield* fileSystem.readFileString(notes), "not committed\n");
      }),
    ).pipe(Effect.orDie),
  );

  it.live("removes nothing when a run ends on a thread of a blocked delivery", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, reviewer, worktreePath } = yield* openSingle(world);
        // Its worktree is clean and its head on origin: only the status keeps it.
        const wakeRun = yield* wakeThread(
          author,
          yield* linkOf(author, fakePullRequest.number),
          "checks-failed",
        );
        assert.strictEqual(yield* runReached(wakeRun, ["starting", ...ended]), "starting");
        yield* drainOrchestration;
        yield* world.endRun(wakeRun, "failed");
        const blocked = yield* harnessStateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");

        const own = yield* world.ownerTurn(reviewer, "Why did the checks fail?");
        assert.strictEqual(yield* world.endRun(own, "completed"), "completed");
        assert.deepStrictEqual(world.worktreeRemovals, []);
        assert.isTrue(yield* world.exists(worktreePath));
        assert.deepStrictEqual(yield* harnessStateOf(deliveryId), blocked);
      }),
    ).pipe(Effect.orDie),
  );
});

describe("a cancelled delivery's threads on the server's real stack", () => {
  const isSettled = (threadId: ThreadId) =>
    Effect.map(threadShell(threadId), (shell) => shell.settledAt !== null);

  it.live("settles the idle author thread once its interrupted run has stopped", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* Factory.FactoryService.FactoryService;
        const author = yield* world.start;

        yield* factory.cancel(author.deliveryId);
        yield* drainFactory;
        // Its run has not stopped yet, so the thread is left as it is.
        assert.isFalse(yield* isSettled(author.threadId));

        yield* world.endRun(author.runId, "cancelled");
        yield* drainFactory;
        assert.isTrue(yield* isSettled(author.threadId));
      }),
    ).pipe(Effect.orDie),
  );

  it.live("leaves open a thread the owner wrote in after Factory's last turn", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* Factory.FactoryService.FactoryService;
        const author = yield* world.start;
        yield* authorCommits(author.worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");
        const reviewer = yield* awaitedRun(author.deliveryId);
        const own = yield* world.ownerTurn(author.threadId, "Why did you name it that?");
        assert.strictEqual(yield* world.endRun(own, "completed"), "completed");

        yield* factory.cancel(author.deliveryId);
        yield* drainFactory;
        yield* world.endRun(reviewer.runId, "cancelled");
        yield* drainFactory;

        assert.isTrue(yield* isSettled(reviewer.threadId));
        assert.isFalse(yield* isSettled(author.threadId));
      }),
    ).pipe(Effect.orDie),
  );
});

describe("a cancelled delivery across several repositories, on the server's real stack", () => {
  it.live("pushes the repositories it changed only, when its project pushes on cancel", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const factory = yield* Factory.FactoryService.FactoryService;
          const author = yield* world.start;
          const api = path.join(author.worktreePath, "api");
          // The author commits in api; web keeps the commit it started at.
          yield* authorCommits(api, "feat: add the export endpoint");
          const authored = yield* git(api, ["rev-parse", "HEAD"]);

          const cancelled = yield* factory.cancel(author.deliveryId);
          assert.strictEqual(cancelled.state.status, "cancelled");
          yield* drainFactory;
          yield* world.endRun(author.runId, "cancelled");
          yield* drainFactory;

          const { branch } = cancelled.state;
          assert.deepStrictEqual(
            world.pullRequestCalls.map(({ input, branch }) => [
              input.action,
              input.cwd,
              input.expectedHeadSha,
              branch,
            ]),
            [["push", api, authored, branch]],
          );
          const remoteHeadOf = (name: string) =>
            git(path.dirname(world.root), [
              "ls-remote",
              path.join(path.dirname(world.root), `${name}.git`),
              `refs/heads/${branch}`,
            ]).pipe(Effect.map((line) => line.split("\t")[0] ?? ""));
          assert.strictEqual(yield* remoteHeadOf("api"), authored);
          assert.strictEqual(yield* remoteHeadOf("web"), "");
          assert.deepStrictEqual(yield* harnessStateOf(author.deliveryId), cancelled.state);
        }).pipe(
          Effect.provideService(Factory.FactoryService.SeveralRepositoryStartsForTests, true),
        ),
      { ...pushesOnCancel, repositories: { names: ["api", "web"] } },
    ).pipe(Effect.orDie),
  );

  it.live(
    "delivers the item again on a branch free in every repository, leaving the old workspace",
    () =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const path = yield* Path.Path;
            const factory = yield* Factory.FactoryService.FactoryService;
            const first = yield* world.start;
            // Work only its local branch holds keeps the cancelled workspace.
            yield* authorCommits(
              path.join(first.worktreePath, "web"),
              "feat: add the export button",
            );
            const kept = yield* git(path.join(first.worktreePath, "web"), ["rev-parse", "HEAD"]);
            const cancelled = yield* factory.cancel(first.deliveryId);
            yield* drainFactory;
            yield* world.endRun(first.runId, "cancelled");
            yield* drainFactory;

            const next = yield* world.start;
            const nextState = yield* harnessStateOf(next.deliveryId);
            assert.strictEqual(nextState.branch, `${cancelled.state.branch}-2`);
            assert.notStrictEqual(next.worktreePath, first.worktreePath);
            for (const name of ["api", "web"]) {
              assert.strictEqual(
                yield* git(path.join(next.worktreePath, name), ["branch", "--show-current"]),
                nextState.branch,
              );
              // The old workspace is as the cancel left it.
              assert.strictEqual(
                yield* git(path.join(first.worktreePath, name), ["branch", "--show-current"]),
                cancelled.state.branch,
              );
            }
            assert.strictEqual(
              yield* git(path.join(first.worktreePath, "web"), ["rev-parse", "HEAD"]),
              kept,
            );
          }).pipe(
            Effect.provideService(Factory.FactoryService.SeveralRepositoryStartsForTests, true),
          ),
        { repositories: { names: ["api", "web"] } },
      ).pipe(Effect.orDie),
  );
});
