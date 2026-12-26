import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { BranchHygieneError } from "@t3tools/contracts/fd/branch-hygiene";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as BranchHygiene from "../BranchHygiene.ts";

/**
 * The `branch_*` MCP tools: what branches and worktrees a project has, and what a cleanup would
 * delete. Nothing here deletes; that stays with the owner's clients, behind their write scope.
 */

const TargetProject = ProjectId.annotate({
  description: "Project to read; by default the calling thread's.",
});

const common = {
  success: Schema.Unknown,
  failure: Schema.Union([BranchHygieneError, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    BranchHygiene.BranchHygiene,
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
  ],
};

export const BranchHygieneToolkit = Toolkit.make(
  Tool.make("branch_list", {
    ...common,
    description:
      "List a project's local branches, one remote's branches, or its worktrees: merged or not, commits ahead of and behind the base branch, what uses each, and `keep`, why one must stay. Paged: pass `nextOffset` as `offset`. Reads what was last fetched.",
    parameters: Schema.Struct({
      scope: Schema.Literals(["local", "remote", "worktrees"]).annotate({
        description: "What to list. worktrees ignores every other filter.",
      }),
      remote: Schema.optionalKey(
        Schema.String.check(Schema.isBetweenLength(1, 256)).annotate({
          description: "Remote for scope remote; by default the project's own.",
        }),
      ),
      query: Schema.optionalKey(
        Schema.String.check(Schema.isMaxLength(200)).annotate({
          description: "Part of a branch name.",
        }),
      ),
      status: Schema.optionalKey(Schema.Literals(["all", "merged", "unmerged"])),
      offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      projectId: Schema.optionalKey(TargetProject),
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("branch_cleanup_preview", {
    ...common,
    description:
      "Dry run of deleting merged branches and worktrees. It deletes nothing, and no tool does: the owner confirms in Settings → Worktrees. `remove` is merged and unused; `propose` is unmerged work ended deliveries left, for the owner to decide; `kept` counts merged ones that must stay, by reason. Names are capped, totals are not.",
    parameters: Schema.Struct({ projectId: Schema.optionalKey(TargetProject) }),
  }).annotate(Tool.Readonly, true),
);
