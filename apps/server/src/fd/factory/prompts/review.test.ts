import type { FactoryVerifyReceipt } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import type { FactoryAuthorItem } from "./author.ts";
import {
  type FactoryReviewPromptInput,
  renderReviewPrompt,
  renderReviewRetryPrompt,
  reviewThreadTitle,
} from "./review.ts";

const item = {
  ref: {
    sourceId: WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20"),
    itemId: WorkItemId.make("fd-aaaaaa"),
  },
  key: "fd-aaaaaa",
  title: "Add the export button",
  url: "https://example.com/items/fd-aaaaaa",
  locator: "tasks/fd-aaaaaa.md",
  body: "Users can export the current table as CSV.",
  bodyTruncated: false,
} satisfies FactoryAuthorItem;

const baseline = "b".repeat(40);
const receipt: FactoryVerifyReceipt = {
  version: 1,
  headSha: "a".repeat(40),
  tree: "c".repeat(40),
  startedAt: "2026-10-24T10:00:00.000Z",
  finishedAt: "2026-10-24T10:02:03.000Z",
  code: 0,
  timedOut: false,
  durationMs: 123_400,
  command: { executable: "vp", args: ["test", "run", "--reporter", "dot"] },
  settingsHash: "settings-1",
  platform: "darwin-arm64",
  logPath: "/t3/userdata/fd-factory/delivery-1/verify-1.log",
  outputHash: "output-1",
};

const prompt = renderReviewPrompt({ item, branch: "work/fd-aaaaaa", baseline, receipt });

