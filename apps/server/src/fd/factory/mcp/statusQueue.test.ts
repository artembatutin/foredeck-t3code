import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope, EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  type WorkItemRef,
  WorkItemId,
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

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];

/** An outside client approved with full access, as the project's own status read takes one. */
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "session",
  thread: undefined,
  client: { sessionId: "client-session", label: "Outside client", access: "full-access" },
  issuedAt: 0,
  capabilities: new Set(["orchestration" as const]),
};

const call = (name: "factory_status" | "factory_deliver", params: Record<string, unknown>) =>
  Effect.gen(function* () {
    const toolkit = yield* FactoryToolkit;
    const result = yield* toolkit.handle(name, params as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((results) => results.at(-1)!),
    );
    assert.isFalse(result.isFailure, JSON.stringify(result.result));
    return result.result as Record<string, unknown>;
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provide(McpToolAccess.HandlersLayer.layer(toolLayer)),
  );

interface QueueStatus {
  readonly queue: ReadonlyArray<Record<string, unknown>>;
  readonly queueTruncated: boolean;
  readonly notStarting: ReadonlyArray<Record<string, unknown>>;
  readonly queueIncomplete: boolean;
}

const queueStatus = (world: World) =>
  Effect.map(
    call("factory_status", { projectId: world.projectId }),
    ({ queue, queueTruncated, notStarting, queueIncomplete }) =>
      ({ queue, queueTruncated, notStarting, queueIncomplete }) as QueueStatus,
  );

/** What `factory_deliver` with next and the queue label starts, as `<sourceId>:<itemId>`. */
const startQueued = (world: World) =>
  Effect.gen(function* () {
    const answer = yield* call("factory_deliver", {
      next: true,
      projectId: world.projectId,
      label: "autopilot",
    });
    const { deliveryId } = answer["delivery"] as {
      readonly deliveryId: FactoryService.FactoryDeliveryWithRuns["deliveryId"];
    };
    return workItemRefString(yield* deliveryRef(deliveryId));
  });

const deliveryRef = (deliveryId: FactoryService.FactoryDeliveryWithRuns["deliveryId"]) =>
  Effect.flatMap(FactoryService.FactoryService, (service) => service.get(deliveryId)).pipe(
    Effect.orDie,
    Effect.map((delivery) => {
      if (Option.isNone(delivery)) return assert.fail(`No delivery ${deliveryId}.`);
      return delivery.value.itemRef;
    }),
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

describe("factory_status for a project's queue", () => {
  it.live(
    "names why an item under a parent in a project of several repositories does not start",
    () =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            yield* writeTasks(world, [
              { id: "fd-s00000", title: "Epic", status: "done" },
              { id: "fd-s00001", title: "First", labels: "autopilot", priority: "high" },
              { id: "fd-s00002", title: "Second", labels: "autopilot", parent: "fd-s00000" },
            ]);

            const status = yield* queueStatus(world);
            assert.deepStrictEqual(
              (status.queue as ReadonlyArray<Record<string, unknown>>).map(({ key }) => key),
              ["fd-s00001"],
            );
            assert.deepStrictEqual(status.notStarting, [
              {
                item: workItemRefString(refIn(world, "fd-s00002")),
                key: "fd-s00002",
                title: "Second",
                reason: "several_repositories",
                message:
                  "Nothing started: an item under a parent cannot yet be delivered in a project of several repositories, since its parent's branch is not made in each repository. Deliver an item with no parent instead.",
              },
            ]);
          }),
        { projectPlan: plainFolderPlan(["api", "web"]) },
      ),
  );

  it.live(
    "lists the labeled todo items in the order next starts them, and next starts the first",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          yield* writeTasks(world, [
            { id: "fd-q00001", title: "Low", labels: "autopilot", priority: "low" },
            { id: "fd-q00002", title: "None", labels: "autopilot" },
            { id: "fd-q00003", title: "High", labels: "autopilot", priority: "high" },
            // Todo and of high priority, but without the queue label: in neither list.
            { id: "fd-q00004", title: "Unlabeled", priority: "high" },
          ]);
          const entry = (
            itemId: string,
            title: string,
            priority: string | null,
            position: number,
          ) => ({
            item: workItemRefString(refIn(world, itemId)),
            key: itemId,
            title,
            priority,
            position,
          });

          const answer = yield* queueStatus(world);

          assert.deepStrictEqual(answer, {
            queue: [
              entry("fd-q00003", "High", "high", 1),
              entry("fd-q00001", "Low", "low", 2),
              entry("fd-q00002", "None", null, 3),
            ],
            queueTruncated: false,
            notStarting: [],
            queueIncomplete: false,
          });
          assert.strictEqual(yield* startQueued(world), answer.queue[0]!["item"]);
        }),
      ),
  );

  it.live("says why each labeled todo item that next skips will not start", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const factory = yield* FactoryService.FactoryService;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const labeled = { labels: "autopilot", priority: "high" } as const;
        yield* writeTasks(world, [
          { id: "fd-n00001", title: "Blocker", status: "in_progress" },
          { ...labeled, id: "fd-n00002", title: "Blocked", blockedBy: "fd-n00001" },
          { ...labeled, id: "fd-n00003", title: "Held" },
          { ...labeled, id: "fd-n00004", title: "Linked" },
          { ...labeled, id: "fd-n00005", title: "Delivering" },
          { id: "fd-n00006", title: "Ready", labels: "autopilot" },
          { ...labeled, id: "fd-n00008", title: "Owner decides", labels: "autopilot, needs-owner" },
          // Unlabeled and blocked: in neither list.
          { id: "fd-n00007", title: "Unlabeled", blockedBy: "fd-n00001" },
        ]);
        yield* work
          .holdThreadResult({
            ref: refIn(world, "fd-n00003"),
            threadId: ThreadId.make("thread-settled"),
            runStatus: "completed",
            at: "2026-11-28T10:00:00.000Z",
          })
          .pipe(Effect.orDie);
        const elsewhere = path.join(path.dirname(world.root), "elsewhere");
        yield* fileSystem.makeDirectory(elsewhere).pipe(Effect.orDie);
        const idle = yield* world.ownerThreadAt(elsewhere, "Look into the linked task.");
        assert.strictEqual(yield* world.endRun(idle.runId, "completed"), "completed");
        yield* work
          .setLink(owner, {
            ref: refIn(world, "fd-n00004"),
            threadId: idle.threadId,
            action: "link",
          })
          .pipe(Effect.orDie);
        const delivering = yield* factory
          .start({ itemRef: refIn(world, "fd-n00005") })
          .pipe(Effect.orDie);
        yield* world.launched(delivering.deliveryId);
        const skipped = (itemId: string, title: string) => ({
          item: workItemRefString(refIn(world, itemId)),
          key: itemId,
          title,
        });

        const answer = yield* queueStatus(world);

        assert.deepStrictEqual(
          answer.queue.map(({ item }) => item),
          [workItemRefString(refIn(world, "fd-n00006"))],
        );
        assert.deepStrictEqual(
          answer.notStarting.toSorted((a, b) => String(a["key"]).localeCompare(String(b["key"]))),
          [
            { ...skipped("fd-n00002", "Blocked"), reason: "blocked", blockedBy: ["fd-n00001"] },
            { ...skipped("fd-n00003", "Held"), reason: "held", outcome: "finished" },
            { ...skipped("fd-n00004", "Linked"), reason: "open_thread", threadId: idle.threadId },
            {
              ...skipped("fd-n00005", "Delivering"),
              reason: "delivering",
              deliveryId: delivering.deliveryId,
            },
            { ...skipped("fd-n00008", "Owner decides"), reason: "needs_owner" },
          ],
        );
        assert.isFalse(answer.queueIncomplete);
        assert.strictEqual(yield* startQueued(world), answer.queue[0]!["item"]);
      }),
    ),
  );
});
