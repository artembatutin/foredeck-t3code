import { RpcScopeAuthorization } from "@t3tools/contracts";
import {
  AGENT_REVIEW_WS_METHODS,
  AgentReviewError,
  AgentReviewRpcs,
} from "@t3tools/contracts/fd/agent-review";
import * as Effect from "effect/Effect";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { RpcInstrumentation } from "../../observability/RpcInstrumentation.ts";

/** The procedures with the server's middleware, in core's order. */
const AgentReviewServerRpcGroup = RpcGroup.make(...AgentReviewRpcs)
  .middleware(RpcScopeAuthorization)
  .middleware(RpcInstrumentation);

/** The methods `ws.ts` leaves out of its own handler layer. */
export const WS_METHOD_TAGS = Object.values(AGENT_REVIEW_WS_METHODS);

// The contract ships ahead of the service, so every method refuses until it exists.
const unavailable = () =>
  Effect.fail(
    new AgentReviewError({
      reason: "unavailable",
      message: "Agent review is not available on this server yet.",
    }),
  );

const M = AGENT_REVIEW_WS_METHODS;

export const layerWsRpc = AgentReviewServerRpcGroup.toLayer(
  Effect.succeed({
    [M.agentReviewStart]: unavailable,
    [M.agentReviewGet]: unavailable,
    [M.agentReviewEdit]: unavailable,
    [M.agentReviewSetDiscarded]: unavailable,
    [M.agentReviewPost]: unavailable,
    [M.agentReviewFix]: unavailable,
    [M.agentReviewClose]: unavailable,
  }),
);
