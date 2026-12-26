import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";

import { attributeComment } from "./attribution.ts";
import { workPostedComment } from "./postedComment.ts";
import { threadPullRequestComment, threadResultComment } from "./threadResult.ts";

const threadId = ThreadId.make("thread-7f3a");

describe("workPostedComment", () => {
  it("knows each comment Work posts by its closing words", () => {
    expect(
      workPostedComment(
        threadResultComment({
          threadId,
          title: "Fix login",
          status: "completed",
          pullRequest: null,
          errorClass: null,
        }),
      ),
    ).toBe(true);
    const pullRequest = threadPullRequestComment(
      { threadId, title: "Fix login" },
      { number: 12, url: "https://github.com/o/r/pull/12" },
    );
    expect(workPostedComment(pullRequest)).toBe(true);
    expect(workPostedComment(pullRequest.replace("#12.", "\\#12."))).toBe(true);
    expect(
      workPostedComment(
        "Planning started. Factory delivery 0b9d7f8e-1c2a-4e5b-9a7d-3f6e8c1b2a40, update 2.",
      ),
    ).toBe(true);
    expect(
      workPostedComment(attributeComment("Done.", { id: "thread:t1", grants: [], label: "Agent" })),
    ).toBe(true);
  });

  it("leaves a person's own comment, even one that names Foredeck", () => {
    expect(workPostedComment("Tried it in Foredeck thread view, result looks right.")).toBe(false);
    expect(workPostedComment("Factory delivery is great.")).toBe(false);
  });
});
