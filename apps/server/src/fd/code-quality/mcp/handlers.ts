import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { CodeQualityMcpFailure } from "@t3tools/contracts/fd/code-quality";
import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { type Caller, loadCaller, resolveProjectId } from "../../../mcp/threadAccess.ts";
import { threadPullRequestsOf } from "../../../sourceControl/threadPullRequests.ts";
import * as CodeQualityService from "../CodeQualityService.ts";
import {
  type CodeQualityActor,
  type CodeQualityDomainError,
  toCodeQualityError,
} from "../errors.ts";
import { CodeQualityToolkit } from "./tools.ts";

/** A failure as an agent sees it: a reason code and a bounded message. */
const failure = (error: CodeQualityDomainError) => {
  const wire = toCodeQualityError(error);
  return new CodeQualityMcpFailure({ code: wire.reason, message: wire.message });
};

/** An agent reads and proposes; it holds no grant that changes SonarQube or the connection. */
const actorFromCaller = (caller: Caller): CodeQualityActor => ({
  id:
    caller.scope.thread !== undefined
      ? `thread:${caller.scope.thread.threadId}`
      : `client:${caller.scope.client?.sessionId ?? caller.scope.requestNamespace}`,
  grants: [AuthOrchestrationReadScope],
  label: caller.caller?.title ?? caller.scope.client?.label ?? "an agent",
});

/** The pull request a call names, or the one linked to the calling thread when it names none. */
const pullRequestOf = (caller: Caller, number: number | undefined) => {
  if (number !== undefined) return Effect.succeed(number);
  const linked =
    caller.caller === undefined
      ? []
      : threadPullRequestsOf(caller.caller).filter((link) => link.source !== "stack-dismissed");
  const [only, ...others] = linked;
  return only !== undefined && others.length === 0
    ? Effect.succeed(only.number)
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "target_required",
          message:
            linked.length === 0
              ? "Pass pullRequest: no pull request is linked to this thread."
              : "Pass pullRequest: several pull requests are linked to this thread.",
        }),
      );
};

const target = Effect.fn("CodeQualityTools.target")(function* (params: {
  readonly pullRequest?: number;
  readonly projectId?: ProjectId;
}) {
  const caller = yield* loadCaller();
  return {
    actor: actorFromCaller(caller),
    projectId: yield* resolveProjectId(caller, params.projectId),
    number: yield* pullRequestOf(caller, params.pullRequest),
  };
});

export const toolLayer = McpToolAccess.toLayer(CodeQualityToolkit, {
  code_quality_report: McpToolAccess.reads((params) =>
    Effect.gen(function* () {
      const { actor, projectId, number } = yield* target(params);
      const service = yield* CodeQualityService.CodeQualityService;
      return yield* service.report(actor, { projectId, number }).pipe(Effect.mapError(failure));
    }),
  ),
  // Stores a proposal on this server and nothing on SonarQube, so a thread in plan mode may make
  // one: a reviewer that may change no file is exactly who should be able to.
  code_quality_propose_false_positive: McpToolAccess.actsAsCaller((params) =>
    Effect.gen(function* () {
      const { actor, projectId, number } = yield* target(params);
      const service = yield* CodeQualityService.CodeQualityService;
      yield* service
        .proposeFalsePositive(actor, {
          projectId,
          number,
          issueKey: params.issue,
          reason: params.reason,
        })
        .pipe(Effect.mapError(failure));
      return {
        proposed: true,
        message:
          "Recorded. The owner decides whether to apply it; the issue stays open until then.",
      };
    }),
  ),
});
