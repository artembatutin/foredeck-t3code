import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import "../../../orchestration-v2/ThreadLaunchService.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../../mcp/McpToolAccess.testkit.ts";
import { OrchestratorToolkit } from "../../../mcp/toolkits/orchestrator/tools.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import {
  WORK_BREAKDOWN_RULE,
  WORK_ITEM_SIZE_RULE,
  WorkToolkit,
} from "../../work-management/index.ts";
import * as FactorySettings from "../FactorySettings.ts";
import { verifyCommands, withProject } from "../testkit/deliveryHarness.ts";
import { toolLayer } from "./handlers.ts";
import { FactoryToolkit, NEXT_READY_DESCRIPTION } from "./tools.ts";

const callerThread = ThreadId.make("thread-caller");

const threadIn = (
  projectId: ProjectId,
  modes: Parameters<typeof liveThreadShell>[1] = {},
): OrchestrationV2ThreadShell => ({ ...liveThreadShell(callerThread, modes), projectId });

interface GuideAnswer {
  readonly guide: string;
  readonly project: {
    readonly projectId: string;
    readonly queueLabel: string;
    readonly start: string;
    readonly merge: string;
    readonly deliveriesAtOnce: number;
  };
}

/** factory_guide as `thread` calls it, decoded from its parameters like over MCP. */
const readGuide = (thread: OrchestrationV2ThreadShell, params: Record<string, unknown> = {}) =>
  Effect.gen(function* () {
    const toolkit = yield* FactoryToolkit;
    const result = yield* toolkit.handle("factory_guide", params as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((results) => results.at(-1)!),
    );
    assert.isFalse(result.isFailure, JSON.stringify(result.result));
    return result.result as GuideAnswer;
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, {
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
    }),
    Effect.provide(McpToolAccess.HandlersLayer.layer(toolLayer)),
    (effect) =>
      Effect.flatMap(ThreadManagement.ThreadManagementService, (threads) =>
        Effect.provideService(effect, ThreadManagement.ThreadManagementService, {
          ...threads,
          getThreadShell: (threadId) =>
            threadId === thread.id ? Effect.succeed(thread) : threads.getThreadShell(threadId),
        }),
      ),
  );

/** Every tool an agent in a project thread is offered by the toolkits the guide draws on. */
const published = new Set([
  ...Object.keys(FactoryToolkit.tools),
  ...Object.keys(WorkToolkit.tools),
  ...Object.keys(OrchestratorToolkit.tools),
]);
/** The guide names this one as optional: "when you have it". */
const OPTIONAL_TOOLS = new Set(["factory_wait"]);

