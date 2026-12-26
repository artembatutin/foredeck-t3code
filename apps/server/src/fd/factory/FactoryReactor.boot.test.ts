/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { CommandId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RunStatus,
  type OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import { FactoryDeliveryId, type FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { WorkItemId, type WorkItemRef, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as TaskFolderStore from "../../workspace/TaskFolderStore.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as FactoryChildren from "./FactoryChildren.ts";
import * as FactoryPlanning from "./FactoryPlanning.ts";
import * as FactoryPullRequest from "./FactoryPullRequest.ts";
import * as FactoryReactor from "./FactoryReactor.ts";
import * as FactoryRecord from "./FactoryRecord.ts";
import * as FactoryReview from "./FactoryReview.ts";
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
import { queuedDeliveryState } from "./pipeline/state.ts";
import type {
  FactoryCommandOutcome,
  FactoryDeliveryState,
  FactoryEvent,
  FactoryTerminalRunStatus,
} from "./pipeline/state.ts";
import * as FactoryVerifyRunner from "./verify/FactoryVerifyRunner.ts";
import { requireRoleModel } from "./testkit/roleModel.ts";
import * as DeliveryHarness from "./testkit/deliveryHarness.ts";

/**
 * The boot sweep over deliveries in every status a previous server could leave behind. The
 * reactor runs over the real worker, engine, stores and git on in-memory SQLite; thread runs come
 * from a fake projection and the tail from a fake event log. Nothing sleeps: each test drains the
 * reactor and the worker.
 */

interface ProjectedRun {
  readonly id: RunId;
  readonly status: OrchestrationV2RunStatus;
  readonly restartContinuationOfRunId?: RunId;
}

/** What the fakes report, and what they saw. */
interface World {
  /** Each thread's runs as the projection holds them; a thread missing from it does not exist. */
  readonly projections: Map<
    ThreadId,
    {
      readonly deleted: boolean;
      readonly runs: ReadonlyArray<ProjectedRun>;
    }
  >;
  readonly events: Array<OrchestrationV2StoredEvent>;
  /** Thread effects and verify runs the worker asked for. */
  readonly calls: Array<string>;
  /** Completed when the worker starts a verify run. */
  readonly verifyStarted: Deferred.Deferred<void>;
  /** How each verify run ends; by default it never does. */
  verify: Effect.Effect<FactoryCommandOutcome>;
}

const at = "2026-10-24T08:00:00.000Z";
const projectId = ProjectId.make("project-alpha");
const sourceId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const branch = "feature/item";
const queued = queuedDeliveryState({ branch, baseRef: "main" });

const receipt: FactoryVerifyReceipt = {
  version: 1,
  headSha: "a".repeat(40),
  tree: "c".repeat(40),
  startedAt: "2026-10-24T07:00:00.000Z",
  finishedAt: "2026-10-24T07:01:00.000Z",
  code: 0,
  timedOut: false,
  durationMs: 60_000,
  command: { executable: "vp", args: ["test", "run"] },
  settingsHash: "settings-1",
  platform: "darwin-arm64",
  logPath: "/t3/userdata/fd-factory/delivery-1/verify-1.log",
  outputHash: "output-1",
};

/** One delivery with its own item and threads. */
interface Fixture {
  readonly id: FactoryDeliveryId;
  readonly item: WorkItemRef;
  readonly author: ThreadId;
  readonly authorRun: RunId;
  readonly reviewer: ThreadId;
  readonly reviewRun: RunId;
}
const fixture = (name: string): Fixture => ({
  id: FactoryDeliveryId.make(`delivery-${name}`),
  item: { sourceId, itemId: WorkItemId.make(`fd-${name}`) },
  author: ThreadId.make(`thread-author-${name}`),
  authorRun: RunId.make(`run-author-${name}`),
  reviewer: ThreadId.make(`thread-reviewer-${name}`),
  reviewRun: RunId.make(`run-review-${name}`),
});

const fold = (state: FactoryDeliveryState, ...events: ReadonlyArray<FactoryEvent>) =>
  events.reduce((current, event) => advance(current, event).delivery, state);
const finished = (
  threadId: ThreadId,
  runId: RunId,
  status: FactoryTerminalRunStatus = "completed",
): FactoryEvent => ({ type: "run.finished", threadId, runId, status });

// Effect ids, issued in order: the author launch (1), its settle check (2), verify (3), the
// reviewer launch (4), record (5) and the PR (6).
/** Awaiting the author's first run in `worktreePath`, which started at `baseline`. */
const authoring = (f: Fixture, worktreePath = process.cwd(), baseline = "b".repeat(40)) =>
  fold(
    queued,
    { type: "start" },
    {
      type: "thread.launched",
      effectId: 1,
      threadId: f.author,
      runId: f.authorRun,
      worktreePath,
      baseline,
    },
  );
const verifying = (f: Fixture) =>
  fold(authoring(f), finished(f.author, f.authorRun), {
    type: "settle.checked",
    effectId: 2,
    result: { status: "settled" },
  });
/** Awaiting the reviewer's run, which submitted a passing review. */
const reviewed = (f: Fixture) =>
  fold(
    verifying(f),
    { type: "command.finished", effectId: 3, outcome: { type: "receipt", receipt } },
    {
      type: "thread.launched",
      effectId: 4,
      threadId: f.reviewer,
      runId: f.reviewRun,
      worktreePath: process.cwd(),
      baseline: receipt.headSha,
    },
    {
      type: "review.submitted",
      round: 1,
      threadId: f.reviewer,
      runId: f.reviewRun,
      judgment: {
        type: "accepted",
        review: {
          source: "mcp",
          summary: {
            headSha: receipt.headSha,
            verdict: "pass",
            blocking: false,
            findings: { high: 0, medium: 0, low: 0 },
            reviewedAt: at,
          },
          evidencePath: "/t3/review-1.json",
        },
      },
    },
  );
const opening = (f: Fixture) =>
  fold(reviewed(f), finished(f.reviewer, f.reviewRun), {
    type: "approval.recorded",
    effectId: 5,
    outcome: { type: "approved", evidencePath: "/t3/approval-item.json" },
  });
const stop: FactoryEvent = { type: "stop" };

const runUpdated = (
  threadId: ThreadId,
  runId: RunId,
  status: OrchestrationV2RunStatus,
): OrchestrationV2DomainEvent =>
  ({
    type: "run.updated",
    threadId,
    runId,
    occurredAt: DateTime.makeUnsafe(at),
    payload: { id: runId, threadId, status },
  }) as unknown as OrchestrationV2DomainEvent;

const fakeThreads = (world: World) =>
  Layer.mock(FactoryThreadEffects.FactoryThreadEffects)({
    requireRoleModel,
    launchThread: () =>
      Effect.sync(() => world.calls.push("launch")).pipe(Effect.andThen(Effect.never)),
    sendFixCommitTurn: () => Effect.die("fix-commit turn not scripted"),
    runEnded: () => Effect.succeedNone,
    interruptRun: () => Effect.sync(() => void world.calls.push("interrupt")),
  });

const fakeVerify = (world: World) =>
  Layer.mock(FactoryVerifyRunner.FactoryVerifyRunner)({
    run: () =>
      Effect.sync(() => world.calls.push("verify")).pipe(
        Effect.andThen(Deferred.succeed(world.verifyStarted, undefined)),
        Effect.andThen(Effect.suspend(() => world.verify)),
      ),
  });

/** The event log: replays what was committed after `afterSequence`, then live events. */
const fakeEventSink = (
  world: World,
  live: PubSub.PubSub<OrchestrationV2StoredEvent>,
  tailSubscribed: Deferred.Deferred<void>,
) =>
  Layer.mock(EventSink.EventSinkV2)({
    latestSequence: () => Effect.sync(() => world.events.length),
    stream: (input) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(live);
          const highWater = world.events.length;
          const after = input?.afterSequence ?? 0;
          yield* Deferred.succeed(tailSubscribed, undefined);
          return Stream.concat(
            Stream.fromIterable(
              world.events.filter(({ sequence }) => sequence > after && sequence <= highWater),
            ),
            Stream.fromSubscription(subscription).pipe(
              Stream.filter(({ sequence }) => sequence > Math.max(highWater, after)),
            ),
          );
        }),
      ),
  });

