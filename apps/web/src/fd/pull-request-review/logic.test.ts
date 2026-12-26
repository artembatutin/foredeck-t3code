import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type AgentReviewConcern,
  AgentReviewConcernId,
  type AgentReviewProposal,
  AgentReviewProposalId,
} from "@t3tools/contracts/fd/agent-review";
import { describe, expect, it } from "vite-plus/test";

import {
  concernDiffLines,
  concernsWithChangedLines,
  fixLandsOnAnotherAuthor,
  newerProposal,
  proposalFixRunning,
  reviewChangeMessage,
  reviewHeadMoved,
  tickedConcernIds,
} from "./logic";

const concern = (id: string, over: Partial<AgentReviewConcern> = {}): AgentReviewConcern => ({
  id: AgentReviewConcernId.make(id),
  severity: "should-fix",
  file: "src/a.ts",
  line: 10,
  side: "right",
  body: `First line of ${id}\nMore detail`,
  state: { type: "proposed" },
  ...over,
});

const proposal = (
  concerns: ReadonlyArray<AgentReviewConcern>,
  over: Partial<AgentReviewProposal> = {},
): AgentReviewProposal => ({
  id: AgentReviewProposalId.make("r1"),
  threadId: ThreadId.make("thread-1"),
  pullRequest: {
    environmentId: EnvironmentId.make("env-1"),
    projectId: ProjectId.make("project-1"),
    repository: "group/app",
    number: 12,
    headSha: "aaaaaaa1111",
  },
  verdict: "request-changes",
  summary: "Two problems.",
  checks: [],
  notVerified: [],
  concerns,
  revision: 3,
  state: "open",
  createdAt: "2026-12-09T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
  ...over,
});

describe("tickedConcernIds", () => {
  it("ticks every proposed concern the owner did not untick, and nothing already settled", () => {
    const review = proposal([
      concern("a"),
      concern("b"),
      concern("c", { state: { type: "discarded" } }),
      concern("d", { state: { type: "posted", url: "https://host/c/1" } }),
    ]);
    expect(tickedConcernIds(review, new Set())).toEqual(["a", "b"]);
    expect(tickedConcernIds(review, new Set(["a"]))).toEqual(["b"]);
  });
});

describe("proposalFixRunning", () => {
  const fixing = concern("b", { state: { type: "fixing", threadId: ThreadId.make("fix-1") } });

  it("polls only an open review with a concern a fix thread is still on", () => {
    expect(proposalFixRunning({ proposal: null })).toBe(false);
    expect(proposalFixRunning({ proposal: proposal([fixing], { state: "closed" }) })).toBe(false);
    expect(proposalFixRunning({ proposal: proposal([concern("a")]) })).toBe(false);
    expect(proposalFixRunning({ proposal: proposal([concern("a"), fixing]) })).toBe(true);
  });
});

describe("reviewHeadMoved", () => {
  it("is true only for a known head other than the reviewed one", () => {
    const review = proposal([]);
    expect(reviewHeadMoved(review, "aaaaaaa1111")).toBe(false);
    expect(reviewHeadMoved(review, undefined)).toBe(false);
    expect(reviewHeadMoved(review, "bbbbbbb2222")).toBe(true);
  });
});

describe("fixLandsOnAnotherAuthor", () => {
  it("warns only when the author and the signed-in user are known and differ", () => {
    expect(fixLandsOnAnotherAuthor({ author: { login: "ana" }, viewer: "Ana" })).toBe(false);
    expect(fixLandsOnAnotherAuthor({ author: { login: "ana" }, viewer: "ben" })).toBe(true);
    expect(fixLandsOnAnotherAuthor({ author: { login: "ana" } })).toBe(false);
    expect(fixLandsOnAnotherAuthor({ author: null, viewer: "ben" })).toBe(false);
    expect(fixLandsOnAnotherAuthor(null)).toBe(false);
  });
});

describe("newerProposal", () => {
  it("keeps a write's answer only while it is newer than the query's", () => {
    const read = proposal([], { revision: 3 });
    const written = proposal([], { revision: 4 });
    expect(newerProposal(read, written)).toBe(written);
    expect(newerProposal(proposal([], { revision: 5 }), written)?.revision).toBe(5);
    expect(newerProposal(null, written)).toBeNull();
  });
});

describe("reviewChangeMessage", () => {
  it("sends the current list, then What to change and each prompt and note", () => {
    const review = proposal([
      concern("a"),
      concern("b", { severity: "nit", line: null }),
      concern("c", { state: { type: "discarded" } }),
    ]);
    expect(reviewChangeMessage(review, ["a"], ["Be terse."], "  Drop the nit. ")).toBe(
      [
        [
          "Please revise the review and propose it again. My current review ([x] ticked, [ ] left out):",
          "Verdict: request-changes",
          "Summary: Two problems.",
          "1. [x] should-fix · src/a.ts:10 · First line of a",
          "2. [ ] nit · src/a.ts · First line of b",
          "3. [discarded] should-fix · src/a.ts:10 · First line of c",
        ].join("\n"),
        "What to change:",
        "Be terse.",
        "Drop the nit.",
      ].join("\n\n"),
    );
  });

  it("is null when the owner asked for nothing", () => {
    expect(reviewChangeMessage(proposal([concern("a")]), ["a"], [], "  ")).toBeNull();
  });
});

const commit = (hunks: string) =>
  ["diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", hunks].join("\n");

describe("concernsWithChangedLines", () => {
  it("flags a concern whose line a later commit changed, and carries the others", () => {
    const concerns = [concern("changed", { line: 10 }), concern("moved", { line: 20 })];
    // Adds a line above both, then rewrites line 10.
    const patch = commit(
      ["@@ -1,0 +2,1 @@", "+new", "@@ -10,1 +11,1 @@", "-old", "+new"].join("\n"),
    );
    expect([...concernsWithChangedLines(concerns, [patch])]).toEqual(["changed"]);
  });

  it("flags every line concern when the reviewed commit left the pull request", () => {
    const concerns = [concern("a"), concern("whole", { line: null })];
    expect([...concernsWithChangedLines(concerns, null)]).toEqual(["a"]);
  });

  it("flags nothing when no commit touched the file", () => {
    const other = [
      "diff --git a/src/b.ts b/src/b.ts",
      "--- a/src/b.ts",
      "+++ b/src/b.ts",
      "@@ -10,1 +10,1 @@",
      "-x",
      "+y",
    ].join("\n");
    expect(concernsWithChangedLines([concern("a")], [other]).size).toBe(0);
  });
});

describe("concernDiffLines", () => {
  it("shows the lines around the concern's line on its side", () => {
    const patch = commit(
      ["@@ -8,4 +8,4 @@", " eight", " nine", "-ten old", "+ten new", " eleven"].join("\n"),
    );
    const lines = concernDiffLines(patch, { file: "src/a.ts", line: 10, side: "right" }, 1);
    expect(lines.map((line) => [line.kind, line.text, line.target])).toEqual([
      ["remove", "ten old", false],
      ["add", "ten new", true],
      ["context", "eleven", false],
    ]);
    expect(concernDiffLines(patch, { file: "src/a.ts", line: null, side: "right" })).toEqual([]);
    expect(concernDiffLines(patch, { file: "src/b.ts", line: 10, side: "right" })).toEqual([]);
  });
});
