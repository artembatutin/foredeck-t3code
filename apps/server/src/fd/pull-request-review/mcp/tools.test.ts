import { describe, expect, it } from "@effect/vitest";
import * as Tool from "effect/ai/Tool";

// Loaded first, as the other toolkit tests do, so the MCP modules' import cycle resolves.
import "../../../orchestration-v2/ThreadLaunchService.ts";
import { PullRequestReviewToolkit } from "./tools.ts";

describe("pull_request_propose_review", () => {
  it("says it creates nothing on the host and to end the turn after calling it", () => {
    const description = Tool.getDescription(
      PullRequestReviewToolkit.tools.pull_request_propose_review,
    );
    expect(description).toContain("Creates nothing on the host.");
    expect(description).toContain("replaces the concerns still proposed");
    expect(description).toContain("After calling it, end your turn");
  });
});
