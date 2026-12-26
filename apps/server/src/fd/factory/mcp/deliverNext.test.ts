import { assert, describe, expect, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, workItemRefString } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import "../../../orchestration-v2/ThreadLaunchService.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { type WorkActor, WorkService } from "../../work-management/index.ts";
import * as FactoryMainCheck from "../FactoryMainCheck.ts";
import * as FactoryService from "../FactoryService.ts";
import * as FactoryDeliveryStore from "../persistence/FactoryDeliveryStore.ts";
import * as FactorySettings from "../FactorySettings.ts";
import {
  drainFactory,
  drainOrchestration,
  stateOf,
  verifyCommands,
  type World,
  withProject,
} from "../testkit/deliveryHarness.ts";
import { toolLayer } from "./handlers.ts";
import { FactoryToolkit } from "./tools.ts";

/** A thread calling the tool, as the access gate reads its shell, or a client from outside T3. */
type Caller =
  | { readonly thread: OrchestrationV2ThreadShell }
  | { readonly client: "read-only" | "full-access" };

const callerThread = ThreadId.make("thread-caller");

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

/** A thread of the project in the middle of a turn, in `modes`. */
const threadIn = (
  projectId: ProjectId,
  modes: Parameters<typeof liveThreadShell>[1] = {},
): Caller => ({ thread: { ...liveThreadShell(callerThread, modes), projectId } });

const scopeOf = (caller: Caller): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "session",
  thread:
    "thread" in caller
      ? {
          threadId: caller.thread.id,
          providerSessionId: "session",
          providerInstanceId: caller.thread.providerInstanceId,
        }
      : undefined,
  client:
    "client" in caller
      ? { sessionId: "client-session", label: "Outside client", access: caller.client }
      : undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration" as const]),
});

type DeliverParams = {
  readonly item?: string;
  readonly next?: boolean;
  readonly label?: string;
  readonly sourceId?: string;
  readonly projectId?: string;
};

/** `factory_deliver` as `caller` calls it, decoded from its parameters like over MCP. */
const deliver = (caller: Caller, params: DeliverParams) =>
  Effect.gen(function* () {
    const toolkit = yield* FactoryToolkit;
    return yield* toolkit.handle("factory_deliver", params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((results) => results.at(-1)!),
    );
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf(caller)),
    Effect.provide(McpToolAccess.HandlersLayer.layer(toolLayer)),
    (call) =>
      Effect.flatMap(ThreadManagement.ThreadManagementService, (threads) =>
        Effect.provideService(call, ThreadManagement.ThreadManagementService, {
          ...threads,
          getThreadShell: (threadId) =>
            "thread" in caller && threadId === caller.thread.id
              ? Effect.succeed(caller.thread)
              : threads.getThreadShell(threadId),
        }),
      ),
  );

/** The failure as the agent receives it: exactly its tag, code and message. */
const assertFailure = (
  result: { readonly isFailure: boolean; readonly encodedResult: unknown },
  failure: { readonly _tag: string; readonly code: string; readonly message?: string },
) => {
  assert.isTrue(result.isFailure, JSON.stringify(result.encodedResult));
  const encoded = result.encodedResult as Record<string, unknown>;
  expect(Object.keys(encoded).toSorted()).toStrictEqual(["_tag", "code", "message"]);
  assert.deepInclude(encoded, failure);
};

const deliveriesOf = (world: World) =>
  Effect.flatMap(FactoryService.FactoryService, (service) =>
    service.list({ projectId: world.projectId }),
  );

/** Nothing was written and no agent started. */
const assertNothingStarted = (world: World) =>
  Effect.gen(function* () {
    yield* drainFactory;
    yield* drainOrchestration;
    assert.deepStrictEqual(yield* deliveriesOf(world), []);
    assert.deepStrictEqual(world.provider.started, []);
  });

describe("factory_deliver declaration", () => {
  it("takes an item or next, with an optional label for next", () => {
    const schema = Tool.getJsonSchema(FactoryToolkit.tools.factory_deliver) as {
      readonly required?: ReadonlyArray<string>;
      readonly properties?: Record<string, unknown>;
    };
    assert.deepStrictEqual(schema.required ?? [], []);
    for (const name of ["item", "next", "label", "projectId"]) {
      assert.property(schema.properties, name);
    }
  });
});

