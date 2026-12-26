import { assert, describe, expect, it } from "@effect/vitest";
import { EnvironmentId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import "../../../orchestration-v2/ThreadLaunchService.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as FactorySettings from "../FactorySettings.ts";
import {
  authorCommits,
  drainFactory,
  drainOrchestration,
  ended,
  runReached,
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

/** A thread of the project in the middle of a turn, in `modes`. */
const threadIn = (
  projectId: ProjectId,
  modes: Parameters<typeof liveThreadShell>[1] = {},
  threadId: ThreadId = callerThread,
): Caller => ({ thread: { ...liveThreadShell(threadId, modes), projectId } });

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

/**
 * A Factory tool as `caller` calls it, decoded from its parameters like over MCP. The access gate
 * reads a thread caller's shell from thread management, so the caller's shell is answered there;
 * every other thread is the server's.
 */
const call = (
  caller: Caller,
  name: "factory_control" | "factory_deliver",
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

const control = (
  caller: Caller,
  delivery: FactoryDeliveryId | string,
  action: "stop" | "resume" | "cancel",
) => call(caller, "factory_control", { delivery, action });

type Result = {
  readonly isFailure: boolean;
  readonly result: unknown;
  readonly encodedResult: unknown;
};

/** The delivery the tool answered, failing the test with the tool's failure otherwise. */
const answered = (result: Result) => {
  assert.isFalse(result.isFailure, JSON.stringify(result.result));
  return (
    result.result as {
      readonly delivery: {
        readonly deliveryId: FactoryDeliveryId;
        readonly status: string;
        readonly stage?: { readonly name: string };
      };
    }
  ).delivery;
};

/** The failure as the agent receives it: exactly its tag, code and message. */
const assertFailure = (
  result: Result,
  failure: { readonly _tag: string; readonly code: string; readonly message?: string },
) => {
  assert.isTrue(result.isFailure);
  const encoded = result.encodedResult as Record<string, unknown>;
  expect(Object.keys(encoded).toSorted()).toStrictEqual(["_tag", "code", "message"]);
  assert.deepInclude(encoded, failure);
};

/** Lets the delivery's verify run with a passing command, as the owner fixing it would. */
const fixVerifyCommand = (world: World) =>
  Effect.gen(function* () {
    const settings = yield* FactorySettings.FactorySettings;
    const current = yield* settings.get(world.projectId);
    yield* settings.set(world.projectId, { ...current, verifyCommand: verifyCommands.passes });
  }).pipe(Effect.orDie);

/** Starts a delivery whose verify fails with no fix round left, and returns it blocked there. */
const blockedAtVerify = (world: World, options: Parameters<World["startWith"]>[0] = {}) =>
  Effect.gen(function* () {
    const author = yield* world.startWith(options);
    yield* authorCommits(author.worktreePath, "feat: add the export button");
    yield* world.endRun(author.runId, "completed");
    const state = yield* stateOf(author.deliveryId);
    assert.strictEqual(state.status, "blocked");
    assert.strictEqual(state.stage, "verify");
    assert.deepStrictEqual(state.block, { reason: "verify_failed" });
    return author;
  });

const noFixRounds = { limits: { maxFixRounds: 0 } } as const;

describe("factory_control declaration", () => {
  it("changes the environment and takes a delivery and an action", () => {
    const tool = FactoryToolkit.tools.factory_control;
    assert.isFalse(Context.get(tool.annotations, Tool.Readonly));
    const schema = Tool.getJsonSchema(tool) as {
      readonly type?: string;
      readonly required?: ReadonlyArray<string>;
    };
    assert.strictEqual(schema.type, "object");
    expect([...(schema.required ?? [])].toSorted()).toStrictEqual(["action", "delivery"]);
  });
});

describe("factory_control resume", () => {
  it.live("resumes a blocked delivery from its checkpoint once what blocked it changed", () =>
    withProject(
      verifyCommands.fails,
      (world) =>
        Effect.gen(function* () {
          const author = yield* blockedAtVerify(world);
          yield* fixVerifyCommand(world);

          const delivery = answered(
            yield* control(threadIn(world.projectId), author.deliveryId, "resume"),
          );

          assert.strictEqual(delivery.deliveryId, author.deliveryId);
          assert.strictEqual(delivery.status, "running");
          assert.strictEqual(delivery.stage?.name, "verify");
          // It carries on from verify: a passing receipt, then review, with no new author turn.
          yield* drainFactory;
          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.status, "running");
          assert.strictEqual(state.stage, "review");
          assert.deepStrictEqual(
            state.receipts.map(({ code }) => code),
            [3, 0],
          );
          assert.deepStrictEqual(
            world.provider.started
              .filter((turn) => turn.threadId === author.threadId)
              .map((turn) => turn.runId),
            [author.runId],
          );
        }),
      noFixRounds,
    ),
  );

  it.live("refuses a running delivery with not_allowed_now and changes nothing", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        const before = yield* stateOf(author.deliveryId);

        const result = yield* control(threadIn(world.projectId), author.deliveryId, "resume");

        assertFailure(result, {
          _tag: "FactoryMcpFailure",
          code: "not_allowed_now",
          message: "Only a stopping, stopped or blocked delivery can resume; this one is running.",
        });
        yield* drainFactory;
        assert.deepStrictEqual(yield* stateOf(author.deliveryId), before);
        assert.lengthOf(world.provider.started, 1);
      }),
    ),
  );

  it.live("keeps the runtime ceiling the delivery was stored with", () =>
    withProject(
      verifyCommands.fails,
      (world) =>
        Effect.gen(function* () {
          const author = yield* blockedAtVerify(world, { runtimeModeCeiling: "auto-accept-edits" });
          yield* fixVerifyCommand(world);

          // A full-access caller resumes it: nothing in the call widens the ceiling.
          answered(
            yield* control(
              threadIn(world.projectId, { runtimeMode: "full-access" }),
              author.deliveryId,
              "resume",
            ),
          );
          yield* drainFactory;

          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.runtimeModeCeiling, "auto-accept-edits");
          if (state.awaiting?.type !== "run") return assert.fail("The reviewer is not running.");
          const reviewer = state.awaiting;
          assert.strictEqual(yield* runReached(reviewer.runId, ["starting", ...ended]), "starting");
          yield* drainOrchestration;
          const turn = world.provider.started.find(({ runId }) => runId === reviewer.runId);
          assert.strictEqual(turn?.runtimePolicy.runtimeMode, "auto-accept-edits");
        }),
      noFixRounds,
    ),
  );
});

