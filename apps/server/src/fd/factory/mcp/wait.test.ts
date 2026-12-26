import { assert, describe, expect, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tool from "effect/ai/Tool";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import "../../../orchestration-v2/ThreadLaunchService.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import { type WorkActor, WorkService } from "../../work-management/index.ts";
import * as FactoryService from "../FactoryService.ts";
import * as FactoryDeliveryStore from "../persistence/FactoryDeliveryStore.ts";
import { endTurnOnly } from "../testkit/familyThreads.ts";
import {
  authorCommits,
  drainFactory,
  stateOf,
  verifyCommands,
  withProject,
} from "../testkit/deliveryHarness.ts";
import { toolLayer } from "./handlers.ts";
import { FactoryToolkit } from "./tools.ts";

const callerThread = ThreadId.make("thread-caller");

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

/** A thread of the project in the middle of a turn. */
const threadIn = (projectId: ProjectId): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(callerThread),
  projectId,
});

const scopeOf = (thread: OrchestrationV2ThreadShell): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "session",
  thread: {
    threadId: thread.id,
    providerSessionId: "session",
    providerInstanceId: thread.providerInstanceId,
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration" as const]),
});

interface Snapshot {
  readonly deliveryId: FactoryDeliveryId;
  readonly status: string;
  readonly stage?: { readonly name: string };
}

interface WaitAnswer {
  readonly changed: boolean;
  readonly delivery?: Snapshot;
  readonly deliveries?: ReadonlyArray<Snapshot>;
  readonly active?: ReadonlyArray<Snapshot>;
}

/** `factory_wait` as a thread of `projectId` calls it, decoded from its parameters like over MCP. */
const wait = (projectId: ProjectId, params: Record<string, unknown>) => {
  const caller = threadIn(projectId);
  return Effect.gen(function* () {
    const toolkit = yield* FactoryToolkit;
    const result = yield* toolkit.handle("factory_wait", params as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((results) => results.at(-1)!),
    );
    assert.isFalse(result.isFailure, JSON.stringify(result.result));
    return result.result as WaitAnswer;
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf(caller)),
    Effect.provide(McpToolAccess.HandlersLayer.layer(toolLayer)),
    (effect) =>
      Effect.flatMap(ThreadManagement.ThreadManagementService, (threads) =>
        Effect.provideService(effect, ThreadManagement.ThreadManagementService, {
          ...threads,
          getThreadShell: (threadId) =>
            threadId === caller.id ? Effect.succeed(caller) : threads.getThreadShell(threadId),
        }),
      ),
  );
};

/** Lets a forked wait read what it compares against and start listening. */
const letItListen = TestClock.adjust("1 second");

describe("factory_wait declaration", () => {
  it("reads, and takes only optional parameters", () => {
    const tool = FactoryToolkit.tools.factory_wait;
    assert.isTrue(Context.get(tool.annotations, Tool.Readonly));
    const schema = Tool.getJsonSchema(tool) as {
      readonly required?: ReadonlyArray<string>;
      readonly properties?: Record<string, unknown>;
    };
    assert.deepStrictEqual(schema.required ?? [], []);
    expect(Object.keys(schema.properties ?? {}).toSorted()).toStrictEqual([
      "delivery",
      "projectId",
      "timeoutSeconds",
    ]);
  });
});

