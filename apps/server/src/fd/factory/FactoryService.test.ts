/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  factoryDeliveryItem,
  FactoryDeliveryId,
  type FactoryDeliveryStatus,
  FactoryProjectSettings,
  type FactoryReviewedExecution,
} from "@t3tools/contracts/fd/factory";
import {
  type WorkItemDetail,
  WorkItemId,
  type WorkItemRef,
  type WorkItemSummary,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import { type WorkDomainError, WorkService } from "../work-management/index.ts";
import * as FactoryAdmission from "./FactoryAdmission.ts";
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
import { type FactoryEffect, queuedDeliveryState } from "./pipeline/state.ts";
import { toFactoryDelivery } from "./snapshot.ts";
import * as FactoryVerifyRunner from "./verify/FactoryVerifyRunner.ts";
import { requireRoleModel } from "./testkit/roleModel.ts";

const projectId = ProjectId.make("project-alpha");
const sourceId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const canonicalRef: WorkItemRef = { sourceId, itemId: WorkItemId.make("fd-aaaaaa") };
/** The same item as a tracker would also accept it. */
const otherSpelling: WorkItemRef = { sourceId, itemId: WorkItemId.make("FD-AAAAAA") };
/** Another item of the source. */
const otherItem: WorkItemRef = { sourceId, itemId: WorkItemId.make("fd-bbbbbb") };
/** `workBranchName` of the item below. */
const branch = "feature/fd-aaaaaa-add-the-export-button";
const workspaceRoot = "/projects/alpha";

// FactoryService reads only these fields of the item and the project.
const item = {
  ref: canonicalRef,
  kind: "markdown",
  key: "fd-aaaaaa",
  title: "Add the export button",
} as unknown as WorkItemDetail;

/** The item's parent, read when the item names it. */
const parentItem = {
  ref: { sourceId, itemId: WorkItemId.make("fd-pppppp") },
  kind: "markdown",
  key: "fd-pppppp",
  title: "Ship the export menu",
  parent: null,
} as unknown as WorkItemDetail;

/** Stands in for a Work error, which only Work's own modules may construct. */
class FakeItemNotFound extends Schema.TaggedError<FakeItemNotFound>()("WorkItemNotFound", {
  itemId: Schema.String,
}) {}

/** What the fakes are told and what they saw. */
interface World {
  /** The refs Work was asked to read. */
  readonly reads: Array<WorkItemRef>;
  /** The workspaces the base check saw. */
  readonly checks: Array<ThreadLaunch.ThreadLaunchWorkspaceStrategy>;
  /** Every launch the worker asked the thread effects for. */
  readonly launches: Array<{
    readonly deliveryId: FactoryDeliveryId;
    readonly effect: Extract<FactoryEffect, { readonly type: "launch_thread" }>;
  }>;
  /** Refs in the project's repository, as full names. */
  readonly refs: Set<string>;
  /** The directory and pattern of each ref lookup. */
  readonly refReads: Array<{ readonly cwd: string; readonly pattern: string }>;
  projectExists: boolean;
  /** The project's checkout, where the settings look for its own verify script. */
  checkoutRoot: string;
  itemReadable: boolean;
  baseRefused: boolean;
  /** Whether the repository has a commit at HEAD. */
  committed: boolean;
  /** Whether the repository has a remote. */
  hasRemote: boolean;
  /** Whether the checkout's branch tracks `origin/main` and is behind it after the fetch. */
  behindUpstream: boolean;
  /** The item's parent, `fd-pppppp`, or none. */
  itemParent: WorkItemId | null;
  /** Whether the remote refuses a push. */
  pushRefused: boolean;
  /** The arguments of each push. */
  readonly pushes: Array<ReadonlyArray<string>>;
  /** Whether the remote cannot be reached, so neither `ls-remote` nor a fetch answers. */
  remoteUnreachable: boolean;
  /** The arguments of each fetch. */
  readonly fetches: Array<ReadonlyArray<string>>;
  /** Runs inside each base check, before its answer. */
  onCheck: Effect.Effect<void> | null;
  /** What each `currentSummaries` asked for, by source. */
  readonly summaryReads: Array<ReadonlyArray<WorkItemId>>;
  /** Answers each `currentSummaries`; absent answers with no items. */
  summaries:
    | ((
        itemIds: ReadonlyArray<WorkItemId>,
      ) => Effect.Effect<ReadonlyArray<WorkItemSummary>, WorkDomainError>)
    | null;
  /** The queue ranks the admission port answers with, by root. */
  readonly priorities: Map<FactoryDeliveryId, number | null>;
  /** Work's refresh epoch and the admission port's queue counter, once a test makes them. */
  workEpoch: SubscriptionRef.SubscriptionRef<number> | null;
  queueEpoch: SubscriptionRef.SubscriptionRef<number> | null;
}

const summaryOf = (itemId: WorkItemId, overrides: Partial<WorkItemSummary> = {}) =>
  ({
    ref: { sourceId, itemId },
    key: itemId,
    title: "Add the export button",
    status: "todo",
    nativeStatus: null,
    assignee: null,
    ...overrides,
  }) as WorkItemSummary;

const fakes = (world: World) =>
  Layer.mergeAll(
    Layer.succeed(FactoryAdmission.FactoryAdmission, {
      ...FactoryAdmission.FactoryAdmission.defaultValue(),
      queueChanges: Stream.suspend(() =>
        world.queueEpoch === null ? Stream.never : SubscriptionRef.changes(world.queueEpoch),
      ),
      queuePriorities: (roots) =>
        Effect.sync(
          () =>
            new Map(
              roots.flatMap((root) => {
                const priority = world.priorities.get(root);
                return priority === undefined ? [] : [[root, priority] as const];
              }),
            ),
        ),
    }),
    Layer.mock(WorkService.WorkService)({
      subscribeRefreshes: Stream.suspend(() =>
        world.workEpoch === null ? Stream.never : SubscriptionRef.changes(world.workEpoch),
      ),
      currentSummaries: (_sourceId, itemIds) =>
        Effect.suspend(() => {
          world.summaryReads.push(itemIds);
          return world.summaries === null ? Effect.succeed([]) : world.summaries(itemIds);
        }),
      // Work's markdown spelling is lowercase.
      canonicalRef: (ref) =>
        Effect.succeed({
          sourceId: ref.sourceId,
          itemId: WorkItemId.make(ref.itemId.toLowerCase()),
        }),
      resolveSource: () =>
        Effect.succeed({
          stored: { sourceId, projectId },
        } as unknown as WorkService.ResolvedSource),
      getItem: (_actor, { ref }) =>
        Effect.suspend(() => {
          world.reads.push(ref);
          if (world.itemReadable && ref.itemId === parentItem.ref.itemId) {
            return Effect.succeed(parentItem);
          }
          return world.itemReadable &&
            (ref.itemId === canonicalRef.itemId || ref.itemId === otherItem.itemId)
            ? Effect.succeed({ ...item, parent: world.itemParent })
            : Effect.fail(
                new FakeItemNotFound({ itemId: ref.itemId }) as unknown as WorkDomainError,
              );
        }),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      get: (id) =>
        Effect.sync(() =>
          world.projectExists
            ? Option.some({
                projectId: id,
                title: "Alpha",
                workspaceRoot: world.checkoutRoot,
              } as unknown as ProjectStore.ProjectRow)
            : Option.none(),
        ),
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      checkWorktreeBase: ({ workspaceStrategy }) =>
        Effect.suspend(() => {
          world.checks.push(workspaceStrategy);
          return (world.onCheck ?? Effect.void).pipe(
            Effect.andThen(
              world.baseRefused
                ? Effect.fail(
                    new ThreadLaunch.ThreadLaunchBaseRefError({
                      projectId,
                      projectTitle: "Alpha",
                      workspaceRoot: "/nowhere",
                      baseRef: "HEAD",
                    }),
                  )
                : Effect.void,
            ),
          );
        }),
    }),
    // Each delivery's author gets its own thread: one thread can hold one active stage attempt.
    Layer.mock(FactoryThreadEffects.FactoryThreadEffects)({
      requireRoleModel,
      launchThread: (delivery, effect) =>
        Effect.sync(() => {
          world.launches.push({ deliveryId: delivery.deliveryId, effect });
          return {
            threadId: ThreadId.make(`thread-${delivery.deliveryId}`),
            runId: RunId.make(`run-${delivery.deliveryId}`),
            worktreePath: `/worktrees/${delivery.deliveryId}`,
            baseline: "b".repeat(40),
          };
        }),
      runEnded: () => Effect.succeedNone,
    }),
    // Nothing here reaches verify, a settle check, a review, record or a pull request;
    // FactoryReview.test.ts, FactoryRecord.test.ts and FactoryPullRequest.test.ts cover those.
    Layer.mock(FactoryVerifyRunner.FactoryVerifyRunner)({}),
    Layer.mock(FactoryReview.FactoryReview)({}),
    Layer.mock(FactoryChildren.FactoryChildren)({}),
    Layer.mock(FactoryPlanning.FactoryPlanning)({}),
    Layer.mock(FactoryRecord.FactoryRecord)({}),
    Layer.mock(FactoryPullRequest.FactoryPullRequest)({}),
    // Answers the ref lookups a start makes for a free branch name, from `world.refs`, its read
    // of a commit at HEAD, and its lockfile listing at HEAD, which finds none.
    Layer.mock(GitVcsDriver.GitVcsDriver)({
      execute: ({ cwd, args }) =>
        Effect.sync(() => {
          const answer = (exitCode: number, stdout: string) => ({
            exitCode: ChildProcessSpawner.ExitCode(exitCode),
            stdout,
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          });
          if (args[0] === "symbolic-ref") return answer(0, "refs/heads/main\n");
          // No parent branch exists here or on the remote until a push makes it.
          if (args[0] === "rev-parse" && args[3]?.startsWith("refs/heads/release/")) {
            return answer(1, "");
          }
          if (args[0] === "branch") return answer(0, "");
          if (args[0] === "config") return answer(0, "");
          if (args[0] === "push") {
            world.pushes.push(args);
            return answer(world.pushRefused ? 1 : 0, "");
          }
          // The remote's HEAD names its default branch, `main`.
          if (args[0] === "ls-remote") {
            if (world.remoteUnreachable) return answer(128, "");
            return answer(0, `ref: refs/heads/main\tHEAD\n${"d".repeat(40)}\tHEAD\n`);
          }
          if (args[0] === "for-each-ref" && args[1]?.startsWith("--format=%(upstream)")) {
            return answer(
              0,
              world.behindUpstream ? "refs/remotes/origin/main\0origin\0refs/heads/main\n" : "\n",
            );
          }
          if (args[0] === "fetch") {
            world.fetches.push(args);
            return answer(world.remoteUnreachable ? 128 : 0, "");
          }
          if (args[0] === "merge-base" || args[0] === "ls-tree" || args[0] === "check-ref-format") {
            return answer(0, "");
          }
          if (args[0] === "rev-parse" && args.length === 3) {
            return answer(0, `${"c".repeat(40)}\n${"d".repeat(40)}\n`);
          }
          if (args[0] === "remote") {
            return {
              exitCode: ChildProcessSpawner.ExitCode(0),
              stdout: world.hasRemote ? "origin\n" : "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          }
          if (args[0] === "rev-parse") {
            return {
              exitCode: ChildProcessSpawner.ExitCode(world.committed ? 0 : 1),
              stdout: world.committed ? `${"c".repeat(40)}\n` : "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          }
          const pattern = args.at(-1) ?? "";
          world.refReads.push({ cwd, pattern });
          const name = pattern.replace(/^refs\/\*\*\//, "");
          const found = [...world.refs].find((ref) => ref.endsWith(`/${name}`));
          return {
            exitCode: ChildProcessSpawner.ExitCode(0),
            stdout: found === undefined ? "" : `${found}\n`,
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          };
        }),
    }),
  );

/**
 * The service and the real worker on in-memory SQLite, with everything outside Factory faked.
 * `plan` is what core's task folders say of the project; without it the service has none.
 */
const makeLayer = (world: World, plan?: TaskFolders.TaskFolderPlan | null) =>
  FactoryService.layer.pipe(
    Layer.provide(
      plan === undefined
        ? Layer.empty
        : Layer.mock(TaskFolders.TaskFolders)({ plan: () => Effect.succeed(plan) }),
    ),
    Layer.provideMerge(
      FactoryWorker.layer.pipe(
        Layer.provide(Layer.mock(FactoryMainCheck.FactoryMainCheck)({})),
        Layer.provide(Layer.mock(FactoryBranchCleanup.FactoryBranchCleanup)({})),
      ),
    ),
    // Transition comments are posted in FactoryWorkComments.test.ts; none is posted here.
    Layer.provide(Layer.mock(FactoryWorkComments.FactoryWorkComments)({ post: () => Effect.void })),
    Layer.provide(fakes(world)),
    // The settings read the project's checkout for its own verify script.
    Layer.provideMerge(FactorySettings.layer.pipe(Layer.provide(fakes(world)))),
    Layer.provideMerge(Factory.layerPersistence),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );

const withWorld = <A, E, R>(
  body: (world: World) => Effect.Effect<A, E, R>,
  plan?: TaskFolders.TaskFolderPlan | null,
) => {
  const world: World = {
    reads: [],
    checks: [],
    launches: [],
    refs: new Set(),
    refReads: [],
    projectExists: true,
    checkoutRoot: workspaceRoot,
    itemReadable: true,
    baseRefused: false,
    committed: true,
    hasRemote: true,
    behindUpstream: false,
    itemParent: null,
    pushRefused: false,
    pushes: [],
    remoteUnreachable: false,
    fetches: [],
    onCheck: null,
    summaryReads: [],
    summaries: null,
    priorities: new Map(),
    workEpoch: null,
    queueEpoch: null,
  };
  return body(world).pipe(Effect.provide(makeLayer(world, plan)), Effect.scoped);
};

const decodeSettings = Schema.decodeUnknownSync(FactoryProjectSettings);
/** A verify command, with new work starting from the checkout as before the branch settings. */
const useVerify = Effect.flatMap(FactorySettings.FactorySettings, (settings) =>
  settings.set(
    projectId,
    decodeSettings({
      verifyCommand: { executable: "vp", args: ["test", "run"] },
      branches: { topLevelStart: "checkout" },
    }),
  ),
);

const start = (itemRef: WorkItemRef) =>
  Effect.flatMap(FactoryService.FactoryService, (service) => service.start({ itemRef }));
const get = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryService.FactoryService, (service) => service.get(deliveryId));
const drain = Effect.flatMap(FactoryWorker.FactoryWorker, (worker) => worker.drain);

/** Rows in each Factory table that a start could write. */
const rowCounts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [deliveries] = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM fd_factory_deliveries
  `;
  const [stageRuns] = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM fd_factory_stage_runs
  `;
  const [tasks] = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM fd_factory_tasks
  `;
  return { deliveries: deliveries?.count, stageRuns: stageRuns?.count, tasks: tasks?.count };
});

/** Asserts the refused start wrote nothing and launched nothing, once queued work has run. */
const assertNothingStarted = (world: World) =>
  Effect.gen(function* () {
    yield* drain;
    assert.deepStrictEqual(yield* rowCounts, { deliveries: 0, stageRuns: 0, tasks: 0 });
    const active = yield* Effect.flatMap(FactoryDeliveryStore.FactoryDeliveryStore, (store) =>
      store.listActive(),
    );
    assert.strictEqual(active.length, 0);
    assert.strictEqual(world.launches.length, 0);
  });

/** The start's error, which must be the item's active delivery. */
const activeDelivery = (error: { readonly _tag: string }) => {
  assert.instanceOf(error, FactoryDeliveryStore.FactoryDeliveryActive);
  return error as FactoryDeliveryStore.FactoryDeliveryActive;
};

/** Moves a stored delivery to `status`, as the engine or a later owner action would. */
const storeStatus = (
  deliveryId: FactoryDeliveryId,
  status: FactoryDeliveryStatus,
  stage: "author" | "verify",
) =>
  Effect.gen(function* () {
    const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
    const current = Option.getOrThrow(yield* store.get(deliveryId));
    yield* store.update(deliveryId, { ...current.state, status, stage, awaiting: null });
  });

describe("FactoryService.start", () => {
  it.effect("refuses one of two different items starting at once under one id", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        const factory = yield* FactoryService.FactoryService;
        const intended = FactoryDeliveryId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
        // Each holds its base check open: past every check that found no row under the id, and
        // holding only its own item's lock, so neither has stored anything when both go on.
        const arrivals = [yield* Deferred.make<void>(), yield* Deferred.make<void>()];
        const waiting = [...arrivals];
        const release = yield* Deferred.make<void>();
        world.onCheck = Effect.suspend(() => {
          const arrival = waiting.shift();
          return arrival === undefined ? Effect.void : Deferred.succeed(arrival, undefined);
        }).pipe(Effect.andThen(Deferred.await(release)));
        const first = yield* Effect.forkChild(
          Effect.exit(factory.start({ itemRef: canonicalRef, deliveryId: intended })),
        );
        const second = yield* Effect.forkChild(
          Effect.exit(factory.start({ itemRef: otherItem, deliveryId: intended })),
        );
        yield* Effect.forEach(arrivals, Deferred.await, { discard: true });
        assert.isTrue(Option.isNone(yield* get(intended)));

        yield* Deferred.succeed(release, undefined);
        const exits = [yield* Fiber.join(first), yield* Fiber.join(second)];
        yield* drain;

        const stored = exits.filter(Exit.isSuccess).map((exit) => exit.value);
        const errors = exits
          .filter(Exit.isFailure)
          .map((exit) => Option.getOrThrow(Cause.findErrorOption(exit.cause)));
        assert.lengthOf(stored, 1);
        assert.lengthOf(errors, 1);
        assert.instanceOf(errors[0], FactoryService.FactoryDeliveryIdConflictError);
        const row = Option.getOrThrow(yield* get(intended));
        assert.deepStrictEqual(row.itemRef, stored[0]?.itemRef);
        const counts = yield* rowCounts;
        assert.strictEqual(counts.deliveries, 1);
        assert.strictEqual(counts.tasks, 1);
        assert.deepStrictEqual(
          world.launches.map(({ deliveryId }) => deliveryId),
          [intended],
        );
      }),
    ),
  );

  it.effect("stores a running author delivery for the canonical item and queues one launch", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        const started = yield* start(otherSpelling);
        assert.deepStrictEqual(started.itemRef, canonicalRef);
        assert.strictEqual(started.projectId, projectId);
        assert.strictEqual(started.parentId, null);
        assert.strictEqual(started.state.status, "running");
        assert.strictEqual(started.state.stage, "author");
        assert.strictEqual(started.state.branch, branch);
        assert.strictEqual(started.state.baseRef, "HEAD");
        assert.deepStrictEqual(world.reads, [canonicalRef]);
        assert.deepStrictEqual(world.checks, [{ type: "worktree", baseRef: "HEAD", branch }]);

        yield* drain;
        assert.deepStrictEqual(
          world.launches.map(({ deliveryId, effect }) => ({
            deliveryId,
            role: effect.role,
            workspace: effect.workspace,
          })),
          [
            {
              deliveryId: started.deliveryId,
              role: "author",
              workspace: { type: "worktree", branch, baseRef: "HEAD" },
            },
          ],
        );
        const stored = Option.getOrThrow(yield* get(started.deliveryId));
        assert.deepStrictEqual(stored.itemRef, canonicalRef);
        assert.strictEqual(stored.state.status, "running");
        assert.strictEqual(stored.state.stage, "author");
        assert.strictEqual(stored.state.branch, branch);
        assert.strictEqual(stored.state.baseRef, "HEAD");
        // The launch's result is stored: the delivery now awaits the author's first run.
        assert.deepStrictEqual(stored.state.awaiting, {
          type: "run",
          threadId: ThreadId.make(`thread-${started.deliveryId}`),
          runId: RunId.make(`run-${started.deliveryId}`),
        });
        assert.deepStrictEqual(yield* rowCounts, { deliveries: 1, stageRuns: 1, tasks: 1 });
      }),
    ),
  );

  it.effect("starts the delivery from the remote branch the checkout is behind", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        world.behindUpstream = true;
        const started = yield* start(canonicalRef);
        yield* drain;
        const workspace = {
          type: "worktree",
          baseRef: "refs/remotes/origin/main",
          branch,
        } as const;
        assert.strictEqual(started.state.baseRef, workspace.baseRef);
        assert.deepStrictEqual(world.checks, [workspace]);
        assert.deepStrictEqual(world.launches.at(-1)?.effect.workspace, {
          type: "worktree",
          branch,
          baseRef: workspace.baseRef,
        });
      }),
    ),
  );

  it.effect("names the delivery after the first branch no ref in the repository holds", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        // A thread started from the item outside Factory left its branch, and a remote has the
        // next name.
        world.refs.add(`refs/heads/${branch}`);
        world.refs.add(`refs/remotes/origin/${branch}-2`);
        const started = yield* start(canonicalRef);
        yield* drain;
        assert.strictEqual(started.state.branch, `${branch}-3`);
        assert.deepStrictEqual(world.refReads, [
          { cwd: workspaceRoot, pattern: `refs/**/${branch}` },
          { cwd: workspaceRoot, pattern: `refs/**/${branch}-2` },
          { cwd: workspaceRoot, pattern: `refs/**/${branch}-3` },
        ]);
        assert.deepStrictEqual(world.launches.at(-1)?.effect.workspace, {
          type: "worktree",
          branch: `${branch}-3`,
          baseRef: "HEAD",
        });
      }),
    ),
  );

  /** What core plans for a project folder that tracks `tracked`, each a repository. */
  const plannedFolder = (projectIsRepository: boolean, tracked: ReadonlyArray<string>) => ({
    projectId,
    projectRoot: workspaceRoot,
    projectIsRepository,
    anchor: workspaceRoot,
    repositories: tracked.map((path) => ({ name: path.split("/").at(-1)!, path })),
    trackedRepositories: tracked,
    laysOutFolder: false,
  });
  const twoRepositories = [`${workspaceRoot}/api`, `${workspaceRoot}/web`];

  describe("with a reviewed execution", () => {
    const reviewed = {
      receiptId: "receipt-1",
      reviewVersion: 1,
      roles: {
        planner: { instanceId: "codex", model: "plan-model" },
        author: { instanceId: "codex", model: "author-model" },
        reviewer: { instanceId: "codex", model: "review-model" },
      },
      verifyCommand: { executable: "vp", args: ["test"] },
      setupCommand: null,
      limits: {
        maxFixRounds: 3,
        maxReviewRounds: 4,
        maxFixCommitTurns: 1,
        verifyTimeoutMinutes: 9,
      },
      blockingSeverities: ["high"],
      highRiskEffort: "xhigh",
      pipelineId: "standard",
      repository: {
        projectId,
        workspaceRoot,
        publication: {
          push: [],
          head: [],
          provider: "unknown",
          repository: null,
          remoteConfig: "reviewed-config",
        },
      },
      runtimeCeiling: "auto-accept-edits",
      promptOverrides: {
        plan: "absent",
        author: "absent",
        review: "absent",
        "fix-verify": "absent",
        "fix-review": "absent",
        "fix-commit": "absent",
        integrate: "absent",
      },
    };
    const startWith = (reviewedExecution: unknown, runtimeModeCeiling?: "approval-required") =>
      Effect.flatMap(FactoryService.FactoryService, (factory) =>
        factory.start({
          itemRef: canonicalRef,
          reviewedExecution,
          ...(runtimeModeCeiling === undefined ? {} : { runtimeModeCeiling }),
        }),
      );

    it.effect.each([
      { name: "nothing", input: null, reason: "malformed" },
      { name: "an empty value", input: {}, reason: "malformed" },
      {
        name: "a review with a field missing",
        input: { ...reviewed, verifyCommand: undefined },
        reason: "malformed",
      },
      {
        name: "a review with a role unresolved",
        input: { ...reviewed, roles: { ...reviewed.roles, reviewer: null } },
        reason: "malformed",
      },
      {
        name: "a review naming no receipt",
        input: { ...reviewed, receiptId: "" },
        reason: "malformed",
      },
      {
        name: "a pipeline this server does not ship",
        input: { ...reviewed, pipelineId: "another" },
        reason: "pipeline",
      },
      {
        name: "another project's review",
        input: {
          ...reviewed,
          repository: { ...reviewed.repository, projectId: "project-beta" },
        },
        reason: "project",
      },
      {
        name: "another repository's review",
        input: {
          ...reviewed,
          repository: { ...reviewed.repository, workspaceRoot: "/projects/beta" },
        },
        reason: "repository",
      },
      {
        name: "a provider bound with no target",
        input: {
          ...reviewed,
          repository: {
            ...reviewed.repository,
            publication: { ...reviewed.repository.publication, provider: "gitlab" },
          },
        },
        reason: "malformed",
      },
    ] as const)("refuses $name, writing nothing and starting nothing", ({ input, reason }) =>
      withWorld((world) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(startWith(input));
          assert.strictEqual(error._tag, "FactoryReviewedExecutionInvalidError");
          assert.include(error, { reason });
          yield* assertNothingStarted(world);
        }),
      ),
    );

    it.effect("refuses a review broader than whoever starts it", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(startWith(reviewed, "approval-required"));
          assert.include(error, {
            _tag: "FactoryReviewedExecutionInvalidError",
            reason: "runtime_ceiling",
          });
          yield* assertNothingStarted(world);
        }),
      ),
    );

    it.effect.each([
      { name: "a plain folder of two repositories", plan: plannedFolder(false, twoRepositories) },
      { name: "a repository that tracks two more", plan: plannedFolder(true, twoRepositories) },
    ])("starts a review's start in $name across every repository", ({ plan }) =>
      withWorld(
        () =>
          Effect.gen(function* () {
            const started = yield* startWith(reviewed);
            assert.strictEqual(started.state.reviewedExecution?.receiptId, "receipt-1");
            assert.includeMembers(
              started.state.repositories?.map(({ path }) => path) ?? [],
              twoRepositories,
            );
          }),
        plan,
      ),
    );

    it.effect("runs on the review's limits and ceiling, with no settings to read", () =>
      withWorld(() =>
        Effect.gen(function* () {
          const started = yield* startWith(reviewed);
          assert.deepStrictEqual(started.state.limits, { maxFixRounds: 3, maxReviewRounds: 4 });
          assert.strictEqual(started.state.runtimeModeCeiling, "auto-accept-edits");
          assert.strictEqual(started.state.reviewedExecution?.receiptId, "receipt-1");
        }),
      ),
    );
  });

  it.effect("refuses a project without a verify command", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(start(canonicalRef));
        assert.strictEqual(error._tag, "FactoryVerifyCommandMissingError");
        assert.match(error.message, /^Set a verify command/);
        assert.deepStrictEqual(world.checks, []);
        yield* assertNothingStarted(world);
      }),
    ),
  );

  it.effect("starts with the project's own check script when no verify command is saved", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-service-" });
        yield* fileSystem.writeFileString(
          `${root}/package.json`,
          JSON.stringify({ scripts: { lint: "oxlint", check: "vp check" } }),
        );
        world.checkoutRoot = root;
        const started = yield* start(canonicalRef);
        assert.strictEqual(started.state.status, "running");
        assert.deepStrictEqual(world.checks.length, 1);
      }),
    ),
  );

  it.effect("refuses a project with none saved whose package.json has no such script", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-service-" });
        yield* fileSystem.writeFileString(
          `${root}/package.json`,
          JSON.stringify({ scripts: { lint: "oxlint", build: "vp build" } }),
        );
        world.checkoutRoot = root;
        const error = yield* Effect.flip(start(canonicalRef));
        assert.strictEqual(error._tag, "FactoryVerifyCommandMissingError");
        assert.match(error.message, /^Set a verify command/);
        yield* assertNothingStarted(world);
      }),
    ),
  );

  it.effect("refuses a project that is not on this environment", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        world.projectExists = false;
        const error = yield* Effect.flip(start(canonicalRef));
        assert.strictEqual(error._tag, "FactoryProjectMissingError");
        yield* assertNothingStarted(world);
      }),
    ),
  );

  it.effect("refuses an item Work cannot read with Work's error", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        world.itemReadable = false;
        const error = yield* Effect.flip(start(canonicalRef));
        assert.strictEqual(error._tag, "WorkItemNotFound");
        assert.deepStrictEqual(world.checks, []);
        yield* assertNothingStarted(world);
      }),
    ),
  );

  it.effect("starts a plain folder with two repositories as one delivery spanning both", () =>
    withWorld(
      (world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const started = yield* start(canonicalRef);
          assert.strictEqual(started.state.status, "running");
          assert.deepStrictEqual(
            started.state.repositories?.map(({ path }) => path),
            twoRepositories,
          );
          // A plain project folder has no base of its own.
          assert.strictEqual(started.state.baseRef, "HEAD");
          yield* drain;
          assert.lengthOf(world.launches, 1);
        }),
      plannedFolder(false, twoRepositories),
    ),
  );

  it.effect("starts a project folder that is a repository with those it tracks, itself first", () =>
    withWorld(
      (world) =>
        Effect.gen(function* () {
          yield* useVerify;
          world.behindUpstream = true;
          const started = yield* start(canonicalRef);
          assert.strictEqual(started.state.branch, branch);
          assert.deepStrictEqual(started.state.repositories, [
            { path: workspaceRoot, baseRef: "refs/remotes/origin/main" },
            { path: `${workspaceRoot}/api`, baseRef: "refs/remotes/origin/main" },
            { path: `${workspaceRoot}/web`, baseRef: "refs/remotes/origin/main" },
          ]);
          // The project folder's own worktree starts from its repository's base.
          assert.strictEqual(started.state.baseRef, "refs/remotes/origin/main");
          yield* drain;
          assert.lengthOf(world.launches, 1);
        }),
      plannedFolder(true, twoRepositories),
    ),
  );

  it.effect(
    "starts an item under a parent in a project of several repositories, making no parent branch",
    () =>
      withWorld(
        (world) =>
          Effect.gen(function* () {
            yield* useVerify;
            world.itemParent = parentItem.ref.itemId;
            const started = yield* start(canonicalRef);
            assert.strictEqual(started.state.status, "running");
            // The parent's branch exists in neither, so each starts from its own base: its
            // checkout, as this project's new work does.
            assert.deepStrictEqual(started.state.repositories, [
              { path: `${workspaceRoot}/api`, baseRef: "HEAD" },
              { path: `${workspaceRoot}/web`, baseRef: "HEAD" },
            ]);
            // It is made only where the item's work is published.
            assert.deepStrictEqual(world.pushes, []);
            yield* drain;
            assert.lengthOf(world.launches, 1);
          }),
        plannedFolder(false, twoRepositories),
      ),
  );

  it.effect("refuses a plain folder that tracks no repository as not a Git repository", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const plain = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-plain-" });
      return yield* withWorld(
        (world) =>
          Effect.gen(function* () {
            world.checkoutRoot = plain;
            yield* useVerify;
            const error = yield* Effect.flip(start(canonicalRef));
            assert.strictEqual(error._tag, "ThreadLaunchNotRepositoryError");
            assert.deepStrictEqual(world.reads, []);
            assert.deepStrictEqual(world.refReads, []);
            yield* assertNothingStarted(world);
          }),
        null,
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("starts a folder inside a repository that tracks no other one, as before", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const repository = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-repo-" });
      yield* fileSystem.makeDirectory(`${repository}/.git`);
      yield* fileSystem.makeDirectory(`${repository}/app`);
      return yield* withWorld(
        (world) =>
          Effect.gen(function* () {
            world.checkoutRoot = `${repository}/app`;
            yield* useVerify;
            const started = yield* start(canonicalRef);
            assert.strictEqual(started.state.status, "running");
          }),
        null,
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("refuses a base the worktree cannot start from", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        world.baseRefused = true;
        const error = yield* Effect.flip(start(canonicalRef));
        assert.strictEqual(error._tag, "ThreadLaunchBaseRefError");
        yield* assertNothingStarted(world);
      }),
    ),
  );

  it.effect("starts from the fetched default branch whatever the checkout has, by default", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* Effect.flatMap(FactorySettings.FactorySettings, (settings) =>
          settings.set(
            projectId,
            decodeSettings({ verifyCommand: { executable: "vp", args: ["test", "run"] } }),
          ),
        );
        // The checkout is not behind its remote branch: today's rule would start from HEAD.
        world.behindUpstream = false;
        const started = yield* start(canonicalRef);
        yield* drain;
        assert.strictEqual(started.state.baseRef, "refs/remotes/origin/main");
        assert.deepStrictEqual(world.checks, [
          { type: "worktree", baseRef: "refs/remotes/origin/main", branch },
        ]);
        assert.deepStrictEqual(world.fetches, [
          [
            "fetch",
            "--quiet",
            "--no-tags",
            "--",
            "origin",
            "+refs/heads/main:refs/remotes/origin/main",
          ],
        ]);
      }),
    ),
  );

  it.effect(
    "refuses the start, naming the setting, when the default branch cannot be fetched",
    () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* Effect.flatMap(FactorySettings.FactorySettings, (settings) =>
            settings.set(
              projectId,
              decodeSettings({ verifyCommand: { executable: "vp", args: ["test", "run"] } }),
            ),
          );
          world.remoteUnreachable = true;
          const error = yield* Effect.flip(start(canonicalRef));
          assert.strictEqual(error._tag, "ProjectStartBaseError");
          assert.include(error.message, '"Top-level items start from"');
          assert.deepStrictEqual(world.checks, []);
          yield* assertNothingStarted(world);
        }),
      ),
  );

  it.effect("starts an item with a parent on its parent's branch, made and pushed", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        world.itemParent = parentItem.ref.itemId;
        const started = yield* start(canonicalRef);
        yield* drain;
        assert.strictEqual(started.state.baseRef, "refs/remotes/origin/release/fd-pppppp");
        // The item's own branch keeps its name.
        assert.strictEqual(started.state.branch, branch);
        assert.deepStrictEqual(world.checks, [
          { type: "worktree", baseRef: "refs/remotes/origin/release/fd-pppppp", branch },
        ]);
        assert.deepStrictEqual(world.pushes, [
          [
            "push",
            "--quiet",
            "--set-upstream",
            "--",
            "origin",
            "refs/heads/release/fd-pppppp:refs/heads/release/fd-pppppp",
          ],
        ]);
      }),
    ),
  );

  it.effect("refuses an item with a parent when the parent's branch cannot be pushed", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        world.itemParent = parentItem.ref.itemId;
        world.pushRefused = true;
        const error = yield* Effect.flip(start(canonicalRef));
        assert.strictEqual(error._tag, "ParentBranchError");
        assert.include(error.message, "fd-pppppp");
        assert.include(error.message, "release/fd-pppppp");
        assert.deepStrictEqual(world.checks, []);
        yield* assertNothingStarted(world);
      }),
    ),
  );

  it.effect("refuses a repository with no remote before any agent work", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        world.hasRemote = false;
        const error = yield* Effect.flip(start(canonicalRef));
        assert.strictEqual(error._tag, "FactoryRemoteMissingError");
        assert.deepStrictEqual(world.checks, []);
        yield* assertNothingStarted(world);
      }),
    ),
  );

  it.effect("refuses a repository with no commit yet, which core's base check lets through", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        world.committed = false;
        const error = yield* Effect.flip(start(canonicalRef));
        assert.strictEqual(error._tag, "ThreadLaunchBaseRefError");
        assert.deepStrictEqual(world.checks, []);
        yield* assertNothingStarted(world);
      }),
    ),
  );

  it.effect("refuses a second start of the item under another spelling", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        const first = yield* start(canonicalRef);
        yield* drain;
        const error = activeDelivery(yield* Effect.flip(start(otherSpelling)));
        assert.deepStrictEqual(error.itemRef, canonicalRef);
        assert.strictEqual(error.deliveryId, first.deliveryId);
        yield* drain;
        assert.strictEqual(world.launches.length, 1);
        assert.deepStrictEqual(yield* rowCounts, { deliveries: 1, stageRuns: 1, tasks: 1 });
      }),
    ),
  );

  it.effect("refuses a second start while the first delivery is stopped at verify", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        const first = yield* start(canonicalRef);
        yield* drain;
        yield* storeStatus(first.deliveryId, "stopped", "verify");
        const error = activeDelivery(yield* Effect.flip(start(otherSpelling)));
        assert.strictEqual(error.deliveryId, first.deliveryId);
        yield* drain;
        assert.strictEqual(world.launches.length, 1);
        assert.strictEqual((yield* rowCounts).deliveries, 1);
      }),
    ),
  );

  it.effect.each(["done", "cancelled"] as const)(
    "starts a new delivery once the first is %s",
    (status) =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const first = yield* start(canonicalRef);
          yield* drain;
          yield* storeStatus(first.deliveryId, status, "author");
          const second = yield* start(otherSpelling);
          yield* drain;
          assert.notStrictEqual(second.deliveryId, first.deliveryId);
          assert.deepStrictEqual(second.itemRef, canonicalRef);
          assert.strictEqual(second.state.status, "running");
          // The first keeps its branch: the second starts over on one of its own.
          assert.strictEqual(second.state.branch, `${branch}-2`);
          assert.deepStrictEqual(world.checks.at(-1), {
            type: "worktree",
            baseRef: "HEAD",
            branch: `${branch}-2`,
          });
          assert.strictEqual(Option.getOrThrow(yield* get(first.deliveryId)).state.branch, branch);
          assert.deepStrictEqual(
            world.launches.map(({ deliveryId }) => deliveryId),
            [first.deliveryId, second.deliveryId],
          );
          assert.strictEqual(Option.getOrThrow(yield* get(first.deliveryId)).state.status, status);
          assert.deepStrictEqual(yield* rowCounts, { deliveries: 2, stageRuns: 2, tasks: 2 });
        }),
      ),
  );

  it.effect("stores one of two concurrent starts of the item", () =>
    withWorld((world) =>
      Effect.gen(function* () {
        yield* useVerify;
        // The first start holds its base check open. The second, under another spelling of the
        // item, waits for it to be stored rather than checking alongside it, then finds it
        // active. The database refuses a second active row by itself too (FactoryStores.test.ts).
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        world.onCheck = Deferred.succeed(reached, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );
        const first = yield* Effect.forkChild(Effect.exit(start(canonicalRef)));
        yield* Deferred.await(reached);
        world.onCheck = null;
        const second = yield* Effect.forkChild(Effect.exit(start(otherSpelling)));
        for (let turn = 0; turn < 100; turn += 1) yield* Effect.yieldNow;
        assert.strictEqual(world.checks.length, 1);

        yield* Deferred.succeed(release, undefined);
        const exits = [yield* Fiber.join(first), yield* Fiber.join(second)];
        yield* drain;

        // The second chose its branch with the first stored, so it never asked for the same one.
        assert.deepStrictEqual(
          world.checks.map((check) => (check.type === "worktree" ? check.branch : null)),
          [branch, `${branch}-2`],
        );
        const stored = exits.filter(Exit.isSuccess).map((exit) => exit.value.deliveryId);
        const errors = exits
          .filter(Exit.isFailure)
          .map((exit) => Option.getOrThrow(Cause.findErrorOption(exit.cause)));
        assert.strictEqual(stored.length, 1);
        assert.strictEqual(errors.length, 1);
        for (const error of errors)
          assert.deepStrictEqual(activeDelivery(error).deliveryId, stored[0]);
        assert.deepStrictEqual(
          world.launches.map(({ deliveryId }) => deliveryId),
          stored,
        );
        assert.deepStrictEqual(yield* rowCounts, { deliveries: 1, stageRuns: 1, tasks: 1 });
      }),
    ),
  );
});

describe("FactoryService.get", () => {
  it.effect("returns a stored delivery and none for an unknown id", () =>
    withWorld(() =>
      Effect.gen(function* () {
        yield* useVerify;
        const started = yield* start(canonicalRef);
        yield* drain;
        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        const known = yield* get(started.deliveryId);
        assert.strictEqual(Option.getOrThrow(known).deliveryId, started.deliveryId);
        const stageRuns = yield* Effect.flatMap(FactoryStageRunStore.FactoryStageRunStore, (runs) =>
          runs.listByDelivery(started.deliveryId),
        );
        assert.deepStrictEqual(
          known,
          Option.map(yield* store.get(started.deliveryId), (delivery) => ({
            ...delivery,
            stageRuns,
            stageAttempts: { author: 1 },
          })),
        );
        assert.isTrue(Option.isNone(yield* get(FactoryDeliveryId.make("delivery-unknown"))));
      }),
    ),
  );

  describe("listForClients", () => {
    const listed = Effect.flatMap(FactoryService.FactoryService, (service) =>
      service.listForClients({}),
    );
    const setState = (deliveryId: FactoryDeliveryId, status: "cancelled" | "done" | "pr_open") =>
      Effect.gen(function* () {
        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        const current = Option.getOrThrow(yield* store.get(deliveryId));
        yield* store.update(deliveryId, { ...current.state, status, awaiting: null });
      });

    it.effect("carries what the item's source says and its queue rank, apart from its status", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const started = yield* start(canonicalRef);
          yield* drain;
          yield* setState(started.deliveryId, "pr_open");
          world.summaries = (itemIds) =>
            Effect.succeed(
              itemIds.map((itemId) =>
                summaryOf(itemId, {
                  kind: "markdown",
                  title: "Format durations",
                  nativeStatus: { id: "1", name: "Backlog" },
                  priority: "high",
                  labels: ["ux"],
                  assignee: { id: "sam", label: "Sam" },
                  updatedAt: "1970-01-01T00:00:00.000Z",
                  revision: "r1",
                  invalid: null,
                  blockedBy: [],
                }),
              ),
            );
          world.priorities.set(started.deliveryId, 1);

          const [delivery] = yield* listed;
          assert.strictEqual(delivery?.state.status, "pr_open");
          assert.deepStrictEqual(delivery?.source, {
            key: "fd-aaaaaa",
            title: "Format durations",
            status: "todo",
            statusName: "Backlog",
            assignee: "Sam",
          });
          // The row's fields and the revision a rename checks, never the item's blockers.
          assert.deepStrictEqual(delivery?.item, {
            kind: "markdown",
            key: "fd-aaaaaa",
            title: "Format durations",
            status: "todo",
            nativeStatus: { id: "1", name: "Backlog" },
            priority: "high",
            labels: ["ux"],
            assignee: { id: "sam", label: "Sam" },
            updatedAt: "1970-01-01T00:00:00.000Z",
            revision: "r1",
            invalid: null,
          });
          assert.strictEqual(delivery?.queuePriority, 1);
        }),
      ),
    );

    it.effect("asks each source once, and only about deliveries still under way", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const ended = yield* start(canonicalRef);
          yield* drain;
          yield* setState(ended.deliveryId, "done");
          yield* start(otherItem);
          yield* drain;

          const deliveries = yield* listed;
          assert.deepStrictEqual(world.summaryReads, [[otherItem.itemId]]);
          const byId = new Map(deliveries.map((delivery) => [delivery.deliveryId, delivery]));
          assert.notProperty(byId.get(ended.deliveryId), "source");
        }),
      ),
    );

    it.effect.each(["done", "cancelled"] as const)(
      "keeps a %s delivery's rank, read with no tracker, as Work goes on showing it",
      (status) =>
        withWorld((world) =>
          Effect.gen(function* () {
            yield* useVerify;
            const ended = yield* start(canonicalRef);
            yield* drain;
            yield* setState(ended.deliveryId, status);
            world.priorities.set(ended.deliveryId, 1);

            const [delivery] = yield* listed;
            assert.strictEqual(delivery?.state.status, status);
            assert.strictEqual(delivery?.queuePriority, 1);
            assert.strictEqual(toFactoryDelivery(delivery!).queuePriority, 1);
            // Nothing is under way, so no source was asked anything.
            assert.deepStrictEqual(world.summaryReads, []);
            assert.notProperty(delivery, "source");
          }),
        ),
    );

    it.effect("reads an ended delivery's rank apart from one it never had", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const unranked = yield* start(canonicalRef);
          yield* drain;
          yield* setState(unranked.deliveryId, "cancelled");
          const unmanaged = yield* start(otherItem);
          yield* drain;
          yield* setState(unmanaged.deliveryId, "done");
          world.priorities.set(unranked.deliveryId, null);

          const deliveries = yield* listed;
          const byId = new Map(deliveries.map((delivery) => [delivery.deliveryId, delivery]));
          assert.isNull(byId.get(unranked.deliveryId)?.queuePriority);
          assert.notProperty(byId.get(unmanaged.deliveryId), "queuePriority");
        }),
      ),
    );

    it.effect("reads an ended child's rank from its parent, the root its idea ranks", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const parent = yield* start(canonicalRef);
          yield* drain;
          const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
          const childId = FactoryDeliveryId.make("delivery-child");
          yield* store.insert({
            deliveryId: childId,
            projectId,
            itemRef: otherItem,
            parentId: parent.deliveryId,
            state: {
              ...queuedDeliveryState({ kind: "child", branch: "child", baseRef: "HEAD" }),
              status: "cancelled",
            },
          });
          world.priorities.set(parent.deliveryId, 2);

          const deliveries = yield* listed;
          const child = deliveries.find(({ deliveryId }) => deliveryId === childId);
          assert.strictEqual(child?.queuePriority, 2);
        }),
      ),
    );

    it.effect("leaves a source that fails out, and lists the delivery all the same", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const started = yield* start(canonicalRef);
          yield* drain;
          world.summaries = () =>
            Effect.fail(new FakeItemNotFound({ itemId: "x" }) as unknown as WorkDomainError);

          const [delivery] = yield* listed;
          assert.strictEqual(delivery?.deliveryId, started.deliveryId);
          assert.notProperty(delivery, "source");
        }),
      ),
    );

    it.effect("lists without a source that does not answer in time", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const started = yield* start(canonicalRef);
          yield* drain;
          const asked = yield* Deferred.make<void>();
          world.summaries = () => Effect.andThen(Deferred.succeed(asked, undefined), Effect.never);

          const listing = yield* Effect.forkChild(listed);
          yield* Deferred.await(asked);
          yield* TestClock.adjust("3 seconds");
          const [delivery] = yield* Fiber.join(listing);
          assert.strictEqual(delivery?.deliveryId, started.deliveryId);
          assert.notProperty(delivery, "source");
        }),
      ),
    );

    it.effect("sets no queue rank for a root its manager does not hold", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          yield* start(canonicalRef);
          yield* drain;
          world.summaries = (itemIds) => Effect.succeed(itemIds.map((itemId) => summaryOf(itemId)));
          const [delivery] = yield* listed;
          assert.notProperty(delivery, "queuePriority");
          assert.strictEqual(delivery?.source?.assignee, null);
        }),
      ),
    );
  });

  describe("listFinished", () => {
    const finishedSince = (endedSince: string) =>
      Effect.flatMap(FactoryService.FactoryService, (service) =>
        service.listFinished({ endedSince }),
      );
    const end = (deliveryId: FactoryDeliveryId, status: "done" | "cancelled") =>
      Effect.gen(function* () {
        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        const current = Option.getOrThrow(yield* store.get(deliveryId));
        yield* store.update(deliveryId, {
          ...current.state,
          status,
          stage: "pr",
          awaiting: null,
          pullRequest: {
            number: 9,
            url: "https://example.test/pull/9",
            headBranch: current.state.branch,
            outcome: "merged",
          },
        });
      });

    it.effect("lists only what ended since the time, as a summary without evidence", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const yesterday = yield* start(canonicalRef);
          yield* drain;
          yield* end(yesterday.deliveryId, "done");
          yield* TestClock.adjust("1 day");
          // The test clock starts at the epoch, so a day on is the next midnight.
          const midnight = "1970-01-02T00:00:00.000Z";
          const today = yield* start(otherItem);
          yield* drain;
          yield* TestClock.adjust("84 seconds");
          yield* end(today.deliveryId, "done");
          // The item that ended yesterday is under way again.
          const active = yield* start(canonicalRef);
          yield* drain;
          world.summaries = (itemIds) =>
            Effect.succeed(
              itemIds.map((itemId) => summaryOf(itemId, { title: "Format durations" })),
            );

          const { deliveries: finished } = yield* finishedSince(midnight);
          assert.deepStrictEqual(finished, [
            {
              deliveryId: today.deliveryId,
              projectId,
              itemRef: otherItem,
              key: otherItem.itemId,
              title: "Format durations",
              status: "done",
              pullRequest: { number: 9, url: "https://example.test/pull/9" },
              startedAt: "1970-01-02T00:00:00.000Z",
              endedAt: "1970-01-02T00:01:24.000Z",
              stage: "pr",
              item: factoryDeliveryItem(summaryOf(otherItem.itemId, { title: "Format durations" })),
              rounds: { fix: 0, review: 0 },
            },
          ]);
          // Only the listed delivery's item was asked about.
          assert.deepStrictEqual(world.summaryReads, [[otherItem.itemId]]);
          assert.notStrictEqual(active.deliveryId, today.deliveryId);
        }),
      ),
    );

    it.effect(
      "lists a cancelled delivery in its stage, without a name its source cannot give",
      () =>
        withWorld(() =>
          Effect.gen(function* () {
            yield* useVerify;
            const started = yield* start(canonicalRef);
            yield* drain;
            yield* storeStatus(started.deliveryId, "cancelled", "author");

            const {
              deliveries: [finished],
            } = yield* finishedSince("1970-01-01T00:00:00.000Z");
            assert.strictEqual(finished?.status, "cancelled");
            assert.strictEqual(finished?.stage, "author");
            assert.notProperty(finished, "pullRequest");
            assert.notProperty(finished, "title");
            assert.deepStrictEqual(yield* finishedSince("not a time"), {
              deliveries: [],
              done: 0,
              cancelled: 0,
            });
          }),
        ),
    );

    it.effect("says a cancelled delivery's item is done, and nothing while it is not", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const started = yield* start(canonicalRef);
          yield* drain;
          yield* storeStatus(started.deliveryId, "cancelled", "verify");

          world.summaries = (itemIds) =>
            Effect.succeed(itemIds.map((itemId) => summaryOf(itemId, { status: "in_progress" })));
          const {
            deliveries: [open],
          } = yield* finishedSince("1970-01-01T00:00:00.000Z");
          assert.notProperty(open, "itemDone");

          // Its pull request was merged by hand after the delivery was cancelled.
          world.summaries = (itemIds) =>
            Effect.succeed(itemIds.map((itemId) => summaryOf(itemId, { status: "done" })));
          const {
            deliveries: [done],
          } = yield* finishedSince("1970-01-01T00:00:00.000Z");
          assert.strictEqual(done?.status, "cancelled");
          assert.strictEqual(done?.itemDone, true);
        }),
      ),
    );

    it.effect("says an item is done only on its newest ended delivery, even past the cap", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          yield* useVerify;
          const template = yield* start(canonicalRef);
          yield* drain;
          const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
          const { state } = Option.getOrThrow(yield* store.get(template.deliveryId));
          yield* storeStatus(template.deliveryId, "cancelled", "author");
          const end = (id: string, itemId: string, status: "done" | "cancelled") =>
            Effect.gen(function* () {
              yield* TestClock.adjust("1 second");
              return yield* store.insert({
                deliveryId: FactoryDeliveryId.make(id),
                projectId,
                itemRef: { sourceId, itemId: WorkItemId.make(itemId) },
                state: { ...state, status, awaiting: null },
              });
            });
          // Cancelled, then delivered again and merged by Factory.
          const redelivered = yield* end("redelivered-cancel", "fd-again", "cancelled");
          const merged = yield* end("redelivered-done", "fd-again", "done");
          // Cancelled twice, then merged by hand.
          const firstCancel = yield* end("twice-first", "fd-twice", "cancelled");
          const lastCancel = yield* end("twice-last", "fd-twice", "cancelled");
          // Cancelled once, then merged by hand.
          const byHand = yield* end("by-hand", "fd-hand", "cancelled");
          // Newer done deliveries push the redelivery's done one past the cap.
          for (let index = 0; index < 50; index++) {
            yield* end(`newer-done-${index}`, `fd-newer${index}`, "done");
          }
          world.summaries = (itemIds) =>
            Effect.succeed(itemIds.map((itemId) => summaryOf(itemId, { status: "done" })));

          const finished = yield* finishedSince("1970-01-01T00:00:00.000Z");
          const listed = new Map(
            finished.deliveries.map((delivery) => [delivery.deliveryId, delivery] as const),
          );
          // The done delivery that shipped the item again is not listed.
          assert.isFalse(listed.has(merged.deliveryId));
          assert.notProperty(listed.get(redelivered.deliveryId), "itemDone");
          assert.notProperty(listed.get(firstCancel.deliveryId), "itemDone");
          assert.strictEqual(listed.get(lastCancel.deliveryId)?.itemDone, true);
          assert.strictEqual(listed.get(byHand.deliveryId)?.itemDone, true);
          // A delivery that ended done never carries it.
          assert.isTrue(
            finished.deliveries
              .filter((delivery) => delivery.status === "done")
              .every((delivery) => delivery.itemDone === undefined),
          );
        }),
      ),
    );

    it.effect(
      "keeps every cancelled delivery past the cap and counts the last 24 hours uncapped",
      () =>
        withWorld(() =>
          Effect.gen(function* () {
            yield* useVerify;
            const template = yield* start(canonicalRef);
            yield* drain;
            const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
            const { state } = Option.getOrThrow(yield* store.get(template.deliveryId));
            const ended = (index: number, status: "done" | "cancelled") =>
              store.insert({
                deliveryId: FactoryDeliveryId.make(`delivery-ended-${index}`),
                projectId,
                itemRef: { sourceId, itemId: WorkItemId.make(`fd-ended${index}`) },
                state: { ...state, status, awaiting: null },
              });
            yield* storeStatus(template.deliveryId, "cancelled", "author");
            const old = yield* ended(0, "done");
            yield* TestClock.adjust("1 hour");
            // The oldest in the window: a list cut at the 50 newest would drop it.
            const cancelled = yield* ended(1, "cancelled");
            const done: Array<FactoryDeliveryId> = [];
            for (let index = 2; index < 62; index++) {
              yield* TestClock.adjust("1 second");
              done.push((yield* ended(index, "done")).deliveryId);
            }
            yield* TestClock.adjust("23 hours");
            yield* TestClock.adjust("59 minutes");
            // Now is 25 hours after the first two ended; the window is the last 24 hours.
            const since = "1970-01-01T01:00:00.000Z";

            const finished = yield* finishedSince(since);
            assert.strictEqual(finished.done, 60);
            assert.strictEqual(finished.cancelled, 1);
            assert.deepStrictEqual(
              finished.deliveries.map(({ deliveryId }) => deliveryId),
              [...done.slice(-49).toReversed(), cancelled.deliveryId],
            );
            assert.notInclude(
              finished.deliveries.map(({ deliveryId }) => deliveryId),
              old.deliveryId,
            );
            assert.notInclude(
              finished.deliveries.map(({ deliveryId }) => deliveryId),
              template.deliveryId,
            );
          }),
        ),
    );
  });

  describe("listingChanges", () => {
    /** Makes Work's and the queue's counters, then answers the epoch a new subscription gets. */
    const following = (world: World) =>
      Effect.gen(function* () {
        const work = yield* SubscriptionRef.make(3);
        const queue = yield* SubscriptionRef.make(5);
        world.workEpoch = work;
        world.queueEpoch = queue;
        const service = yield* FactoryService.FactoryService;
        const current = service.listingChanges.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
        return { work, queue, service, current };
      });
    const rise = (counter: SubscriptionRef.SubscriptionRef<number>) =>
      SubscriptionRef.update(counter, (value) => value + 1);

    it.effect("moves with a Work edit and a queue rank, with no Factory write", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          const { work, queue, service, current } = yield* following(world);
          const start = yield* current;
          const seen = yield* Queue.unbounded<number>();
          yield* Effect.forkChild(
            service.listingChanges.pipe(Stream.runForEach((value) => Queue.offer(seen, value))),
          );
          assert.strictEqual(yield* Queue.take(seen), start);

          yield* rise(work);
          assert.strictEqual(yield* Queue.take(seen), start + 1);
          yield* rise(queue);
          assert.strictEqual(yield* Queue.take(seen), start + 2);
        }),
      ),
    );

    it.effect(
      "moves with Factory's own writes, as a subscriber to Factory's epoch alone does",
      () =>
        withWorld((world) =>
          Effect.gen(function* () {
            const { service, current } = yield* following(world);
            yield* useVerify;
            const before = yield* current;
            const factoryBefore = yield* service.subscribe.pipe(
              Stream.runHead,
              Effect.map(Option.getOrThrow),
            );
            yield* start(canonicalRef);
            yield* drain;
            const factoryAfter = yield* service.subscribe.pipe(
              Stream.runHead,
              Effect.map(Option.getOrThrow),
            );
            assert.isAbove(factoryAfter, factoryBefore);
            assert.strictEqual(yield* current, before + (factoryAfter - factoryBefore));
          }),
        ),
    );

    it.effect("answers a new subscription the same value while nothing has moved", () =>
      withWorld((world) =>
        Effect.gen(function* () {
          const { current } = yield* following(world);
          assert.strictEqual(yield* current, yield* current);
        }),
      ),
    );
  });

  describe("what a delivery has spent", () => {
    const selection = { instanceId: ProviderInstanceId.make("codex"), model: "project-model" };

    /** A delivery that repaired once after a blocking review, then passed its second review. */
    const repairedOnce = (reviewed: boolean) =>
      withWorld(() =>
        Effect.gen(function* () {
          yield* useVerify;
          const started = yield* start(canonicalRef);
          yield* drain;
          const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
          const runs = yield* FactoryStageRunStore.FactoryStageRunStore;
          const current = Option.getOrThrow(yield* store.get(started.deliveryId));
          yield* store.update(started.deliveryId, {
            ...current.state,
            rounds: { fix: 0, review: 1 },
            limits: { maxFixRounds: 2, maxReviewRounds: 2 },
            ...(reviewed
              ? {
                  reviewedExecution: {
                    receiptId: "receipt-1",
                    reviewVersion: 1,
                    roles: { planner: selection, author: selection, reviewer: selection },
                    verifyCommand: { executable: "vp", args: ["test"] },
                    setupCommand: null,
                    limits: {
                      maxFixRounds: 3,
                      maxReviewRounds: 3,
                      maxFixCommitTurns: 2,
                      verifyTimeoutMinutes: 30,
                    },
                    blockingSeverities: ["high"],
                    highRiskEffort: "xhigh",
                    pipelineId: "standard",
                    repository: {
                      projectId,
                      workspaceRoot,
                      publication: {
                        push: [],
                        head: [],
                        provider: "unknown",
                        repository: null,
                        remoteConfig: "reviewed-config",
                      },
                    },
                    runtimeCeiling: "approval-required",
                    promptOverrides: {
                      plan: "absent",
                      author: "absent",
                      review: "absent",
                      "fix-verify": "absent",
                      "fix-review": "absent",
                      "fix-commit": "absent",
                      integrate: "absent",
                    },
                  } satisfies FactoryReviewedExecution,
                }
              : {}),
          });
          // The author's attempt is stored; these follow it as the worker's steps append them.
          for (const stage of ["verify", "review", "repair", "verify", "review"] as const) {
            yield* runs.append({ deliveryId: started.deliveryId, stage });
          }
          return toFactoryDelivery(Option.getOrThrow(yield* get(started.deliveryId))).allowance;
        }),
      );

    it.effect("reports one repair and two review attempts for a delivery with no review", () =>
      Effect.map(repairedOnce(false), (allowance) =>
        assert.deepStrictEqual(allowance, {
          counted: "since_resume",
          verificationFixes: { used: 0, limit: 2, remaining: 2 },
          reviewFollowUps: { used: 1, limit: 2, remaining: 1 },
          fixCommitTurns: { used: 0, limit: 1, remaining: 1 },
          attempts: { verify: 2, review: 2 },
        }),
      ),
    );

    /** One review, then more verify and repair attempts than the timeline's window holds. */
    const longHistory = Effect.gen(function* () {
      yield* useVerify;
      const started = yield* start(canonicalRef);
      yield* drain;
      const runs = yield* FactoryStageRunStore.FactoryStageRunStore;
      yield* runs.append({ deliveryId: started.deliveryId, stage: "review" });
      for (let round = 0; round < 25; round += 1) {
        yield* runs.append({ deliveryId: started.deliveryId, stage: "verify" });
        yield* runs.append({ deliveryId: started.deliveryId, stage: "repair" });
      }
      return started.deliveryId;
    });

    it.effect("counts a review the timeline's window no longer holds, by every read", () =>
      withWorld(() =>
        Effect.gen(function* () {
          const deliveryId = yield* longHistory;
          const service = yield* FactoryService.FactoryService;
          const expected = { verify: 25, review: 1 };

          const read = Option.getOrThrow(yield* get(deliveryId));
          assert.strictEqual(read.stageRuns.length, 50);
          assert.isFalse(read.stageRuns.some(({ stage }) => stage === "review"));
          const snapshot = toFactoryDelivery(read);
          assert.strictEqual(snapshot.stageRuns.length, 50);
          assert.deepStrictEqual(snapshot.allowance?.attempts, expected);

          const [listed] = yield* service.list({});
          assert.deepStrictEqual(toFactoryDelivery(listed!).allowance?.attempts, expected);
          const [forClient] = yield* service.listForClients({});
          assert.deepStrictEqual(toFactoryDelivery(forClient!).allowance?.attempts, expected);

          // What a control answers with reads the same as a later list.
          const stopped = yield* service.stop(deliveryId);
          assert.strictEqual(stopped.stageRuns.length, 50);
          assert.deepStrictEqual(toFactoryDelivery(stopped).allowance?.attempts, expected);
        }),
      ),
    );

    it.effect("reports what remains of a reviewed delivery's cumulative allowance", () =>
      Effect.map(repairedOnce(true), (allowance) =>
        assert.deepStrictEqual(allowance, {
          counted: "whole_delivery",
          verificationFixes: { used: 0, limit: 3, remaining: 3 },
          reviewFollowUps: { used: 1, limit: 3, remaining: 2 },
          fixCommitTurns: { used: 0, limit: 2, remaining: 2 },
          attempts: { verify: 2, review: 2 },
        }),
      ),
    );
  });
});
