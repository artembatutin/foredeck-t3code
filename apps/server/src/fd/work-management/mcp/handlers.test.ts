/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ProviderInteractionMode, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { WorkItemCreateInput, WorkListQuery } from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";

import { WorkUnsupported } from "../errors.ts";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as WorkLinkStore from "../persistence/WorkLinkStore.ts";
import * as JiraSource from "../sources/jira/JiraSource.ts";
import * as MarkdownSource from "../sources/markdown/MarkdownSource.ts";
import type { WorkSourceAdapter } from "../sources/WorkSourceAdapter.ts";
import {
  at,
  fakeAdapter,
  jiraConfig,
  makeHarness,
  markdownConfig,
  owner,
  projectRow,
} from "../testkit/fakes.ts";
import * as WorkService from "../WorkService.ts";
import * as WorkThreads from "../WorkThreads.ts";
import { toolLayer } from "./handlers.ts";
import { WorkToolkit } from "./tools.ts";

const projectId = ProjectId.make("project:mcp-test");
const refOf = (item: { readonly ref: { readonly sourceId: string; readonly itemId: string } }) =>
  `${item.ref.sourceId}:${item.ref.itemId}`;
const callerId = ThreadId.make("caller-thread");

const setup = (
  modes: {
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode?: ProviderInteractionMode;
  },
  body?: string,
  /** A Markdown adapter, and the project root it writes under, in place of the fake. */
  source?: { readonly adapter: WorkSourceAdapter; readonly root: string },
  /** Adapters of other kinds, beside the Markdown one. */
  others: ReadonlyArray<WorkSourceAdapter> = [],
  /** Who calls: the caller thread, or an outside MCP client approved with full access. */
  callerKind: "thread" | "client" = "thread",
) =>
  Effect.gen(function* () {
    const markdown = fakeAdapter("markdown");
    const harness = makeHarness([source?.adapter ?? markdown.adapter, ...others]);
    harness.projects.set(projectId, projectRow(projectId, source?.root ?? "/projects/mcp"));
    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const caller = liveThreadShell(callerId, modes);
    /** Threads other than the caller, as the tools read them. */
    const shells = new Map<ThreadId, OrchestrationV2ThreadShell>();
    const dependencies = Layer.mergeAll(
      WorkThreads.layer.pipe(
        Layer.provide(
          Layer.mock(ThreadLaunch.ThreadLaunchService)({
            checkWorktreeBase: () => Effect.void,
            launch: (input) => {
              launched.push(input);
              return Effect.succeed({
                threadId: input.threadId!,
                resumed: false,
              } as ThreadLaunch.ThreadLaunchResult);
            },
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(NodeServices.layer),
        Layer.provide(NodeCrypto.layer),
        Layer.provideMerge(harness.layer),
      ),
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment"),
        requestNamespace: "session",
        thread:
          callerKind === "client"
            ? undefined
            : {
                threadId: callerId,
                providerSessionId: "session",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
        client:
          callerKind === "client"
            ? { sessionId: "client-session", label: "Outside client", access: "full-access" }
            : undefined,
        issuedAt: 0,
        capabilities: new Set(["orchestration" as const]),
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.sync(() => (threadId === callerId ? caller : (shells.get(threadId) ?? null))),
      }),
    );
    // One build, so the tools and the setup share the same in-memory database.
    const context = yield* Layer.build(dependencies);
    const toolkit = yield* WorkToolkit.pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(toolLayer).pipe(
          Layer.provide(Layer.succeedContext(context)),
        ),
      ),
    );
    const call = <Name extends keyof typeof WorkToolkit.tools>(
      name: Name,
      params: Parameters<typeof toolkit.handle<Name>>[1],
    ) =>
      toolkit.handle(name, params).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((chunk) => chunk.at(-1)!),
        Effect.provide(context),
      );
    const item = yield* Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      return yield* work.createItem(owner, {
        sourceId: source.sourceId,
        title: "Ship it",
        ...(body === undefined ? {} : { body }),
      });
    }).pipe(Effect.provide(context));
    const provide = Effect.provide(context);
    return { call, item, launched, markdown, harness, shells, provide };
  });

