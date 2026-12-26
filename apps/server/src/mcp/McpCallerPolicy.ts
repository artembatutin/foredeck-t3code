import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type * as McpInvocationContext from "./McpInvocationContext.ts";

/** One `tools/call` of a request body: the tool's name and its arguments as they arrived. */
export interface McpToolCall {
  readonly tool: string;
  readonly arguments: unknown;
}

/** What a screen decided for a request's calls: all may run, or none, with the text the caller sees. */
export type McpCallerScreen =
  | { readonly type: "allow" }
  | { readonly type: "refuse"; readonly text: string };

const allow: McpCallerScreen = { type: "allow" };

/**
 * Which tools a thread caller may run beyond each tool's own declaration (`McpToolAccess`).
 * `screen` judges a `tools/call` after authentication and before any handler; a refusal answers
 * every call of the request. `delegation` wraps `delegate_task`'s handler after its checks, so a
 * screener can count delegations. The default allows everything.
 */
export class McpCallerPolicy extends Context.Reference<{
  readonly screen: (input: {
    readonly caller: McpInvocationContext.McpThreadCaller;
    readonly calls: ReadonlyArray<McpToolCall>;
  }) => Effect.Effect<McpCallerScreen>;
  readonly delegation: <A, E, R>(
    scope: McpInvocationContext.McpInvocationScope,
    handler: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | OrchestratorMcpFailure, R>;
}>("t3/mcp/McpCallerPolicy", {
  defaultValue: () => ({
    screen: () => Effect.succeed(allow),
    delegation: (_scope, handler) => handler,
  }),
}) {}
