/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { projectAssistantThreadId } from "@t3tools/shared/fd/assistant";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import "../../orchestration-v2/ThreadLaunchService.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { newAssignment, type Assignment, type ExecutorKind } from "./portfolio.ts";
import * as Assistant from "./ProjectAssistant.ts";
import { AssistantToolkit, toolLayer } from "./tools.ts";

const projectId = ProjectId.make("project:mcp-test");
const callerId = ThreadId.make(projectAssistantThreadId(projectId));

const assignmentOf = (executor: ExecutorKind): Assignment => ({
  ...newAssignment({
    assignmentId: "a1",
    projectId,
    executor,
    ideaId: "idea-1",
    at: "2026-12-09T00:00:00.000Z",
  }),
  state: "queued",
});

/** The assistant tools as the project's assistant calls them, over a service answering `executor`. */
const call = (
  executor: ExecutorKind,
  name: "assistant_assign" | "assistant_control",
  params: Record<string, unknown>,
) =>
  Effect.gen(function* () {
    const toolkit = yield* AssistantToolkit;
    const output = yield* toolkit.handle(name, params as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((results) => results.at(-1)!),
    );
    assert.isFalse(output.isFailure, JSON.stringify(output.result));
    return output.result as Assignment & { readonly replyNote?: string };
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(toolLayer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.mock(Assistant.ProjectAssistant)({
              enqueue: () => Effect.succeed(assignmentOf(executor)),
              control: () => Effect.succeed(assignmentOf(executor)),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (threadId) =>
                Effect.succeed({ ...liveThreadShell(threadId), projectId }),
            }),
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("environment"),
              requestNamespace: "session",
              thread: {
                threadId: callerId,
                providerSessionId: "session",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
              client: undefined,
              issuedAt: 0,
              capabilities: new Set(["orchestration" as const]),
            }),
          ),
        ),
      ),
    ),
  );

const assign = (executor: ExecutorKind) =>
  call(executor, "assistant_assign", {
    assignmentId: "a1",
    projectId,
    ideaId: "idea-1",
    ...(executor === "factory" ? { executor } : {}),
  });

const NO_PROMISE = "You cannot report back later";

describe("assistant queue and control results", () => {
  it.effect("tell the assistant where a queued Factory assignment shows progress", () =>
    Effect.gen(function* () {
      const queued = yield* assign("factory");
      assert.strictEqual(queued.assignmentId, "a1");
      assert.strictEqual(queued.state, "queued");
      assert.include(queued.replyNote, NO_PROMISE);
      assert.include(queued.replyNote, "Factory section in Work");
      assert.include(queued.replyNote, "Factory page");
      assert.include(queued.replyNote, "Assignments list");
    }),
  );

  it.effect("tell the assistant where progress shows after a stop, resume or retry", () =>
    Effect.gen(function* () {
      for (const action of ["stop", "resume", "retry"] as const) {
        const controlled = yield* call("factory", "assistant_control", {
          assignmentId: "a1",
          action,
        });
        assert.include(controlled.replyNote, NO_PROMISE, action);
        assert.include(controlled.replyNote, "Factory section in Work", action);
      }
      const cancelled = yield* call("factory", "assistant_control", {
        assignmentId: "a1",
        action: "cancel",
      });
      assert.notProperty(cancelled, "replyNote");
    }),
  );

  it.effect("name the Assignments list and worker's thread for another executor", () =>
    Effect.gen(function* () {
      for (const executor of ["foredeck", "looper"] as const) {
        const queued = yield* assign(executor);
        assert.include(queued.replyNote, NO_PROMISE, executor);
        assert.include(queued.replyNote, "Assignments list", executor);
        assert.include(queued.replyNote, "worker's thread", executor);
        assert.notInclude(queued.replyNote, "Factory", executor);
      }
      const resumed = yield* call("foredeck", "assistant_control", {
        assignmentId: "a1",
        action: "resume",
      });
      assert.include(resumed.replyNote, "worker's thread");
      assert.notInclude(resumed.replyNote, "Factory");
    }),
  );
});
