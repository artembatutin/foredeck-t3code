/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_WS_METHODS,
  FactoryDeliveryId,
  FactoryError,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../../mcp/McpToolAccess.testkit.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ServerRuntimeStartup from "../../../serverRuntimeStartup.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { WorkService } from "../../work-management/index.ts";
import * as FactoryChildren from "../FactoryChildren.ts";
import * as FactoryPlanning from "../FactoryPlanning.ts";
import * as FactoryPullRequest from "../FactoryPullRequest.ts";
import * as FactoryRecord from "../FactoryRecord.ts";
import * as FactoryReview from "../FactoryReview.ts";
import * as FactoryBuildBehind from "../FactoryBuildBehind.ts";
import * as FactoryBranchCleanup from "../FactoryBranchCleanup.ts";
import * as FactoryMainCheck from "../FactoryMainCheck.ts";
import * as FactoryService from "../FactoryService.ts";
import * as FactorySettings from "../FactorySettings.ts";
import * as FactoryThreadEffects from "../FactoryThreadEffects.ts";
import * as FactoryWorkComments from "../FactoryWorkComments.ts";
import * as FactoryWorker from "../FactoryWorker.ts";
import * as Factory from "../index.ts";
import * as FactoryDeliveryStore from "../persistence/FactoryDeliveryStore.ts";
import { advance } from "../pipeline/engine.ts";
import {
  type FactoryDeliveryState,
  type FactoryEvent,
  queuedDeliveryState,
} from "../pipeline/state.ts";
import { wsHandlers } from "../rpc/handlers.ts";
import { idleAutoStart } from "../testkit/autoStart.ts";
import { unusedCommandSetup as commands } from "../testkit/commandSetup.ts";
import * as FactoryVerifyRunner from "../verify/FactoryVerifyRunner.ts";
import { toolLayer } from "./handlers.ts";
import { FactoryToolkit } from "./tools.ts";
import { requireRoleModel } from "../testkit/roleModel.ts";

const noMainCheck = FactoryMainCheck.FactoryMainCheck.of({
  run: () => Effect.die("The main check is not run in this test."),
  start: () => Effect.die("The main check is not run in this test."),
  mark: () => Effect.void,
  unmark: () => Effect.void,
  pending: () => Effect.succeedNone,
  changes: Stream.make(0),
});

const noBuildBehind = FactoryBuildBehind.FactoryBuildBehind.of({ get: () => Effect.succeed(0) });

const projectId = ProjectId.make("project-alpha");
const sourceId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const markdownSourceId = WorkSourceId.make("0c41a0d4-58f1-4a43-9d36-5d0a3a6c1b77");
const itemRef = { sourceId, itemId: WorkItemId.make("12") };
const markdownItemRef = { sourceId: markdownSourceId, itemId: WorkItemId.make("fd-aaaaaa") };
const caller = ThreadId.make("thread-caller");

const MESSAGE =
  "Factory no longer starts a parent delivery. Split the item with Break down in Work, then deliver the items you create.";

/**
 * An item of a GitHub Issues source and one of a Markdown source, in a project this environment
 * does not have. A parent start is refused before the source is read, so the services past it are
 * stubs; a single start reads the source and stops at the project.
 */
