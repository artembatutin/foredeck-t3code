import { isAssistantThread } from "@t3tools/shared/fd/assistant";

import { callerToolClass } from "./callerTools.ts";
import { AssistantToolkit } from "./tools.ts";

/**
 * Calls the caller classes allow that still control a worker directly: on an assistant thread
 * they would bypass the durable queue's capacity, saved scope or question ownership.
 */
const controlsWorker = (name: string, args: unknown) => {
  const input = args as { readonly action?: unknown; readonly modelSelection?: unknown } | null;
  switch (name) {
    case "t3_thread_interrupt":
    case "t3_workflow_stop":
      return true;
    // Reading a thread's configuration controls nothing; setting its model does.
    case "t3_thread_configure":
      return input?.modelSelection !== undefined;
    case "t3_queue":
      return input?.action === "cancel" || input?.action === "reorder";
    case "t3_workflow":
      return input?.action === "cancel";
    default:
      return false;
  }
};

// The assistant's conversation spans every idea, so a pull request stays linked to its delivery.
const linksPullRequest = (name: string) =>
  name === "link_pull_request" || name === "link_pull_requests";

const ownTools: ReadonlySet<string> = new Set(Object.keys(AssistantToolkit.tools));

/**
 * Whether an assistant thread may call `name` with `args`: its own toolkit, or a call the caller
 * classes allow that controls no worker. Anything else, including a tool published later and not
 * yet classified, is refused.
 */
const assistantMayCall = (name: string, args?: unknown) =>
  ownTools.has(name) ||
  (callerToolClass(name, args) === "allow" &&
    !controlsWorker(name, args) &&
    !linksPullRequest(name));

const pullRequestLinkRefusalText =
  "Do not link this conversation to a pull request: a pull request belongs to its delivery's thread, which links it. Read it with pull_request_read instead.";

const assistantRefusalText =
  "Use assistant_assign, assistant_control or assistant_answer. Project assistant work must pass through the durable queue and its permission checks. Work items are started by the owner from Work; record an agreed idea as one with assistant_capture_work, and read and update items with the work_* tools.";

/**
 * The refusal for a thread's `tools/call` requests (a batch whole), applied after
 * authentication and before MCP dispatch, regardless of which toolkit owns the tool.
 */
export function assistantToolRefusal(
  threadId: string | undefined,
  calls: ReadonlyArray<{ readonly tool: string; readonly arguments?: unknown }>,
) {
  if (!threadId || !isAssistantThread(threadId)) return undefined;
  const refused = calls.find((call) => !assistantMayCall(call.tool, call.arguments));
  if (!refused) return undefined;
  return linksPullRequest(refused.tool) ? pullRequestLinkRefusalText : assistantRefusalText;
}
