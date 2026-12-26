import { describe, expect, it } from "@effect/vitest";
import * as Tool from "effect/ai/Tool";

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

describe("work_list", () => {
  const properties = () =>
    (
      Tool.getJsonSchema(WorkToolkit.tools.work_list) as {
        properties: Record<string, { description?: string }>;
      }
    ).properties;

  it("tells the model that several labels keep only items carrying every one", () => {
    const description = properties().labels?.description ?? "";
    expect(description).toContain("every");
    expect(description).toContain("one call per label");
  });

  it("tells the model the cursor is the nextCursor of the page before", () => {
    const description = properties().cursor?.description ?? "";
    expect(description).toContain("nextCursor");
    expect(description).toContain("null on the last page");
  });

  it("tells the model how many items a page lists without a limit", () => {
    expect(properties().limit?.description ?? "").toContain("50");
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

const parameterDescriptions = (tool: Parameters<typeof Tool.getJsonSchema>[0]) =>
  (
    Tool.getJsonSchema(tool) as {
      properties: Record<string, { description?: string }>;
    }
  ).properties;

describe("work_set_status", () => {
  const properties = () => parameterDescriptions(WorkToolkit.tools.work_set_status);

  it("tells the model expectedRevision guards the status change, not a title or body edit", () => {
    const description = properties().expectedRevision?.description ?? "";
    expect(description).not.toContain("title or body");
    expect(description).toContain("work_read");
    expect(description).toContain("no longer current fails with the current item");
  });

  it("tells the model where a transitionId comes from", () => {
    const description = properties().transitionId?.description ?? "";
    expect(description).toContain("Jira transition");
    expect(description).toContain("withTransitions");
  });
});

describe("assignee", () => {
  it("tells the model work_create takes the assignee id work_read shows, not a display name", () => {
    const description =
      parameterDescriptions(WorkToolkit.tools.work_create).assignee?.description ?? "";
    expect(description).toContain("work_read");
    expect(description).toContain("not a display name");
  });

  it("tells the model work_update takes the assignee id work_read shows and null clears it", () => {
    const description =
      parameterDescriptions(WorkToolkit.tools.work_update).assignee?.description ?? "";
    expect(description).toContain("work_read");
    expect(description).toContain("not a display name");
    expect(description).toContain("null clears the assignee");
  });

  it("keeps work_update's expectedRevision about title and body edits", () => {
    const description =
      parameterDescriptions(WorkToolkit.tools.work_update).expectedRevision?.description ?? "";
    expect(description).toContain("title or body");
  });
});

describe("work_start_thread", () => {
  const properties = () => parameterDescriptions(WorkToolkit.tools.work_start_thread);

  it("tells the model prompt is added after the item's own prompt, which already carries the item", () => {
    const description = properties().prompt?.description ?? "";
    expect(description).toContain("after the item's own prompt");
    expect(description).toContain("title, description and recent comments");
  });

  it("tells the model what workspace picks, its default and that breakdown ignores it", () => {
    const description = properties().workspace?.description ?? "";
    expect(description).toContain("project checkout");
    expect(description).toContain("new worktree");
    expect(description).toContain("project's default");
    expect(description).toContain("breakdown");
  });

  it("tells the model branch is read only for a worktree and is otherwise named from the item", () => {
    const description = properties().branch?.description ?? "";
    expect(description).toContain("only with workspace");
    expect(description).toContain("named from the item");
  });
});