const fakeProjections = (world: World) =>
  Layer.mock(ProjectionStore.ProjectionStoreV2)({
    getThreadRecords: ((
      threadId: ThreadId,
      _fields: unknown,
      filter?: { readonly runIds?: ReadonlyArray<RunId> },
    ) =>
      Effect.suspend(() => {
        const projected = world.projections.get(threadId);
        if (projected === undefined) {
          return Effect.fail(new ProjectionStore.ProjectionStoreThreadNotFoundError({ threadId }));
        }
        return Effect.succeed({
          thread: { id: threadId, deletedAt: projected.deleted ? DateTime.makeUnsafe(at) : null },
          runs: projected.runs.filter((run) => filter?.runIds?.includes(run.id) ?? true),
        });
      })) as unknown as ProjectionStore.ProjectionStoreV2["Service"]["getThreadRecords"],
  });

const setup = Effect.gen(function* () {
  const live = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
  const tailSubscribed = yield* Deferred.make<void>();
  const world: World = {
    projections: new Map(),
    events: [],
    calls: [],
    verifyStarted: yield* Deferred.make<void>(),
    verify: Effect.never,
  };
  const worker = FactoryWorker.layer.pipe(
    Layer.provide(Layer.mock(FactoryMainCheck.FactoryMainCheck)({})),
    Layer.provide(Layer.mock(FactoryBranchCleanup.FactoryBranchCleanup)({})),
    // Transition comments are posted in FactoryWorkComments.test.ts; none is posted here.
    Layer.provide(Layer.mock(FactoryWorkComments.FactoryWorkComments)({ post: () => Effect.void })),
    Layer.provide(fakeThreads(world)),
    Layer.provide(fakeVerify(world)),
    // No delivery here is reviewed, records an approval or opens its pull request.
    Layer.provide(Layer.mock(FactoryReview.FactoryReview)({})),
    Layer.provide(Layer.mock(FactoryChildren.FactoryChildren)({})),
    Layer.provide(Layer.mock(FactoryPlanning.FactoryPlanning)({})),
    Layer.provide(Layer.mock(FactoryRecord.FactoryRecord)({})),
    Layer.provide(Layer.mock(FactoryPullRequest.FactoryPullRequest)({})),
  );
  const layer = FactoryReactor.layer.pipe(
    Layer.provideMerge(worker),
    // No owner replies in a thread that asked them here (see FactoryDelivery.ownerReply).
    Layer.provide(
      Layer.mock(Factory.FactoryService.FactoryService)({
        answerInThread: () => Effect.undefined,
        retryUnreadableBases: Effect.void,
      }),
    ),
    Layer.provide(fakeEventSink(world, live, tailSubscribed)),
    Layer.provide(fakeProjections(world)),
    // No run here is cut by a restart.
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        restartContinuationPending: () => Effect.succeed(false),
        awaitRestartContinuation: () => Effect.void,
      }),
    ),
    Layer.provideMerge(FactorySettings.layer),
    Layer.provideMerge(Factory.layerPersistence),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-boot-" })),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );
  /** Appends the event to the log and publishes it, as EventSink does after a commit. */
  const commit = (event: OrchestrationV2DomainEvent) =>
    Effect.suspend(() => {
      const stored = { sequence: world.events.length + 1, commandId: null, event };
      world.events.push(stored);
      return PubSub.publish(live, stored);
    }).pipe(Effect.asVoid);
  return { world, layer, commit, tailSubscribed };
});