describe("factory_wait on one delivery", () => {
  it.effect("answers when a running delivery blocks", () =>
    withProject(
      verifyCommands.fails,
      (world) =>
        Effect.gen(function* () {
          // Verify is held while it runs, so the wait starts on a delivery running verify.
          const verifying = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          world.processes.around = (input, run) =>
            input.args.some((arg) => arg.includes("one check failed"))
              ? Deferred.succeed(verifying, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.andThen(run(input)),
                )
              : run(input);
          const author = yield* world.start;
          yield* authorCommits(author.worktreePath, "feat: add the export button");
          yield* endTurnOnly(world, author.runId);
          yield* Deferred.await(verifying);
          const before = yield* stateOf(author.deliveryId);
          assert.strictEqual(before.status, "running");
          assert.strictEqual(before.stage, "verify");

          const waiting = yield* wait(world.projectId, { delivery: author.deliveryId }).pipe(
            Effect.forkChild,
          );
          yield* letItListen;
          assert.isUndefined(waiting.pollUnsafe(), "The wait answered before anything changed.");

          yield* Deferred.succeed(release, undefined);
          yield* drainFactory;
          const answer = yield* Fiber.join(waiting);

          assert.isTrue(answer.changed);
          assert.strictEqual(answer.delivery?.deliveryId, author.deliveryId);
          assert.strictEqual(answer.delivery?.status, "blocked");
          assert.strictEqual(answer.delivery?.stage?.name, "verify");
        }),
      { limits: { maxFixRounds: 0 } },
    ),
  );

  it.effect("answers at once for a done delivery", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
        const stored = Option.getOrThrow(yield* store.get(author.deliveryId));
        yield* store.update(author.deliveryId, { ...stored.state, status: "done", awaiting: null });

        // No clock moves: the answer comes without waiting.
        const answer = yield* wait(world.projectId, { delivery: author.deliveryId });

        assert.isTrue(answer.changed);
        assert.strictEqual(answer.delivery?.deliveryId, author.deliveryId);
        assert.strictEqual(answer.delivery?.status, "done");
      }),
    ),
  );

  it.effect("answers changed false with the delivery at its timeout", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;

        const waiting = yield* wait(world.projectId, {
          delivery: author.deliveryId,
          timeoutSeconds: 30,
        }).pipe(Effect.forkChild);
        yield* letItListen;
        assert.isUndefined(waiting.pollUnsafe(), "The wait answered before its timeout.");
        yield* TestClock.adjust("30 seconds");
        const answer = yield* Fiber.join(waiting);

        assert.isFalse(answer.changed);
        assert.strictEqual(answer.delivery?.deliveryId, author.deliveryId);
        assert.strictEqual(answer.delivery?.status, "running");
        assert.strictEqual(answer.delivery?.stage?.name, "author");
      }),
    ),
  );

  it.effect("answers not_found for an unknown delivery", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const caller = threadIn(world.projectId);
        const result = yield* Effect.gen(function* () {
          const toolkit = yield* FactoryToolkit;
          return yield* toolkit
            .handle("factory_wait", { delivery: "no-such-delivery" })
            .pipe(Stream.unwrap, Stream.runCollect);
        }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scopeOf(caller)),
          Effect.provide(McpToolAccess.HandlersLayer.layer(toolLayer)),
        );
        const last = result.at(-1)!;
        assert.isTrue(last.isFailure);
        assert.deepInclude(last.encodedResult as Record<string, unknown>, {
          _tag: "FactoryMcpFailure",
          code: "not_found",
        });
      }),
    ),
  );
});

describe("factory_wait on a project", () => {
  it.effect("answers with the delivery that started when a second one starts", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const first = yield* world.start;
        const work = yield* WorkService.WorkService;
        const other = yield* work
          .createItem(owner, { sourceId: world.itemRef.sourceId, title: "Add the import button" })
          .pipe(Effect.orDie);

        const waiting = yield* wait(world.projectId, {}).pipe(Effect.forkChild);
        yield* letItListen;
        assert.isUndefined(waiting.pollUnsafe(), "The wait answered before anything started.");

        const service = yield* FactoryService.FactoryService;
        const second = yield* service.start({ itemRef: other.ref }).pipe(Effect.orDie);
        const answer = yield* Fiber.join(waiting);

        assert.isTrue(answer.changed);
        assert.deepStrictEqual(
          answer.deliveries?.map(({ deliveryId }) => deliveryId),
          [second.deliveryId],
        );
        assert.notStrictEqual(second.deliveryId, first.deliveryId);
      }),
    ),
  );

  it.effect("answers changed false with the project's active deliveries at its timeout", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const first = yield* world.start;

        const waiting = yield* wait(world.projectId, { timeoutSeconds: 1 }).pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        const answer = yield* Fiber.join(waiting);

        assert.isFalse(answer.changed);
        assert.deepStrictEqual(
          answer.active?.map(({ deliveryId }) => deliveryId),
          [first.deliveryId],
        );
      }),
    ),
  );
});
