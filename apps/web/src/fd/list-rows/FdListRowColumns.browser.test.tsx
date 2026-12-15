import appCss from "~/index.css?inline";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { FD_LIST_COLUMNS, type FdListColumn, FdListRow, FdListRowGrid, FdListTable } from ".";

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

const rows = [
  { key: "fd-1", delivery: "Merged PR #435 · 6h ago · took 51m", labels: "work, design" },
  { key: "fd-2", delivery: null, labels: "settings, work, factory, design" },
  { key: "fd-3", delivery: "Cancelled", labels: "work" },
] as const;

function List({ width, onSelect }: { width: number; onSelect: (key: string) => void }) {
  return (
    <div style={{ width }}>
      <FdListTable>
        <FdListRowGrid>
          {rows.map((row) => (
            <div key={row.key} data-row={row.key} className="col-span-full grid grid-cols-subgrid">
              <FdListRow
                linkedMeta
                glyph={null}
                reference={row.key}
                title={`Title of ${row.key}`}
                cells={[
                  { id: "status", content: "Ready" },
                  { id: "priority", content: "Medium" },
                  { id: "assignee", content: null },
                  { id: "delivery", content: row.delivery },
                  { id: "updated", content: <time>6h ago</time> },
                  { id: "labels", content: <span data-labels="">{row.labels}</span> },
                ]}
                onSelect={() => onSelect(row.key)}
                aside={{}}
              />
            </div>
          ))}
        </FdListRowGrid>
      </FdListTable>
    </div>
  );
}

const cellOf = (key: string, column: FdListColumn) =>
  document.querySelector<HTMLElement>(`[data-row="${key}"] [data-fd-row-cell="${column}"]`)!;

it("starts each column at one place down the list, a row with a blank cell included", async () => {
  using _styles = appStyles();
  await using _screen = await render(<List width={900} onSelect={() => undefined} />, {
    router: false,
  });
  for (const row of rows) {
    const cells = [...document.querySelectorAll(`[data-row="${row.key}"] [data-fd-row-cell]`)];
    expect(cells.map((cell) => cell.getAttribute("data-fd-row-cell"))).toEqual(FD_LIST_COLUMNS);
    const lefts = FD_LIST_COLUMNS.map((column) => cellOf(row.key, column).getBoundingClientRect());
    // One line of columns, each starting where the last one ended or after it.
    for (const [index, box] of lefts.entries()) {
      // Cells are centred on the line, so a blank one shares its middle, not its top.
      expect(
        Math.abs(box.top + box.height / 2 - (lefts[0]!.top + lefts[0]!.height / 2)),
      ).toBeLessThan(1);
      if (index > 0) expect(box.left).toBeGreaterThanOrEqual(lefts[index - 1]!.right);
    }
  }
  for (const column of FD_LIST_COLUMNS) {
    const lefts = rows.map((row) => cellOf(row.key, column).getBoundingClientRect().left);
    expect(lefts[1]).toBe(lefts[0]);
    expect(lefts[2]).toBe(lefts[0]);
  }
  // fd-2 has no delivery and nobody assigned: both columns keep their width, blank.
  expect(cellOf("fd-2", "delivery").getBoundingClientRect().width).toBeGreaterThan(0);
  expect(cellOf("fd-2", "assignee").getBoundingClientRect().width).toBeGreaterThan(0);
});

it("wraps a narrow list's cells rather than clipping them, and opens the row from a cell", async () => {
  using _styles = appStyles();
  const onSelect = vi.fn();
  await using _screen = await render(<List width={360} onSelect={onSelect} />, { router: false });
  const row = document.querySelector('[data-row="fd-1"]')!.getBoundingClientRect();
  const line = document.querySelector<HTMLElement>('[data-row="fd-1"] [data-fd-row-cells]')!;
  expect(line.scrollWidth).toBeLessThanOrEqual(line.clientWidth);
  for (const column of ["status", "priority", "delivery", "updated", "labels"] as const) {
    const box = cellOf("fd-1", column).getBoundingClientRect();
    expect(box.width).toBeGreaterThan(0);
    expect(box.left).toBeGreaterThanOrEqual(row.left);
    expect(box.right).toBeLessThanOrEqual(row.right + 0.5);
  }
  // The cells take more than one line, and a blank one takes no room among them.
  expect(cellOf("fd-1", "labels").getBoundingClientRect().top).toBeGreaterThan(
    cellOf("fd-1", "status").getBoundingClientRect().top,
  );
  expect(cellOf("fd-1", "assignee").getBoundingClientRect().width).toBe(0);
  expect(cellOf("fd-2", "delivery").getBoundingClientRect().width).toBe(0);
  // A cell's text takes the pointer through to the title's button over the row.
  const labels = document.querySelector('[data-row="fd-1"] [data-labels]')!.getBoundingClientRect();
  const hit = document.elementFromPoint(labels.left + 2, labels.top + labels.height / 2);
  expect(hit?.textContent).toBe("Title of fd-1");
  (hit as HTMLElement).click();
  expect(onSelect).toHaveBeenCalledWith("fd-1");
});
