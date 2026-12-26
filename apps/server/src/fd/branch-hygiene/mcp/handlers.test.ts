/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { BranchListInput, CleanupTarget } from "@t3tools/contracts/fd/branch-hygiene";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Tool from "effect/ai/Tool";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import "../../../orchestration-v2/ThreadLaunchService.ts";
import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { liveThreadShell } from "../../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as BranchHygiene from "../BranchHygiene.ts";
import { toolLayer } from "./handlers.ts";
import { BranchHygieneToolkit } from "./tools.ts";

const sha = "a".repeat(40);
const threadId = ThreadId.make("thread-caller");
const callerProject = ProjectId.make("project:mcp-test");

const layerServices = (asked: Array<unknown>) =>
  Layer.mergeAll(
    NodeServices.layer,
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(liveThreadShell(threadId)),
    }),
    // Only the reads exist: a tool that reached for a deletion would fail here.
    Layer.mock(BranchHygiene.BranchHygiene)({
      list: (input: BranchListInput) => {
        asked.push(input);
        return Effect.succeed({
          base: "origin/main",
          remotes: [{ name: "origin", branchCount: 1, deletable: true }],
          localCount: 1,
          total: 1,
          mergedCount: 0,
          entries: [
            {
              scope: "local" as const,
              remote: null,
              name: "feature/held",
              sha,
              ahead: 2,
              behind: 1,
              merged: false,
              unpushed: true,
              committedAt: null,
              subject: "feat: held",
              uses: [{ kind: "thread" as const, label: "Fix it", id: "t", active: false }],
              keep: ["unmerged" as const, "unpushed" as const],
            },
            {
              repository: "web",
              scope: "local" as const,
              remote: null,
              name: "feature/web",
              sha,
              ahead: 0,
              behind: 0,
              merged: true,
              unpushed: false,
              committedAt: null,
              subject: "feat: web",
              uses: [],
              keep: [],
            },
          ],
          nextOffset: null,
          pullRequests: "known" as const,
        });
      },
      preview: (input) => {
        asked.push(input);
        return Effect.succeed({
          base: "origin/main",
          pullRequests: "known" as const,
          remove: [
            { kind: "worktree", path: "/w/done", branch: "feature/0", sha },
            ...Array.from({ length: 250 }, (_, index): CleanupTarget => ({
              kind: "branch",
              scope: "local",
              remote: null,
              name: `feature/${index}`,
              sha,
            })),
            {
              kind: "branch",
              repository: "web",
              scope: "remote",
              remote: "origin",
              name: "feature/web",
              sha,
            },
          ],
          propose: [],
          kept: [{ reason: "checked_out" as const, count: 3 }],
        });
      },
    }),
  );

const callerScope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "session",
  thread: {
    threadId,
    providerSessionId: "session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration" as const]),
};

const call = (
  asked: Array<unknown>,
  name: keyof typeof BranchHygieneToolkit.tools,
  params: Record<string, unknown>,
) =>
  Effect.gen(function* () {
    const toolkit = yield* BranchHygieneToolkit;
    const results = yield* toolkit
      .handle(name, params as never)
      .pipe(Stream.unwrap, Stream.runCollect);
    return results.at(-1)!;
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, callerScope),
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(toolLayer).pipe(Layer.provideMerge(layerServices(asked))),
    ),
  );

it.effect("lists the calling thread's project, with what uses a branch and why it stays", () => {
  const asked: Array<unknown> = [];
  return Effect.gen(function* () {
    const { isFailure, result } = yield* call(asked, "branch_list", {
      scope: "local",
      query: "held",
    });
    assert.isFalse(isFailure);
    assert.deepEqual(asked, [
      {
        projectId: callerProject,
        scope: "local",
        status: "all",
        offset: 0,
        limit: 50,
        query: "held",
      },
    ]);
    assert.deepInclude((result as { branches: ReadonlyArray<object> }).branches[0], {
      name: "feature/held",
      ahead: 2,
      unpushed: true,
      uses: ["thread: Fix it"],
      keep: ["unmerged", "unpushed"],
    });
    assert.notProperty((result as { branches: ReadonlyArray<object> }).branches[0], "repository");
    // A branch of one of the project's several repositories says which one.
    assert.deepInclude((result as { branches: ReadonlyArray<object> }).branches[1], {
      repository: "web",
      name: "feature/web",
    });
  });
});

it.effect("previews a large cleanup with capped names and whole totals", () => {
  const asked: Array<unknown> = [];
  return Effect.gen(function* () {
    const { result } = yield* call(asked, "branch_cleanup_preview", { projectId: "project-other" });
    assert.deepEqual(asked, [{ projectId: "project-other" }]);
    const { remove, kept } = result as {
      readonly kept: unknown;
      readonly remove: Record<
        string,
        { readonly total: number; readonly names: ReadonlyArray<string> }
      >;
    };
    assert.deepEqual(remove["worktrees"], { total: 1, names: ["/w/done"] });
    assert.equal(remove["localBranches"]?.total, 250);
    assert.lengthOf(remove["localBranches"]?.names ?? [], 100);
    assert.deepEqual(remove["remoteBranches"], { total: 1, names: ["web: feature/web"] });
    assert.deepEqual(kept, [{ reason: "checked_out", count: 3 }]);
  });
});

it("offers agents reads only", () => {
  assert.deepEqual(
    Object.values(BranchHygieneToolkit.tools)
      .filter((tool) => !Context.get(tool.annotations, Tool.Readonly))
      .map(({ name }) => name),
    [],
  );
});