describe("factory_control cancel", () => {
  it.live("cancels a running delivery, and the item can be delivered again", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;

        const delivery = answered(
          yield* control(threadIn(world.projectId), author.deliveryId, "cancel"),
        );

        assert.strictEqual(delivery.status, "cancelled");
        yield* drainFactory;
        assert.strictEqual((yield* stateOf(author.deliveryId)).status, "cancelled");
        const again = answered(
          yield* call(threadIn(world.projectId), "factory_deliver", { item: world.itemKey }),
        );
        assert.notStrictEqual(again.deliveryId, author.deliveryId);
        assert.strictEqual(again.status, "running");
      }),
    ),
  );
});

describe("factory_control stop", () => {
  it.live("stops a running delivery after its step", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;

        const delivery = answered(
          yield* control(threadIn(world.projectId), author.deliveryId, "stop"),
        );

        assert.strictEqual(delivery.status, "stopping");
        assert.lengthOf(world.provider.interrupted, 0);
      }),
    ),
  );
});

interface CallerRefusal {
  readonly name: string;
  readonly caller: (world: World, author: { readonly threadId: ThreadId }) => Caller;
  readonly failure: { readonly _tag: string; readonly code: string; readonly message?: string };
}

describe("factory_control callers that may not control a delivery", () => {
  it.live.each<CallerRefusal>([
    {
      name: "the delivery's own author thread",
      caller: (world, author) => threadIn(world.projectId, {}, author.threadId),
      failure: {
        _tag: "FactoryMcpFailure",
        code: "forbidden",
        message: "A delivery's own agents cannot control it.",
      },
    },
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
  ])("refuses $name and changes nothing", ({ caller, failure }) =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        const before = yield* stateOf(author.deliveryId);

        const result = yield* control(caller(world, author), author.deliveryId, "cancel");

        assertFailure(result, failure);
        yield* drainFactory;
        assert.deepStrictEqual(yield* stateOf(author.deliveryId), before);
      }),
    ),
  );

  it.live("answers not_found for an unknown delivery", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const result = yield* control(threadIn(world.projectId), "no-such-delivery", "stop");
        assertFailure(result, {
          _tag: "FactoryMcpFailure",
          code: "not_found",
          message: "No Factory delivery has that id.",
        });
      }),
    ),
  );
});
