import appCss from "~/index.css?inline";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { WorkItemPanel } from "./WorkItemPanel";

describe("WorkItemPanel", () => {
  it("lets an item taller than the window scroll inside its aside, not the page row", async () => {
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await using screen = await render(
      <div data-testid="row" className="flex h-[600px] min-h-0 overflow-hidden">
        <WorkItemPanel>
          <aside data-testid="aside" className="flex min-h-0 flex-col overflow-y-auto">
            <div className="h-[3000px] shrink-0" />
          </aside>
        </WorkItemPanel>
      </div>,
      { router: false }, // a layout-only fixture with no links or route hooks
    );
    const row = screen.getByTestId("row").element() as HTMLElement;
    const aside = screen.getByTestId("aside").element() as HTMLElement;

    expect(aside.clientHeight).toBeLessThanOrEqual(row.clientHeight);
    expect(aside.scrollHeight).toBeGreaterThan(aside.clientHeight);
    aside.scrollTop = 500;
    expect(aside.scrollTop).toBe(500);
    expect(row.scrollTop).toBe(0);
  });

  it("keeps the toast anchor at the panel's bottom edge when the item is shorter than it", async () => {
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await using screen = await render(
      <div data-testid="row" className="flex h-[600px] min-h-0 overflow-hidden">
        <WorkItemPanel>
          <aside data-testid="aside" className="flex min-h-0 flex-col overflow-y-auto">
            <div className="h-[100px] shrink-0" />
          </aside>
        </WorkItemPanel>
      </div>,
      { router: false }, // a layout-only fixture with no links or route hooks
    );
    const panel = (screen.getByTestId("row").element() as HTMLElement).firstElementChild!;
    const anchor = panel.lastElementChild!;
    const aside = screen.getByTestId("aside").element() as HTMLElement;

    expect(aside.getBoundingClientRect().bottom).toBeLessThan(200);
    expect(anchor.getBoundingClientRect().bottom).toBe(panel.getBoundingClientRect().bottom);
  });
});
