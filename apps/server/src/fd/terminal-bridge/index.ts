// Kept to `effect` imports only: it loads on the terminal bridge's per-call fast path.
// Re-encodes JSON the server just sent, so stringify cannot throw.
// oxlint-disable effecttsgo/global-json-in-effect -- It re-encodes JSON the server just sent.
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

export const TERMINAL_BRIDGE_USAGE = `Usage: acp-mcp-call <tool> '<arguments-json>' (or - to read the JSON from stdin).
Read a tool's description and arguments before calling it: acp-mcp-call <tool> --help
Find a tool by purpose: acp-mcp-call tool_search '{"query":"..."}'
`;

/** One line of JSON, so a terminal caller can read a refusal without a stack trace around it. */
const errorLine = (message: string): string => `${JSON.stringify({ error: { message } })}\n`;

interface ListedTool {
  readonly name: string;
  readonly description?: unknown;
  readonly inputSchema?: unknown;
}

const MAX_LIST_PAGES = 20;

/**
 * Which `tools/list` to read. A client without a tool-exposure mode is never listed `tool_search`
 * or `tool_call`, though both stay callable; the `deferred-proxy` listing names them.
 */
export type ToolListing = "default" | "deferred-proxy";

/**
 * Looks the tool up in `tools/list` and answers its description and argument schema as one
 * JSON line, without calling it. `ok` is false when the server lists no such tool.
 */
export const toolHelp = Effect.fn("TerminalBridge.toolHelp")(function* <E>(
  listTools: (
    listing: ToolListing,
    params: { readonly cursor?: string },
  ) => Effect.Effect<unknown, E>,
  tool: string,
) {
  for (const listing of ["default", "deferred-proxy"] as const) {
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const result = (yield* listTools(listing, cursor === undefined ? {} : { cursor })) as {
        readonly tools?: ReadonlyArray<ListedTool>;
        readonly nextCursor?: unknown;
      } | null;
      const found = result?.tools?.find((candidate) => candidate.name === tool);
      if (found !== undefined) {
        const { name, description, inputSchema } = found;
        return { ok: true, line: `${JSON.stringify({ name, description, inputSchema })}\n` };
      }
      if (typeof result?.nextCursor !== "string") break;
      cursor = result.nextCursor;
    }
  }
  return {
    ok: false,
    line: errorLine(
      `Unknown tool ${JSON.stringify(tool)}. Find one with acp-mcp-call tool_search '{"query":"..."}'.`,
    ),
  };
});

const refusalMessage = (error: unknown): string => {
  const rpcError = (
    error as { readonly rpcError?: { readonly code?: unknown; readonly message?: unknown } } | null
  )?.rpcError;
  if (typeof rpcError?.message === "string") {
    // Effect's MCP server words an unknown or hidden tool exactly this way.
    return rpcError.code === -32602 && /^Tool '.*' not found$/.test(rpcError.message)
      ? `${rpcError.message}. This command reaches only T3 Code's own tools; tools of other MCP servers are not served here.`
      : rpcError.message;
  }
  return error instanceof Error ? error.message : String(error);
};

/**
 * Runs one terminal request. A refusal or failure prints one JSON line on stdout with the
 * server's text and sets exit 1, instead of rejecting into an uncaught stack trace.
 */
export const runTerminalCall = async <A, E>(
  effect: Effect.Effect<A, E>,
): Promise<Option.Option<A>> => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return Option.some(exit.value);
  process.stdout.write(errorLine(refusalMessage(Cause.squash(exit.cause))));
  process.exitCode = 1;
  return Option.none();
};

export const printToolHelp = async <E>(
  help: Effect.Effect<{ readonly ok: boolean; readonly line: string }, E>,
): Promise<void> => {
  const answered = await runTerminalCall(help);
  if (Option.isNone(answered)) return;
  process.stdout.write(answered.value.line);
  if (!answered.value.ok) process.exitCode = 1;
};
