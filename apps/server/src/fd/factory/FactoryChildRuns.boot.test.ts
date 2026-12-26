/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FactoryDeliveryId, FactoryPlan, type FactoryTaskId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { WorkService } from "../work-management/index.ts";
import * as FactoryChildren from "./FactoryChildren.ts";
import * as FactoryPlanning from "./FactoryPlanning.ts";
import * as FactoryPullRequest from "./FactoryPullRequest.ts";
import * as FactoryReactor from "./FactoryReactor.ts";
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
import * as FactoryTaskStore from "./persistence/FactoryTaskStore.ts";
import { advance } from "./pipeline/engine.ts";
import {
  type FactoryDeliveryState,
  type FactoryEvent,
  type FactoryWorkspace,
  queuedDeliveryState,
} from "./pipeline/state.ts";
import * as FactoryVerifyRunner from "./verify/FactoryVerifyRunner.ts";
import { requireRoleModel } from "./testkit/roleModel.ts";

/**
 * A parent's children across server processes. Each `boot` is one process over the real engine and
 * the test's in-memory SQLite; threads are faked and every run they report is still going. Tests
 * seed a child's start, approval or cancel its parent was never told of. Nothing sleeps: each boot
 * drains its sweep and what it set off.
 */

const projectId = ProjectId.make("project-alpha");
const sourceId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const parentId = FactoryDeliveryId.make("delivery-parent");
const planner = ThreadId.make("thread-planner");
const planRun = RunId.make("run-plan");
const defaultWorktree = "/worktrees/fd-parent";
const branch = "work/fd-parent";
/** Where the planner's launch created the parent's branch. */
const branchStart = "a".repeat(40);
/** The commit the first task was approved for. */
const firstApproved = "c".repeat(40);
/** The worktree's HEAD as a launch reads it, which a child's assigned baseline outranks. */
const launchHead = "f".repeat(40);

const plan = Schema.decodeUnknownSync(FactoryPlan)({
  tasks: ["export-csv", "export-header", "export-totals"].map((id) => ({
    id,
    title: `Task ${id}`,
    kind: "feature",
    summary: "Change the export.",
    acceptance: ["The export changes."],
    testPlan: [{ criterion: 1, check: "Export a table.", paths: [] }],
    likelyPaths: ["src/export.ts"],
    risk: "normal",
  })),
});
const taskIds = plan.tasks.map(({ id }) => id) as unknown as readonly [
  FactoryTaskId,
  FactoryTaskId,
  FactoryTaskId,
];
const children = taskIds.map((taskId) => FactoryChildren.childDeliveryId(parentId, taskId)) as [
  FactoryDeliveryId,
  FactoryDeliveryId,
  FactoryDeliveryId,
];
const [first, second, third] = children;

/** What the fakes saw. */
interface World {
  /** Every thread launch the worker asked for. */
  readonly launches: Array<{
    readonly deliveryId: FactoryDeliveryId;
    readonly role: string;
    readonly workspace: FactoryWorkspace;
  }>;
  /** Every run or thread a cancelled delivery asked to stop. */
  readonly interrupts: Array<{
    readonly deliveryId: FactoryDeliveryId;
    readonly threadId: ThreadId;
    readonly runId?: RunId;
  }>;
  /**
   * Runs live on threads Factory launched as a server starts, and whether each carries on a turn
   * Factory sent (or the owner's own).
   */
  readonly liveRuns: Array<{
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly factoryTurn: boolean;
  }>;
}

/** The thread and first run a delivery's launch effect makes here, its thread as Factory names it. */
const launched = (deliveryId: FactoryDeliveryId, effectId: number) => ({
  threadId: FactoryThreadEffects.launchThreadId(deliveryId, effectId),
  runId: RunId.make(`run-${deliveryId}-${effectId}`),
});

/** Launches report a thread whose first run goes on; every thread is there. */
const fakeThreads = (world: World) =>
  Layer.mock(FactoryThreadEffects.FactoryThreadEffects)({
    requireRoleModel,
    launchThread: (delivery, effect) =>
      Effect.sync(() => {
        world.launches.push({
          deliveryId: delivery.deliveryId,
          role: effect.role,
          workspace: effect.workspace,
        });
        return {
          ...launched(delivery.deliveryId, effect.id),
          worktreePath: delivery.state.worktreePath,
          baseline: launchHead,
        };
      }),
    threadState: () => Effect.succeed("present" as const),
    launchedLiveRuns: Effect.sync(() =>
      world.liveRuns.map(({ threadId, runId }) => ({ threadId, runId })),
    ),
    carriesFactoryTurn: (threadId, runId) =>
      Effect.sync(
        () =>
          world.liveRuns.find((run) => run.threadId === threadId && run.runId === runId)
            ?.factoryTurn ?? false,
      ),
    runEnded: () => Effect.succeedNone,
    interruptRun: (delivery, run) =>
      Effect.sync(() => void world.interrupts.push({ deliveryId: delivery.deliveryId, ...run })),
  });

