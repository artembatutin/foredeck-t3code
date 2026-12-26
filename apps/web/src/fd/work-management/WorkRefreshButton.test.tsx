import { collectWorkPages } from "@t3tools/client-runtime/fd/work-management";
import {
  WorkItemId,
  type WorkItemSummary,
  type WorkListResult,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, T: passthrough, Var: passthrough };
});

import { WorkRefreshButton } from "./WorkRefreshButton";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const item = (id: string): WorkItemSummary => ({
  ref: { sourceId, itemId: WorkItemId.make(id) },
  kind: "jira",
  key: id,
  title: `Item ${id}`,
  status: "todo",
  nativeStatus: null,
  blocked: false,
  priority: null,
  labels: [],
  assignee: null,
  parent: null,
  blockedBy: [],
  url: null,
  updatedAt: null,
  revision: "r1",
  invalid: null,
});
const page = (ids: ReadonlyArray<string>): WorkListResult => ({
  items: ids.map(item),
  nextCursor: null,
  stale: false,
});

// The list as the query hands it over: the rows from memory while their read is out, then the answer.
const cached = AsyncResult.success(page(["A-1", "A-2"]), { waiting: true });
const settled = AsyncResult.success(page(["A-1", "A-2", "A-3"]));

const render = (result: AsyncResult.AsyncResult<WorkListResult, unknown>) => {
  const pages = collectWorkPages(1, () => result);
  const html = renderToStaticMarkup(
    <WorkRefreshButton
      lists={[{ pages }]}
      title="Refreshed 10:02"
      disabled={false}
      onClick={() => {}}
    />,
  );
  const button = /<button[^>]*>/.exec(html)?.[0];
  const icon = /<svg[^>]*>/.exec(html)?.[0];
  if (button === undefined || icon === undefined) throw new Error(`no refresh button in ${html}`);
  return { rows: pages.items.length, button, icon };
};

describe("WorkRefreshButton", () => {
  it("says it is refreshing and spins while a read over cached rows is out", () => {
    const { rows, button, icon } = render(cached);

    expect(rows).toBe(2);
    expect(button).toContain('aria-label="Refreshing"');
    expect(button).toContain('aria-busy="true"');
    expect(icon).toContain("visible-animate-spin");
  });

  it("stops once the read settles", () => {
    const { rows, button, icon } = render(settled);

    expect(rows).toBe(3);
    expect(button).toContain('aria-label="Refresh work"');
    expect(button).not.toContain("aria-busy");
    expect(icon).not.toContain("visible-animate-spin");
    expect(button).toContain('title="Refreshed 10:02"');
  });
});
