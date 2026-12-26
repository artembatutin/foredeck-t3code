import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";

/** The turn items that are tool calls, and the Full field that counts each kind per turn. */
export const TOOL_COUNT_FIELDS = {
  command_execution: "commandExecutionCount",
  file_change: "fileChangeCount",
  file_search: "fileSearchCount",
  web_search: "webSearchCount",
  subagent: "subagentCount",
  dynamic_tool: "dynamicToolCount",
} as const satisfies Partial<Record<OrchestrationV2TurnItem["type"], string>>;
export type ToolCountField = (typeof TOOL_COUNT_FIELDS)[keyof typeof TOOL_COUNT_FIELDS];
