import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { FactoryDeliveryId, type FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import { WorkItemId } from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import "../../../orchestration-v2/ThreadLaunchService.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as FactorySettings from "../FactorySettings.ts";
import * as FactoryDeliveryStore from "../persistence/FactoryDeliveryStore.ts";
import * as FactoryStageRunStore from "../persistence/FactoryStageRunStore.ts";
import { stateOf, verifyCommands, type World, withProject } from "../testkit/deliveryHarness.ts";
import { toolLayer } from "./handlers.ts";
import { FactoryToolkit } from "./tools.ts";

type Caller =
  | { readonly thread: OrchestrationV2ThreadShell }
  | { readonly client: "read-only" | "full-access" };

const callerThread = ThreadId.make("thread-caller");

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

/** A tool as `caller` calls it, decoded from its parameters like over MCP. */
const call = (
  caller: Caller,
  name: "factory_status" | "factory_deliver",
  params: Record<string, unknown>,
) =>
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
    (effect) =>
      Effect.flatMap(ThreadManagement.ThreadManagementService, (threads) =>
        Effect.provideService(effect, ThreadManagement.ThreadManagementService, {
          ...threads,
          getThreadShell: (threadId) =>
            "thread" in caller && threadId === caller.thread.id
              ? Effect.succeed(caller.thread)
              : threads.getThreadShell(threadId),
        }),
      ),
  );

interface ProjectStatus {
  readonly projectId: string;
  readonly settings: Record<string, unknown>;
  readonly active: ReadonlyArray<{ readonly deliveryId: string; readonly status: string }>;
  readonly activeTruncated: boolean;
  readonly holding: Record<string, unknown> | null;
  readonly queue: ReadonlyArray<Record<string, unknown>>;
  readonly queueTruncated: boolean;
  readonly notStarting: ReadonlyArray<Record<string, unknown>>;
  readonly queueIncomplete: boolean;
  readonly mainCheck: { readonly last: unknown; readonly running: unknown };
  readonly finished: {
    readonly deliveries: ReadonlyArray<{ readonly deliveryId: string; readonly status: string }>;
    readonly done: number;
    readonly cancelled: number;
  };
  readonly buildBehind: number;
}

/** The project's picture, read with neither delivery nor item. */
const projectStatus = (caller: Caller, params: Record<string, unknown> = {}) =>
  call(caller, "factory_status", params).pipe(
    Effect.map((result) => {
      assert.isFalse(result.isFailure, JSON.stringify(result.result));
      return result.result as ProjectStatus;
    }),
  );

/** Starts the project's one Ready item; its author's turn stays open. */
const startNext = (world: World) =>
  call(threadIn(world.projectId), "factory_deliver", {
    next: true,
    projectId: world.projectId,
  }).pipe(
    Effect.map((result) => {
      assert.isFalse(result.isFailure, JSON.stringify(result.result));
      return (result.result as { readonly delivery: { readonly deliveryId: FactoryDeliveryId } })
        .delivery.deliveryId;
    }),
  );

const setSettings = (
  world: World,
  change: (current: FactoryProjectSettings) => FactoryProjectSettings,
) =>
  Effect.gen(function* () {
    const settings = yield* FactorySettings.FactorySettings;
    const current = yield* settings.get(world.projectId).pipe(Effect.orDie);
    yield* settings.set(world.projectId, change(current)).pipe(Effect.orDie);
  });

/** Marks a delivery as ended `ago` before now, as its last change records its end. */
const endedAgo = (deliveryId: string, hours: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { hours }));
    yield* sql`UPDATE fd_factory_deliveries SET updated_at = ${at} WHERE delivery_id = ${deliveryId}`;
  });