/** An empty event log, and every run a delivery awaits still going. */
const fakeOrchestration = Layer.mergeAll(
  // No run here is cut by a restart.
  Layer.mock(Orchestrator.OrchestratorV2)({
    restartContinuationPending: () => Effect.succeed(false),
    awaitRestartContinuation: () => Effect.void,
  }),
  Layer.mock(EventSink.EventSinkV2)({
    latestSequence: () => Effect.succeed(0),
    stream: () => Stream.empty,
  }),
  Layer.mock(ProjectionStore.ProjectionStoreV2)({
    getThreadRecords: ((
      threadId: ThreadId,
      _fields: unknown,
      filter?: { readonly runIds?: ReadonlyArray<RunId> },
    ) =>
      Effect.succeed({
        thread: { id: threadId, deletedAt: null },
        runs: (filter?.runIds ?? []).map((id) => ({ id, status: "running" })),
      })) as unknown as ProjectionStore.ProjectionStoreV2["Service"]["getThreadRecords"],
  }),
);

/** What outlives a server process: the database, git and the fakes. */
const baseLayer = (world: World) =>
  Layer.mergeAll(
    fakeThreads(world),
    fakeOrchestration,
    Layer.mock(WorkService.WorkService)({}),
    Layer.mock(FactoryChildren.FactoryChildren)({}),
    Layer.mock(FactoryPlanning.FactoryPlanning)({}),
    Layer.mock(FactoryReview.FactoryReview)({}),
    Layer.mock(FactoryRecord.FactoryRecord)({}),
    Layer.mock(FactoryPullRequest.FactoryPullRequest)({}),
    Layer.mock(FactoryVerifyRunner.FactoryVerifyRunner)({}),
    Layer.mock(FactoryWorkComments.FactoryWorkComments)({ post: () => Effect.void }),
    Layer.mock(ProjectStore.ProjectStoreV2)({}),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
  ).pipe(
    Layer.provideMerge(Factory.layerPersistence),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(GitVcsDriver.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-child-boot-" })),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );

/** One server process: its own reactor, service and worker. */
const serverLayer = FactoryReactor.layer.pipe(
  Layer.provideMerge(FactoryService.layer),
  Layer.provideMerge(
    FactoryWorker.layer.pipe(
      Layer.provide(Layer.mock(FactoryMainCheck.FactoryMainCheck)({})),
      Layer.provide(Layer.mock(FactoryBranchCleanup.FactoryBranchCleanup)({})),
    ),
  ),
  Layer.provideMerge(FactorySettings.layer),
);

const withWorld = <A, E, R>(body: (world: World) => Effect.Effect<A, E, R>) => {
  const world: World = { launches: [], interrupts: [], liveRuns: [] };
  return body(world).pipe(Effect.provide(baseLayer(world)), Effect.scoped);
};

const drain = Effect.flatMap(FactoryWorker.FactoryWorker, (worker) => worker.drain);

/**
 * Runs `body` in a new server process over the test's database, after its boot sweep, and drains
 * what it set off before the process ends.
 */
const boot = <A, E, R>(body: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const reactor = yield* FactoryReactor.FactoryReactor;
    yield* reactor.start;
    yield* reactor.drain;
    yield* drain;
    const result = yield* body;
    yield* drain;
    return result;
  }).pipe(Effect.scoped, Effect.provide(serverLayer));

/** A server process that only runs its boot sweep and what that set off. */
const sweep = boot(Effect.void);

const service = FactoryService.FactoryService;

const fold = (state: FactoryDeliveryState, events: ReadonlyArray<FactoryEvent>) =>
  events.reduce((current, event) => advance(current, event).delivery, state);

/**
 * A parent whose plan (its first `taskCount` tasks) its owner approved and whose children exist,
 * awaiting the start of the first (effect 3), on `worktreePath`.
 */
const awaitingFirstStart = (worktreePath = defaultWorktree, taskCount = plan.tasks.length) =>
  fold(queuedDeliveryState({ kind: "parent", branch, baseRef: "HEAD" }), [
    { type: "start" },
    {
      type: "thread.launched",
      effectId: 1,
      threadId: planner,
      runId: planRun,
      worktreePath,
      baseline: branchStart,
    },
    {
      type: "plan.submitted",
      round: 1,
      threadId: planner,
      runId: planRun,
      judgment: {
        type: "accepted",
        plan: {
          ...plan,
          tasks: plan.tasks.slice(0, taskCount),
          source: "mcp",
          evidencePath: "/t3/userdata/fd-factory/plan.json",
        },
      },
    },
    { type: "run.finished", threadId: planner, runId: planRun, status: "completed" },
    { type: "plan.approved" },
    { type: "children.created", effectId: 2, children: children.slice(0, taskCount) },
  ]);
const startedFirst: FactoryEvent = { type: "child.started", effectId: 3 };

const queuedChild = (worktreePath = defaultWorktree) =>
  queuedDeliveryState({ kind: "child", branch, baseRef: "HEAD", worktreePath });
/** A child its parent started from `baseline`, whose author's first run goes on. */
const runningChild = (
  deliveryId: FactoryDeliveryId,
  baseline: string,
  worktreePath = defaultWorktree,
) =>
  fold(queuedChild(worktreePath), [
    { type: "start", baseline },
    {
      type: "thread.launched",
      effectId: 1,
      ...launched(deliveryId, 1),
      worktreePath,
      baseline: launchHead,
    },
  ]);
const approvedChild = (baseline: string, worktreePath = defaultWorktree): FactoryDeliveryState => ({
  ...queuedChild(worktreePath),
  status: "approved",
  stage: "record",
  baseline,
});

/**
 * Stores the parent and a task for each child given, the first approved for `firstApproved` when
 * `firstTaskApproved`, and each child in the state given.
 */
const seed = (input: {
  readonly parent: FactoryDeliveryState;
  readonly children: ReadonlyArray<FactoryDeliveryState>;
  readonly firstTaskApproved: boolean;
}) =>
  Effect.gen(function* () {
    const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
    const tasks = yield* FactoryTaskStore.FactoryTaskStore;
    const stageRuns = yield* FactoryStageRunStore.FactoryStageRunStore;
    const itemRef = (itemId: string) => ({ sourceId, itemId: WorkItemId.make(itemId) });
    yield* deliveries.insert({
      deliveryId: parentId,
      projectId,
      itemRef: itemRef("fd-parent"),
      state: input.parent,
    });
    if (input.parent.status !== "cancelled") {
      yield* stageRuns.append({ deliveryId: parentId, stage: "author" });
    }
    for (const [index, task] of plan.tasks.slice(0, input.children.length).entries()) {
      yield* tasks.insert({ deliveryId: parentId, taskId: task.id, plan: task });
      yield* tasks.setChildItem({
        deliveryId: parentId,
        taskId: task.id,
        itemId: WorkItemId.make(`fd-child-${index + 1}`),
      });
    }
    if (input.firstTaskApproved) {
      yield* tasks.setLastReviewedSha({
        deliveryId: parentId,
        taskId: taskIds[0],
        sha: firstApproved,
      });
    }
    for (const [index, state] of input.children.entries()) {
      const deliveryId = children[index]!;
      yield* deliveries.insert({
        deliveryId,
        projectId,
        itemRef: itemRef(`fd-child-${index + 1}`),
        parentId,
        state,
      });
      if (state.awaiting?.type === "run") {
        yield* stageRuns.append({
          deliveryId,
          stage: "author",
          threadId: state.awaiting.threadId,
          runId: state.awaiting.runId,
        });
      }
    }
  });

const stateOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryDeliveryStore.FactoryDeliveryStore, (store) => store.get(deliveryId)).pipe(
    Effect.map((delivery) => Option.getOrThrow(delivery).state),
  );

