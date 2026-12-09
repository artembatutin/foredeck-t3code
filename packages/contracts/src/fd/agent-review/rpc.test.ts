import { describe, expect, it } from "vite-plus/test";

import { CLIENT_GUARDED_RPC_SCOPES, clientRpcRequiredScopes } from "../../clientRpcPermissions.ts";
import { WS_METHODS } from "../../rpc.ts";
import {
  AGENT_REVIEW_CLIENT_GUARDED_RPC_SCOPES,
  AGENT_REVIEW_RPC_READ_SCOPES,
  AGENT_REVIEW_WS_METHODS,
} from "./index.ts";

describe("agent review RPC scope maps", () => {
  it("cover every method exactly once", () => {
    const reads = Object.keys(AGENT_REVIEW_RPC_READ_SCOPES);
    const writes = Object.keys(AGENT_REVIEW_CLIENT_GUARDED_RPC_SCOPES);
    expect(reads.filter((method) => writes.includes(method))).toEqual([]);
    expect([...reads, ...writes].sort()).toEqual(Object.values(AGENT_REVIEW_WS_METHODS).sort());
  });

  it("guards every write behind the scope that submits a review", () => {
    for (const method of Object.keys(AGENT_REVIEW_CLIENT_GUARDED_RPC_SCOPES)) {
      expect(CLIENT_GUARDED_RPC_SCOPES[method as keyof typeof CLIENT_GUARDED_RPC_SCOPES]).toBe(
        CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.pullRequestsSubmitReview],
      );
    }
    expect(clientRpcRequiredScopes(AGENT_REVIEW_WS_METHODS.agentReviewPost, undefined)).toEqual([
      "source-control:write",
    ]);
    expect(clientRpcRequiredScopes(AGENT_REVIEW_WS_METHODS.agentReviewGet, undefined)).toEqual([]);
  });

  it("also asks to operate when a write starts a thread", () => {
    for (const method of [
      AGENT_REVIEW_WS_METHODS.agentReviewStart,
      AGENT_REVIEW_WS_METHODS.agentReviewFix,
    ]) {
      expect(clientRpcRequiredScopes(method, undefined)).toEqual([
        "source-control:write",
        "orchestration:operate",
      ]);
    }
  });

  it("are registered with the core methods", () => {
    for (const method of Object.values(AGENT_REVIEW_WS_METHODS)) {
      expect(Object.values(WS_METHODS)).toContain(method);
    }
  });
});