describe("factory_deliver next", () => {
  it.live("starts the project's next Ready item under the caller's runtime mode", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const result = yield* deliver(
          threadIn(world.projectId, { runtimeMode: "auto-accept-edits" }),
          { next: true, projectId: world.projectId },
        );
        assert.isFalse(result.isFailure, JSON.stringify(result.result));
        const { delivery } = result.result as {
          readonly delivery: {
            readonly deliveryId: FactoryDeliveryId;
            readonly status: string;
            readonly itemRef: unknown;
          };
        };
        assert.strictEqual(delivery.status, "running");
        assert.deepStrictEqual(delivery.itemRef, world.itemRef);
        const author = yield* world.launched(delivery.deliveryId);
        const state = yield* stateOf(delivery.deliveryId);
        assert.strictEqual(state.kind, "single");
        assert.strictEqual(state.runtimeModeCeiling, "auto-accept-edits");
        const turn = world.provider.started.find(({ runId }) => runId === author.runId);
        assert.strictEqual(turn?.runtimePolicy.runtimeMode, "auto-accept-edits");

        // Its one item now has a delivery: the next call starts nothing, and says so.
        const again = yield* deliver(threadIn(world.projectId), {
          next: true,
          projectId: world.projectId,
        });
        assert.isFalse(again.isFailure, JSON.stringify(again.result));
        assert.deepStrictEqual(again.result, {
          nothingReady: true,
          incomplete: false,
          message: "No Work item of the project is Ready, so nothing was started.",
        });
        assert.lengthOf(yield* deliveriesOf(world), 1);

        // With one delivery at once, the project is at its limit before anything is listed.
        const settings = yield* FactorySettings.FactorySettings;
        const current = yield* settings.get(world.projectId).pipe(Effect.orDie);
        yield* settings
          .set(world.projectId, {
            ...current,
            limits: { ...current.limits, maxActiveDeliveries: 1 },
          })
          .pipe(Effect.orDie);
        const limited = yield* deliver(threadIn(world.projectId), {
          next: true,
          projectId: world.projectId,
        });
        assert.isFalse(limited.isFailure, JSON.stringify(limited.result));
        assert.deepStrictEqual(limited.result, {
          atLimit: true,
          active: 1,
          limit: 1,
          message:
            "Nothing was started: the project has 1 delivery in progress and allows 1 at once. Factory starts the next item once one is done, cancelled or blocked.",
        });
      }),
    ),
  );

  it.live("says the autopilot is paused while the last main check failed", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const settings = yield* FactorySettings.FactorySettings;
        const current = yield* settings.get(world.projectId).pipe(Effect.orDie);
        yield* settings
          .set(world.projectId, {
            ...current,
            mainCheckCommand: { executable: "vp", args: ["test", "run"] },
          })
          .pipe(Effect.orDie);
        const logPath = "/state/fd-factory/main-check/project/main-check-3.log";
        yield* settings
          .recordMainCheck(world.projectId, {
            commit: "8511c96",
            passed: false,
            code: 1,
            timedOut: false,
            finishedAt: "2026-12-01T00:00:00.000Z",
            logPath,
          })
          .pipe(Effect.orDie);

        const paused = yield* deliver(threadIn(world.projectId), {
          next: true,
          projectId: world.projectId,
        });
        assert.isFalse(paused.isFailure, JSON.stringify(paused.result));
        assert.deepStrictEqual(paused.result, {
          paused: true,
          reason: "main_check_failed",
          commit: "8511c96",
          logPath,
          message: `Nothing was started: the autopilot is paused, because the project's main check failed on commit 8511c96 (log: ${logPath}). It stays paused until a main check passes: after the next merge, or when the owner runs Check main now in the project's Factory settings.`,
        });
        assert.lengthOf(yield* deliveriesOf(world), 0);
      }),
    ),
  );

  it.live("says nothing starts while the main check after a merge has not ended", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const settings = yield* FactorySettings.FactorySettings;
        const current = yield* settings.get(world.projectId).pipe(Effect.orDie);
        const command = { executable: process.execPath, args: ["-e", `console.log("green")`] };
        yield* settings
          .set(world.projectId, { ...current, mainCheckCommand: command })
          .pipe(Effect.orDie);
        const checks = yield* FactoryMainCheck.FactoryMainCheck;
        const next = deliver(threadIn(world.projectId), { next: true, projectId: world.projectId });

        // Asked for by a merge's close-out, its commit not read yet.
        yield* checks.mark(world.projectId);
        const queued = yield* next;
        yield* checks.unmark(world.projectId);
        assert.isFalse(queued.isFailure, JSON.stringify(queued.result));
        assert.deepStrictEqual(queued.result, {
          waiting: true,
          reason: "main_check_running",
          commit: null,
          message:
            "Nothing was started: the project's main check is still running after a merge. Nothing starts until it has finished; if it passes, call next again.",
        });

        // Running on the commit it read.
        const context = yield* Effect.context<Effect.Services<typeof next>>();
        let running: Effect.Success<typeof next> | undefined;
        world.processes.around = (input, run) =>
          input.command === command.executable && running === undefined
            ? Effect.provideContext(next, context).pipe(
                Effect.orDie,
                Effect.tap((result) =>
                  Effect.sync(() => {
                    running = result;
                  }),
                ),
                Effect.andThen(run(input)),
              )
            : run(input);
        const recorded = yield* checks.run(world.projectId).pipe(Effect.orDie);
        world.processes.around = undefined;
        if (recorded._tag === "None") return assert.fail("no main check recorded");
        const { commit } = recorded.value;
        assert.deepStrictEqual(running?.result, {
          waiting: true,
          reason: "main_check_running",
          commit,
          message: `Nothing was started: the project's main check is still running on commit ${commit} after a merge. Nothing starts until it has finished; if it passes, call next again.`,
        });
        assert.lengthOf(yield* deliveriesOf(world), 0);
      }),
    ),
  );

  it.live("says the autopilot is paused while two deliveries share a block", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const result = yield* deliver(threadIn(world.projectId), {
          next: true,
          projectId: world.projectId,
        });
        const { delivery } = result.result as {
          readonly delivery: { readonly deliveryId: FactoryDeliveryId };
        };
        const author = yield* world.launched(delivery.deliveryId);
        yield* world.endRun(author.runId, "failed");
        // A second item of the project blocked the same way.
        const other = { sourceId: world.itemRef.sourceId, itemId: WorkItemId.make("fd-p00001") };
        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        yield* store.insert({
          deliveryId: FactoryDeliveryId.make("delivery-other"),
          projectId: world.projectId,
          itemRef: other,
          state: yield* stateOf(delivery.deliveryId),
        });

        const paused = yield* deliver(threadIn(world.projectId), {
          next: true,
          projectId: world.projectId,
        });
        assert.isFalse(paused.isFailure, JSON.stringify(paused.result));
        const items = [workItemRefString(world.itemRef), workItemRefString(other)];
        assert.deepStrictEqual(paused.result, {
          paused: true,
          reason: "run_ended",
          stage: "author",
          items,
          message: `Nothing was started: the autopilot is paused, because 2 of the project's deliveries (${items.join(", ")}) are blocked with run_ended at author. It stays paused until the owner resumes or cancels one of them.`,
        });
      }),
    ),
  );

  it.live("considers only items with the label", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        yield* work.updateItem(owner, {
          ref: world.itemRef,
          labels: { add: ["autopilot"], remove: [] },
        });

        const other = yield* deliver(threadIn(world.projectId), {
          next: true,
          projectId: world.projectId,
          label: "later",
        });
        assert.isFalse(other.isFailure, JSON.stringify(other.result));
        assert.deepInclude(other.result, { nothingReady: true, incomplete: false });
        yield* assertNothingStarted(world);

        // The label is trimmed like Work's own labels.
        const labelled = yield* deliver(threadIn(world.projectId), {
          next: true,
          projectId: world.projectId,
          label: " autopilot ",
        });
        assert.isFalse(labelled.isFailure, JSON.stringify(labelled.result));
        const { delivery } = labelled.result as {
          readonly delivery: { readonly deliveryId: FactoryDeliveryId; readonly itemRef: unknown };
        };
        assert.deepStrictEqual(delivery.itemRef, world.itemRef);
        yield* world.launched(delivery.deliveryId);
      }),
    ),
  );
});

