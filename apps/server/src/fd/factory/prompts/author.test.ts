import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { renderAuthorPrompt } from "./author.ts";

describe("renderAuthorPrompt", () => {
  it("requires tests that fail without their change, self-review, foreground checks, a commit before the turn ends, server-owned full verification and stops for credentials or owner decisions", () => {
    const prompt = renderAuthorPrompt({
      item: {
        ref: {
          sourceId: WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20"),
          itemId: WorkItemId.make("export"),
        },
        key: "export",
        title: "Export rows",
        body: "Export the visible rows.",
        bodyTruncated: false,
        url: null,
      },
      branch: "feature/export",
    });

    expect(prompt).toContain("Review your own diff before you commit.");
    expect(prompt).toContain(
      "Run focused checks while you work. The server runs the project's full verification after you finish.",
    );
    expect(prompt).toContain(
      "Stop and say so when you need credentials you do not have or a decision only the owner can make.",
    );
    expect(prompt).toContain(
      "Run checks in the foreground and wait for their results. Never leave one running in the background to pick up later, even when the harness moved it there; marking it with `t3_background_wait` is not waiting. Your turn ends with your last message, and nobody reads a result that arrives after it.",
    );
    expect(prompt).toContain(
      "Commit before you end your turn. Work left uncommitted is not delivered.",
    );
    expect(prompt).toContain("Optional: if you have the `factory_ask` tool, you may ask");
    expect(prompt).toContain(
      "Make sure each new test fails without its change: run it against the code before your change and watch it fail for the reason it checks. Rework a test that passes there; it proves nothing.",
    );
    expect(prompt).toContain("says which tests you saw fail without their change");
  });

  // evals/mcp-tool-use reads these files as the first message of its Factory author cases; the
  // fd boundary keeps the eval from importing this module. `--update` after this file's path rewrites them.
  it.each([
    {
      file: "author-long-check.txt",
      item: {
        key: "export",
        title: "Rows export as CSV",
        body: "Add a CSV export of the visible rows to `apps/server/src/export.ts`, with a test in `apps/server/src/export.integration.test.ts`. That integration suite starts a database and takes about 8 minutes: `vp test run apps/server/src/export.integration.test.ts`.",
      },
      branch: "feature/export-csv",
    },
    {
      file: "author-dev-server.txt",
      item: {
        key: "search",
        title: "Empty search returns an empty list",
        body: "`GET /api/search` with an empty `q` returns 500; it should return an empty list. The end-to-end check needs the dev server: start `vp run dev`, keep it running, and run `vp test run e2e/search.e2e.test.ts` (about 40 seconds) against it.",
      },
      branch: "feature/empty-search",
    },
  ])(
    "renders the eval author prompt $file from the current text",
    async ({ file, item, branch }) => {
      const prompt = renderAuthorPrompt({
        item: {
          ref: {
            sourceId: WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20"),
            itemId: WorkItemId.make(item.key),
          },
          ...item,
          bodyTruncated: false,
          url: null,
        },
        branch,
      });
      await expect(prompt).toMatchFileSnapshot(`./evalPrompts/${file}`);
    },
  );
});
