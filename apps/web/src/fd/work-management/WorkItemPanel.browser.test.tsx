import appCss from "~/index.css?inline";
import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { FACTORY_DELIVERY_ACTIONS_CLASS } from "../factory";
import { WorkItemPanel } from "./WorkItemPanel";
import { WorkPanelSection } from "./WorkPanelSection";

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

  it("fits a delivery card's buttons into a 20rem Work area without a sideways scroll", async () => {
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await using screen = await render(
      <div className="@container/work flex h-[600px] w-[20rem] min-h-0 overflow-hidden">
        <WorkItemPanel>
          <aside data-testid="aside" className="flex min-h-0 flex-col overflow-y-auto">
            <div className="p-4">
              <WorkPanelSection
                title="Factory"
                label="Factory"
                status={<Badge variant="warning">Needs you</Badge>}
                actions={
                  <>
                    <Button size="xs" variant="outline">
                      Open Factory settings
                    </Button>
                    <Button size="xs">Deliver again</Button>
                  </>
                }
              >
                <div className="rounded-md border p-2 text-sm">
                  <div className={FACTORY_DELIVERY_ACTIONS_CLASS}>
                    <Button size="xs">Merge pull request</Button>
                    <Button size="xs" variant="outline">
                      Review changes
                    </Button>
                    <Button size="xs" variant="outline">
                      Open Factory settings
                    </Button>
                    <div className="flex-1" />
                    <Button size="xs" variant="ghost">
                      Cancel delivery
                    </Button>
                  </div>
                </div>
              </WorkPanelSection>
            </div>
          </aside>
        </WorkItemPanel>
      </div>,
      { router: false }, // a layout-only fixture with no links or route hooks
    );
    const aside = screen.getByTestId("aside").element() as HTMLElement;
    const panel = aside.parentElement!;

    // The Work area is narrow, so the open item takes all of it.
    expect(panel.getBoundingClientRect().width).toBe(320);
    expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
    expect(aside.scrollWidth).toBeLessThanOrEqual(aside.clientWidth);
  });
});