describe("factory_status for a project", () => {
  it.live("lists the running and blocked deliveries and the one that ended an hour ago", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        // The project's item, blocked once its author's run fails.
        const blocked = yield* startNext(world);
        const author = yield* world.launched(blocked);
        yield* world.endRun(author.runId, "failed");
        const blockedState = yield* stateOf(blocked);
        assert.strictEqual(blockedState.status, "blocked");

        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        const itemOf = (itemId: string) => ({
          sourceId: world.itemRef.sourceId,
          itemId: WorkItemId.make(itemId),
        });
        const insert = (
          deliveryId: string,
          itemId: string,
          status: "running" | "done" | "cancelled",
          projectId = world.projectId,
        ) =>
          store.insert({
            deliveryId: FactoryDeliveryId.make(deliveryId),
            projectId,
            itemRef: itemOf(itemId),
            state: { ...blockedState, status, block: null },
          });
        yield* insert("delivery-running", "fd-r00001", "running");
        yield* insert("delivery-done", "fd-d00001", "done");
        yield* endedAgo("delivery-done", 1);
        // Ended before the last 24 hours, and of another project: neither is listed.
        yield* insert("delivery-old", "fd-d00002", "cancelled");
        yield* endedAgo("delivery-old", 30);
        yield* insert("delivery-elsewhere", "fd-d00003", "done", ProjectId.make("project-other"));
        yield* endedAgo("delivery-elsewhere", 1);

        const answer = yield* projectStatus(threadIn(world.projectId));

        assert.strictEqual(answer.projectId, world.projectId);
        assert.deepStrictEqual(
          answer.active.map(({ deliveryId, status }) => ({ deliveryId, status })),
          [
            { deliveryId: "delivery-running", status: "running" },
            { deliveryId: blocked, status: "blocked" },
          ],
        );
        assert.isFalse(answer.activeTruncated);
        assert.deepStrictEqual(
          answer.finished.deliveries.map(({ deliveryId, status }) => ({ deliveryId, status })),
          [{ deliveryId: "delivery-done", status: "done" }],
        );
        assert.strictEqual(answer.finished.done, 1);
        assert.strictEqual(answer.finished.cancelled, 0);
        assert.isNull(answer.holding);
      }),
    ),
  );

  it.live("names each finished delivery's item once, by the reference work_read takes", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const state = yield* stateOf(yield* startNext(world));
        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        const itemRef = { sourceId: world.itemRef.sourceId, itemId: WorkItemId.make("fd-d00001") };
        yield* store.insert({
          deliveryId: FactoryDeliveryId.make("delivery-done"),
          projectId: world.projectId,
          itemRef,
          state: { ...state, status: "done", block: null },
        });
        yield* endedAgo("delivery-done", 1);

        const answer = yield* projectStatus(threadIn(world.projectId));

        const [entry] = answer.finished.deliveries as ReadonlyArray<Record<string, unknown>>;
        assert.strictEqual(answer.finished.deliveries.length, 1);
        assert.deepStrictEqual(Object.keys(entry ?? {}).toSorted(), [
          "deliveryId",
          "endedAt",
          "item",
          "key",
          "pullRequest",
          "rounds",
          "stage",
          "startedAt",
          "status",
          "title",
        ]);
        assert.strictEqual(entry?.item, `${itemRef.sourceId}:${itemRef.itemId}`);
        assert.strictEqual(entry?.deliveryId, "delivery-done");
        assert.strictEqual(entry?.status, "done");
        assert.notProperty(entry, "projectId");
        assert.notProperty(entry, "itemRef");
        assert.strictEqual(answer.finished.done, 1);
        assert.strictEqual(answer.finished.cancelled, 0);
      }),
    ),
  );

  it.live(
    "lists a finished delivery's repair rounds, without notPassed when every run passed",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const state = yield* stateOf(yield* startNext(world));
          const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
          const runs = yield* FactoryStageRunStore.FactoryStageRunStore;
          const deliveryId = FactoryDeliveryId.make("delivery-clean");
          yield* store.insert({
            deliveryId,
            projectId: world.projectId,
            itemRef: { sourceId: world.itemRef.sourceId, itemId: WorkItemId.make("fd-d00001") },
            state: { ...state, status: "done", block: null, rounds: { fix: 1, review: 2 } },
          });
          for (const stage of ["author", "verify", "review"] as const) {
            const run = yield* runs.append({ deliveryId, stage });
            yield* runs.finish({ deliveryId, stage, attempt: run.attempt, outcome: "passed" });
          }
          yield* endedAgo(deliveryId, 1);

          const answer = yield* projectStatus(threadIn(world.projectId));

          const [entry] = answer.finished.deliveries as ReadonlyArray<Record<string, unknown>>;
          assert.strictEqual(entry?.deliveryId, deliveryId);
          assert.deepStrictEqual(entry?.rounds, { fix: 1, review: 2 });
          assert.notProperty(entry, "notPassed");
        }),
      ),
  );

  it.live("lists the stage runs of a finished delivery that did not pass, oldest first", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const state = yield* stateOf(yield* startNext(world));
        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        const runs = yield* FactoryStageRunStore.FactoryStageRunStore;
        const deliveryId = FactoryDeliveryId.make("delivery-resumed");
        yield* store.insert({
          deliveryId,
          projectId: world.projectId,
          itemRef: { sourceId: world.itemRef.sourceId, itemId: WorkItemId.make("fd-d00001") },
          state: { ...state, status: "done", block: null, rounds: { fix: 0, review: 0 } },
        });
        for (const [stage, outcome] of [
          ["author", "blocked"],
          ["author", "passed"],
          ["verify", "passed"],
        ] as const) {
          const run = yield* runs.append({ deliveryId, stage });
          yield* runs.finish({ deliveryId, stage, attempt: run.attempt, outcome });
        }
        yield* endedAgo(deliveryId, 1);

        const answer = yield* projectStatus(threadIn(world.projectId));

        const [entry] = answer.finished.deliveries as ReadonlyArray<Record<string, unknown>>;
        assert.strictEqual(entry?.deliveryId, deliveryId);
        assert.deepStrictEqual(entry?.rounds, { fix: 0, review: 0 });
        assert.deepStrictEqual(entry?.notPassed, [
          { stage: "author", attempt: 1, outcome: "blocked" },
        ]);
      }),
    ),
  );

  it.live("says the next start is held at the project's limit", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* setSettings(world, (current) => ({
          ...current,
          limits: { ...current.limits, maxActiveDeliveries: 1 },
        }));
        const running = yield* startNext(world);
        yield* world.launched(running);

        const answer = yield* projectStatus(threadIn(world.projectId));

        assert.strictEqual(answer.settings["deliveriesAtOnce"], 1);
        assert.deepStrictEqual(
          answer.active.map(({ deliveryId }) => deliveryId),
          [running],
        );
        assert.deepStrictEqual(answer.holding, {
          type: "at_limit",
          active: 1,
          limit: 1,
          message:
            "Nothing was started: the project has 1 delivery in progress and allows 1 at once. Factory starts the next item once one is done, cancelled or blocked.",
        });
      }),
    ),
  );

  it.live("says a failed main check holds the next start, without its log path", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        yield* setSettings(world, (current) => ({
          ...current,
          mainCheckCommand: { executable: "vp", args: ["test", "run", "main-check-secret"] },
        }));
        const logPath = "/state/fd-factory/main-check/project/main-check-3.log";
        const settings = yield* FactorySettings.FactorySettings;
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

        const answer = yield* projectStatus(threadIn(world.projectId));

        assert.deepStrictEqual(answer.holding, {
          type: "main_check_failed",
          commit: "8511c96",
          message:
            "Nothing was started: the autopilot is paused, because the project's main check failed on commit 8511c96. It stays paused until a main check passes: after the next merge, or when the owner runs Check main now in the project's Factory settings.",
        });
        assert.deepStrictEqual(answer.mainCheck, {
          last: { commit: "8511c96", passed: false, finishedAt: "2026-12-01T00:00:00.000Z" },
          running: null,
        });
        assert.strictEqual(answer.settings["mainCheckCommandSet"], true);
        const text = JSON.stringify(answer);
        assert.notInclude(text, "main-check-3.log");
        assert.notInclude(text, "/state/fd-factory");
        assert.notInclude(text, "logPath");
        // Nor any command's text.
        assert.notInclude(text, "main-check-secret");
        assert.notInclude(text, "checks passed");
      }),
    ),
  );

  it.live("says a main check runs when it falls back to the verify command", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const flags = Effect.map(projectStatus(threadIn(world.projectId)), ({ settings }) => ({
          mainCheckCommandSet: settings["mainCheckCommandSet"],
          mainCheckRuns: settings["mainCheckRuns"],
        }));

        assert.deepStrictEqual(yield* flags, { mainCheckCommandSet: false, mainCheckRuns: true });

        yield* setSettings(world, (current) => ({
          ...current,
          mainCheckCommand: { executable: "vp", args: ["run", "main-check"] },
        }));
        assert.deepStrictEqual(yield* flags, { mainCheckCommandSet: true, mainCheckRuns: true });

        yield* setSettings(world, (current) => ({
          ...current,
          mainCheckCommand: null,
          verifyCommand: null,
        }));
        assert.deepStrictEqual(yield* flags, { mainCheckCommandSet: false, mainCheckRuns: false });
      }),
    ),
  );

  it.live("answers empty lists and nothing holding for a project without deliveries", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const expected: ProjectStatus = {
          projectId: world.projectId,
          settings: {
            start: "owner",
            merge: "owner",
            planApproval: "owner",
            deliveriesAtOnce: null,
            queueLabel: "autopilot",
            verifyCommandSet: true,
            mainCheckCommandSet: false,
            mainCheckRuns: true,
          },
          active: [],
          activeTruncated: false,
          holding: null,
          // The harness's item carries no queue label.
          queue: [],
          queueTruncated: false,
          notStarting: [],
          queueIncomplete: false,
          mainCheck: { last: null, running: null },
          finished: { deliveries: [], done: 0, cancelled: 0 },
          buildBehind: 0,
        };

        // The calling thread's project, in plan mode too, or one a read-only client names.
        assert.deepStrictEqual(yield* projectStatus(threadIn(world.projectId)), expected);
        assert.deepStrictEqual(
          yield* projectStatus(threadIn(world.projectId, { interactionMode: "plan" })),
          expected,
        );
        assert.deepStrictEqual(
          yield* projectStatus({ client: "read-only" }, { projectId: world.projectId }),
          expected,
        );
      }),
    ),
  );
});
