import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import {
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  EnvironmentAuthorizationError,
} from "../../auth.ts";
import {
  AgentReviewCloseInput,
  AgentReviewEditInput,
  AgentReviewError,
  AgentReviewFixInput,
  AgentReviewGetInput,
  AgentReviewGetResult,
  AgentReviewPostInput,
  AgentReviewProposal,
  AgentReviewSetDiscardedInput,
  AgentReviewStartInput,
  AgentReviewStartResult,
  AgentReviewWriteResult,
} from "./schemas.ts";

/**
 * The Agent review WebSocket methods. Core `rpc.ts` spreads these into `WS_METHODS` and
 * `AgentReviewRpcs` into the RPC group; the scope and instrumentation tables below are spread
 * into their core maps the same way, so each core edit stays one line.
 */
export const AGENT_REVIEW_WS_METHODS = {
  agentReviewStart: "agentReview.start",
  agentReviewGet: "agentReview.get",
  agentReviewEdit: "agentReview.edit",
  agentReviewSetDiscarded: "agentReview.setDiscarded",
  agentReviewPost: "agentReview.post",
  agentReviewFix: "agentReview.fix",
  agentReviewClose: "agentReview.close",
} as const;

const AgentReviewRpcError = Schema.Union([AgentReviewError, EnvironmentAuthorizationError]);

export const AgentReviewRpcs = [
  Rpc.make(AGENT_REVIEW_WS_METHODS.agentReviewStart, {
    payload: AgentReviewStartInput,
    success: AgentReviewStartResult,
    error: AgentReviewRpcError,
  }),
  Rpc.make(AGENT_REVIEW_WS_METHODS.agentReviewGet, {
    payload: AgentReviewGetInput,
    success: AgentReviewGetResult,
    error: AgentReviewRpcError,
  }),
  Rpc.make(AGENT_REVIEW_WS_METHODS.agentReviewEdit, {
    payload: AgentReviewEditInput,
    success: AgentReviewWriteResult,
    error: AgentReviewRpcError,
  }),
  Rpc.make(AGENT_REVIEW_WS_METHODS.agentReviewSetDiscarded, {
    payload: AgentReviewSetDiscardedInput,
    success: AgentReviewWriteResult,
    error: AgentReviewRpcError,
  }),
  Rpc.make(AGENT_REVIEW_WS_METHODS.agentReviewPost, {
    payload: AgentReviewPostInput,
    success: AgentReviewWriteResult,
    error: AgentReviewRpcError,
  }),
  Rpc.make(AGENT_REVIEW_WS_METHODS.agentReviewFix, {
    payload: AgentReviewFixInput,
    success: AgentReviewWriteResult,
    error: AgentReviewRpcError,
  }),
  Rpc.make(AGENT_REVIEW_WS_METHODS.agentReviewClose, {
    payload: AgentReviewCloseInput,
    success: AgentReviewProposal,
    error: AgentReviewRpcError,
  }),
] as const;

/** Reads, authorized server-side only; the client never guards them. */
export const AGENT_REVIEW_RPC_READ_SCOPES = {
  [AGENT_REVIEW_WS_METHODS.agentReviewGet]: AuthOrchestrationReadScope,
} as const;

/**
 * Writes, guarded on the client through `permissionAtom` and again on the server, behind the
 * scope that submits a review. Start and fix also run an agent; see `clientRpcRequiredScopes`.
 */
export const AGENT_REVIEW_CLIENT_GUARDED_RPC_SCOPES = {
  [AGENT_REVIEW_WS_METHODS.agentReviewStart]: AuthSourceControlWriteScope,
  [AGENT_REVIEW_WS_METHODS.agentReviewEdit]: AuthSourceControlWriteScope,
  [AGENT_REVIEW_WS_METHODS.agentReviewSetDiscarded]: AuthSourceControlWriteScope,
  [AGENT_REVIEW_WS_METHODS.agentReviewPost]: AuthSourceControlWriteScope,
  [AGENT_REVIEW_WS_METHODS.agentReviewFix]: AuthSourceControlWriteScope,
  [AGENT_REVIEW_WS_METHODS.agentReviewClose]: AuthSourceControlWriteScope,
} as const;

/** The writes that also start a thread, so the client needs orchestration:operate too. */
export const AGENT_REVIEW_THREAD_STARTING_METHODS: ReadonlySet<string> = new Set([
  AGENT_REVIEW_WS_METHODS.agentReviewStart,
  AGENT_REVIEW_WS_METHODS.agentReviewFix,
]);

/** Every Agent review method under one instrumentation class. */
export const AGENT_REVIEW_RPC_INSTRUMENTATION = Object.fromEntries(
  Object.values(AGENT_REVIEW_WS_METHODS).map((method) => [method, "agentReview"] as const),
) as {
  readonly [
    Method in (typeof AGENT_REVIEW_WS_METHODS)[keyof typeof AGENT_REVIEW_WS_METHODS]
  ]: "agentReview";
};
