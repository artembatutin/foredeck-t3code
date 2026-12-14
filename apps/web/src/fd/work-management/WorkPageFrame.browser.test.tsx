import appCss from "~/index.css?inline";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { WorkPageFrame } from "./WorkPageFrame";

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

/** Sets the window's size for one test, restoring it on dispose. */
const windowSize = async (width: number, height: number) => {
  const before = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return { [Symbol.asyncDispose]: () => page.viewport(before.width, before.height) };
};

/** The Work page's frame with a layout toggle, as WorkRouteView wires it, beside an optional panel. */
function Harness({ panel = false }: { readonly panel?: boolean }) {
  const [board, setBoard] = useState(false);
  return (
    <div className="flex h-dvh min-h-0">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <WorkPageFrame
          board={board}
          title={<h1>Work</h1>}
          refresh={<button type="button">Refresh</button>}
          controls={
            <div className="flex min-w-0 items-center gap-2">
              <input aria-label="Search work" className="min-w-0 flex-1" />
              <button type="button" onClick={() => setBoard(false)}>
                List
              </button>
              <button type="button" onClick={() => setBoard(true)}>
                Board
              </button>
            </div>
          }
        >
          {board ? (
            <div data-testid="board" className="min-h-0 flex-1" />
          ) : (
            <div data-testid="row" className="h-8" />
          )}
        </WorkPageFrame>
      </div>
      {panel ? <aside className="w-80 shrink-0" /> : null}
    </div>
  );
}

const edges = () => {
  const left = (name: string) =>
    page.getByRole("button", { name, exact: true }).element().getBoundingClientRect().left;
  return { list: left("List"), board: left("Board"), refresh: left("Refresh") };
};

it.each([
  { name: "the whole width", panel: false },
  { name: "the width an open item panel leaves", panel: true },
])("keeps every control in place between list and board in $name", async ({ panel }) => {
  using _styles = appStyles();
  await using _size = await windowSize(1512, 900);
  await using _screen = await render(<Harness panel={panel} />);

  await expect.element(page.getByTestId("row")).toBeVisible();
  const inList = edges();

  await userEvent.click(page.getByRole("button", { name: "Board", exact: true }));
  await expect.element(page.getByTestId("board")).toBeVisible();
  expect(edges()).toEqual(inList);
  const toolbar = page
    .getByRole("textbox", { name: "Search work" })
    .element()
    .parentElement!.getBoundingClientRect();
  expect(page.getByTestId("board").element().getBoundingClientRect().width).toBe(toolbar.width);

  await userEvent.click(page.getByRole("button", { name: "List", exact: true }));
  await expect.element(page.getByTestId("row")).toBeVisible();
  expect(edges()).toEqual(inList);
  // The list keeps its readable column under the wider toolbar.
  const row = page.getByTestId("row").element().getBoundingClientRect();
  expect(row.width).toBe(1104);
  expect(row.width).toBeLessThan(toolbar.width);
});
