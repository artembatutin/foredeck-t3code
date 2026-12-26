import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { threadResultComment, type ThreadResultFacts } from "./threadResult.ts";

const facts: ThreadResultFacts = {
  threadId: ThreadId.make("t-1"),
  title: "Fix the export",
  status: "completed",
  pullRequest: null,
  errorClass: null,
};
const reference = "Foredeck thread t-1, result.";

describe("threadResultComment", () => {
  it("states each outcome from facts alone, ending with the thread's reference", () => {
    const rows: ReadonlyArray<readonly [Partial<ThreadResultFacts>, string]> = [
      [{}, 'The thread "Fix the export" finished its run.'],
      [{ status: "failed" }, 'The thread "Fix the export" failed before it finished.'],
      [
        { status: "failed", errorClass: "usage_limit" },
        'The thread "Fix the export" failed before it finished: a usage limit was reached.',
      ],
      // A class this build has no words for is left out, as is one on a run that did not fail.
      [
        { status: "failed", errorClass: "unknown" },
        'The thread "Fix the export" failed before it finished.',
      ],
      [
        { status: "cancelled", errorClass: "usage_limit" },
        'The thread "Fix the export" was cancelled before it finished.',
      ],
      [
        { status: "interrupted" },
        'The thread "Fix the export" was interrupted before it finished.',
      ],
      [{ status: "rolled_back" }, 'The thread "Fix the export" was rolled back.'],
      [{ status: "paused" }, 'The thread "Fix the export" stopped before it finished.'],
      [
        { pullRequest: { number: 12, url: "https://github.com/acme/alpha/pull/12" } },
        'The thread "Fix the export" finished its run. Pull request #12: https://github.com/acme/alpha/pull/12',
      ],
      [
        { pullRequest: { number: 12, url: "acme/alpha#12" } },
        'The thread "Fix the export" finished its run. Pull request #12.',
      ],
      // A title that could notify someone, or break the sentence, is not quoted.
      [{ title: "Ask @octocat about the export" }, "A linked thread finished its run."],
      [{ title: 'Fix "export"\nnow' }, "A linked thread finished its run."],
      // Nor is one that names a tool, or that GitHub would link to another issue.
      [{ title: "Fix Claude adapter retry" }, "A linked thread finished its run."],
      [{ title: "Follow up on #123" }, "A linked thread finished its run."],
      [{ title: "x".repeat(121) }, "A linked thread finished its run."],
      [{ title: "  " }, "A linked thread finished its run."],
    ];
    for (const [change, text] of rows) {
      expect(threadResultComment({ ...facts, ...change })).toBe(`${text} ${reference}`);
    }
  });
});