/** Every Factory row exactly as SQLite holds it. */
const rows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    deliveries: yield* sql`SELECT * FROM fd_factory_deliveries ORDER BY delivery_id`,
    tasks: yield* sql`SELECT * FROM fd_factory_tasks ORDER BY delivery_id, position`,
    attempts: yield* sql`SELECT * FROM fd_factory_stage_runs ORDER BY delivery_id, attempt`,
  };
});

/** The second child's author launch, on the parent's worktree. */
const secondLaunch = {
  deliveryId: second,
  role: "author",
  workspace: { type: "existing_worktree", worktreePath: defaultWorktree },
} as const;

/** The second child, started from the commit the first task was approved for. */
const assertSecondStarted = Effect.gen(function* () {
  const parent = yield* stateOf(parentId);
  assert.strictEqual(parent.status, "running");
  assert.deepStrictEqual(parent.approvedChildren, [first]);
  assert.deepStrictEqual(parent.awaiting, { type: "child", deliveryId: second });
  const started = yield* stateOf(second);
  assert.strictEqual(started.status, "running");
  assert.strictEqual(started.baseline, firstApproved);
  assert.deepStrictEqual(started.awaiting, { type: "run", ...launched(second, 1) });
  assert.strictEqual((yield* stateOf(third)).status, "queued");
});

