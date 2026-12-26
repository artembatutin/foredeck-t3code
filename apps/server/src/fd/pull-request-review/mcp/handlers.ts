import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { AgentReviewError } from "@t3tools/contracts/fd/agent-review";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { PullRequestReviewService } from "../PullRequestReviewService.ts";
import { PullRequestReviewToolkit } from "./tools.ts";

const failure = (error: AgentReviewError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "invalid_request" ? "invalid_request" : "orchestration_error",
    message: error.message,
  });

export const toolLayer = McpToolAccess.toLayer(PullRequestReviewToolkit, {
  // Stores a proposal on this server and nothing on the host, so a read-only review may make one.
  pull_request_propose_review: McpToolAccess.readsAsCaller((params) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadId = scope.thread?.threadId;
      if (threadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "target_required",
          message: "Only an agent inside a T3 review thread can propose a review.",
        });
      }
      const service = yield* PullRequestReviewService;
      const { proposal, kept } = yield* service
        .propose({
          threadId,
          headSha: params.headSha,
          verdict: params.verdict,
          summary: params.summary,
          checks: params.checks,
          notVerified: params.notVerified,
          concerns: params.concerns.map((concern) => ({
            ...concern,
            side: concern.side ?? "right",
          })),
        })
        .pipe(Effect.mapError(failure));
      return {
        proposalId: proposal.id,
        proposed: proposal.concerns.length - kept,
        ...(kept === 0 ? {} : { kept }),
        message:
          "Proposed. The owner chooses what to post or fix in this thread. End your turn now.",
      };
    }),
  ),
});