type Harness = Effect.Success<typeof setup>;

const withReactor = <A, E, R>(body: (harness: Harness) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const harness = yield* setup;
    return yield* body(harness).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

/** Stores the delivery as a previous server left it, with the stage attempt it had open. */
const seed = (
  f: Fixture,
  state: FactoryDeliveryState,
  attempt?: { readonly threadId: ThreadId; readonly runId: RunId },
) =>
  Effect.gen(function* () {
    const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
    yield* store.insert({ deliveryId: f.id, projectId, itemRef: f.item, state });
    if (state.stage !== null && state.awaiting !== null) {
      const runs = yield* FactoryStageRunStore.FactoryStageRunStore;
      yield* runs.append({ deliveryId: f.id, stage: state.stage, ...attempt });
    }
  });
const stateOf = (f: Fixture) =>
  Effect.flatMap(FactoryDeliveryStore.FactoryDeliveryStore, (store) => store.get(f.id)).pipe(
    Effect.map((delivery) => Option.getOrThrow(delivery).state),
  );
/** The delivery's row and stage attempts exactly as SQLite holds them. */
const rowsOf = (f: Fixture) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      delivery: yield* sql`SELECT * FROM fd_factory_deliveries WHERE delivery_id = ${f.id}`,
      attempts: yield* sql`SELECT * FROM fd_factory_stage_runs WHERE delivery_id = ${f.id}`,
    };
  });
const attemptsOf = (f: Fixture) =>
  Effect.flatMap(FactoryStageRunStore.FactoryStageRunStore, (runs) => runs.listByDelivery(f.id));