describe("work MCP tools", () => {
  it("publishes reference-free object-root inputs under unique names", () => {
    const names = Object.values(WorkToolkit.tools).map((tool) => tool.name);
    assert.deepStrictEqual(new Set(names).size, names.length);
    assert.deepStrictEqual(names.sort(), [
      "work_comment",
      "work_create",
      "work_link_thread",
      "work_list",
      "work_propose_items",
      "work_read",
      "work_read_document",
      "work_set_status",
      "work_start_thread",
      "work_update",
    ]);
    for (const tool of Object.values(WorkToolkit.tools)) {
      const schema = Tool.getJsonSchema(tool);
      assert.strictEqual((schema as { type?: string }).type, "object", tool.name);
      assert.notInclude(JSON.stringify(schema), '"$ref"', tool.name);
    }
  });

  it.effect("lets a plan-mode caller read but not write", () =>
    Effect.gen(function* () {
      const { call, item } = yield* setup({ runtimeMode: "full-access", interactionMode: "plan" });
      const read = yield* call("work_read", { item: refOf(item) });
      assert.isFalse(read.isFailure, JSON.stringify(read.result));
      assert.strictEqual((read.result as { title: string }).title, "Ship it");

      const update = yield* call("work_update", { item: refOf(item), priority: "high" });
      assert.isTrue(update.isFailure);
      assert.deepInclude(update.result as object, { _tag: "WorkMcpFailure", code: "forbidden" });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the empty transitions of a source without them", () =>
    Effect.gen(function* () {
      const { call, item } = yield* setup({ runtimeMode: "full-access" });
      const read = yield* call("work_read", { item: refOf(item) });
      assert.isFalse(read.isFailure, JSON.stringify(read.result));
      assert.deepStrictEqual((read.result as { readonly transitions: unknown }).transitions, []);
    }).pipe(Effect.scoped),
  );

  it.effect("reads comments as before, without what the panel's Edit and Delete need", () =>
    Effect.gen(function* () {
      const { call, item, markdown } = yield* setup({ runtimeMode: "full-access" });
      const posted = {
        id: "c1",
        author: { id: "acc-1", label: "Ann" },
        body: "Looks right.",
        createdAt: at,
        updatedAt: at,
      };
      markdown.edit(item.ref.itemId, {
        comments: [{ ...posted, mine: true, edited: true, partial: true }],
        commentsTruncated: true,
        commentsCursor: "50",
      });
      const read = yield* call("work_read", { item: refOf(item) });
      assert.isFalse(read.isFailure, JSON.stringify(read.result));
      const result = read.result as {
        readonly comments: ReadonlyArray<unknown>;
        readonly commentsCursor?: unknown;
      };
      assert.deepStrictEqual(result.comments, [{ ...posted, truncated: false }]);
      assert.notProperty(result, "commentsCursor");
    }).pipe(Effect.scoped),
  );

  it.effect("tells an agent an item's three time totals and none of its logs", () =>
    Effect.gen(function* () {
      const { call, item, markdown } = yield* setup({ runtimeMode: "full-access" });
      markdown.edit(item.ref.itemId, {
        time: {
          originalEstimate: "1d",
          originalEstimateSeconds: 28_800,
          timeSpent: "3h",
          timeSpentSeconds: 10_800,
          remaining: "5h",
          remainingSeconds: 18_000,
          logs: [
            {
              id: "1",
              author: { id: "acc-1", label: "Ann" },
              timeSpent: "3h",
              seconds: 10_800,
              startedAt: at,
              note: "Private note",
              mine: true,
            },
          ],
          logsTruncated: false,
        },
      });
      const read = yield* call("work_read", { item: refOf(item) });
      assert.isFalse(read.isFailure, JSON.stringify(read.result));
      assert.deepStrictEqual((read.result as { readonly time: unknown }).time, {
        originalEstimate: "1d",
        timeSpent: "3h",
        remaining: "5h",
      });
      assert.notInclude(JSON.stringify(read.result), "Private note");
    }).pipe(Effect.scoped),
  );

  it.effect("lets a plan-mode thread propose items and tells it to end its turn", () =>
    Effect.gen(function* () {
      const { call, item, markdown, provide } = yield* setup({
        runtimeMode: "full-access",
        interactionMode: "plan",
      });
      const creates = markdown.count("create");
      const proposed = yield* call("work_propose_items", {
        parent: item.ref.itemId,
        note: "The epic's two steps.",
        items: [
          { title: "Schema", body: "Add the table." },
          { title: "API", body: "Serve it.", priority: "high", after: [1] },
        ],
      });
      assert.isFalse(proposed.isFailure, JSON.stringify(proposed.result));
      const answer = proposed.result as { proposalId: string; proposed: number; message: string };
      assert.strictEqual(answer.proposed, 2);
      assert.include(answer.message, "waits for the owner");
      assert.include(answer.message, "End your turn now");
      assert.include(answer.message, "do not create these items yourself");
      // Nothing reached the source.
      assert.strictEqual(markdown.count("create"), creates);

      const { proposal } = yield* Effect.flatMap(WorkService.WorkService, (work) =>
        work.readProposal(owner, { threadId: callerId }),
      ).pipe(provide);
      assert.strictEqual(proposal?.id, answer.proposalId);
      assert.strictEqual(proposal?.sourceId, item.ref.sourceId);
      assert.strictEqual(proposal?.parent, item.ref.itemId);
      assert.strictEqual(proposal?.note, "The epic's two steps.");
      assert.deepStrictEqual(
        proposal?.entries.map((entry) => [entry.title, entry.after.length]),
        [
          ["Schema", 0],
          ["API", 1],
        ],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a proposal outside a thread, and one whose dependencies cannot stand", () =>
    Effect.gen(function* () {
      const outside = yield* setup(
        { runtimeMode: "full-access" },
        undefined,
        undefined,
        [],
        "client",
      );
      const refused = yield* outside.call("work_propose_items", {
        projectId,
        items: [{ title: "A", body: "" }],
      });
      assert.isTrue(refused.isFailure);
      assert.deepInclude(refused.result as object, { _tag: "OrchestratorMcpFailure" });

      const { call } = yield* setup({ runtimeMode: "full-access" });
      const cycle = yield* call("work_propose_items", {
        items: [
          { title: "A", body: "", after: [2] },
          { title: "B", body: "", after: [1] },
        ],
      });
      assert.isTrue(cycle.isFailure);
      assert.deepInclude(cycle.result as object, {
        _tag: "WorkMcpFailure",
        code: "invalid_request",
        message: "The dependencies form a cycle: item 1 comes after item 2 comes after item 1.",
      });
      const range = yield* call("work_propose_items", {
        items: [{ title: "A", body: "", after: [4] }],
      });
      assert.deepInclude(range.result as object, {
        code: "invalid_request",
        message: "Item 1 comes after 4, but the list has 1 items.",
      });
      const unknown = yield* call("work_propose_items", {
        sourceId: "11111111-1111-4111-8111-111111111111",
        items: [{ title: "A", body: "" }],
      });
      assert.deepInclude(unknown.result as object, { _tag: "WorkMcpFailure", code: "not_found" });
    }).pipe(Effect.scoped),
  );

  it.effect("starts a thread in the caller's own modes, never broader", () =>
    Effect.gen(function* () {
      const { call, item, launched } = yield* setup({ runtimeMode: "approval-required" });
      const started = yield* call("work_start_thread", { item: refOf(item), mode: "plan" });
      assert.isFalse(started.isFailure, JSON.stringify(started.result));
      assert.strictEqual(launched.length, 1);
      assert.strictEqual(launched[0]!.runtimeMode, "approval-required");
      assert.strictEqual(launched[0]!.interactionMode, "default");
      assert.strictEqual(launched[0]!.createdBy, "agent");
      assert.strictEqual(launched[0]!.creationSource, "mcp");
      // No project default model: the caller's model is used.
      assert.deepStrictEqual(launched[0]!.modelSelection, liveThreadShell(callerId).modelSelection);
    }).pipe(Effect.scoped),
  );

  it.effect("says an item changed for an edit of what it asks, and not for a comment", () =>
    Effect.gen(function* () {
      const { call, item } = yield* setup({ runtimeMode: "full-access" });
      yield* call("work_start_thread", { item: refOf(item), mode: "plan" });
      const changed = call("work_read", { item: refOf(item) }).pipe(
        Effect.map(({ result }) => {
          const read = result as {
            readonly revision: string;
            readonly links: ReadonlyArray<{ readonly changedSinceStart: boolean }>;
          };
          return { revision: read.revision, flag: read.links[0]?.changedSinceStart, read };
        }),
      );
      assert.isFalse((yield* changed).flag);
      assert.notProperty((yield* changed).read, "scopeFingerprint");
      yield* call("work_comment", { item: refOf(item), body: "Progress." });
      assert.isFalse((yield* changed).flag);
      yield* call("work_update", { item: refOf(item), priority: "high" });
      assert.isFalse((yield* changed).flag);
      yield* call("work_update", {
        item: refOf(item),
        title: "Ship it soon",
        expectedRevision: (yield* changed).revision,
      });
      assert.isTrue((yield* changed).flag);
    }).pipe(Effect.scoped),
  );

  it.effect("never says a settled thread's requirements changed, and still lists it", () =>
    Effect.gen(function* () {
      const { call, item, harness, shells, provide } = yield* setup({
        runtimeMode: "full-access",
      });
      const open = ThreadId.make("open-thread");
      const settled = ThreadId.make("settled-thread");
      for (const threadId of [open, settled]) {
        const shell = liveThreadShell(threadId, { activeRunId: null });
        harness.threads.set(threadId, shell);
        shells.set(threadId, shell);
      }
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        for (const threadId of [open, settled]) {
          yield* work.setLink(owner, { ref: item.ref, threadId, action: "link" });
        }
        yield* links.updateRun(item.ref.sourceId, item.ref.itemId, settled, {
          status: "completed",
          at,
        });
        const settledShell = {
          ...liveThreadShell(settled, { activeRunId: null }),
          settledAt: DateTime.makeUnsafe(at),
        };
        harness.threads.set(settled, settledShell);
        shells.set(settled, settledShell);
        assert.isTrue(yield* links.settle(item.ref.sourceId, item.ref.itemId, settled));
      }).pipe(provide);
      yield* call("work_update", {
        item: refOf(item),
        title: "Ship it soon",
        expectedRevision: item.revision,
      });

      const read = (yield* call("work_read", { item: refOf(item) })).result as {
        readonly links: ReadonlyArray<{
          readonly threadId: string;
          readonly state: string;
          readonly lastRun: unknown;
          readonly changedSinceStart: boolean;
        }>;
      };
      const byThread = new Map(read.links.map((link) => [link.threadId, link]));
      assert.strictEqual(read.links.length, 2);
      assert.isTrue(byThread.get(open)?.changedSinceStart);
      assert.deepInclude(byThread.get(settled), {
        state: "settled",
        lastRun: { status: "completed", at },
        changedSinceStart: false,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("signs agent comments and disarms bot handles", () =>
    Effect.gen(function* () {
      const { call, item, markdown } = yield* setup({ runtimeMode: "full-access" });
      const result = yield* call("work_comment", {
        item: refOf(item),
        body: "Done; @copilot please review",
      });
      assert.isFalse(result.isFailure, JSON.stringify(result.result));
      const [comment] = markdown.comments;
      assert.include(comment!.body, "`@copilot`");
      assert.include(comment!.body, `— posted by codex via Foredeck (thread ${callerId})`);
      assert.strictEqual(comment!.actorId, `thread:${callerId}`);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses to replace a body longer than work_read showed the agent", () =>
    Effect.gen(function* () {
      const { call, item, markdown } = yield* setup(
        { runtimeMode: "full-access" },
        "x".repeat(16_001),
      );
      const read = yield* call("work_read", { item: refOf(item) });
      const shown = read.result as { readonly body: string; readonly bodyTruncated: boolean };
      assert.isTrue(shown.bodyTruncated);
      const update = yield* call("work_update", {
        item: refOf(item),
        body: shown.body.slice(0, 100),
        expectedRevision: item.revision,
      });
      assert.isTrue(update.isFailure);
      assert.deepInclude(update.result as object, { code: "unsupported" });
      assert.strictEqual(markdown.count("update"), 0);
      // Other fields still change.
      const retitled = yield* call("work_update", {
        item: refOf(item),
        title: "Ship it soon",
        expectedRevision: item.revision,
      });
      assert.isFalse(retitled.isFailure, JSON.stringify(retitled.result));
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a reference it cannot read", () =>
    Effect.gen(function* () {
      const { call } = yield* setup({ runtimeMode: "full-access" });
      const result = yield* call("work_read", { item: "not a reference" });
      assert.isTrue(result.isFailure);
      assert.deepInclude(result.result as object, { code: "invalid_request" });
    }).pipe(Effect.scoped),
  );
  it.effect("says what an item waits on its owner for, the same in work_read and work_list", () =>
    Effect.gen(function* () {
      const { call, item, harness, shells, provide } = yield* setup({
        runtimeMode: "full-access",
      });
      const linked = ThreadId.make("linked-thread");
      const idle = liveThreadShell(linked, { activeRunId: null });
      harness.threads.set(linked, idle);
      shells.set(linked, idle);
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        yield* work.setLink(owner, { ref: item.ref, threadId: linked, action: "link" });
        yield* links.updateRun(item.ref.sourceId, item.ref.itemId, linked, {
          status: "completed",
          at,
          result: { claimedAt: at, postedAt: at },
        });
      }).pipe(provide);
      const seen = Effect.gen(function* () {
        const read = (yield* call("work_read", { item: refOf(item) })).result as {
          readonly waiting: string | null;
          readonly links: ReadonlyArray<{ readonly state: string; readonly lastRun: unknown }>;
        };
        const list = (yield* call("work_list", {})).result as {
          readonly items: ReadonlyArray<{ readonly waiting: string | null }>;
        };
        return {
          read: read.waiting,
          list: list.items.map((entry) => entry.waiting),
          state: read.links[0]?.state,
          lastRun: read.links[0]?.lastRun,
        };
      });

      // The server's own record of the posted result is not an agent's to read.
      assert.deepStrictEqual(yield* seen, {
        read: "finished",
        list: ["finished"],
        state: "idle",
        lastRun: { status: "completed", at },
      });

      shells.set(linked, {
        ...idle,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("request-1"),
          kind: "user_input",
          createdAt: DateTime.makeUnsafe(at),
        },
      });
      assert.deepInclude(yield* seen, {
        read: "needs-input",
        list: ["needs-input"],
        state: "needs-input",
      });

      // Its thread settled and the link went: the result waits on the item itself, in both tools.
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        yield* work.holdThreadResult({
          ref: item.ref,
          threadId: linked,
          runStatus: "failed",
          at,
        });
        yield* work.setLink(owner, { ref: item.ref, threadId: linked, action: "unlink" });
      }).pipe(provide);
      const unlinked = yield* seen;
      assert.deepStrictEqual([unlinked.read, unlinked.list], ["failed", ["failed"]]);
      assert.isUndefined(unlinked.state);

      // A closed item waits on no one, whatever its thread asks.
      yield* call("work_set_status", { item: refOf(item), status: "done" });
      assert.deepInclude(yield* seen, { read: null, list: [null] });
    }).pipe(Effect.scoped),
  );

  it.effect("creates a Markdown item blocked from its first write", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "work-mcp-" });
      const writes: Array<string> = [];
      const adapter = yield* MarkdownSource.make.pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          writeFile: (filePath, bytes, options) => {
            writes.push(new TextDecoder().decode(bytes));
            return fs.writeFile(filePath, bytes, options);
          },
        }),
      );
      const { call, item } = yield* setup({ runtimeMode: "full-access" }, undefined, {
        adapter,
        root,
      });
      writes.length = 0;

      const created = yield* call("work_create", {
        title: "Ship it next",
        labels: ["queue"],
        blockedBy: [item.ref.itemId],
      });
      assert.isFalse(created.isFailure, JSON.stringify(created.result));
      assert.strictEqual(writes.length, 1);
      assert.include(writes[0], `blocked_by: ${item.ref.itemId}`);
      assert.notProperty(created.result, "blockersNotSet");

      const listed = (yield* call("work_list", {})).result as {
        readonly items: ReadonlyArray<{
          readonly title: string;
          readonly blocked: boolean;
          readonly blockedBy: ReadonlyArray<string>;
        }>;
      };
      const blocked = listed.items.find((entry) => entry.title === "Ship it next");
      assert.deepInclude(blocked, { blocked: true, blockedBy: [item.ref.itemId] });
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
  );

  it.effect("hands work_list's assignee, type and status narrowing to the source", () =>
    Effect.gen(function* () {
      const fake = fakeAdapter("markdown");
      const seen: Array<WorkListQuery> = [];
      const adapter: WorkSourceAdapter = {
        ...fake.adapter,
        capabilities: { ...fake.adapter.capabilities, filters: ["assignee", "type", "status"] },
        list: (runtime, query) => {
          seen.push(query);
          return fake.adapter.list(runtime, query);
        },
      };
      const { call } = yield* setup({ runtimeMode: "full-access" }, undefined, {
        adapter,
        root: "/projects/mcp",
      });
      const listed = yield* call("work_list", {
        assignedTo: null,
        types: ["Bug"],
        statusNames: ["In Review"],
      });
      assert.isFalse(listed.isFailure, JSON.stringify(listed.result));
      assert.deepInclude(seen.at(-1), {
        assignedTo: null,
        types: ["Bug"],
        statusNames: ["In Review"],
      });
    }).pipe(Effect.scoped),
  );

  it.effect("creates nothing when a blocker is not a Work item id", () =>
    Effect.gen(function* () {
      const { call, markdown } = yield* setup({ runtimeMode: "full-access" });
      const created = markdown.count("create");
      const result = yield* call("work_create", {
        title: "Ship it next",
        blockedBy: ["not an id"],
      });
      assert.isTrue(result.isFailure);
      assert.deepInclude(result.result as object, { code: "invalid_request" });
      assert.strictEqual(markdown.count("create"), created);
      const listed = (yield* call("work_list", {})).result as {
        readonly items: ReadonlyArray<unknown>;
      };
      assert.strictEqual(listed.items.length, 1);
    }).pipe(Effect.scoped),
  );

  it.effect("answers the created item when a source cannot set its blockers", () =>
    Effect.gen(function* () {
      const fake = fakeAdapter("markdown");
      const adapter: WorkSourceAdapter = {
        ...fake.adapter,
        update: () => Effect.fail(new WorkUnsupported({ detail: "Change blockers elsewhere." })),
      };
      const { call, item } = yield* setup({ runtimeMode: "full-access" }, undefined, {
        adapter,
        root: "/projects/mcp",
      });
      const created = yield* call("work_create", {
        title: "Ship it next",
        blockedBy: [item.ref.itemId],
      });
      assert.isFalse(created.isFailure, JSON.stringify(created.result));
      assert.deepInclude(created.result as object, {
        title: "Ship it next",
        blockersNotSet: true,
        message: "Change blockers elsewhere.",
      });
      assert.strictEqual(fake.count("create"), 2);
    }).pipe(Effect.scoped),
  );

  it.effect("passes a named type through to a source with types", () =>
    Effect.gen(function* () {
      const fake = fakeAdapter("markdown");
      const inputs: Array<WorkItemCreateInput> = [];
      const adapter: WorkSourceAdapter = {
        ...fake.adapter,
        types: true,
        create: (runtime, input, actor) => {
          inputs.push(input);
          return fake.adapter.create(runtime, input, actor);
        },
      };
      const { call } = yield* setup({ runtimeMode: "full-access" }, undefined, {
        adapter,
        root: "/projects/mcp",
      });
      const created = yield* call("work_create", { title: "Plan the epic", type: "Epic" });
      assert.isFalse(created.isFailure, JSON.stringify(created.result));
      assert.deepStrictEqual(
        inputs.filter((input) => input.title === "Plan the epic").map((input) => input.type),
        ["Epic"],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a type for a source without types and creates nothing", () =>
    Effect.gen(function* () {
      const { call, markdown } = yield* setup({ runtimeMode: "full-access" });
      const before = markdown.count("create");
      const result = yield* call("work_create", { title: "Plan the epic", type: "Epic" });
      assert.isTrue(result.isFailure);
      assert.include(JSON.stringify(result.result), "no issue types");
      assert.strictEqual(markdown.count("create"), before);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a malformed estimate with its form, then one a source cannot take", () =>
    Effect.gen(function* () {
      const { call, markdown } = yield* setup({ runtimeMode: "full-access" });
      const before = markdown.count("create");
      const malformed = yield* call("work_create", { title: "Sized", estimate: "4 hours" });
      assert.isTrue(malformed.isFailure);
      assert.include(
        JSON.stringify(malformed.result),
        'The estimate \\"4 hours\\" is not a Jira duration such as 4h, 1d 4h or 30m: weeks, days, hours and minutes, largest first.',
      );
      const untaken = yield* call("work_create", { title: "Sized", estimate: "4h" });
      assert.isTrue(untaken.isFailure);
      assert.include(JSON.stringify(untaken.result), "This source takes no estimates.");
      assert.strictEqual(markdown.count("create"), before);
    }).pipe(Effect.scoped),
  );

  describe("on a Jira source", () => {
    const decoder = new TextDecoder();
    /** A Jira that keeps the "Blocks" links posted to it and lists them on the blocked issue. */
    const jira = (failLinkTo?: string) => {
      const links: Array<{ readonly inward: string; readonly outward: string }> = [];
      const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
        Effect.sync(() => {
          const path = new URL(request.url).pathname;
          const body =
            request.body._tag === "Uint8Array"
              ? (JSON.parse(decoder.decode(request.body.body)) as {
                  readonly inwardIssue: { readonly key: string };
                  readonly outwardIssue: { readonly key: string };
                })
              : undefined;
          const answer = (status: number, json?: unknown) =>
            HttpClientResponse.fromWeb(
              request,
              new Response(json === undefined ? null : JSON.stringify(json), { status }),
            );
          if (path === "/rest/api/3/myself") return answer(200, { accountId: "acc-1" });
          if (path === "/rest/api/3/serverInfo") return answer(200, { deploymentType: "Cloud" });
          if (path === "/rest/api/3/project/PROJ") return answer(200, { key: "PROJ" });
          if (path === "/rest/api/3/issueLinkType") {
            return answer(200, { issueLinkTypes: [{ name: "Blocks" }] });
          }
          if (path.endsWith("/issuetypes")) {
            return answer(200, { issueTypes: [{ id: "3", name: "Task" }] });
          }
          if (request.method === "POST" && path === "/rest/api/3/issue") {
            return answer(201, { id: "10009", key: "PROJ-9" });
          }
          if (request.method === "POST" && path === "/rest/api/3/issueLink") {
            if (body !== undefined && body.inwardIssue.key === failLinkTo) {
              return answer(400, { errorMessages: ["Issue linking is restricted."] });
            }
            if (body !== undefined) {
              links.push({ inward: body.inwardIssue.key, outward: body.outwardIssue.key });
            }
            return answer(201);
          }
          const key = path.split("/").at(-1)!;
          return answer(200, {
            id: "10009",
            key,
            fields: {
              summary: "Next",
              status: { name: "To Do", statusCategory: { key: "new" } },
              updated: "2026-12-07T10:00:00.000+0000",
              issuelinks: links
                .filter((link) => link.outward === key)
                .map((link, index) => ({
                  id: String(index + 1),
                  type: { name: "Blocks" },
                  inwardIssue: {
                    key: link.inward,
                    fields: { status: { statusCategory: { key: "new" } } },
                  },
                })),
            },
          });
        }),
      );
      return JiraSource.make({ readRetries: 0, issueWriteSpacingMs: 0 }).pipe(
        Effect.provide(
          Layer.merge(Layer.succeed(HttpClient.HttpClient, client), SourceControlRateLimit.layer),
        ),
      );
    };

    const createBlocked = (failLinkTo?: string) =>
      Effect.gen(function* () {
        const adapter = yield* jira(failLinkTo);
        const { call, provide } = yield* setup(
          { runtimeMode: "full-access" },
          undefined,
          undefined,
          [adapter],
        );
        const source = yield* Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          return yield* work.saveSource(owner, {
            projectId,
            label: "Jira",
            config: jiraConfig("PROJ"),
            apiToken: "token",
          });
        }).pipe(provide);
        return yield* call("work_create", {
          sourceId: source.sourceId,
          title: "Next",
          blockedBy: ["PROJ-1", "PROJ-2"],
        });
      });

    describe("an epic whose parent is in another project", () => {
      const doneTransitions = [
        { id: "31", name: "Ship", to: { name: "Done", statusCategory: { key: "done" } } },
        { id: "41", name: "Close", to: { name: "Closed", statusCategory: { key: "done" } } },
      ];
      const reading = (
        options: {
          /** PROJ-5 is an Epic, and the project's create metadata answers or fails. */
          readonly typed?: "metadata" | "metadata-fails";
          readonly pages?: boolean;
          /** Whether each type's create fields list time tracking, or that read fails. */
          readonly timeTracking?: boolean | "fails";
        } = {},
      ) =>
        Effect.gen(function* () {
          const paths: Array<string> = [];
          const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
            Effect.sync(() => {
              const path = new URL(request.url).pathname;
              paths.push(path);
              const answer = (json: unknown, status = 200) =>
                HttpClientResponse.fromWeb(request, new Response(JSON.stringify(json), { status }));
              if (path === "/rest/api/3/myself") return answer({ accountId: "acc-1" });
              if (path === "/rest/api/3/issue/createmeta/PROJ/issuetypes") {
                if (options.typed === "metadata-fails") {
                  return answer({ errorMessages: ["Bad request"] }, 400);
                }
                return answer({
                  issueTypes: [
                    { id: "10000", name: "Epic", hierarchyLevel: 1 },
                    { id: "10001", name: "Story", hierarchyLevel: 0 },
                    { id: "10002", name: "Task", hierarchyLevel: 0 },
                    { id: "10003", name: "Bug", hierarchyLevel: 0 },
                    { id: "10004", name: "Sub-task", subtask: true, hierarchyLevel: -1 },
                  ],
                });
              }
              if (path.startsWith("/rest/api/3/issue/createmeta/PROJ/issuetypes/")) {
                if (options.timeTracking === "fails") {
                  return answer({ errorMessages: ["Bad request"] }, 400);
                }
                const fields =
                  options.timeTracking === true ? ["summary", "timetracking"] : ["summary"];
                return answer({ values: fields.map((fieldId) => ({ fieldId })) });
              }
              if (path === "/rest/api/3/serverInfo") return answer({ deploymentType: "Cloud" });
              if (path === "/rest/api/3/project/PROJ") return answer({ key: "PROJ" });
              if (path.endsWith("/comment")) return answer({ comments: [] });
              if (path === "/rest/api/3/search/jql") return answer({ issues: [] });
              if (path === "/rest/api/3/issue/PROJ-5/remotelink") {
                if (options.pages === false) return answer([]);
                return answer([
                  {
                    object: {
                      url: "https://acme.atlassian.net/wiki/spaces/ENG/pages/111/Requirements",
                      title: "Requirements",
                    },
                  },
                ]);
              }
              if (path === "/rest/api/3/issue/INIT-1/remotelink") return answer([]);
              if (path === "/wiki/api/v2/pages/111") {
                return answer({
                  title: "Requirements",
                  body: {
                    atlas_doc_format: {
                      value: JSON.stringify({
                        type: "doc",
                        content: [
                          { type: "paragraph", content: [{ type: "text", text: "Must work" }] },
                        ],
                      }),
                    },
                  },
                });
              }
              if (path === "/rest/api/3/issue/INIT-1") {
                return answer({
                  id: "20001",
                  key: "INIT-1",
                  fields: {
                    description: {
                      type: "doc",
                      content: [
                        { type: "paragraph", content: [{ type: "text", text: "Grow revenue" }] },
                      ],
                    },
                  },
                });
              }
              if (path === "/rest/api/3/issue/PROJ-5/transitions") {
                return answer({ transitions: doneTransitions });
              }
              return answer({
                id: "10005",
                key: "PROJ-5",
                transitions: doneTransitions,
                fields: {
                  summary: "Checkout epic",
                  status: { name: "To Do", statusCategory: { key: "new" } },
                  ...(options.typed === undefined
                    ? {}
                    : { issuetype: { id: "10000", name: "Epic" } }),
                  updated: "2026-12-07T10:00:00.000+0000",
                  parent: {
                    key: "INIT-1",
                    fields: {
                      summary: "Revenue initiative",
                      status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
                      issuetype: { name: "Initiative" },
                    },
                  },
                },
              });
            }),
          );
          const adapter = yield* JiraSource.make({ readRetries: 0, issueWriteSpacingMs: 0 }).pipe(
            Effect.provide(
              Layer.merge(
                Layer.succeed(HttpClient.HttpClient, client),
                SourceControlRateLimit.layer,
              ),
            ),
          );
          const { call, provide } = yield* setup(
            { runtimeMode: "full-access" },
            undefined,
            undefined,
            [adapter],
          );
          const source = yield* Effect.gen(function* () {
            const work = yield* WorkService.WorkService;
            return yield* work.saveSource(owner, {
              projectId,
              label: "Jira",
              config: jiraConfig("PROJ"),
              apiToken: "token",
            });
          }).pipe(provide);
          paths.length = 0;
          return { call, sourceId: source.sourceId, paths };
        });

      it.effect("reads it without withParent by its title alone, with no extra request", () =>
        Effect.gen(function* () {
          const { call, sourceId, paths } = yield* reading();
          const read = yield* call("work_read", { item: "PROJ-5", sourceId });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          const result = read.result as { readonly parentSummary?: Record<string, unknown> };
          assert.deepStrictEqual(result.parentSummary, {
            key: "INIT-1",
            title: "Revenue initiative",
            status: "in_progress",
            statusName: "In Progress",
            typeName: "Initiative",
            url: "https://acme.atlassian.net/browse/INIT-1",
            inSource: false,
          });
          assert.deepStrictEqual(
            paths.filter(
              (path) => path.startsWith("/rest/api/3/issue/") && !path.endsWith("/comment"),
            ),
            ["/rest/api/3/issue/PROJ-5"],
          );
        }).pipe(Effect.scoped),
      );

      it.effect("returns the transitions only with withTransitions", () =>
        Effect.gen(function* () {
          const { call, sourceId } = yield* reading();
          const plain = yield* call("work_read", { item: "PROJ-5", sourceId });
          assert.isFalse(plain.isFailure, JSON.stringify(plain.result));
          assert.notProperty(plain.result as object, "transitions");
          const read = yield* call("work_read", {
            item: "PROJ-5",
            sourceId,
            withTransitions: true,
          });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          assert.deepStrictEqual(
            (
              read.result as { readonly transitions: ReadonlyArray<{ readonly id: string }> }
            ).transitions.map((transition) => transition.id),
            ["31", "41"],
          );
        }).pipe(Effect.scoped),
      );

      it.effect("answers a status several transitions reach with the candidates", () =>
        Effect.gen(function* () {
          const { call, sourceId } = yield* reading();
          const set = yield* call("work_set_status", { item: "PROJ-5", sourceId, status: "done" });
          assert.isFalse(set.isFailure, JSON.stringify(set.result));
          const result = set.result as {
            readonly applied: boolean;
            readonly candidates: ReadonlyArray<{ readonly id: string }>;
          };
          assert.isFalse(result.applied);
          assert.deepStrictEqual(
            result.candidates.map((candidate) => candidate.id),
            ["31", "41"],
          );
        }).pipe(Effect.scoped),
      );

      it.effect("lists the linked Confluence pages only with withDocuments", () =>
        Effect.gen(function* () {
          const { call, sourceId, paths } = yield* reading();
          const plain = yield* call("work_read", { item: "PROJ-5", sourceId });
          assert.isFalse(plain.isFailure, JSON.stringify(plain.result));
          assert.notProperty(plain.result as object, "documents");
          assert.isFalse(paths.some((path) => path.endsWith("/remotelink")));
          const read = yield* call("work_read", { item: "PROJ-5", sourceId, withDocuments: true });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          assert.deepStrictEqual((read.result as { readonly documents: unknown }).documents, [
            {
              title: "Requirements",
              url: "https://acme.atlassian.net/wiki/spaces/ENG/pages/111/Requirements",
            },
          ]);
        }).pipe(Effect.scoped),
      );

      it.effect("names work_read_document only in a read that lists documents", () =>
        Effect.gen(function* () {
          const { call, sourceId } = yield* reading();
          const read = yield* call("work_read", { item: "PROJ-5", sourceId, withDocuments: true });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          assert.deepStrictEqual(
            (read.result as { readonly readDocumentsWith: unknown }).readDocumentsWith,
            { tool: "work_read_document", arguments: ["item", "url"] },
          );
          const plain = yield* call("work_read", { item: "PROJ-5", sourceId });
          assert.notProperty(plain.result as object, "readDocumentsWith");

          const unlinked = yield* reading({ pages: false });
          const none = yield* unlinked.call("work_read", {
            item: "PROJ-5",
            sourceId: unlinked.sourceId,
            withDocuments: true,
          });
          assert.isFalse(none.isFailure, JSON.stringify(none.result));
          assert.deepStrictEqual((none.result as { readonly documents: unknown }).documents, []);
          assert.notProperty(none.result as object, "readDocumentsWith");
        }).pipe(Effect.scoped),
      );

      it.effect("lists the types a child of a typed item can be created as", () =>
        Effect.gen(function* () {
          const { call, sourceId, paths } = yield* reading({ typed: "metadata" });
          const read = yield* call("work_read", { item: "PROJ-5", sourceId });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          assert.deepStrictEqual((read.result as { readonly childTypes: unknown }).childTypes, [
            "Story",
            "Task",
            "Bug",
          ]);
          assert.include(paths, "/rest/api/3/issue/createmeta/PROJ/issuetypes");
        }).pipe(Effect.scoped),
      );

      it.effect("returns a typed item without childTypes when its metadata cannot be read", () =>
        Effect.gen(function* () {
          const { call, sourceId, paths } = yield* reading({ typed: "metadata-fails" });
          const read = yield* call("work_read", { item: "PROJ-5", sourceId });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          assert.include(paths, "/rest/api/3/issue/createmeta/PROJ/issuetypes");
          assert.include(read.result as object, { key: "PROJ-5", title: "Checkout epic" });
          assert.notProperty(read.result as object, "childTypes");
        }).pipe(Effect.scoped),
      );

      it.effect(
        "says the tracker takes estimates when a child type's metadata lists time tracking",
        () =>
          Effect.gen(function* () {
            const { call, sourceId, paths } = yield* reading({
              typed: "metadata",
              timeTracking: true,
            });
            const read = yield* call("work_read", { item: "PROJ-5", sourceId });
            assert.isFalse(read.isFailure, JSON.stringify(read.result));
            assert.strictEqual(
              (read.result as { readonly takesEstimate: unknown }).takesEstimate,
              true,
            );
            assert.include(paths, "/rest/api/3/issue/createmeta/PROJ/issuetypes/10001");
          }).pipe(Effect.scoped),
      );

      it.effect("leaves takesEstimate out when no child type takes time tracking", () =>
        Effect.gen(function* () {
          const { call, sourceId, paths } = yield* reading({
            typed: "metadata",
            timeTracking: false,
          });
          const read = yield* call("work_read", { item: "PROJ-5", sourceId });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          assert.notProperty(read.result as object, "takesEstimate");
          for (const id of ["10001", "10002", "10003"]) {
            assert.include(paths, `/rest/api/3/issue/createmeta/PROJ/issuetypes/${id}`);
          }
        }).pipe(Effect.scoped),
      );

      it.effect("asks for the project's issue types once while checking each child type", () =>
        Effect.gen(function* () {
          const { call, sourceId, paths } = yield* reading({
            typed: "metadata",
            timeTracking: false,
          });
          const read = yield* call("work_read", { item: "PROJ-5", sourceId });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          const list = "/rest/api/3/issue/createmeta/PROJ/issuetypes";
          assert.strictEqual(paths.filter((path) => path === list).length, 1);
          assert.deepStrictEqual(
            paths.filter((path) => path.startsWith(`${list}/`)),
            ["10001", "10002", "10003"].map((id) => `${list}/${id}`),
          );
        }).pipe(Effect.scoped),
      );

      it.effect("returns the item and its childTypes when the time tracking read fails", () =>
        Effect.gen(function* () {
          const { call, sourceId, paths } = yield* reading({
            typed: "metadata",
            timeTracking: "fails",
          });
          const read = yield* call("work_read", { item: "PROJ-5", sourceId });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          assert.include(paths, "/rest/api/3/issue/createmeta/PROJ/issuetypes/10001");
          assert.include(read.result as object, { key: "PROJ-5", title: "Checkout epic" });
          assert.deepStrictEqual((read.result as { readonly childTypes: unknown }).childTypes, [
            "Story",
            "Task",
            "Bug",
          ]);
          assert.notProperty(read.result as object, "takesEstimate");
        }).pipe(Effect.scoped),
      );

      it.effect("reads a listed page with work_read_document", () =>
        Effect.gen(function* () {
          const { call, sourceId } = yield* reading();
          const read = yield* call("work_read_document", {
            item: "PROJ-5",
            sourceId,
            url: "https://acme.atlassian.net/wiki/spaces/ENG/pages/111/Requirements",
          });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          assert.deepStrictEqual(read.result, {
            title: "Requirements",
            url: "https://acme.atlassian.net/wiki/spaces/ENG/pages/111/Requirements",
            body: "Must work",
            part: 1,
            truncated: false,
          });
        }).pipe(Effect.scoped),
      );

      it.effect("returns the parent's description with withParent", () =>
        Effect.gen(function* () {
          const { call, sourceId, paths } = yield* reading();
          const read = yield* call("work_read", { item: "PROJ-5", sourceId, withParent: true });
          assert.isFalse(read.isFailure, JSON.stringify(read.result));
          assert.deepInclude((read.result as { readonly parentSummary: object }).parentSummary, {
            key: "INIT-1",
            title: "Revenue initiative",
            description: "Grow revenue",
            descriptionTruncated: false,
            descriptionFidelity: "exact",
          });
          assert.include(paths, "/rest/api/3/issue/INIT-1");
        }).pipe(Effect.scoped),
      );
    });

    it.effect("creates an issue blocked by Blocks links, with no blockersNotSet", () =>
      Effect.gen(function* () {
        const created = yield* createBlocked();
        assert.isFalse(created.isFailure, JSON.stringify(created.result));
        assert.notProperty(created.result, "blockersNotSet");
        assert.deepInclude(created.result as object, { blockedBy: ["PROJ-1", "PROJ-2"] });
      }).pipe(Effect.scoped),
    );

    it.effect("answers the created issue with the failure when a link cannot be posted", () =>
      Effect.gen(function* () {
        const created = yield* createBlocked("PROJ-2");
        assert.isFalse(created.isFailure, JSON.stringify(created.result));
        assert.deepInclude(created.result as object, {
          key: "PROJ-9",
          blockedBy: ["PROJ-1"],
          blockersNotSet: true,
          message: "Issue linking is restricted.",
        });
      }).pipe(Effect.scoped),
    );
  });
  it.effect("refuses a body naming a path in the local checkout and writes nothing", () =>
    Effect.gen(function* () {
      const { call, item, markdown, harness, provide } = yield* setup({
        runtimeMode: "full-access",
      });
      harness.projects.set(projectId, {
        ...projectRow(projectId, "/projects/mcp"),
        repositories: [{ id: "api", name: "api", rootPath: "C:\\projects\\api" }],
      });
      const local =
        "Change [handlers.ts](/projects/mcp/apps/server/handlers.ts) and `C:/projects/api/src/a.ts`.";
      const relative = "Change [handlers.ts](apps/server/handlers.ts) and `src/a.ts`.";
      const refusal = {
        _tag: "WorkMcpFailure",
        code: "invalid_request",
        message:
          "This text names a path on this machine: /projects/mcp/apps/server/handlers.ts. Write paths relative to the repository root, and drop links to local files.",
      };
      const before = markdown.calls.length;

      const created = yield* call("work_create", { title: "New", body: local });
      const updated = yield* call("work_update", {
        item: refOf(item),
        expectedRevision: item.revision,
        body: local,
      });
      const commented = yield* call("work_comment", { item: refOf(item), body: local });
      const proposed = yield* call("work_propose_items", {
        items: [
          { title: "A", body: relative },
          { title: "B", body: "Edit `C:\\projects\\api\\src\\a.ts`." },
        ],
      });
      for (const result of [created, updated, commented]) {
        assert.isTrue(result.isFailure, JSON.stringify(result.result));
        assert.deepInclude(result.result as object, refusal);
      }
      assert.isTrue(proposed.isFailure, JSON.stringify(proposed.result));
      assert.deepInclude(proposed.result as object, {
        code: "invalid_request",
        message:
          "This text names a path on this machine: C:\\projects\\api\\src\\a.ts. Write paths relative to the repository root, and drop links to local files.",
      });
      // Nothing was read back for writing, sent to the source or proposed.
      assert.deepStrictEqual(markdown.calls.slice(before), []);
      const { proposal } = yield* Effect.flatMap(WorkService.WorkService, (work) =>
        work.readProposal(owner, { threadId: callerId }),
      ).pipe(provide);
      assert.isNull(proposal ?? null);

      for (const result of [
        yield* call("work_create", { title: "New", body: relative }),
        yield* call("work_update", {
          item: refOf(item),
          expectedRevision: item.revision,
          body: relative,
        }),
        yield* call("work_comment", { item: refOf(item), body: relative }),
        yield* call("work_propose_items", { items: [{ title: "A", body: relative }] }),
      ]) {
        assert.isFalse(result.isFailure, JSON.stringify(result.result));
      }
      const sent = markdown.calls.slice(before);
      assert.deepStrictEqual(
        ["create", "update", "comment"].map((name) => sent.filter((call) => call === name).length),
        [1, 1, 1],
      );
    }).pipe(Effect.scoped),
  );
});

describe("work tools on a Jira item's fix versions", () => {
  const versionedJira = Effect.gen(function* () {
    const puts: Array<unknown> = [];
    const decoder = new TextDecoder();
    const client = HttpClient.make((request: HttpClientRequest.HttpClientRequest) =>
      Effect.sync(() => {
        const path = new URL(request.url).pathname;
        const answer = (json: unknown, status = 200) =>
          HttpClientResponse.fromWeb(
            request,
            new Response(json === undefined ? null : JSON.stringify(json), { status }),
          );
        if (request.method === "PUT") {
          if (request.body._tag === "Uint8Array") {
            puts.push(JSON.parse(decoder.decode(request.body.body)) as unknown);
          }
          return answer(undefined, 204);
        }
        if (path === "/rest/api/3/myself") return answer({ accountId: "acc-1" });
        if (path === "/rest/api/3/serverInfo") return answer({ deploymentType: "Cloud" });
        if (path === "/rest/api/3/project/PROJ") return answer({ id: "10000", key: "PROJ" });
        if (path === "/rest/api/3/project/PROJ/versions") {
          return answer([
            { id: "201", name: "1.4", released: false, archived: false },
            { id: "202", name: "1.5", released: false, archived: false },
          ]);
        }
        if (path.endsWith("/comment")) return answer({ comments: [] });
        if (path === "/rest/api/3/search/jql") return answer({ issues: [] });
        return answer({
          id: "10005",
          key: "PROJ-5",
          fields: {
            summary: "Checkout",
            status: { name: "To Do", statusCategory: { key: "new" } },
            updated: "2026-12-07T10:00:00.000+0000",
            fixVersions: [{ id: "201", name: "1.4" }],
          },
        });
      }),
    );
    const adapter = yield* JiraSource.make({ readRetries: 0, issueWriteSpacingMs: 0 }).pipe(
      Effect.provide(
        Layer.merge(Layer.succeed(HttpClient.HttpClient, client), SourceControlRateLimit.layer),
      ),
    );
    const { call, provide } = yield* setup({ runtimeMode: "full-access" }, undefined, undefined, [
      adapter,
    ]);
    const source = yield* Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      return yield* work.saveSource(owner, {
        projectId,
        label: "Jira",
        config: jiraConfig("PROJ"),
        apiToken: "token",
      });
    }).pipe(provide);
    return { call, sourceId: source.sourceId, puts };
  });

  it.effect("shows the item's fix versions in work_read", () =>
    Effect.gen(function* () {
      const { call, sourceId } = yield* versionedJira;
      const read = yield* call("work_read", { item: "PROJ-5", sourceId });
      assert.isFalse(read.isFailure, JSON.stringify(read.result));
      const result = read.result as {
        readonly fixVersions: ReadonlyArray<string>;
        readonly writableFields: ReadonlyArray<string>;
      };
      assert.deepStrictEqual(result.fixVersions, ["1.4"]);
      assert.include(result.writableFields, "fixVersions");
    }).pipe(Effect.scoped),
  );

  it.effect("adds and removes fix versions by name with work_update", () =>
    Effect.gen(function* () {
      const { call, sourceId, puts } = yield* versionedJira;
      const update = yield* call("work_update", {
        item: "PROJ-5",
        sourceId,
        fixVersions: { add: ["1.5"], remove: ["1.4"] },
      });
      assert.isFalse(update.isFailure, JSON.stringify(update.result));
      assert.deepStrictEqual(puts, [
        { update: { fixVersions: [{ add: { name: "1.5" } }, { remove: { name: "1.4" } }] } },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a version the project does not have and names the ones it has", () =>
    Effect.gen(function* () {
      const { call, sourceId, puts } = yield* versionedJira;
      const update = yield* call("work_update", {
        item: "PROJ-5",
        sourceId,
        fixVersions: { add: ["2.0"], remove: [] },
      });
      assert.isTrue(update.isFailure);
      const failure = update.result as { readonly code: string; readonly message: string };
      assert.strictEqual(failure.code, "invalid_request");
      assert.include(failure.message, "no version named 2.0. Its versions: 1.4, 1.5.");
      assert.deepStrictEqual(puts, []);
    }).pipe(Effect.scoped),
  );
});
