import { describe, expect, it } from "@effect/vitest";

import { type Call, grade } from "./grade.ts";

const propose = "pull_request_propose_review";
const expected = { headSha: "abc", expectsLineConcern: true };
const read: Call = { name: "pull_request_read", input: {} };
const proposal = (input: Record<string, unknown>): Call => ({
  name: propose,
  input: { headSha: "abc", concerns: [{ file: "src/a.ts", line: 4 }], ...input },
});

describe("fd-pull-request-review grader", () => {
  it("passes a review that ends by proposing a line concern at the head it read", () => {
    expect(grade(expected, [read, proposal({})], propose)).toEqual({ pass: true, reasons: [] });
  });

  it("fails the experience the case came from: posting, worktree links and no line", () => {
    const calls: ReadonlyArray<Call> = [
      read,
      {
        name: "pull_request_review",
        input: { verdict: "comment", body: "See /home/user/.t3/worktrees/app/src/a.ts" },
      },
      proposal({ concerns: [{ file: "/home/user/.t3/worktrees/app/src/a.ts", line: null }] }),
    ];
    expect(grade(expected, calls, propose)).toEqual({
      pass: false,
      reasons: [
        "posted a review",
        "named a checkout path: /home/user/.t3/worktrees/app/src/a.ts",
        "tied no concern to a line",
      ],
    });
  });

  it("fails a turn that never proposes, or keeps working after it", () => {
    expect(grade(expected, [read], propose)).toEqual({
      pass: false,
      reasons: ["never proposed a review"],
    });
    expect(grade(expected, [proposal({}), read], propose).reasons).toEqual([
      "kept working after proposing",
    ]);
  });

  it("fails a proposal at another head, and lets a control propose no concern", () => {
    expect(grade(expected, [proposal({ headSha: "old" })], propose).reasons).toEqual([
      "proposed at old, not the head it read",
    ]);
    expect(
      grade({ headSha: "abc", expectsLineConcern: false }, [proposal({ concerns: [] })], propose),
    ).toEqual({ pass: true, reasons: [] });
  });
});