/** Starts the reactor and waits until the sweep, and every step and effect it fed, are done. */
const sweep = (harness: Harness) =>
  Effect.gen(function* () {
    const reactor = yield* FactoryReactor.FactoryReactor;
    yield* reactor.start;
    yield* Deferred.await(harness.tailSubscribed);
    yield* reactor.drain;
    yield* Effect.flatMap(FactoryWorker.FactoryWorker, (worker) => worker.drain);
  });
const drainAll = Effect.gen(function* () {
  yield* Effect.flatMap(FactoryReactor.FactoryReactor, (reactor) => reactor.drain);
  yield* Effect.flatMap(FactoryWorker.FactoryWorker, (worker) => worker.drain);
});

const project = (
  world: World,
  threadId: ThreadId,
  runs: ReadonlyArray<ProjectedRun>,
  deleted = false,
) => world.projections.set(threadId, { deleted, runs });

const ada = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];
const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.flatMap(GitVcsDriver.GitVcsDriver, (driver) =>
    driver.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 }),
  ).pipe(Effect.map((result) => result.stdout.trim()));
const commit = (cwd: string, subject: string) =>
  git(cwd, [...ada, "commit", "--no-verify", "--no-gpg-sign", "--allow-empty", "-m", subject]);

/** A delivery worktree whose author added one conforming commit after the task baseline. */
const settledWorktree = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-boot-wt-" });
  yield* git(cwd, ["init", "-b", branch]);
  yield* fileSystem.writeFileString(path.join(cwd, "README.md"), "root\n");
  yield* git(cwd, ["add", "README.md"]);
  yield* commit(cwd, "chore: root");
  const baseline = yield* git(cwd, ["rev-parse", "HEAD"]);
  yield* fileSystem.writeFileString(path.join(cwd, "export.ts"), "export const exported = true;\n");
  yield* git(cwd, ["add", "export.ts"]);
  yield* commit(cwd, "feat: add the export button");
  return { cwd, baseline };
});

describe("FactoryReactor boot sweep of stopping deliveries", () => {
  it.effect("stops a delivery whose reviewer run completed while down, as the tail would", () =>
    withReactor((harness) =>
      Effect.gen(function* () {
        const { world } = harness;
        // Both were stopping in review with an accepted review. One's run completed while no
        // server ran; the other's completes once the tail listens.
        const [down, live] = [fixture("down"), fixture("live")];
        for (const f of [down, live]) {
          yield* seed(f, fold(reviewed(f), stop), { threadId: f.reviewer, runId: f.reviewRun });
        }
        project(world, down.reviewer, [{ id: down.reviewRun, status: "completed" }]);
        project(world, live.reviewer, [{ id: live.reviewRun, status: "running" }]);
        const liveBefore = yield* rowsOf(live);
        yield* TestClock.adjust("1 minute");

        yield* sweep(harness);
        assert.deepStrictEqual(yield* rowsOf(live), liveBefore);

        project(world, live.reviewer, [{ id: live.reviewRun, status: "completed" }]);
        yield* harness.commit(runUpdated(live.reviewer, live.reviewRun, "completed"));
        yield* drainAll;

        for (const f of [down, live]) {
          const state = yield* stateOf(f);
          assert.deepStrictEqual(state, fold(reviewed(f), stop, finished(f.reviewer, f.reviewRun)));
          assert.strictEqual(state.status, "stopped");
          assert.strictEqual(state.checkpoint, "record");
          assert.isNull(state.awaiting);
          assert.deepStrictEqual(
            (yield* attemptsOf(f)).map(({ stage, outcome, evidencePath }) => ({
              stage,
              outcome,
              evidencePath,
            })),
            [{ stage: "review", outcome: "passed", evidencePath: "/t3/review-1.json" }],
          );
        }
        assert.deepStrictEqual(world.calls, []);
      }),
    ),
  );

  it.effect("takes a stopping author run that completed, then stops at verify once settled", () =>
    withReactor((harness) =>
      Effect.gen(function* () {
        const { world } = harness;
        const f = fixture("author");
        const worktree = yield* settledWorktree;
        yield* seed(f, fold(authoring(f, worktree.cwd, worktree.baseline), stop), {
          threadId: f.author,
          runId: f.authorRun,
        });
        project(world, f.author, [{ id: f.authorRun, status: "completed" }]);

        yield* sweep(harness);

        const state = yield* stateOf(f);
        assert.strictEqual(state.status, "stopped");
        assert.strictEqual(state.checkpoint, "verify");
        assert.strictEqual(state.stage, "author");
        assert.isNull(state.awaiting);
        assert.deepStrictEqual(state.receipts, []);
        // The settle check ran on the real branch; verify did not.
        assert.deepStrictEqual(world.calls, []);
        assert.deepStrictEqual(
          (yield* attemptsOf(f)).map(({ stage, outcome }) => [stage, outcome]),
          [["author", "passed"]],
        );
      }),
    ),
  );

  it.effect("blocks stopping deliveries whose run failed or thread vanished while down", () =>
    withReactor((harness) =>
      Effect.gen(function* () {
        const { world } = harness;
        const [failed, deleted, missing, running] = ["failed", "deleted", "missing", "running"].map(
          fixture,
        ) as [Fixture, Fixture, Fixture, Fixture];
        for (const f of [failed, deleted, missing, running]) {
          yield* seed(f, fold(authoring(f), stop), { threadId: f.author, runId: f.authorRun });
        }
        project(world, failed.author, [{ id: failed.authorRun, status: "failed" }]);
        project(world, deleted.author, [{ id: deleted.authorRun, status: "running" }], true);
        project(world, running.author, [{ id: running.authorRun, status: "running" }]);
        const runningBefore = yield* rowsOf(running);
        yield* TestClock.adjust("1 minute");

        yield* sweep(harness);

        // A failure blocks a stopping delivery as it would a running one.
        assert.deepStrictEqual((yield* stateOf(failed)).block, {
          reason: "run_ended",
          threadId: failed.author,
          runId: failed.authorRun,
          runStatus: "failed",
        });
        for (const f of [deleted, missing]) {
          const state = yield* stateOf(f);
          assert.strictEqual(state.status, "blocked");
          assert.deepStrictEqual(state.block, { reason: "thread_deleted", threadId: f.author });
        }
        assert.deepStrictEqual(yield* rowsOf(running), runningBefore);
        assert.deepStrictEqual(world.calls, []);
      }),
    ),
  );
});

