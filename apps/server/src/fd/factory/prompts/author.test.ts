import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import {
  ALREADY_DONE,
  ASK_OWNER,
  authorThreadTitle,
  DEPENDENT_TESTS,
  renderAuthorPrompt,
} from "./author.ts";

const item = {
  ref: {
    sourceId: WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20"),
    itemId: WorkItemId.make("export"),
  },
  key: "export",
  title: "Export rows",
  body: "Export the visible rows.",
  bodyTruncated: false,
  url: null,
};

describe("renderAuthorPrompt", () => {
  it("names the project's verify command and has the author pass it before its final commit", () => {
    const prompt = renderAuthorPrompt({
      item,
      branch: "feature/export",
      verifyCommand: "vp run check:changed",
    });

    expect(prompt).toContain(
      "Once your work is ready, run the project's verify command `vp run check:changed` in the foreground, fix what it reports, and commit only after it passes; the server runs it again after you finish.",
    );
    expect(prompt).toContain("If you cannot run it, say so and why in your summary.");
    expect(prompt).not.toContain(
      "Run focused checks while you work. The server runs the project's full verification after you finish.",
    );
  });

  it("leaves verification to the server when the project has no verify command", () => {
    const prompt = renderAuthorPrompt({ item, branch: "feature/export", verifyCommand: null });

    expect(prompt).not.toContain("verify command");
  });

  it("requires tests that fail without their change, self-review, foreground checks, a commit before the turn ends, server-owned full verification and stops for credentials or owner decisions", () => {
    const prompt = renderAuthorPrompt({ item, branch: "feature/export", verifyCommand: null });

    expect(prompt).toContain("Review your own diff before you commit.");
    expect(prompt).toContain(
      "Run focused checks while you work. The server runs the project's full verification after you finish.",
    );
    expect(prompt).toContain(
      "Stop and say so when you need credentials you do not have or a decision only the owner can make.",
    );
    expect(prompt).toContain(
      "Run checks in the foreground and wait for their results. When a check ends up in the background, wait for it to finish and read its result before you go on; never end your turn planning to pick a result up later.",
    );
    expect(prompt).toContain(
      "Commit your work before you end your turn; work left uncommitted is not delivered.",
    );
    expect(prompt).toContain("Optional: if you have the `factory_ask` tool, you may ask");
    expect(prompt).toContain(
      "Make sure each new test fails without its change: run it against the code before your change and watch it fail for the reason it checks. Rework a test that passes there; it proves nothing.",
    );
    expect(prompt).toContain("says which tests you saw fail without their change");
  });

  it("has the author run the tests that import or mock what it changed, with or without a verify command", () => {
    for (const verifyCommand of [null, "vp run fd:check"]) {
      const prompt = renderAuthorPrompt({ item, branch: "feature/export", verifyCommand });

      expect(prompt).toContain(`\n- ${DEPENDENT_TESTS}\n`);
    }
    expect(DEPENDENT_TESTS).toBe(
      "Before you commit, find the test files that import or mock what you changed (search for the changed module, service or method name) and run them in the foreground too; the project's verification runs only the tests beside the files you changed. When you add a method to a service, update every test mock of that service that reaches it. Fix a test your change broke: change the test only where this task asks for the new behavior, otherwise fix the code.",
    );
  });

  it("has the author put a statement the item asks for in a file the branch changes, never only a commit message", () => {
    const prompt = renderAuthorPrompt({ item, branch: "feature/export", verifyCommand: null });

    expect(prompt).toContain(
      "\n- When the item asks you to say or state something, such as whether another client is affected, check it in the code first, then put the answer in a file this branch changes: a test that proves it where one can, otherwise the doc that owns the subject. A commit message or your summary alone does not count, and never add an empty commit.\n",
    );
  });

  it("drops the dependent-tests rule with the rest when a project overrides the rules", () => {
    const prompt = renderAuthorPrompt({
      item,
      branch: "feature/export",
      verifyCommand: "vp run fd:check",
      rulesOverride: "Project rules",
    });

    expect(prompt).toContain("Project rules");
    expect(prompt).not.toContain(DEPENDENT_TESTS);
  });
});

describe("the already-done report", () => {
  it("tells a single item's author how to report the item already done, even under project rules", () => {
    for (const rulesOverride of [undefined, "Project rules"]) {
      const prompt = renderAuthorPrompt({
        item,
        branch: "feature/export",
        verifyCommand: null,
        rulesOverride,
        offerAlreadyDone: true,
      });

      expect(prompt).toContain(`\n\n${ALREADY_DONE}\n\n`);
    }
    expect(ALREADY_DONE).toBe(
      "If the item is already done on the base branch, with nothing for you to change, commit nothing: call the `factory_submit_done` tool once with the commits and files that do the work, the test files that show it and a sentence on where it is, then end your turn. Factory verifies the untouched branch and a reviewer checks your report against the item's Behavior wanted; when both pass, the delivery ends done without a pull request. A refused report comes back to you as a review round, where you do the work or report again; a second refusal blocks the delivery.",
    );
  });

  it("is not offered to a planned parent's child", () => {
    const prompt = renderAuthorPrompt({ item, branch: "feature/export", verifyCommand: null });

    expect(prompt).not.toContain("factory_submit_done");
  });
});

describe("authorThreadTitle", () => {
  it("leads with the item's title and ends with its key", () => {
    expect(authorThreadTitle({ key: "fd-ve64z8", title: "Add the export button" })).toBe(
      "Add the export button · fd-ve64z8",
    );
  });

  it("cuts a long title from its end, so the key survives within the limit", () => {
    const title = authorThreadTitle({ key: "fd-ve64z8", title: "Export ".repeat(30).trim() });
    expect(title).toHaveLength(100);
    expect(title.startsWith("Export Export")).toBe(true);
    expect(title.endsWith("… · fd-ve64z8")).toBe(true);
  });
});

describe("the owner question", () => {
  it("tells every author, under project rules too, to ask the owner once and end its turn", () => {
    for (const rulesOverride of [undefined, "Project rules"]) {
      const prompt = renderAuthorPrompt({
        item,
        branch: "feature/export",
        verifyCommand: null,
        rulesOverride,
      });

      expect(prompt).toContain(`\n\n${ASK_OWNER}\n\n`);
    }
    expect(ASK_OWNER).toContain("call the `factory_ask_owner` tool once");
    expect(ASK_OWNER).toContain("then end your turn");
  });
});