const incompleteMessage =
  "Nothing Ready was started: a Work source of the project could not be listed whole, and Factory never starts an item past one it could not see.";

/** `factory_deliver` with next, answered by a `startNext` that returns `result` and starts nothing. */
const deliverNextReturning = (world: World, result: FactoryService.FactoryStartNextResult) =>
  Effect.flatMap(FactoryService.FactoryService, (service) =>
    deliver(threadIn(world.projectId), { next: true, projectId: world.projectId }).pipe(
      Effect.provideService(FactoryService.FactoryService, {
        ...service,
        startNext: () => Effect.succeed(result),
      }),
    ),
  );

describe("factory_deliver next with nothing Ready", () => {
  it.live("names the source, and the item and its files, that held the listing", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const result = yield* deliverNextReturning(world, {
          type: "nothing_ready",
          incomplete: true,
          holding: {
            sourceId: "source-1",
            source: "Backlog",
            item: {
              ref: world.itemRef,
              key: "fd-ab12cd",
              files: ["fd-ab12cd-one.md", "fd-ab12cd-two.md"],
              problem: "duplicate_id",
            },
          },
        });
        assert.isFalse(result.isFailure, JSON.stringify(result.result));
        assert.deepStrictEqual(result.result, {
          nothingReady: true,
          incomplete: true,
          holding: {
            sourceId: "source-1",
            source: "Backlog",
            item: {
              key: "fd-ab12cd",
              files: ["fd-ab12cd-one.md", "fd-ab12cd-two.md"],
              problem: "duplicate_id",
            },
          },
          message: `${incompleteMessage} In the Work source Backlog, fd-ab12cd in fd-ab12cd-one.md could not be read (duplicate_id).`,
        });
        yield* assertNothingStarted(world);
      }),
    ),
  );

  it.live("names the source alone when no item is named", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const result = yield* deliverNextReturning(world, {
          type: "nothing_ready",
          incomplete: true,
          holding: { sourceId: "source-1", source: "Backlog" },
        });
        assert.isFalse(result.isFailure, JSON.stringify(result.result));
        assert.deepStrictEqual(result.result, {
          nothingReady: true,
          incomplete: true,
          holding: { sourceId: "source-1", source: "Backlog" },
          message: `${incompleteMessage} The Work source Backlog could not be read completely.`,
        });
      }),
    ),
  );

  it.live("answers as before with no holding, or when the listing was whole", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const unknown = yield* deliverNextReturning(world, {
          type: "nothing_ready",
          incomplete: true,
        });
        assert.deepStrictEqual(unknown.result, {
          nothingReady: true,
          incomplete: true,
          message: incompleteMessage,
        });
        const whole = yield* deliverNextReturning(world, {
          type: "nothing_ready",
          incomplete: false,
        });
        assert.deepStrictEqual(whole.result, {
          nothingReady: true,
          incomplete: false,
          message: "No Work item of the project is Ready, so nothing was started.",
        });
      }),
    ),
  );
});