describe("FactoryReactor restart continuations of stopping deliveries", () => {
  /**
   * Stopped while the author's run went on, then a shutdown cut that run and the relaunch carried
   * it on in a continuation: the sweep finds the delivery stopping, awaiting the cut run.
   */
  const restarted = (f: Fixture, worktree: { readonly cwd: string; readonly baseline: string }) =>
    Effect.gen(function* () {
      const continued = RunId.make(`${f.authorRun}-continued`);
      yield* seed(f, fold(authoring(f, worktree.cwd, worktree.baseline), stop), {
        threadId: f.author,
        runId: f.authorRun,
      });
      return continued;
    });
  const cut = (f: Fixture, continued: RunId, status: OrchestrationV2RunStatus) => [
    { id: f.authorRun, status: "cancelled" as const },
    { id: continued, status, restartContinuationOfRunId: f.authorRun },
  ];

  it.effect("awaits the continuation and stops at verify once it completes", () =>
    withReactor((harness) =>
      Effect.gen(function* () {
        const { world } = harness;
        const f = fixture("continued");
        const continued = yield* restarted(f, yield* settledWorktree);
        project(world, f.author, cut(f, continued, "running"));

        yield* sweep(harness);
        const awaiting = yield* stateOf(f);
        assert.strictEqual(awaiting.status, "stopping");
        assert.deepStrictEqual(awaiting.awaiting, {
          type: "run",
          threadId: f.author,
          runId: continued,
        });

        project(world, f.author, cut(f, continued, "completed"));
        yield* harness.commit(runUpdated(f.author, continued, "completed"));
        yield* drainAll;

        const state = yield* stateOf(f);
        assert.strictEqual(state.status, "stopped");
        assert.strictEqual(state.checkpoint, "verify");
        assert.isNull(state.awaiting);
        assert.isNull(state.block);
        assert.deepStrictEqual(
          (yield* attemptsOf(f)).map(({ stage, runId, outcome }) => [stage, runId, outcome]),
          [["author", continued, "passed"]],
        );
        assert.deepStrictEqual(world.calls, []);
      }),
    ),
  );

  it.effect("stops at verify when the continuation completed while down", () =>
    withReactor((harness) =>
      Effect.gen(function* () {
        const { world } = harness;
        const f = fixture("continued-down");
        const continued = yield* restarted(f, yield* settledWorktree);
        project(world, f.author, cut(f, continued, "completed"));

        yield* sweep(harness);

        const state = yield* stateOf(f);
        assert.strictEqual(state.status, "stopped");
        assert.strictEqual(state.checkpoint, "verify");
        assert.isNull(state.awaiting);
        assert.deepStrictEqual(world.calls, []);
      }),
    ),
  );

  it.effect.each(["failed", "cancelled"] as const)(
    "blocks with run_ended naming a %s continuation",
    (status) =>
      withReactor((harness) =>
        Effect.gen(function* () {
          const { world } = harness;
          const f = fixture(`continued-${status}`);
          const continued = yield* restarted(f, yield* settledWorktree);
          project(world, f.author, cut(f, continued, "running"));
          yield* sweep(harness);

          project(world, f.author, cut(f, continued, status));
          yield* harness.commit(runUpdated(f.author, continued, status));
          yield* drainAll;

          const state = yield* stateOf(f);
          assert.strictEqual(state.status, "blocked");
          assert.isNull(state.awaiting);
          assert.deepStrictEqual(state.block, {
            reason: "run_ended",
            threadId: f.author,
            runId: continued,
            runStatus: status,
          });
          assert.deepStrictEqual(world.calls, []);
        }),
      ),
  );
});

