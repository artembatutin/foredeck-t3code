import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { PullRequestDiffSide, PullRequestReviewVerdict } from "@t3tools/contracts/pullRequest";
import {
  AGENT_REVIEW_CHECKS_MAX,
  AGENT_REVIEW_CONCERN_BODY_MAX_LENGTH,
  AGENT_REVIEW_CONCERNS_MAX,
  AGENT_REVIEW_NOT_VERIFIED_MAX,
  AGENT_REVIEW_NOT_VERIFIED_MAX_LENGTH,
  AGENT_REVIEW_PATH_MAX_LENGTH,
  AGENT_REVIEW_SUGGESTED_FIX_MAX_LENGTH,
  AGENT_REVIEW_SUMMARY_MAX_LENGTH,
  AgentReviewCheck,
  AgentReviewSeverity,
} from "@t3tools/contracts/fd/agent-review";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import { PROPOSE_REVIEW_TOOL } from "../protocol.ts";

const Text = (maxLength: number) => Schema.String.check(Schema.isBetweenLength(1, maxLength));

const ProposedConcern = Schema.Struct({
  severity: AgentReviewSeverity,
  file: Text(AGENT_REVIEW_PATH_MAX_LENGTH).annotate({
    description: "Path in the repository, as the diff names it.",
  }),
  line: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))).annotate({
    description: "A line of the diff on `side`; null only for a concern about the whole file.",
  }),
  side: Schema.optionalKey(PullRequestDiffSide).annotate({
    description: "right (default) numbers the new code, left the removed code.",
  }),
  body: Text(AGENT_REVIEW_CONCERN_BODY_MAX_LENGTH).annotate({
    description: "What is wrong and a concrete case where it fails.",
  }),
  suggestedFix: Schema.optionalKey(Text(AGENT_REVIEW_SUGGESTED_FIX_MAX_LENGTH)),
});

export const PullRequestReviewToolkit = Toolkit.make(
  Tool.make(PROPOSE_REVIEW_TOOL, {
    success: Schema.Unknown,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [McpInvocationContext.McpInvocationContext],
    description:
      "Propose your review of the pull request this review thread checked out, for the owner to choose what to post or fix. Creates nothing on the host. A second call replaces the concerns still proposed and keeps those already posted or being fixed. After calling it, end your turn: do not post, push or commit.",
    parameters: Schema.Struct({
      headSha: Schema.String.check(Schema.isBetweenLength(1, 64)).annotate({
        description: "The headSha pull_request_read reported for the commits you reviewed.",
      }),
      verdict: PullRequestReviewVerdict,
      summary: Text(AGENT_REVIEW_SUMMARY_MAX_LENGTH),
      checks: Schema.Array(AgentReviewCheck)
        .check(Schema.isMaxLength(AGENT_REVIEW_CHECKS_MAX))
        .annotate({ description: "Each check command and its result; empty when none ran." }),
      notVerified: Schema.Array(Text(AGENT_REVIEW_NOT_VERIFIED_MAX_LENGTH))
        .check(Schema.isMaxLength(AGENT_REVIEW_NOT_VERIFIED_MAX))
        .annotate({ description: "What you did not verify." }),
      concerns: Schema.Array(ProposedConcern).check(Schema.isMaxLength(AGENT_REVIEW_CONCERNS_MAX)),
    }),
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