describe("a parent's child approval across restarts", () => {
  it.effect("hands on an approval stored after the start, once, starting the next child once", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* seed({
          parent: fold(awaitingFirstStart(), [startedFirst]),
          children: [approvedChild(branchStart), queuedChild(), queuedChild()],
          firstTaskApproved: true,
        });
        const firstBefore = yield* stateOf(first);

        yield* sweep;
        yield* assertSecondStarted;
        assert.deepStrictEqual(world.launches, [secondLaunch]);
        assert.deepStrictEqual(yield* stateOf(first), firstBefore);

        // The next server finds nothing to hand on and starts nothing more.
        const before = yield* rows;
        yield* sweep;
        assert.deepStrictEqual(yield* rows, before);
        assert.deepStrictEqual(world.launches, [secondLaunch]);
      }),
    ),
  );

  it.effect("takes a child's start stored before its parent heard of it, then its approval", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        // The first child started, ran and was approved; the server stopped before its parent
        // stored the start's result, so the parent still awaits the start.
        yield* seed({
          parent: awaitingFirstStart(),
          children: [approvedChild(branchStart), queuedChild(), queuedChild()],
          firstTaskApproved: true,
        });

        yield* sweep;
        yield* assertSecondStarted;
        assert.deepStrictEqual(world.launches, [secondLaunch]);
        assert.isNull((yield* stateOf(parentId)).block);

        const before = yield* rows;
        yield* sweep;
        assert.deepStrictEqual(yield* rows, before);
        assert.deepStrictEqual(world.launches, [secondLaunch]);
      }),
    ),
  );

  it.effect("takes a running child's stored start, and waits for that child", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* seed({
          parent: awaitingFirstStart(),
          children: [runningChild(first, branchStart), queuedChild(), queuedChild()],
          firstTaskApproved: false,
        });

        yield* sweep;
        const parent = yield* stateOf(parentId);
        assert.strictEqual(parent.status, "running");
        assert.deepStrictEqual(parent.awaiting, { type: "child", deliveryId: first });
        assert.deepStrictEqual(parent.approvedChildren, []);
        assert.deepStrictEqual(world.launches, []);

        const before = yield* rows;
        yield* sweep;
        assert.deepStrictEqual(yield* rows, before);
      }),
    ),
  );

  it.effect("blocks a parent whose child's start the restart lost before it was stored", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* seed({
          parent: awaitingFirstStart(),
          children: [queuedChild(), queuedChild(), queuedChild()],
          firstTaskApproved: false,
        });

        yield* sweep;
        const blocked = yield* stateOf(parentId);
        assert.strictEqual(blocked.status, "blocked");
        assert.deepStrictEqual(blocked.block, {
          reason: "effect_failed",
          effect: { id: 3, type: "start_child", child: first },
          detail: "Factory could not start the child delivery: a server restart interrupted it.",
        });
        assert.strictEqual((yield* stateOf(first)).status, "queued");
        assert.deepStrictEqual(world.launches, []);
      }),
    ),
  );

  it.effect("takes an approval stored before the parent heard of the child's start, live", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        // The parent blocked on its first child's start while the child went on to approval.
        yield* seed({
          parent: fold(awaitingFirstStart(), [
            { type: "effect.failed", effectId: 3, detail: "Factory could not start it." },
          ]),
          children: [approvedChild(branchStart), queuedChild(), queuedChild()],
          firstTaskApproved: true,
        });

        // Resumed, it issues that start again, finds the child approved, and goes on.
        yield* boot(Effect.flatMap(service, (factory) => factory.resume(parentId)));
        yield* assertSecondStarted;
        assert.deepStrictEqual(world.launches, [secondLaunch]);

        const before = yield* rows;
        yield* sweep;
        assert.deepStrictEqual(yield* rows, before);
      }),
    ),
  );
});