describe("renderReviewPrompt", () => {
  it("takes the item and the verified commit, and nothing from the author thread", () => {
    expectTypeOf<keyof FactoryReviewPromptInput>().toEqualTypeOf<
      | "item"
      | "branch"
      | "baseline"
      | "receipt"
      | "reviewer"
      | "pullRequestEvidence"
      | "doneReport"
      | "criteria"
    >();
    expectTypeOf<keyof FactoryAuthorItem>().toEqualTypeOf<
      "ref" | "key" | "title" | "url" | "locator" | "body" | "bodyTruncated"
    >();
  });

  it("names the item, the branch and the commit range under review", () => {
    for (const expected of [
      "Factory review of Work item fd-aaaaaa: Add the export button",
      "Link: https://example.com/items/fd-aaaaaa",
      "work-item: 7e2aa85e-9347-44ce-b019-cb8dfd365b20:fd-aaaaaa",
      "Users can export the current table as CSV.",
      "branch `work/fd-aaaaaa`",
      `\`${baseline}..${receipt.headSha}\``,
    ]) {
      expect(prompt).toContain(expected);
    }
  });

  it("puts an already-done report to the reviewer as a claim to check against the item", () => {
    const done = renderReviewPrompt({
      item,
      branch: "work/fd-aaaaaa",
      baseline,
      receipt,
      doneReport: {
        summary: "The export landed with the table rework.",
        commits: ["abc1234"],
        files: ["src/export.ts"],
        tests: ["src/export.test.ts"],
      },
    });
    expect(done).toContain(
      "the author changed nothing and reports that this item is already done on the base branch",
    );
    expect(done).toContain("its Behavior wanted above all");
    expect(done).toContain("- Where the work is: The export landed with the table rework.");
    expect(done).toContain("- Tests: `src/export.test.ts`");
    expect(done).not.toContain(`\`git diff ${baseline}..${receipt.headSha}\``);
    expect(prompt).not.toContain("already done");
  });

  it("carries the pull request's check evidence only when there is some", () => {
    const evidence = "- src/cart.ts:12 [typescript:S1854] Dead store.";
    const section = `Evidence from the pull request's checks:\n${evidence}`;
    expect(prompt).not.toContain("Evidence from the pull request");
    expect(
      renderReviewPrompt({
        item,
        branch: "work/fd-aaaaaa",
        baseline,
        receipt,
        pullRequestEvidence: ` ${evidence}\n`,
      }),
    ).toContain(`${section}\n\n`);
  });

  it("summarizes the verify receipt without its log", () => {
    expect(prompt).toContain(
      [
        "The server verified this commit:",
        "- Command: `vp test run --reporter dot`",
        `- Commit: ${receipt.headSha} (tree ${receipt.tree})`,
        "- Result: exit code 0 after 123 s, from 2026-10-24T10:00:00.000Z to 2026-10-24T10:02:03.000Z",
      ].join("\n"),
    );
    expect(prompt).not.toContain(receipt.logPath);
    expect(prompt).not.toContain(receipt.outputHash);
  });

  it.each([
    [{ code: null, timedOut: true }, "timed out"],
    [{ code: null, timedOut: false }, "ended by a signal"],
  ] as const)("describes a run that %j as %s", (overrides, result) => {
    expect(
      renderReviewPrompt({ item, branch: "b", baseline, receipt: { ...receipt, ...overrides } }),
    ).toContain(`- Result: ${result} after 123 s`);
  });

  it("asks for the tool submission and the same review in a final fenced json block", () => {
    expect(prompt).toContain("Call the `factory_submit_review` tool once");
    expect(prompt).toContain(
      "End your final message with the same review as JSON in one fenced ```json block",
    );
    const example = /```json\n([\s\S]*?)\n```/.exec(prompt)?.[1];
    expect(example).toBeDefined();
    expect(Object.keys(JSON.parse(example ?? "{}"))).toEqual([
      "verdict",
      "findings",
      "acceptance",
      "missing_evidence",
    ]);
  });

  it("says Plan mode allows factory_submit_review and wants no plan file or ExitPlanMode", () => {
    for (const text of [
      prompt,
      renderReviewPrompt({ item, branch: "b", baseline, receipt }, "Rules: x"),
      renderReviewRetryPrompt({ problems: ["Criterion 2 is repeated."] }),
    ]) {
      expect(text).toContain(
        "Plan mode allows the `factory_submit_review` tool, and calling it is how this review ends. Write no plan file and do not call ExitPlanMode.",
      );
    }
  });

  it("says neither an absent task file nor the server's verify result is missing evidence", () => {
    expect(prompt).toContain("a task file absent from this worktree is not missing evidence");
    expect(prompt).toContain("not running the command again yourself is not missing evidence");
  });

  it("says a requirement names no AI agent, model or provider", () => {
    expect(prompt).toContain(
      "The owner reads each `requirement` in the pull request to see how the item was understood. A `requirement` names no AI agent, model or provider, not even inside a file name, scope value or domain.",
    );
  });

  it("adds a project reviewer's name and instructions before the shared rules", () => {
    const reviewer = { name: "Security", instructions: "Check every new endpoint for auth." };
    const text = renderReviewPrompt({ item, branch: "b", baseline, receipt, reviewer });
    expect(text).toContain('project reviewer "Security"');
    expect(text.indexOf(reviewer.instructions)).toBeLessThan(text.indexOf("Rules:"));
    expect(prompt).not.toContain("project reviewer");
  });

  it("states the reviewer's rules", () => {
    for (const expected of [
      "Review independently and read-only",
      "The server refuses a review once the code under review changes.",
      "not claims",
      "A passing command alone does not prove a behavior",
      "actionable and causal",
      "Do not invent findings",
      "Optional: if you have the `factory_ask` tool, you may ask the author",
    ]) {
      expect(prompt).toContain(expected);
    }
  });
});

describe("reviewThreadTitle", () => {
  it("leads with the title and ends with the item's key", () => {
    expect(reviewThreadTitle(item)).toBe("Review: Add the export button · fd-aaaaaa");
    expect(reviewThreadTitle(item, "Security")).toBe(
      "Security review: Add the export button · fd-aaaaaa",
    );
  });

  it("cuts a long title from its end, so the key survives within the limit", () => {
    const title = reviewThreadTitle({ key: "fd-aaaaaa", title: "x".repeat(200) });
    expect(title).toHaveLength(100);
    expect(title.startsWith("Review: xxx")).toBe(true);
    expect(title.endsWith("x… · fd-aaaaaa")).toBe(true);
  });
});

describe("renderReviewRetryPrompt", () => {
  it("lists each problem and asks for the whole review again by both paths", () => {
    const text = renderReviewRetryPrompt({
      problems: ["Your final message has no fenced ```json block.", "Criterion 2 is repeated."],
    });
    expect(text).toContain("- Your final message has no fenced ```json block.");
    expect(text).toContain("- Criterion 2 is repeated.");
    expect(text).toContain("`factory_submit_review`");
    expect(text).toContain("one fenced ```json block");
    expect(text).toContain("Change no file.");
  });
});
