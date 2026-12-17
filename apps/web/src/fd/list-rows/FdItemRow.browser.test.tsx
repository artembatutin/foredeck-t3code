import appCss from "~/index.css?inline";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import {
  FD_LIST_COLUMNS,
  type FdListColumn,
  FdItemRow,
  FdItemRowGrid,
  FdListTable,
  FdRowState,
} from ".";

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

const rows = [
  { key: "fd-1", phrase: "Asks you", reason: "Which of the two long prices should the guest see?" },
  { key: "fd-2", phrase: null, reason: null },
  { key: "fd-3", phrase: "Waiting for usage limit", reason: null },
] as const;

const longTitle =
  "A title far too long for the row it stands in, whatever the width of the window is";

function List({
  width,
  onSelect = () => undefined,
}: {
  width: number;
  onSelect?: (key: string) => void;
}) {
  return (
    <div style={{ width }}>
      <FdListTable>
        <FdItemRowGrid>
          {rows.map((row) => (
            <div key={row.key} data-row={row.key} className="col-span-full grid grid-cols-subgrid">
              <FdItemRow
                glyph={null}
                reference={row.key}
                title={`${row.key} ${longTitle}`}
                cells={{
                  delivery:
                    row.phrase === null ? null : (
                      <FdRowState tone="attention" phrase={row.phrase} reason={row.reason} />
                    ),
                  project: "harbor-web",
                  priority: "Medium",
                  labels: <span data-labels="">accessibility, settings, work, factory</span>,
                  updated: <time>just now</time>,
                }}
                onSelect={() => onSelect(row.key)}
                move={row.key === "fd-1" ? <button type="button">Answer</button> : null}
                menu={<button type="button">…</button>}
              />
            </div>
          ))}
        </FdItemRowGrid>
      </FdListTable>
    </div>
  );
}

const cellOf = (key: string, column: FdListColumn) =>
  document.querySelector<HTMLElement>(`[data-row="${key}"] [data-fd-row-cell="${column}"]`)!;
const shown = (column: FdListColumn) => cellOf("fd-1", column).getBoundingClientRect().width > 0;

it.each([320, 480, 640, 760, 1100])(
  "keeps every row two lines of one height at %ipx",
  async (width) => {
    using _styles = appStyles();
    await using _screen = await render(<List width={width} />, { router: false });
    for (const { key } of rows) {
      const row = document.querySelector<HTMLElement>(`[data-row="${key}"] [data-fd-item-row]`)!;
      expect(row.getBoundingClientRect().height).toBe(55);
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      const time = cellOf(key, "updated").getBoundingClientRect();
      const title = row.querySelector("[data-fd-row-open]")!.getBoundingClientRect();
      expect(time.top).toBeGreaterThanOrEqual(title.bottom);
      expect(title.right).toBeLessThanOrEqual(time.right + 0.5);
    }
  },
);

it("leaves out the labels first as the list narrows, then the project", async () => {
  using _styles = appStyles();
  const columnsAt = async (width: number) => {
    await using _screen = await render(<List width={width} />, { router: false });
    return FD_LIST_COLUMNS.filter(shown);
  };
  expect(await columnsAt(1100)).toEqual(FD_LIST_COLUMNS);
  expect(await columnsAt(640)).toEqual(FD_LIST_COLUMNS.filter((column) => column !== "labels"));
  expect(await columnsAt(440)).toEqual(
    FD_LIST_COLUMNS.filter((column) => column !== "labels" && column !== "project"),
  );
});

it("starts each column at one place down the list, whatever a row says or offers", async () => {
  using _styles = appStyles();
  await using _screen = await render(<List width={1100} />, { router: false });
  for (const column of FD_LIST_COLUMNS) {
    const lefts = rows.map((row) => cellOf(row.key, column).getBoundingClientRect().left);
    expect(lefts[1], column).toBe(lefts[0]);
    expect(lefts[2], column).toBe(lefts[0]);
  }
});

it("cuts the reason before the phrase", async () => {
  using _styles = appStyles();
  await using _screen = await render(<List width={480} />, { router: false });
  const phrase = cellOf("fd-1", "delivery").querySelector("[data-row-state-phrase]")!;
  const reason = cellOf("fd-1", "delivery").querySelector("[data-row-state-reason]")!;
  expect(phrase.scrollWidth).toBe(phrase.clientWidth);
  expect(reason.scrollWidth).toBeGreaterThan(reason.clientWidth);
});

it("opens the row from anywhere but its controls", async () => {
  using _styles = appStyles();
  const onSelect = vi.fn();
  await using _screen = await render(<List width={1100} onSelect={onSelect} />, { router: false });
  const at = (element: Element) => {
    element.scrollIntoView({ inline: "center" });
    const box = element.getBoundingClientRect();
    return document.elementFromPoint(box.left + 2, box.top + box.height / 2) as HTMLElement;
  };
  for (const column of ["labels", "priority", "updated"] as const)
    at(cellOf("fd-1", column)).click();
  expect(onSelect.mock.calls).toEqual([["fd-1"], ["fd-1"], ["fd-1"]]);
  for (const button of document.querySelectorAll('[data-row="fd-1"] [data-fd-row-aside] button')) {
    expect(at(button)).toBe(button);
  }
});