/** A repository whose branch a worktree created, with commits on it since. */
const legacyCheckout = (options: { readonly reflog: boolean }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = (cwd: string, args: ReadonlyArray<string>) =>
      Effect.flatMap(GitVcsDriver.GitVcsDriver, (driver) =>
        driver.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 }),
      ).pipe(Effect.map((result) => result.stdout.trim()));
    const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];
    const commit = (cwd: string, subject: string) =>
      git(cwd, [
        ...identity,
        "commit",
        "--no-verify",
        "--no-gpg-sign",
        "--allow-empty",
        "-m",
        subject,
      ]);
    const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-legacy-" });
    const root = path.join(parent, "alpha");
    const worktreePath = path.join(parent, "worktree");
    yield* fileSystem.makeDirectory(root);
    yield* git(root, ["init", "-b", "main"]);
    yield* commit(root, "chore: initial commit");
    const start = yield* git(root, ["rev-parse", "HEAD"]);
    yield* git(root, [
      ...(options.reflog ? [] : ["-c", "core.logAllRefUpdates=false"]),
      "worktree",
      "add",
      "-b",
      branch,
      worktreePath,
      "HEAD",
    ]);
    // Committed on the branch while the plan waited at the gate.
    yield* commit(worktreePath, "docs: note the CSV format");
    const head = yield* git(worktreePath, ["rev-parse", "HEAD"]);
    return { worktreePath, start, head };
  });

/**
 * A parent an earlier server stored without its branch start, blocked where it could not start
 * its first child yet, its children queued on `worktreePath`.
 */
const legacyParent = (worktreePath: string): FactoryDeliveryState => ({
  ...fold(awaitingFirstStart(worktreePath), [
    {
      type: "effect.failed",
      effectId: 3,
      detail: "Factory could not start the child delivery (FactoryChildStartUnsupportedError).",
    },
  ]),
  baseline: null,
});

describe("a parent stored before its branch start was recorded", () => {
  it.effect("starts its first child where its branch started, and records it", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const checkout = yield* legacyCheckout({ reflog: true });
        assert.notStrictEqual(checkout.head, checkout.start);
        const queued = queuedChild(checkout.worktreePath);
        yield* seed({
          parent: legacyParent(checkout.worktreePath),
          children: [queued, queued, queued],
          firstTaskApproved: false,
        });

        yield* boot(Effect.flatMap(service, (factory) => factory.resume(parentId)));

        // Not the HEAD the child found: the commit made on the branch since is the child's to
        // settle and review.
        const child = yield* stateOf(first);
        assert.strictEqual(child.status, "running");
        assert.strictEqual(child.baseline, checkout.start);
        const parent = yield* stateOf(parentId);
        assert.strictEqual(parent.baseline, checkout.start);
        assert.deepStrictEqual(parent.awaiting, { type: "child", deliveryId: first });
        assert.deepStrictEqual(world.launches, [
          {
            deliveryId: first,
            role: "author",
            workspace: { type: "existing_worktree", worktreePath: checkout.worktreePath },
          },
        ]);
      }),
    ),
  );

  it.effect("refuses to start its first child when its branch's reflog lost the start", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const checkout = yield* legacyCheckout({ reflog: false });
        const queued = queuedChild(checkout.worktreePath);
        yield* seed({
          parent: legacyParent(checkout.worktreePath),
          children: [queued, queued, queued],
          firstTaskApproved: false,
        });

        yield* boot(Effect.flatMap(service, (factory) => factory.resume(parentId)));

        const parent = yield* stateOf(parentId);
        assert.strictEqual(parent.status, "blocked");
        assert.deepStrictEqual(parent.block, {
          reason: "effect_failed",
          effect: { id: 4, type: "start_child", child: first },
          detail: childStartRefused(first, "no_baseline"),
        });
        assert.isNull(parent.baseline);
        // Nothing started: no child took the worktree's HEAD for where the branch started.
        assert.deepStrictEqual(yield* stateOf(first), queued);
        assert.deepStrictEqual(world.launches, []);
      }),
    ),
  );
});

/**
 * How an earlier server could have started a stored-before parent's first child: from HEAD at its
 * launch, after a commit on the branch (`elsewhere`), or where the branch started.
 */