describe("factory_guide", () => {
  it.live("answers the guide with the project's queue label and its saved start and merge", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const settings = yield* FactorySettings.FactorySettings;
        const current = yield* settings.get(world.projectId).pipe(Effect.orDie);
        yield* settings
          .set(world.projectId, {
            ...current,
            pipeline: { ...current.pipeline, start: "automatic", merge: "automatic" },
            limits: { ...current.limits, maxActiveDeliveries: 3 },
          })
          .pipe(Effect.orDie);

        const answer = yield* readGuide(threadIn(world.projectId));

        assert.deepStrictEqual(answer.project, {
          projectId: world.projectId,
          queueLabel: FACTORY_AUTOPILOT_LABEL,
          start: "automatic",
          merge: "automatic",
          deliveriesAtOnce: 3,
        });
        assert.include(answer.guide, `Ready items with the label \`${FACTORY_AUTOPILOT_LABEL}\``);
        assert.notInclude(answer.guide, "{queueLabel}");
        assert.include(
          answer.guide,
          `An item labeled "${FACTORY_NEEDS_OWNER_LABEL}" waits on the owner: Factory never starts it and the queue skips it as needs_owner.`,
        );
        assert.isBelow(answer.guide.length, 3_500);
      }),
    ),
  );

  it.live("names only published tools in backticks, apart from the one it calls optional", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const answer = yield* readGuide(threadIn(world.projectId));
        const named = [...answer.guide.matchAll(/`([^`]+)`/g)]
          .map(([, name]) => name!)
          .filter((name) => name !== answer.project.queueLabel);

        assert.deepStrictEqual(
          named.filter((name) => !OPTIONAL_TOOLS.has(name) && !published.has(name)),
          [],
        );
        assert.includeMembers(named, [
          "work_list",
          "work_create",
          "factory_queue",
          "factory_wait",
          "work_read",
          "work_read_document",
          "work_propose_items",
        ]);
      }),
    ),
  );

  it.live("says how to plan an item: read it and its pages, then propose for the owner", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { guide } = yield* readGuide(threadIn(world.projectId));
        const plan = guide.slice(guide.indexOf("Plan an item"), guide.indexOf("Work through it"));
        assert.match(plan, /^Plan an item\n1\. `work_read`.*withParent and withDocuments/);
        assert.include(plan, "`work_read_document`");
        assert.include(plan, "`work_propose_items`");
        assert.include(plan, "Only the owner creates items from a proposal.");
      }),
    ),
  );

  it.live("states the size rule where it says how to write an item, within its length", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { guide } = yield* readGuide(threadIn(world.projectId));
        const write = guide.slice(
          guide.indexOf("Write an item Factory can finish"),
          guide.indexOf("Plan an item"),
        );
        assert.include(write, `\n- ${WORK_ITEM_SIZE_RULE} Order the parts with blockedBy.\n`);
        // Factory sizes deliveries for this repository; the Break down's planning rule is not its.
        assert.strictEqual(
          WORK_ITEM_SIZE_RULE,
          "An item changes one of server, web or mobile and asks for at most five behaviors; a contract or shared client model the others need is its own item, which they come after. Anything larger is split into items and ordered.",
        );
        assert.notInclude(guide, WORK_BREAKDOWN_RULE);
        assert.notInclude(guide, "one sitting");
        assert.isBelow(guide.length, 3_500);
      }),
    ),
  );

  it.live("answers a plan-mode caller, since it only reads", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const answer = yield* readGuide(threadIn(world.projectId, { interactionMode: "plan" }));
        assert.strictEqual(answer.project.queueLabel, FACTORY_AUTOPILOT_LABEL);
      }),
    ),
  );

  it("points the queueing and item-writing tools at the guide", () => {
    for (const tool of [FactoryToolkit.tools.factory_queue, FactoryToolkit.tools.factory_deliver]) {
      assert.isTrue(
        tool.description?.endsWith("New to this project's Factory? Read factory_guide once first."),
        tool.name,
      );
    }
    assert.isTrue(
      WorkToolkit.tools.work_create.description?.endsWith(
        "Writing items for Factory: see factory_guide.",
      ),
    );
  });

  it("names every reason factory_status gives for an item not starting", () => {
    const description = FactoryToolkit.tools.factory_status.description ?? "";
    assert.include(description, "start_failed");
    assert.include(description, "retryAt");
    assert.include(description, "refuses every start");
  });

  it("names every answer factory_deliver's next gives when it starts nothing", () => {
    const description = FactoryToolkit.tools.factory_deliver.description ?? "";
    assert.include(description, "waiting");
    assert.include(description, "main_check_running");
    assert.include(description, "usage_limited");
    assert.include(description, "resetAt");
    assert.include(description, "blocked for the same reason at the same stage");
  });

  it("tells the reviewer and the planner to call again after an invalid submission", () => {
    for (const tool of [
      FactoryToolkit.tools.factory_submit_review,
      FactoryToolkit.tools.factory_submit_plan,
    ]) {
      const description = tool.description ?? "";
      assert.notInclude(description, "may call it, once per round", tool.name);
      assert.include(description, "One submission is accepted per round", tool.name);
      assert.include(description, "correct them and call it again", tool.name);
      assert.include(description, "a second invalid one blocks the delivery", tool.name);
    }
  });

  it("describes factory_deliver's next as the guide orders the queue", () => {
    assert.include(NEXT_READY_DESCRIPTION, "priority");
    assert.include(NEXT_READY_DESCRIPTION, "oldest");
    assert.include(NEXT_READY_DESCRIPTION, "factory_guide");
    assert.include(NEXT_READY_DESCRIPTION, "instead of item");
    assert.notInclude(NEXT_READY_DESCRIPTION, "list order");
  });
});