const layer = FactoryService.layer.pipe(
  Layer.provideMerge(
    FactoryWorker.layer.pipe(
      Layer.provide(Layer.mock(FactoryMainCheck.FactoryMainCheck)({})),
      Layer.provide(Layer.mock(FactoryBranchCleanup.FactoryBranchCleanup)({})),
    ),
  ),
  // Transition comments are posted in FactoryWorkComments.test.ts; none is posted here.
  Layer.provide(Layer.mock(FactoryWorkComments.FactoryWorkComments)({ post: () => Effect.void })),
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(ProjectStore.ProjectStoreV2)({ get: () => Effect.succeedNone }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
      Layer.mock(FactoryThreadEffects.FactoryThreadEffects)({ requireRoleModel }),
      Layer.mock(FactoryVerifyRunner.FactoryVerifyRunner)({}),
      Layer.mock(FactoryChildren.FactoryChildren)({}),
      Layer.mock(FactoryPlanning.FactoryPlanning)({}),
      Layer.mock(FactoryReview.FactoryReview)({}),
      Layer.mock(FactoryRecord.FactoryRecord)({}),
      Layer.mock(FactoryPullRequest.FactoryPullRequest)({}),
      Layer.mock(GitVcsDriver.GitVcsDriver)({}),
    ),
  ),
  Layer.provideMerge(
    Layer.mock(WorkService.WorkService)({
      canonicalRef: Effect.succeed,
      resolveSource: (id) =>
        Effect.succeed({
          stored:
            id === markdownSourceId
              ? { sourceId: markdownSourceId, projectId, kind: "markdown" }
              : { sourceId, projectId, kind: "github" },
        } as unknown as WorkService.ResolvedSource),
    }),
  ),
  Layer.provideMerge(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      // The access gate reads the calling thread's shell: live, in its project.
      getThreadShell: (threadId) =>
        Effect.succeed(threadId === caller ? { ...liveThreadShell(caller), projectId } : null),
    }),
  ),
  Layer.provideMerge(FactorySettings.layer),
  Layer.provideMerge(Factory.layerPersistence),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);

const decodeSettings = Schema.decodeUnknownSync(FactoryProjectSettings);
const encodeError = Schema.encodeSync(FactoryError);
/** A project ready to deliver from, so nothing but the parent itself can refuse a start. */
const configure = Effect.flatMap(FactorySettings.FactorySettings, (settings) =>
  settings.set(
    projectId,
    decodeSettings({ verifyCommand: { executable: "vp", args: ["test", "run"] } }),
  ),
);

const deliveryRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count FROM fd_factory_deliveries
  `;
  return row?.count;
});

/**
 * A parent stored before parents were retired, as its planner launch left it: the plan stage
 * awaiting the planner's run.
 */
const storedParentId = FactoryDeliveryId.make("delivery-parent");
const seedStoredParent = Effect.gen(function* () {
  const events: ReadonlyArray<FactoryEvent> = [
    { type: "start" },
    {
      type: "thread.launched",
      effectId: 1,
      threadId: ThreadId.make("thread-planner"),
      runId: RunId.make("run-plan"),
      worktreePath: "/worktrees/fd-aaaaaa",
      baseline: "b".repeat(40),
    },
  ];
  const state = events.reduce<FactoryDeliveryState>(
    (current, event) => advance(current, event).delivery,
    queuedDeliveryState({ kind: "parent", branch: "work/fd-aaaaaa", baseRef: "HEAD" }),
  );
  yield* Effect.flatMap(FactoryDeliveryStore.FactoryDeliveryStore, (deliveries) =>
    deliveries.insert({
      deliveryId: storedParentId,
      projectId,
      itemRef: markdownItemRef,
      state,
    }),
  );
});

/** `factory_deliver` as a live thread of the project calls it, with any parameters an agent sends. */
const deliver = (params: Readonly<Record<string, string | boolean>>) =>
  Effect.gen(function* () {
    const toolkit = yield* FactoryToolkit;
    return yield* toolkit.handle("factory_deliver", params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((results) => results.at(-1)!),
    );
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
      environmentId: EnvironmentId.make("environment"),
      requestNamespace: "session",
      thread: {
        threadId: caller,
        providerSessionId: "session",
        providerInstanceId: liveThreadShell(caller).providerInstanceId,
      },
      client: undefined,
      issuedAt: 0,
      capabilities: new Set(["orchestration" as const]),
    }),
    Effect.provide(McpToolAccess.HandlersLayer.layer(toolLayer)),
  );

describe("a parent start", () => {
  it.effect("is refused by the service for every source, before anything is written", () =>
    Effect.gen(function* () {
      yield* configure;
      const factory = yield* FactoryService.FactoryService;

      for (const ref of [itemRef, markdownItemRef]) {
        const refused = yield* Effect.flip(factory.start({ itemRef: ref, kind: "parent" }));
        assert.strictEqual(refused._tag, "FactoryParentRetiredError");
        assert.strictEqual(refused.message, MESSAGE);
      }
      assert.strictEqual(yield* deliveryRows, 0);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("repeated under the id of a parent stored before still answers that parent", () =>
    Effect.gen(function* () {
      yield* configure;
      yield* seedStoredParent;
      const factory = yield* FactoryService.FactoryService;

      const repeated = yield* factory.start({
        itemRef: markdownItemRef,
        kind: "parent",
        deliveryId: storedParentId,
      });

      assert.strictEqual(repeated.deliveryId, storedParentId);
      assert.strictEqual(repeated.state.kind, "parent");
      assert.strictEqual(repeated.state.stage, "plan");
      assert.strictEqual(yield* deliveryRows, 1);
      // A new parent of the same item, under no id, is refused all the same.
      const fresh = yield* Effect.flip(factory.start({ itemRef: markdownItemRef, kind: "parent" }));
      assert.strictEqual(fresh._tag, "FactoryParentRetiredError");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("fails the RPC start with fixed text that names Break down", () =>
    Effect.gen(function* () {
      yield* configure;
      const handlers = wsHandlers({
        factory: yield* FactoryService.FactoryService,
        settings: yield* FactorySettings.FactorySettings,
        commands,
        mainCheck: noMainCheck,
        buildBehind: noBuildBehind,
        autoStart: idleAutoStart,
        startup: ServerRuntimeStartup.ServerRuntimeStartup.of({
          awaitCommandReady: Effect.void,
          markHttpListening: Effect.void,
          enqueueCommand: (effect) => effect,
        }),
      });

      for (const ref of [itemRef, markdownItemRef]) {
        const error = yield* Effect.flip(
          handlers[FACTORY_WS_METHODS.factoryDeliveriesStart]({ itemRef: ref, kind: "parent" }),
        );
        assert.deepStrictEqual(encodeError(error as FactoryError), {
          _tag: "FactoryError",
          reason: "unsupported_source",
          message: MESSAGE,
        });
      }
      assert.strictEqual(yield* deliveryRows, 0);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("fails factory_deliver with the fixed text, for a Markdown item too", () =>
    Effect.gen(function* () {
      yield* configure;

      for (const params of [
        { item: `${sourceId}:${itemRef.itemId}`, kind: "parent" },
        { item: `${markdownSourceId}:${markdownItemRef.itemId}`, kind: "parent" },
        { next: true, projectId, kind: "parent" },
      ]) {
        const result = yield* deliver(params);
        assert.isTrue(result.isFailure);
        assert.deepStrictEqual(result.encodedResult, {
          _tag: "FactoryMcpFailure",
          code: "unsupported_source",
          message: MESSAGE,
        });
      }
      assert.strictEqual(yield* deliveryRows, 0);
    }).pipe(Effect.provide(layer)),
  );

  it("is no longer a parameter of factory_deliver", () => {
    const schema = JSON.stringify(Tool.getJsonSchema(FactoryToolkit.tools.factory_deliver));
    assert.notInclude(schema, '"kind"');
    assert.notInclude(FactoryToolkit.tools.factory_deliver.description ?? "", "parent");
  });

  it.effect("leaves a start without a kind to the single item's checks", () =>
    Effect.gen(function* () {
      yield* configure;
      const factory = yield* FactoryService.FactoryService;

      // The next refusal is the project this environment lacks.
      const refused = yield* Effect.flip(factory.start({ itemRef }));
      assert.strictEqual(refused._tag, "FactoryProjectMissingError");
      const single = yield* Effect.flip(factory.start({ itemRef, kind: "single" }));
      assert.strictEqual(single._tag, "FactoryProjectMissingError");
      const result = yield* deliver({ item: `${sourceId}:${itemRef.itemId}` });
      assert.deepInclude(result.encodedResult as object, { code: "project_missing" });
      assert.strictEqual(yield* deliveryRows, 0);
    }).pipe(Effect.provide(layer)),
  );
});
