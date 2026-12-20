import { WorkflowRequestError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";

import { workflowFailureDescription } from "./workflowRunFeed.logic";

describe("workflowFailureDescription", () => {
  it("gives a tagged error's message without its class name", () => {
    const cause = Cause.fail(new WorkflowRequestError({ message: "Run not found." }));
    expect(workflowFailureDescription({ cause })).toBe("Run not found.");
  });

  it("gives text the server sent as it is", () => {
    expect(workflowFailureDescription({ cause: Cause.die("boom") })).toBe("boom");
  });

  it("shows a failure that is not an Error as text", () => {
    expect(workflowFailureDescription({ cause: Cause.fail(404) })).toBe("404");
  });
});