describe("FactoryReactor boot sweep of lost effects", () => {
  it.effect("runs a verify the restart lost again, leaving the delivery running", () =>
    withReactor((harness) =>
      Effect.gen(function* () {
        const { world } = harness;
        const f = fixture("verifying");
        const seeded = verifying(f);
        assert.deepStrictEqual(seeded.awaiting, {
          type: "effect",
          effect: { id: 3, type: "run_command", stage: "verify" },
        });
        yield* seed(f, seeded);

        const reactor = yield* FactoryReactor.FactoryReactor;
        yield* reactor.start;
        yield* Deferred.await(harness.tailSubscribed);
        yield* reactor.drain;
        yield* Deferred.await(world.verifyStarted);

        assert.deepStrictEqual(world.calls, ["verify"]);
        // Unchanged, as the same effect: it counts once, and another restart runs it again.
        assert.deepStrictEqual(yield* stateOf(f), seeded);
        const attempts = yield* attemptsOf(f);
        assert.strictEqual(attempts.length, 1);
        assert.strictEqual(attempts[0]?.outcome, null);
      }),
    ),
  );

  it.effect("takes the result of a verify it ran again and carries the delivery on", () =>
    withReactor((harness) =>
      Effect.gen(function* () {
        const { world } = harness;
        world.verify = Effect.succeed({ type: "receipt", receipt });
        const f = fixture("verifying");
        yield* seed(f, fold(verifying(f), stop));

        yield* sweep(harness);

        assert.deepStrictEqual(world.calls, ["verify"]);
        const state = yield* stateOf(f);
        assert.strictEqual(state.status, "stopped");
        assert.strictEqual(state.block, null);
        assert.strictEqual(state.effectsIssued, 3);
        const attempts = yield* attemptsOf(f);
        assert.strictEqual(attempts.length, 1);
        assert.strictEqual(attempts[0]?.outcome, "passed");
      }),
    ),
  );

  it.effect("blocks a verify run again that fails by itself, with its own failure", () =>
    withReactor((harness) =>
      Effect.gen(function* () {
        const { world } = harness;
        world.verify = Effect.die(new Error("verify broke"));
        const f = fixture("verifying");
        yield* seed(f, verifying(f));

        yield* sweep(harness);

        assert.deepStrictEqual(world.calls, ["verify"]);
        const state = yield* stateOf(f);
        assert.strictEqual(state.status, "blocked");
        assert.strictEqual(state.block?.reason, "effect_failed");
        assert.notInclude(
          state.block?.reason === "effect_failed" ? state.block.detail : "",
          "a server restart interrupted it",
        );
      }),
    ),
  );

  it.effect("blocks a delivery awaiting an effect not safe to repeat, re-running none", () =>
    withReactor((harness) =>
      Effect.gen(function* () {
        const { world } = harness;
        const [launching, opened] = ["launching", "opening"].map(fixture) as [Fixture, Fixture];
        yield* seed(launching, fold(queued, { type: "start" }));
        yield* seed(opened, opening(opened));

        yield* sweep(harness);

        const expected = [
          [
            launching,
            {
              id: 1,
              type: "launch_thread",
              role: "author",
              workspace: { type: "worktree", branch, baseRef: "main" },
            },
            "launch the author thread",
          ],
          [opened, { id: 6, type: "open_pr" }, "open the pull request"],
        ] as const;
        for (const [f, effect, what] of expected) {
          const state = yield* stateOf(f);
          assert.strictEqual(state.status, "blocked", f.id);
          assert.deepStrictEqual(state.block, {
            reason: "effect_failed",
            effect,
            detail: `Factory could not ${what}: a server restart interrupted it.`,
          });
          const [attempt] = yield* attemptsOf(f);
          assert.strictEqual(attempt?.outcome, "blocked");
        }
        assert.deepStrictEqual(world.calls, []);
      }),
    ),
  );
});

