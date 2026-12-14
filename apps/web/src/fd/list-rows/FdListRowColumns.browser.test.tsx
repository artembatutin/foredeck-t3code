import appCss from "~/index.css?inline";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { FdListRow, FdListRowGrid } from ".";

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
      <FdListRowGrid>
        {rows.map((row) => (
          <div key={row.key} data-row={row.key} className="col-span-full grid grid-cols-subgrid">
            <FdListRow
              linkedMeta
              glyph={null}
              reference={row.key}
              title={`Title of ${row.key}`}
              metaLead={
                <>
                  <span className="w-[4.5rem] shrink-0">Medium</span>
                  {row.delivery === null ? null : <span data-delivery="">{row.delivery}</span>}
                </>
              }
              meta={<span data-labels="">{row.labels}</span>}
              updatedAt="2026-12-11T08:00:00.000Z"
              onSelect={() => onSelect(row.key)}
              aside={{}}
            />
          </div>
        ))}
      </FdListRowGrid>
    </div>
  );
}

const boxOf = (key: string, part: string) =>
  document.querySelector(`[data-row="${key}"] [data-${part}]`)?.getBoundingClientRect() ?? null;

it("starts every row's meta after the widest lead, a row without a delivery included", async () => {
  using _styles = appStyles();
  await using _screen = await render(<List width={900} onSelect={() => undefined} />, {
    router: false,
  });
  const labels = rows.map((row) => boxOf(row.key, "labels")!.left);
  expect(labels[1]).toBe(labels[0]);
  expect(labels[2]).toBe(labels[0]);
  for (const row of rows) {
    if (row.delivery !== null) expect(labels[0]).toBeGreaterThan(boxOf(row.key, "delivery")!.right);
  }
});

it("wraps a narrow list's lead rather than clipping it, and opens the row from its meta", async () => {
  using _styles = appStyles();
  const onSelect = vi.fn();
  await using _screen = await render(<List width={360} onSelect={onSelect} />, { router: false });
  const row = document.querySelector('[data-row="fd-1"]')!.getBoundingClientRect();
  const delivery = boxOf("fd-1", "delivery")!;
  expect(delivery.right).toBeLessThanOrEqual(row.right);
  expect(delivery.width).toBeGreaterThan(0);
  // The labels and the time wrap under a lead that fills the line, rather than being squeezed out.
  const labelsBox = document.querySelector('[data-row="fd-1"] [data-labels]')!.parentElement!;
  expect(labelsBox.clientWidth).toBeGreaterThan(0);
  expect(labelsBox.scrollWidth).toBeLessThanOrEqual(labelsBox.clientWidth);
  const rest = labelsBox.parentElement!.getBoundingClientRect();
  const time = document.querySelector('[data-row="fd-1"] time')!.getBoundingClientRect();
  expect(time.left).toBeGreaterThanOrEqual(rest.left);
  expect(time.right).toBeLessThanOrEqual(rest.right + 0.5);
  // The labels and the time take the pointer through to the title's button over the row.
  const labels = boxOf("fd-1", "labels")!;
  const hit = document.elementFromPoint(labels.left + 2, labels.top + labels.height / 2);
  expect(hit?.textContent).toBe("Title of fd-1");
  (hit as HTMLElement).click();
  expect(onSelect).toHaveBeenCalledWith("fd-1");
});
