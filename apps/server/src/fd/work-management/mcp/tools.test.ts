import { describe, expect, it } from "@effect/vitest";
import { Tool } from "effect/ai";

// Loaded before the MCP modules, as the core toolkit tests do, so their import cycle resolves.
import "../../../orchestration-v2/ThreadLaunchService.ts";
import { WORK_BREAKDOWN_RULE, WORK_ITEM_SIZE_RULE, WorkToolkit } from "../index.ts";

describe("work_propose_items", () => {
  it("tells the proposing agent the planning rule, before what the call creates", () => {
    const description = WorkToolkit.tools.work_propose_items.description ?? "";
    expect(description).toContain(
      `such as an epic's tickets. ${WORK_BREAKDOWN_RULE} Creates nothing;`,
    );
    expect(description).toContain(
      "Tests, documentation and schema or configuration steps are acceptance criteria of the item they serve, never items of their own. A contract is its own item only when someone outside the team must approve it before code can start",
    );
    expect(description).not.toContain("server, web or mobile");
    expect(description).not.toContain(WORK_ITEM_SIZE_RULE);
  });
});

describe("work_update", () => {
  it("tells the model that blockedBy replaces the item's blockers and an empty list clears them", () => {
    const schema = Tool.getJsonSchema(WorkToolkit.tools.work_update) as {
      properties: { blockedBy: { description?: string } };
    };
    const description = schema.properties.blockedBy.description ?? "";
    expect(description).toContain("replaces the item's blockers");
    expect(description).toContain("an empty list clears them");
    expect(description).toContain("work_read");
  });
});