describe("FactoryReactor boot sweep of deliveries awaiting nothing", () => {
  it.effect("leaves queued, stopped, blocked and PR-open rows byte for byte", () =>
    withReactor((harness) =>
      Effect.gen(function* () {
        const { world } = harness;
        const [waiting, stopped, blocked, open] = ["queued", "stopped", "blocked", "open"].map(
          fixture,
        ) as [Fixture, Fixture, Fixture, Fixture];
        yield* seed(waiting, queued);
        yield* seed(
          stopped,
          fold(verifying(stopped), stop, {
            type: "command.finished",
            effectId: 3,
            outcome: { type: "receipt", receipt },
          }),
        );
        yield* seed(
          blocked,
          fold(authoring(blocked), finished(blocked.author, blocked.authorRun, "failed")),
        );
        yield* seed(
          open,
          fold(opening(open), {
            type: "pr.opened",
            effectId: 6,
            pullRequest: {
              number: 7,
              url: "https://github.com/acme/alpha/pull/7",
              headBranch: branch,
            },
          }),
        );
        const untouched = [waiting, stopped, blocked, open];
        // Their threads' runs all ended while no server ran; they still await nothing.
        for (const f of untouched) {
          project(world, f.author, [{ id: f.authorRun, status: "completed" }]);
          project(world, f.reviewer, [{ id: f.reviewRun, status: "completed" }]);
        }
        assert.deepStrictEqual(
          yield* Effect.forEach(untouched, (f) =>
            Effect.map(stateOf(f), (state) => [state.status, state.awaiting]),
          ),
          [
            ["queued", null],
            ["stopped", null],
            ["blocked", null],
            ["pr_open", null],
          ],
        );
        const before = yield* Effect.forEach(untouched, rowsOf);
        yield* TestClock.adjust("1 minute");

        yield* sweep(harness);

        assert.deepStrictEqual(yield* Effect.forEach(untouched, rowsOf), before);
        assert.deepStrictEqual(world.calls, []);
      }),
    ),
  );
});