/** The block a child start refused for not knowing, or not matching, where the branch started. */
const childStartRefused = (child: string, reason: "no_baseline" | "baseline_mismatch") =>
  reason === "no_baseline"
    ? `Factory could not start the child delivery. Factory cannot tell which commit child delivery ${child} starts from.`
    : `Factory could not start the child delivery. The first child of child delivery ${child}'s parent started from a commit other than where the parent's branch started.`;

const startedFirstChild = [
  { started: "elsewhere", atBranchStart: false },
  { started: "where its branch started", atBranchStart: true },
] as const;

describe("a parent stored before its branch start was recorded, its first child started", () => {
  it.effect.each(startedFirstChild)(
    "takes on resume a first child started $started only from the branch start",
    ({ atBranchStart }) =>
      withWorld((world) =>
        Effect.gen(function* () {
          const checkout = yield* legacyCheckout({ reflog: true });
          const startedFrom = atBranchStart ? checkout.start : checkout.head;
          const queued = queuedChild(checkout.worktreePath);
          yield* seed({
            parent: legacyParent(checkout.worktreePath),
            children: [runningChild(first, startedFrom, checkout.worktreePath), queued, queued],
            firstTaskApproved: false,
          });
          const running = yield* stateOf(first);

          yield* boot(Effect.flatMap(service, (factory) => factory.resume(parentId)));

          const parent = yield* stateOf(parentId);
          if (atBranchStart) {
            assert.strictEqual(parent.status, "running");
            assert.strictEqual(parent.baseline, checkout.start);
            assert.deepStrictEqual(parent.awaiting, { type: "child", deliveryId: first });
          } else {
            // Its review missed the commit before its start: the parent blocks rather than take
            // that start, or record it as where the branch started.
            assert.strictEqual(parent.status, "blocked");
            assert.deepStrictEqual(parent.block, {
              reason: "effect_failed",
              effect: { id: 4, type: "start_child", child: first },
              detail: childStartRefused(first, "baseline_mismatch"),
            });
            assert.isNull(parent.baseline);
          }
          assert.deepStrictEqual(yield* stateOf(first), running);
          assert.deepStrictEqual(world.launches, []);
        }),
      ),
  );

  it.effect.each(startedFirstChild)(
    "takes at boot a lost start of a first child started $started only from the branch start",
    ({ atBranchStart }) =>
      withWorld((world) =>
        Effect.gen(function* () {
          const checkout = yield* legacyCheckout({ reflog: true });
          const startedFrom = atBranchStart ? checkout.start : checkout.head;
          const queued = queuedChild(checkout.worktreePath);
          // The child's start was stored, and the parent's result of it was lost.
          yield* seed({
            parent: { ...awaitingFirstStart(checkout.worktreePath), baseline: null },
            children: [runningChild(first, startedFrom, checkout.worktreePath), queued, queued],
            firstTaskApproved: false,
          });

          yield* sweep;

          const parent = yield* stateOf(parentId);
          if (atBranchStart) {
            assert.deepStrictEqual(parent.awaiting, { type: "child", deliveryId: first });
            assert.strictEqual(parent.baseline, checkout.start);
          } else {
            assert.deepStrictEqual(parent.block, {
              reason: "effect_failed",
              effect: { id: 3, type: "start_child", child: first },
              detail: childStartRefused(first, "baseline_mismatch"),
            });
            assert.isNull(parent.baseline);
          }
          assert.deepStrictEqual(world.launches, []);

          const before = yield* rows;
          yield* sweep;
          assert.deepStrictEqual(yield* rows, before);
        }),
      ),
  );
});

/**
 * How a stored-before parent's first child stands when the parent is to take its approval: started
 * where the branch started, or from a later commit, or where it started while the branch's reflog
 * no longer records its creation.
 */
const approvalHandOffs = [
  { taskCount: 1, case: "where its branch started", reflog: true, atBranchStart: true },
  { taskCount: 1, case: "from a later commit", reflog: true, atBranchStart: false },
  { taskCount: 1, case: "with its branch's creation lost", reflog: false, atBranchStart: true },
  { taskCount: 3, case: "where its branch started", reflog: true, atBranchStart: true },
  { taskCount: 3, case: "from a later commit", reflog: true, atBranchStart: false },
  { taskCount: 3, case: "with its branch's creation lost", reflog: false, atBranchStart: true },
] as const;

