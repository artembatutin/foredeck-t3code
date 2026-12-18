import appCss from "~/index.css?inline";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { FdPageControls } from "../page-header";
import { FdFold, FdItemRow, FdItemRowGrid, FdListSection, FdListTable } from ".";

const style = (css: string) => {
  const element = document.createElement("style");
  element.textContent = css;
  document.head.append(element);
  return { [Symbol.dispose]: () => element.remove() };
};
const appStyles = () => style(appCss);

const keys = Array.from({ length: 30 }, (_, index) => `fd-${index + 1}`);

function Page() {
  return (
    <div data-scroll="" style={{ width: 1100, height: 400 }} className="overflow-y-auto">
      <div className="flex flex-col gap-4 px-2 pt-3 pb-100">
        <FdPageControls>
          <div className="flex h-8 items-center gap-2">
            <Menu>
              <MenuTrigger render={<button type="button">Project</button>} />
              <MenuPopup>
                <MenuItem>harbor-web</MenuItem>
              </MenuPopup>
            </Menu>
          </div>
          <div className="flex h-6 items-center">Assignee: Me</div>
        </FdPageControls>
        <FdListTable>
          <FdListSection label="In progress" count={keys.length} defaultOpen>
            <FdItemRowGrid>
              {keys.map((key) => (
                <div key={key} data-row={key} className="col-span-full grid grid-cols-subgrid">
                  <FdItemRow
                    glyph={
                      <button type="button" data-part="glyph">
                        status
                      </button>
                    }
                    reference={key}
                    title={`${key} a title`}
                    signals={
                      <button type="button" data-part="signal">
                        signal
                      </button>
                    }
                    cells={{
                      project: "harbor-web",
                      priority: <button type="button">priority</button>,
                      assignee: <button type="button">assignee</button>,
                      updated: <time>just now</time>,
                    }}
                    onSelect={() => undefined}
                    move={<button type="button">Answer</button>}
                    menu={<button type="button">…</button>}
                  />
                </div>
              ))}
            </FdItemRowGrid>
          </FdListSection>
        </FdListTable>
        <FdFold summary="Done 4">The folded rows</FdFold>
      </div>
    </div>
  );
}

const scroller = () => document.querySelector<HTMLElement>("[data-scroll]")!;
const controls = () => document.querySelector<HTMLElement>("[data-fd-page-controls]")!;

/** Scrolls `element` under the toolbar's middle and says what the page shows at its center. */
const atUnderToolbar = (element: Element) => {
  const bar = controls().getBoundingClientRect();
  const box = element.getBoundingClientRect();
  scroller().scrollTop += box.top + box.height / 2 - (bar.top + bar.height / 2);
  const moved = element.getBoundingClientRect();
  return document.elementFromPoint(moved.left + moved.width / 2, moved.top + moved.height / 2);
};

it("covers every part of a row, a group header and a fold scrolled under the toolbar", async () => {
  await page.viewport(1200, 800);
  using _styles = appStyles();
  // A row's cells let the pointer through, and hit testing skips them; here every part takes it,
  // so the element at a point is the one drawn on top there.
  using _hits = style("[data-fd-item-row] * { pointer-events: auto !important; }");
  await using _screen = await render(<Page />, { router: false });
  const row = (part: string) => document.querySelector(`[data-row="fd-12"] ${part}`)!;
  const parts = {
    glyph: () => row('[data-part="glyph"]'),
    key: () => row("[data-fd-item-row] .font-mono"),
    title: () => row("[data-fd-row-open]"),
    signals: () => row('[data-part="signal"]'),
    priority: () => row('[data-fd-row-cell="priority"]'),
    assignee: () => row('[data-fd-row-cell="assignee"]'),
    updated: () => row('[data-fd-row-cell="updated"]'),
    move: () => row('[data-fd-row-aside-part="move"] button'),
    menu: () => row('[data-fd-row-aside-part="menu"] button'),
    header: () => document.querySelector("section h2 button")!,
    fold: () => document.querySelector("[data-fd-fold] button")!,
  };
  const showingThrough = Object.entries(parts)
    .filter(([, part]) => atUnderToolbar(part())?.closest("[data-fd-page-controls]") !== controls())
    .map(([name]) => name);
  expect(showingThrough).toEqual([]);
});

it("keeps a row's controls clickable once it is out from under the toolbar", async () => {
  await page.viewport(1200, 800);
  using _styles = appStyles();
  await using _screen = await render(<Page />, { router: false });
  scroller().scrollTop = 0;
  const bar = controls().getBoundingClientRect();
  const row = document.querySelector<HTMLElement>('[data-row="fd-3"]')!;
  expect(row.getBoundingClientRect().top).toBeGreaterThan(bar.bottom);
  for (const button of row.querySelectorAll("button:not([data-fd-row-open])")) {
    const box = button.getBoundingClientRect();
    expect(document.elementFromPoint(box.left + 2, box.top + box.height / 2)).toBe(button);
  }
});

it("opens the toolbar's menu above the list", async () => {
  await page.viewport(1200, 800);
  using _styles = appStyles();
  await using _screen = await render(<Page />, { router: false });
  await page.getByRole("button", { name: "Project" }).click();
  const item = page.getByRole("menuitem", { name: "harbor-web" });
  await expect.element(item).toBeVisible();
  const box = item.element().getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  expect(hit?.closest('[role="menu"]')).not.toBeNull();
  expect(box.top).toBeGreaterThan(controls().getBoundingClientRect().top);
});