describe("a restart while a delivery's workspace of several repositories is laid out", () => {
  /**
   * Stores a delivery in a project of `api` and `web` awaiting its author's launch, with what a
   * restart leaves once core's task folder made api's worktree and not yet web's: the thread
   * without a message or worktree, the folder recorded with no checkout, api's worktree on the
   * branch, and web without the branch.
   */
  const cutAfterFirstWorktree = (world: DeliveryHarness.World, branch: string) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const api = path.join(world.root, "api");
      const web = path.join(world.root, "web");
      const repositories = [
        { path: api, baseRef: "HEAD" },
        { path: web, baseRef: "HEAD" },
      ];
      const deliveryId = FactoryDeliveryId.make("delivery-cut-short");
      const state = advance(queuedDeliveryState({ branch, baseRef: "HEAD", repositories }), {
        type: "start",
      }).delivery;
      const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
      yield* store.insert({
        deliveryId,
        projectId: world.projectId,
        itemRef: world.itemRef,
        state,
      });
      const threadId = FactoryThreadEffects.launchThreadId(deliveryId, 1);
      yield* (yield* ThreadManagement.ThreadManagementService).dispatch({
        type: "thread.create",
        commandId: CommandId.make(`factory-launch:${deliveryId}:1`),
        threadId,
        projectId: world.projectId,
        title: `${world.itemKey}: ${world.itemTitle}`,
        modelSelection: { instanceId: DeliveryHarness.instanceId, model: "test-model" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch,
        worktreePath: null,
        createdBy: "system",
        creationSource: "server",
      });
      const taskFolders = yield* TaskFolders.TaskFolders;
      const plan = yield* taskFolders.plan({ projectId: world.projectId, repositories });
      if (plan === null) return assert.fail("The project lays out no workspace.");
      const { taskFolder } = yield* taskFolders.create({
        plan,
        branch,
        projectStart: { refName: "HEAD", baseRefName: "HEAD" },
        repositoryStarts: repositories,
        startFromOrigin: false,
        projectCommands: "permitted",
      });
      const webCheckout = taskFolder.repositories.find(
        ({ repositoryPath }) => repositoryPath === web,
      );
      if (webCheckout === undefined) return assert.fail("The workspace holds no web worktree.");
      yield* DeliveryHarness.git(web, ["worktree", "remove", "--force", webCheckout.worktreePath]);
      yield* DeliveryHarness.git(web, ["branch", "-D", branch]);
      // As `create` recorded the folder before any checkout.
      yield* (yield* TaskFolderStore.TaskFolderStore).put({ ...taskFolder, repositories: [] });
      return { deliveryId, threadId, api, web, folder: taskFolder };
    }).pipe(
      Effect.provide(Layer.merge(DeliveryHarness.realTaskFolders, TaskFolderStore.layer), {
        local: true,
      }),
      Effect.orDie,
    );

  it.live("completes the workspace on the delivery's branch, and the author runs once", () =>
    DeliveryHarness.withProject(
      DeliveryHarness.verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const factory = yield* Factory.FactoryService.FactoryService;
          const branch = "feature/cut-short";
          const cut = yield* cutAfterFirstWorktree(world, branch);
          const apiStart = (yield* DeliveryHarness.git(cut.api, ["rev-parse", "HEAD"])).trim();
          const webStart = (yield* DeliveryHarness.git(cut.web, ["rev-parse", "HEAD"])).trim();

          yield* world.boot(
            Effect.gen(function* () {
              // The boot sweep blocks the launch the restart interrupted, as for one repository.
              const blocked = yield* DeliveryHarness.stateOf(cut.deliveryId);
              assert.strictEqual(blocked.status, "blocked");
              assert.strictEqual(blocked.block?.reason, "effect_failed");

              yield* factory.resume(cut.deliveryId).pipe(Effect.orDie);
              const author = yield* world.launched(cut.deliveryId);

              // The same thread, in the folder the interrupted layout claimed, now whole.
              assert.strictEqual(author.threadId, cut.threadId);
              assert.strictEqual(author.worktreePath, cut.folder.projectPath);
              for (const [name, start] of [
                ["api", apiStart],
                ["web", webStart],
              ] as const) {
                const checkout = path.join(author.worktreePath, name);
                assert.strictEqual(
                  (yield* DeliveryHarness.git(checkout, ["branch", "--show-current"])).trim(),
                  branch,
                );
                assert.strictEqual(
                  (yield* DeliveryHarness.git(checkout, ["rev-parse", "HEAD"])).trim(),
                  start,
                );
              }
              const state = yield* DeliveryHarness.stateOf(cut.deliveryId);
              assert.strictEqual(state.worktreePath, author.worktreePath);
              assert.deepStrictEqual(state.repositories, [
                { path: cut.api, baseRef: "HEAD", baseline: apiStart },
                { path: cut.web, baseRef: "HEAD", baseline: webStart },
              ]);
              // One author turn, on one thread.
              const thread = yield* DeliveryHarness.threadProjection(cut.threadId).pipe(
                Effect.orDie,
              );
              assert.deepStrictEqual(
                thread.runs.map(({ id }) => id),
                [author.runId],
              );
              assert.deepStrictEqual(
                world.provider.started.map(({ runId }) => runId),
                [author.runId],
              );
            }),
          );
        }),
      { manualReactor: true, repositories: { names: ["api", "web"] } },
    ),
  );

  it.live("blocks naming the repository whose worktree cannot be made, starting no author", () =>
    DeliveryHarness.withProject(
      DeliveryHarness.verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const factory = yield* Factory.FactoryService.FactoryService;
          const branch = "feature/cut-short";
          const cut = yield* cutAfterFirstWorktree(world, branch);
          // Where web's worktree belongs, a checkout of web on another branch.
          const webPath = path.join(cut.folder.root, path.relative(cut.folder.anchor, cut.web));
          const fileSystem = yield* FileSystem.FileSystem;
          assert.isFalse(yield* fileSystem.exists(path.join(webPath, ".git")));
          yield* DeliveryHarness.git(cut.web, ["worktree", "add", "-b", "elsewhere", webPath]);

          yield* world.boot(
            Effect.gen(function* () {
              yield* factory.resume(cut.deliveryId).pipe(Effect.orDie);
              yield* DeliveryHarness.drainFactory;

              const state = yield* DeliveryHarness.stateOf(cut.deliveryId);
              assert.strictEqual(state.status, "blocked");
              const detail = state.block?.reason === "effect_failed" ? state.block.detail : "";
              assert.include(
                detail,
                `Factory could not prepare the workspace of thread ${cut.threadId}`,
              );
              assert.include(detail, `${webPath} is not on the branch ${branch}`);
              assert.deepStrictEqual(world.provider.started, []);
            }),
          );
        }),
      { manualReactor: true, repositories: { names: ["api", "web"] } },
    ),
  );
});
