import { RpcScopeAuthorization } from "@t3tools/contracts/rpc";
import { AGENT_REVIEW_WS_METHODS, AgentReviewRpcs } from "@t3tools/contracts/fd/agent-review";
import * as Effect from "effect/Effect";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { RpcInstrumentation } from "../../observability/RpcInstrumentation.ts";
import { PullRequestReviewService } from "../pull-request-review/index.ts";

/** The procedures with the server's middleware, in core's order. */
const AgentReviewServerRpcGroup = RpcGroup.make(...AgentReviewRpcs)
  .middleware(RpcScopeAuthorization)
  .middleware(RpcInstrumentation);

/** The methods `ws.ts` leaves out of its own handler layer. */
export const WS_METHOD_TAGS = Object.values(AGENT_REVIEW_WS_METHODS);

const M = AGENT_REVIEW_WS_METHODS;

/** Thin handlers: each calls one review service method. */
export const layerWsRpc = AgentReviewServerRpcGroup.toLayer(
  Effect.gen(function* () {
    const service = yield* PullRequestReviewService;
    return {
      [M.agentReviewStart]: service.start,
      [M.agentReviewGet]: service.get,
      [M.agentReviewEdit]: service.edit,
      [M.agentReviewSetDiscarded]: service.setDiscarded,
      [M.agentReviewPost]: service.post,
      [M.agentReviewFix]: service.fix,
      [M.agentReviewClose]: service.close,
    };
  }),
);
