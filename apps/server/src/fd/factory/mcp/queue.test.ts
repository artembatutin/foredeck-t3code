import { assert, describe, expect, it } from "@effect/vitest";
import {
  AuthWorkReadScope,
  AuthWorkWriteScope,
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import {
  type WorkItemRef,
  WorkItemId,
  workItemHeld,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import "../../../orchestration-v2/ThreadLaunchService.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { type WorkActor, WorkService } from "../../work-management/index.ts";
import * as FactoryService from "../FactoryService.ts";
import {
  git,
  plainFolderPlan,
  verifyCommands,
  type World,
  withProject,
} from "../testkit/deliveryHarness.ts";
import { toolLayer } from "./handlers.ts";
import { FactoryToolkit } from "./tools.ts";

type Caller =
  | { readonly thread: OrchestrationV2ThreadShell }
  | { readonly client: "read-only" | "full-access" };

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];

/** A thread of the project in the middle of a turn, in `modes`. */
const threadIn = (
  projectId: ProjectId,
  modes: Parameters<typeof liveThreadShell>[1] = {},
): Caller => ({
  thread: { ...liveThreadShell(ThreadId.make("thread-caller"), modes), projectId },
});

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

type ToolName = "factory_queue" | "factory_status" | "factory_deliver";

/** A Factory tool as `caller` calls it, decoded from its parameters like over MCP. */
const callAs = (caller: Caller, name: ToolName, params: Record<string, unknown>) =>
  Effect.gen(function* () {
    const toolkit = yield* FactoryToolkit;
    return yield* toolkit.handle(name, params as never).pipe(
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

/** A call that must succeed, answering its result. */
const succeeds = (caller: Caller, name: ToolName, params: Record<string, unknown>) =>
  Effect.map(callAs(caller, name, params), (result) => {
    assert.isFalse(result.isFailure, JSON.stringify(result.encodedResult));
    return result.result as Record<string, unknown>;
  });

interface QueueAnswer {
  readonly items: ReadonlyArray<Record<string, unknown>>;
  readonly message: string;
}

const queueAs = (caller: Caller, params: Record<string, unknown>) =>
  Effect.map(
    succeeds(caller, "factory_queue", params),
    (answer) => answer as unknown as QueueAnswer,
  );

interface Task {
  readonly id: string;
  readonly title: string;
  readonly status?: "todo" | "in_progress" | "done";
  readonly labels?: string;
  readonly blockedBy?: string;
  readonly priority?: "high" | "medium" | "low";
  /** The id of the item it sits under. */
  readonly parent?: string;
}

/** Writes task files into the harness's Markdown source, commits them and drops Work's caches. */
const writeTasks = (world: World, tasks: ReadonlyArray<Task>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const task of tasks) {
      const text = [
        "---",
        `id: ${task.id}`,
        `title: ${task.title}`,
        `status: ${task.status ?? "todo"}`,
        ...(task.labels === undefined ? [] : [`labels: ${task.labels}`]),
        ...(task.blockedBy === undefined ? [] : [`blocked_by: ${task.blockedBy}`]),
        ...(task.priority === undefined ? [] : [`priority: ${task.priority}`]),
        ...(task.parent === undefined ? [] : [`parent: ${task.parent}`]),
        "created: 2000-01-01T00:00:00.000Z",
        "---",
        "",
      ].join("\n");
      yield* fileSystem.writeFileString(path.join(world.root, "tasks", `${task.id}.md`), text);
    }
    yield* git(world.root, ["add", "-A"]);
    yield* git(world.root, [...identity, "commit", "--no-verify", "-m", "docs: add tasks"]);
    yield* (yield* WorkService.WorkService).refresh(owner, {});
  }).pipe(Effect.orDie);

const refIn = (world: World, itemId: string): WorkItemRef => ({
  sourceId: world.itemRef.sourceId,
  itemId: WorkItemId.make(itemId),
});

const itemOf = (world: World, itemId: string) =>
  Effect.gen(function* () {
    const work = yield* WorkService.WorkService;
    yield* work.refresh(owner, {}).pipe(Effect.orDie);
    return yield* work.getItem(owner, { ref: refIn(world, itemId) }).pipe(Effect.orDie);
  });

const queuedKeys = (world: World) =>
  Effect.map(
    succeeds({ client: "full-access" }, "factory_status", { projectId: world.projectId }),
    ({ queue }) => (queue as ReadonlyArray<Record<string, unknown>>).map(({ key }) => key),
  );

const OWNER_STARTS =
  "Queued. Nothing starts until the owner starts one, or factory_deliver is called with next.";

const UNDER_A_PARENT = {
  reason: "several_repositories",
  message:
    "Nothing started: an item under a parent cannot yet be delivered in a project of several repositories, since its parent's branch is not made in each repository. Deliver an item with no parent instead.",
} as const;

describe("factory_queue", () => {
  it.live(
    "answers an item under a parent queued in a project of several repositories with the reason",
    () =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            yield* writeTasks(world, [
              { id: "fd-s00000", title: "Epic", status: "done" },
              { id: "fd-s00001", title: "First" },
              { id: "fd-s00002", title: "Second", parent: "fd-s00000" },
            ]);

            const answer = yield* queueAs(threadIn(world.projectId), {
              items: ["fd-s00001", "fd-s00002"],
              action: "add",
            });

            assert.deepStrictEqual(answer, {
              items: [
                {
                  item: workItemRefString(refIn(world, "fd-s00001")),
                  key: "fd-s00001",
                  queued: true,
                  position: 1,
                },
                {
                  item: workItemRefString(refIn(world, "fd-s00002")),
                  key: "fd-s00002",
                  queued: true,
                  ...UNDER_A_PARENT,
                },
              ],
              message: OWNER_STARTS,
            });
          }),
        { projectPlan: plainFolderPlan(["api", "web"]) },
      ),
  );

  it.live("queues two todo items in pick order, and a next start starts the first", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* writeTasks(world, [
          { id: "fd-a00001", title: "Low", priority: "low" },
          { id: "fd-a00002", title: "High", priority: "high" },
        ]);

        const answer = yield* queueAs(threadIn(world.projectId), {
          items: ["fd-a00001", "fd-a00002"],
          action: "add",
        });

        assert.deepStrictEqual(answer, {
          items: [
            {
              item: workItemRefString(refIn(world, "fd-a00001")),
              key: "fd-a00001",
              queued: true,
              position: 2,
            },
            {
              item: workItemRefString(refIn(world, "fd-a00002")),
              key: "fd-a00002",
              queued: true,
              position: 1,
            },
          ],
          message: OWNER_STARTS,
        });
        for (const itemId of ["fd-a00001", "fd-a00002"]) {
          const item = yield* itemOf(world, itemId);
          assert.deepStrictEqual(item.labels, ["autopilot"]);
          assert.strictEqual(item.status, "todo");
        }
        const started = yield* succeeds(threadIn(world.projectId), "factory_deliver", {
          next: true,
          projectId: world.projectId,
          label: "autopilot",
        });
        const { deliveryId } = started["delivery"] as {
          readonly deliveryId: FactoryService.FactoryDeliveryWithRuns["deliveryId"];
        };
        const delivery = yield* Effect.flatMap(FactoryService.FactoryService, (service) =>
          service.get(deliveryId),
        ).pipe(Effect.orDie);
        assert.isTrue(Option.isSome(delivery));
        if (Option.isSome(delivery)) {
          assert.deepStrictEqual(delivery.value.itemRef, refIn(world, "fd-a00002"));
        }
      }),
    ),
  );

  it.live("releases a held item's result and answers its place", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        yield* writeTasks(world, [{ id: "fd-h00001", title: "Held", labels: "autopilot" }]);
        yield* work
          .holdThreadResult({
            ref: refIn(world, "fd-h00001"),
            threadId: ThreadId.make("thread-settled"),
            runStatus: "failed",
            at: "2026-11-28T10:00:00.000Z",
          })
          .pipe(Effect.orDie);
        assert.isTrue(workItemHeld(yield* itemOf(world, "fd-h00001")));

        const answer = yield* queueAs(threadIn(world.projectId), {
          items: ["fd-h00001"],
          action: "add",
        });

        assert.deepStrictEqual(answer.items, [
          {
            item: workItemRefString(refIn(world, "fd-h00001")),
            key: "fd-h00001",
            queued: true,
            position: 1,
          },
        ]);
        const item = yield* itemOf(world, "fd-h00001");
        assert.isFalse(workItemHeld(item));
        assert.strictEqual(item.status, "todo");
      }),
    ),
  );

  it.live("answers blocked for an item an open item blocks", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* writeTasks(world, [
          { id: "fd-b00001", title: "Blocker", status: "in_progress" },
          { id: "fd-b00002", title: "Blocked", blockedBy: "fd-b00001" },
        ]);

        const answer = yield* queueAs(threadIn(world.projectId), {
          items: ["fd-b00002"],
          action: "add",
        });

        assert.deepStrictEqual(answer.items, [
          {
            item: workItemRefString(refIn(world, "fd-b00002")),
            key: "fd-b00002",
            queued: true,
            reason: "blocked",
            blockedBy: ["fd-b00001"],
          },
        ]);
        assert.deepStrictEqual((yield* itemOf(world, "fd-b00002")).labels, ["autopilot"]);
      }),
    ),
  );

  it.live("takes items out of the queue and leaves a running delivery alone", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* FactoryService.FactoryService;
        yield* writeTasks(world, [
          { id: "fd-r00001", title: "Queued", labels: "autopilot" },
          { id: "fd-r00002", title: "Delivering", labels: "autopilot" },
        ]);
        const delivering = yield* factory
          .start({ itemRef: refIn(world, "fd-r00002") })
          .pipe(Effect.orDie);
        yield* world.launched(delivering.deliveryId);
        assert.deepStrictEqual(yield* queuedKeys(world), ["fd-r00001"]);

        const answer = yield* queueAs(threadIn(world.projectId), {
          items: ["fd-r00001", "fd-r00002"],
          action: "remove",
        });

        assert.deepStrictEqual(answer.items, [
          {
            item: workItemRefString(refIn(world, "fd-r00001")),
            key: "fd-r00001",
            queued: false,
            reason: "not_queued",
          },
          {
            item: workItemRefString(refIn(world, "fd-r00002")),
            key: "fd-r00002",
            queued: false,
            reason: "not_queued",
            deliveryId: delivering.deliveryId,
            note: "Its delivery is already running and was left alone; the owner can cancel it in Factory.",
          },
        ]);
        assert.deepStrictEqual(yield* queuedKeys(world), []);
        for (const itemId of ["fd-r00001", "fd-r00002"]) {
          assert.deepStrictEqual((yield* itemOf(world, itemId)).labels, []);
        }
        const still = yield* factory.get(delivering.deliveryId).pipe(Effect.orDie);
        assert.isTrue(Option.isSome(still));
        if (Option.isSome(still)) assert.strictEqual(still.value.state.status, "running");
      }),
    ),
  );

  it.live.each([
    {
      name: "a plan-mode thread",
      caller: (world: World) => threadIn(world.projectId, { interactionMode: "plan" }),
      failure: { _tag: "FactoryMcpFailure", code: "forbidden" },
    },
    {
      name: "a read-only client",
      caller: (): Caller => ({ client: "read-only" }),
      failure: { _tag: "OrchestratorMcpFailure", code: "capability_denied" },
    },
  ])("refuses $name and changes no item", ({ caller, failure }) =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        yield* writeTasks(world, [
          { id: "fd-p00001", title: "Unlabeled" },
          { id: "fd-p00002", title: "Held", labels: "autopilot" },
        ]);
        yield* work
          .holdThreadResult({
            ref: refIn(world, "fd-p00002"),
            threadId: ThreadId.make("thread-settled"),
            runStatus: "failed",
            at: "2026-11-28T10:00:00.000Z",
          })
          .pipe(Effect.orDie);

        for (const action of ["add", "remove"]) {
          const result = yield* callAs(caller(world), "factory_queue", {
            items: ["fd-p00001", "fd-p00002"],
            action,
            projectId: world.projectId,
          });
          assert.isTrue(result.isFailure, JSON.stringify(result.encodedResult));
          assert.deepInclude(result.encodedResult as Record<string, unknown>, failure);
        }

        assert.deepStrictEqual((yield* itemOf(world, "fd-p00001")).labels, []);
        const held = yield* itemOf(world, "fd-p00002");
        assert.deepStrictEqual(held.labels, ["autopilot"]);
        assert.isTrue(workItemHeld(held));
      }),
    ),
  );

  it.live("fails an unknown item alone and queues the others", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* writeTasks(world, [
          { id: "fd-c00001", title: "First", priority: "high" },
          { id: "fd-c00002", title: "Second", priority: "low" },
        ]);

        const answer = yield* queueAs(threadIn(world.projectId), {
          items: ["fd-c00001", "fd-zzzzzz", "fd-c00002"],
          action: "add",
        });

        expect(answer.items.map((entry) => entry["key"] ?? entry["item"])).toStrictEqual([
          "fd-c00001",
          "fd-zzzzzz",
          "fd-c00002",
        ]);
        assert.deepStrictEqual(Object.keys(answer.items[1]!).toSorted(), ["error", "item"]);
        assert.isString(answer.items[1]!["error"]);
        assert.isNotEmpty(answer.items[1]!["error"]);
        assert.deepStrictEqual(
          [answer.items[0]!["position"], answer.items[2]!["position"]],
          [1, 2],
        );
        for (const itemId of ["fd-c00001", "fd-c00002"]) {
          assert.deepStrictEqual((yield* itemOf(world, itemId)).labels, ["autopilot"]);
        }
      }),
    ),
  );
});