describe("a stored-before parent taking its first child's approval at boot", () => {
  it.effect.each(approvalHandOffs)(
    "of $taskCount children takes it only with its branch start established, child $case",
    ({ taskCount, reflog, atBranchStart }) =>
      withWorld((world) =>
        Effect.gen(function* () {
          const checkout = yield* legacyCheckout({ reflog });
          const startedFrom = atBranchStart ? checkout.start : checkout.head;
          const queued = queuedChild(checkout.worktreePath);
          const approved = approvedChild(startedFrom, checkout.worktreePath);
          // The parent took the first child's start without recording where its branch started,
          // and the child was approved while no server handed the approval on.
          yield* seed({
            parent: {
              ...fold(awaitingFirstStart(checkout.worktreePath, taskCount), [startedFirst]),
              baseline: null,
            },
            children: [approved, queued, queued].slice(0, taskCount),
            firstTaskApproved: true,
          });

          yield* sweep;

          const parent = yield* stateOf(parentId);
          const taken = reflog && atBranchStart;
          if (taken) {
            // It took the child's start again, which records where its branch started, then the
            // approval.
            assert.strictEqual(parent.baseline, checkout.start);
            assert.deepStrictEqual(parent.approvedChildren, [first]);
            if (taskCount === 1) {
              // It leaves its only child for integrate, which verifies the whole branch first.
              assert.strictEqual(parent.stage, "verify");
              assert.notStrictEqual(parent.awaiting?.type, "child");
              assert.deepStrictEqual(world.launches, []);
            } else {
              assert.deepStrictEqual(parent.awaiting, { type: "child", deliveryId: second });
              assert.strictEqual((yield* stateOf(second)).baseline, firstApproved);
              assert.deepStrictEqual(
                world.launches.map(({ deliveryId }) => deliveryId),
                [second],
              );
            }
          } else {
            // Without that start, the approval is not taken: the parent blocks before its next
            // child or the stage after its children.
            assert.strictEqual(parent.status, "blocked");
            assert.deepStrictEqual(parent.block, {
              reason: "effect_failed",
              effect: { id: 4, type: "start_child", child: first },
              detail: childStartRefused(first, reflog ? "baseline_mismatch" : "no_baseline"),
            });
            assert.deepStrictEqual(parent.approvedChildren, []);
            assert.isNull(parent.baseline);
            assert.strictEqual(parent.stage, "author");
            if (taskCount === 3) assert.deepStrictEqual(yield* stateOf(second), queued);
            assert.deepStrictEqual(world.launches, []);
          }
          assert.deepStrictEqual(yield* stateOf(first), approved);

          const before = yield* rows;
          yield* sweep;
          assert.deepStrictEqual(yield* rows, before);
        }),
      ),
  );
});

