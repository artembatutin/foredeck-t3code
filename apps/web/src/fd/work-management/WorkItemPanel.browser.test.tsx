import appCss from "~/index.css?inline";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { FACTORY_DELIVERY_ACTIONS_CLASS } from "../factory";
import {
  WORK_ITEM_PANEL_DEFAULT_WIDTH,
  WORK_ITEM_PANEL_MIN_WIDTH,
  WORK_ITEM_PANEL_WIDTH_KEY,
  WORK_LIST_MIN_WIDTH,
  WorkItemPanel,
} from "./WorkItemPanel";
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
                    <Button size="icon-xs" variant="ghost" aria-label="More delivery actions">
                      …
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

  describe("its left edge", () => {
    const ROW_WIDTH = 1400;

    async function renderPanel() {
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      const screen = await render(
        <div
          className="@container/work flex h-[600px] min-h-0 overflow-hidden"
          style={{ width: ROW_WIDTH }}
        >
          <div data-testid="list" className="min-w-0 flex-1" />
          {/* The route wraps the panel in a contents element; the edge must look through it. */}
          <div className="contents">
            <WorkItemPanel>
              <aside data-testid="aside" className="min-h-0" />
            </WorkItemPanel>
          </div>
        </div>,
        { router: false }, // a layout-only fixture with no links or route hooks
      );
      const panel = (screen.getByTestId("aside").element() as HTMLElement).parentElement!;
      const edge = screen
        .getByRole("separator", { name: "Resize item panel" })
        .element() as HTMLElement;
      return {
        screen,
        edge,
        width: () => panel.getBoundingClientRect().width,
        async drag(from: number, to: number) {
          // Synthetic drag events have no active browser pointer to capture.
          using _capture = vi.spyOn(edge, "setPointerCapture").mockImplementation(() => {});
          const pointer = { bubbles: true, pointerId: 1, button: 0 };
          await act(() => {
            edge.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, clientX: from }));
            edge.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientX: to }));
          });
        },
        [Symbol.asyncDispose]: async () => {
          await screen[Symbol.asyncDispose]();
          style.remove();
        },
      };
    }

    function withStoredWidth(value: string | null) {
      const previous = localStorage.getItem(WORK_ITEM_PANEL_WIDTH_KEY);
      if (value === null) localStorage.removeItem(WORK_ITEM_PANEL_WIDTH_KEY);
      else localStorage.setItem(WORK_ITEM_PANEL_WIDTH_KEY, value);
      return {
        [Symbol.dispose]: () => {
          if (previous === null) localStorage.removeItem(WORK_ITEM_PANEL_WIDTH_KEY);
          else localStorage.setItem(WORK_ITEM_PANEL_WIDTH_KEY, previous);
        },
      };
    }

    it("follows a drag pixel for pixel, between the minimum and what leaves the list its room", async () => {
      using _stored = withStoredWidth(null);
      await using panel = await renderPanel();
      expect(panel.width()).toBe(WORK_ITEM_PANEL_DEFAULT_WIDTH);

      await panel.drag(800, 700);
      expect(panel.width()).toBe(WORK_ITEM_PANEL_DEFAULT_WIDTH + 100);
      await panel.drag(700, 800);
      expect(panel.width()).toBe(WORK_ITEM_PANEL_DEFAULT_WIDTH);

      await panel.drag(800, 1390);
      expect(panel.width()).toBe(WORK_ITEM_PANEL_MIN_WIDTH);
      await panel.drag(1000, 0);
      expect(panel.width()).toBe(ROW_WIDTH - WORK_LIST_MIN_WIDTH);
      expect((panel.screen.getByTestId("list").element() as HTMLElement).clientWidth).toBe(
        WORK_LIST_MIN_WIDTH,
      );
    });

    it("re-renders neither the list nor the item while the pointer moves", async () => {
      using _stored = withStoredWidth(null);
      const renders = { list: 0, item: 0 };
      function List() {
        renders.list += 1;
        return <div className="min-w-0 flex-1" />;
      }
      function Item() {
        renders.item += 1;
        return <aside data-testid="aside" className="min-h-0" />;
      }
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      using _style = { [Symbol.dispose]: () => style.remove() };
      await using screen = await render(
        <div className="@container/work flex h-[600px] min-h-0" style={{ width: ROW_WIDTH }}>
          <List />
          <WorkItemPanel>
            <Item />
          </WorkItemPanel>
        </div>,
        { router: false }, // a layout-only fixture with no links or route hooks
      );
      const panel = (screen.getByTestId("aside").element() as HTMLElement).parentElement!;
      const edge = screen
        .getByRole("separator", { name: "Resize item panel" })
        .element() as HTMLElement;
      using _capture = vi.spyOn(edge, "setPointerCapture").mockImplementation(() => {});
      const before = { ...renders };
      const pointer = { bubbles: true, pointerId: 1, button: 0 };
      await act(() => {
        edge.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, clientX: 800 }));
        edge.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientX: 760 }));
      });
      await vi.waitFor(() =>
        expect(panel.getBoundingClientRect().width).toBe(WORK_ITEM_PANEL_DEFAULT_WIDTH + 40),
      );
      await act(() => {
        edge.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientX: 700 }));
      });
      await vi.waitFor(() =>
        expect(panel.getBoundingClientRect().width).toBe(WORK_ITEM_PANEL_DEFAULT_WIDTH + 100),
      );
      expect(renders).toEqual(before);
      await act(() => {
        edge.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientX: 700 }));
      });
      expect(renders.list).toBe(before.list);
    });

    it("opens the next panel at the width the last drag left", async () => {
      using _stored = withStoredWidth(null);
      {
        await using panel = await renderPanel();
        await panel.drag(800, 650);
      }
      await using next = await renderPanel();
      expect(next.width()).toBe(WORK_ITEM_PANEL_DEFAULT_WIDTH + 150);
    });

    it("moves with the arrow keys and returns to the default width on a double-click", async () => {
      using _stored = withStoredWidth("600");
      await using panel = await renderPanel();
      expect(panel.width()).toBe(600);

      panel.edge.focus();
      await act(() => {
        panel.edge.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      });
      expect(panel.width()).toBe(616);
      await act(() => {
        panel.edge.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
        );
      });
      await act(() => {
        panel.edge.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
        );
      });
      expect(panel.width()).toBe(584);

      await act(() => {
        panel.edge.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      expect(panel.width()).toBe(WORK_ITEM_PANEL_DEFAULT_WIDTH);
      expect(localStorage.getItem(WORK_ITEM_PANEL_WIDTH_KEY)).toBe(
        String(WORK_ITEM_PANEL_DEFAULT_WIDTH),
      );
    });

    it("is not offered when the panel covers a narrow Work area", async () => {
      const style = document.createElement("style");
      style.textContent = appCss;
      document.head.append(style);
      using _style = { [Symbol.dispose]: () => style.remove() };
      await using screen = await render(
        <div className="@container/work flex h-[600px] w-[40rem] min-h-0 overflow-hidden">
          <WorkItemPanel>
            <aside data-testid="aside" />
          </WorkItemPanel>
        </div>,
        { router: false }, // a layout-only fixture with no links or route hooks
      );
      const edge = screen.container.querySelector<HTMLElement>('[role="separator"]')!;
      expect(edge.checkVisibility()).toBe(false);
      expect(edge.parentElement!.getBoundingClientRect().width).toBe(640);
    });
  });
});