interface InvalidCall {
  readonly name: string;
  readonly params: (world: World) => DeliverParams;
  readonly message: string;
}

const exactlyOne = "Pass exactly one of item and next: true.";

describe("factory_deliver requests that name no single target", () => {
  it.live.each<InvalidCall>([
    {
      name: "both an item and next",
      params: (world) => ({ item: world.itemKey, next: true, projectId: world.projectId }),
      message: exactlyOne,
    },
    {
      name: "neither an item nor next",
      params: (world) => ({ projectId: world.projectId }),
      message: exactlyOne,
    },
    {
      name: "next false and no item",
      params: (world) => ({ next: false, projectId: world.projectId }),
      message: exactlyOne,
    },
    {
      name: "next with a source",
      params: (world) => ({
        next: true,
        projectId: world.projectId,
        sourceId: world.itemRef.sourceId,
      }),
      message:
        "next delivers a single item from any of the project's sources; pass only projectId and label.",
    },
    {
      name: "a label with an item",
      params: (world) => ({ item: world.itemKey, label: "auto" }),
      message: "label applies only with next.",
    },
  ])("refuses $name as invalid_request before anything is written", ({ params, message }) =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const result = yield* deliver(threadIn(world.projectId), params(world));
        assertFailure(result, { _tag: "FactoryMcpFailure", code: "invalid_request", message });
        yield* assertNothingStarted(world);
      }),
    ),
  );
});

describe("factory_deliver next without projectId", () => {
  it.live("starts the next Ready item of the calling thread's project", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const result = yield* deliver(threadIn(world.projectId), { next: true });
        assert.isFalse(result.isFailure, JSON.stringify(result.result));
        const { delivery } = result.result as {
          readonly delivery: { readonly status: string; readonly itemRef: unknown };
        };
        assert.strictEqual(delivery.status, "running");
        assert.deepStrictEqual(delivery.itemRef, world.itemRef);
        assert.lengthOf(yield* deliveriesOf(world), 1);
      }),
    ),
  );

  it.live("is refused as before for a client outside a thread", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const result = yield* deliver({ client: "full-access" }, { next: true });
        assertFailure(result, {
          _tag: "FactoryMcpFailure",
          code: "invalid_request",
          message: "next needs projectId, the project to deliver from.",
        });
        yield* assertNothingStarted(world);
      }),
    ),
  );
});

interface Refusal {
  readonly name: string;
  readonly caller: (world: World) => Caller;
  readonly projectId?: string;
  readonly failure: { readonly _tag: string; readonly code: string; readonly message?: string };
}

describe("factory_deliver next refusals", () => {
  it.live.each<Refusal>([
    {
      name: "a plan-mode thread",
      caller: (world) => threadIn(world.projectId, { interactionMode: "plan" }),
      failure: { _tag: "FactoryMcpFailure", code: "forbidden" },
    },
    {
      name: "a read-only client",
      caller: () => ({ client: "read-only" }),
      failure: { _tag: "OrchestratorMcpFailure", code: "capability_denied" },
    },
    {
      name: "a project not on this environment",
      caller: (world) => threadIn(world.projectId),
      projectId: "project-gone",
      failure: {
        _tag: "FactoryMcpFailure",
        code: "project_missing",
        message: "The project is not on this environment.",
      },
    },
  ])("refuses $name before anything is written", ({ caller, projectId, failure }) =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const result = yield* deliver(caller(world), {
          next: true,
          projectId: projectId ?? world.projectId,
        });
        assertFailure(result, failure);
        yield* assertNothingStarted(world);
      }),
    ),
  );
});