describe("a cancellation a restart cut short", () => {
  it.effect("cancels the unfinished children of a cancelled parent, stopping their runs", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        // The parent's cancel was stored; its children's were not.
        const waiting = fold(awaitingFirstStart(), [
          startedFirst,
          { type: "child.approved", deliveryId: first },
          { type: "child.started", effectId: 4 },
        ]);
        yield* seed({
          parent: advance(waiting, { type: "cancel" }).delivery,
          children: [
            approvedChild(branchStart),
            runningChild(second, firstApproved),
            queuedChild(),
          ],
          firstTaskApproved: true,
        });
        const approved = yield* stateOf(first);

        yield* sweep;

        assert.strictEqual((yield* stateOf(parentId)).status, "cancelled");
        // The approved child ends too, freeing its item, with its approval kept.
        assert.deepStrictEqual(yield* stateOf(first), { ...approved, status: "cancelled" });
        for (const childId of [second, third]) {
          const child = yield* stateOf(childId);
          assert.strictEqual(child.status, "cancelled");
          assert.isNull(child.awaiting);
        }
        // The running child's author was asked to stop its run; nothing was launched.
        assert.deepStrictEqual(world.interrupts, [{ deliveryId: second, ...launched(second, 1) }]);
        assert.deepStrictEqual(world.launches, []);

        const before = yield* rows;
        yield* sweep;
        assert.deepStrictEqual(yield* rows, before);
        assert.strictEqual(world.interrupts.length, 1);
      }),
    ),
  );

  it.effect("cancels the parent and siblings of a child cancelled on its own", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        // The second child's cancel was stored; its parent's was not.
        const running = runningChild(second, firstApproved);
        yield* seed({
          parent: fold(awaitingFirstStart(), [
            startedFirst,
            { type: "child.approved", deliveryId: first },
            { type: "child.started", effectId: 4 },
          ]),
          children: [
            approvedChild(branchStart),
            advance(running, { type: "cancel" }).delivery,
            queuedChild(),
          ],
          firstTaskApproved: true,
        });
        const approved = yield* stateOf(first);

        yield* sweep;

        const parent = yield* stateOf(parentId);
        assert.strictEqual(parent.status, "cancelled");
        assert.isNull(parent.awaiting);
        assert.strictEqual((yield* stateOf(third)).status, "cancelled");
        assert.strictEqual((yield* stateOf(second)).status, "cancelled");
        assert.deepStrictEqual(yield* stateOf(first), { ...approved, status: "cancelled" });
        // The first task's approval stays.
        const tasks = yield* Effect.flatMap(FactoryTaskStore.FactoryTaskStore, (store) =>
          store.listByDelivery(parentId),
        );
        assert.strictEqual(tasks[0]?.lastReviewedSha, firstApproved);
        // The parent's planner was asked to stop whatever it ran; nothing was launched.
        assert.deepStrictEqual(world.interrupts, [{ deliveryId: parentId, threadId: planner }]);
        assert.deepStrictEqual(world.launches, []);

        const before = yield* rows;
        yield* sweep;
        assert.deepStrictEqual(yield* rows, before);
      }),
    ),
  );

  it.effect.each([
    { shape: "with its parent", parentCancelled: true },
    { shape: "on its own", parentCancelled: false },
  ])(
    "stops the turn a restart carried on for a child cancelled $shape before its interrupt",
    ({ parentCancelled }) =>
      withWorld((world) =>
        Effect.gen(function* () {
          // The cancels were stored and the server stopped before any interrupt was sent; core's
          // restart continuation carried the child's author turn on in a new run.
          const waiting = fold(awaitingFirstStart(), [
            startedFirst,
            { type: "child.approved", deliveryId: first },
            { type: "child.started", effectId: 4 },
          ]);
          const cancel = (state: FactoryDeliveryState) =>
            advance(state, { type: "cancel" }).delivery;
          yield* seed({
            parent: parentCancelled ? cancel(waiting) : waiting,
            children: [
              approvedChild(branchStart),
              cancel(runningChild(second, firstApproved)),
              parentCancelled ? cancel(queuedChild()) : queuedChild(),
            ],
            firstTaskApproved: true,
          });
          const author = launched(second, 1);
          const continued = RunId.make("run-continued-after-restart");
          world.liveRuns.push({ threadId: author.threadId, runId: continued, factoryTurn: true });
          // A Factory turn live on the approved child's thread stops too: the child ends with its
          // parent.
          const approved = launched(first, 1);
          world.liveRuns.push({
            threadId: approved.threadId,
            runId: approved.runId,
            factoryTurn: true,
          });

          yield* sweep;

          assert.deepStrictEqual(
            world.interrupts.filter(({ deliveryId }) => deliveryId === second),
            [{ deliveryId: second, threadId: author.threadId, runId: continued }],
          );
          assert.deepStrictEqual(
            world.interrupts.filter(({ deliveryId }) => deliveryId === first),
            [{ deliveryId: first, ...approved }],
          );
          for (const deliveryId of [parentId, first, second, third]) {
            assert.strictEqual((yield* stateOf(deliveryId)).status, "cancelled");
          }
          assert.deepStrictEqual(world.launches, []);

          // Once its run stops, the next server finds nothing more to stop.
          world.liveRuns.length = 0;
          const before = { rows: yield* rows, interrupts: world.interrupts.length };
          yield* sweep;
          assert.deepStrictEqual(
            { rows: yield* rows, interrupts: world.interrupts.length },
            before,
          );
        }),
      ),
  );

  it.effect("leaves the owner's own turn on a cancelled child's thread alone", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const waiting = fold(awaitingFirstStart(), [startedFirst]);
        const cancel = (state: FactoryDeliveryState) => advance(state, { type: "cancel" }).delivery;
        yield* seed({
          parent: cancel(waiting),
          children: [
            cancel(runningChild(first, branchStart)),
            cancel(queuedChild()),
            cancel(queuedChild()),
          ],
          firstTaskApproved: false,
        });
        const author = launched(first, 1);
        // The owner went on with the thread after the cancel; a restart carried that turn on.
        world.liveRuns.push({
          threadId: author.threadId,
          runId: RunId.make("run-owner-turn"),
          factoryTurn: false,
        });

        yield* sweep;

        assert.deepStrictEqual(world.interrupts, []);
      }),
    ),
  );
});
