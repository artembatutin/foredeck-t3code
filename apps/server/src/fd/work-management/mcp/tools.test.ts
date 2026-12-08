import { describe, expect, it } from "@effect/vitest";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import "../../../orchestration-v2/ThreadLaunchService.ts";
import { WORK_ITEM_SIZE_RULE, WorkToolkit } from "../index.ts";

describe("work_propose_items", () => {
  it("tells the proposing agent the size rule, before what the call creates", () => {
    const description = WorkToolkit.tools.work_propose_items.description ?? "";
    expect(description).toContain(
      `such as an epic's tickets. ${WORK_ITEM_SIZE_RULE} Creates nothing;`,
    );
  });
});
