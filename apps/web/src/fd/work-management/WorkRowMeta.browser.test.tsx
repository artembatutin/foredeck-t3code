import appCss from "~/index.css?inline";
import { workRowMeta } from "@t3tools/client-runtime/fd/work-management";
import type { WorkPerson, WorkPriority } from "@t3tools/contracts/fd/work-management";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { FdListRow, FdListRowGrid, FdListTable } from "../list-rows";
import { WorkRowAssignee, WorkRowDetails, WorkRowPlace, WorkRowPriority } from "./WorkRowMeta";

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

interface Shown {
  readonly key: string;
  readonly priority: WorkPriority | null;
  readonly assignee: WorkPerson | null;
  readonly place?: string | undefined;
}

/** The fields as an item row lays them: each in its column of the page's table. */
function Rows({ rows }: { rows: ReadonlyArray<Shown> }) {
  return (
    // Wide enough for the columns; a narrower list wraps its cells instead.
    <div style={{ width: 900 }}>
      <FdListTable>
        <FdListRowGrid>
          {rows.map(({ key, priority, assignee, place }) => {
            const labels = ["ui"];
            const parts = workRowMeta({
              item: { priority, labels, assignee },
              sourceLabel: "Tasks",
              sourceCount: 1,
              ownedLabels: [],
              place,
              placeTitle: place === undefined ? undefined : `Waits on ${key}`,
            });
            return (
              <div key={key} data-row={key} className="col-span-full grid grid-cols-subgrid">
                <FdListRow
                  glyph={null}
                  reference={key}
                  title={`Title of ${key}`}
                  cells={[
                    { id: "status", content: null },
                    {
                      id: "priority",
                      content: <WorkRowPriority parts={parts} scheme={null} />,
                    },
                    { id: "assignee", content: <WorkRowAssignee parts={parts} /> },
                    { id: "delivery", content: <WorkRowPlace parts={parts} /> },
                    { id: "updated", content: null },
                    { id: "labels", content: <WorkRowDetails parts={parts} labels={labels} /> },
                  ]}
                  onSelect={() => undefined}
                  aside={{}}
                />
              </div>
            );
          })}
        </FdListRowGrid>
      </FdListTable>
    </div>
  );
}

const boxOf = (key: string, mark: string) => {
  const element = document.querySelector(`[data-row="${key}"] [${mark}]`);
  expect(element, `${mark} in ${key}`).not.toBeNull();
  return element!.getBoundingClientRect();
};
const leftsOf = (rows: ReadonlyArray<Shown>, mark: string) =>
  rows.map(({ key }) => boxOf(key, mark).left);

const ann = { id: "a", label: "Ann" };
const waiting: ReadonlyArray<Shown> = [
  { key: "fd-ts0002", priority: "medium", assignee: ann, place: "waits on fd-ts0001" },
  { key: "fd-ts0003", priority: "medium", assignee: ann, place: "waits on fd-st0004 and 1 more" },
  { key: "fd-ts0004", priority: "medium", assignee: ann },
];

it("starts a row's priority, assignee and labels in the same place whether it waits on one item, two or none", async () => {
  using _styles = appStyles();
  await using _screen = await render(<Rows rows={waiting} />);

  for (const mark of ["data-row-priority", "data-row-meta-assignee", "data-row-labels"]) {
    const lefts = leftsOf(waiting, mark);
    expect(lefts[1], mark).toBe(lefts[0]);
    expect(lefts[2], mark).toBe(lefts[0]);
  }
  // The fields are one line of columns, each its own element: nothing joins them as text.
  const first = document.querySelector('[data-row="fd-ts0002"]')!;
  expect(first.textContent).not.toContain("·");
  expect(boxOf("fd-ts0002", "data-row-meta-assignee").left).toBeGreaterThanOrEqual(
    boxOf("fd-ts0002", "data-row-priority").right,
  );
  expect(boxOf("fd-ts0002", "data-row-place-text").left).toBeGreaterThanOrEqual(
    boxOf("fd-ts0002", "data-row-meta-assignee").right,
  );
  expect(boxOf("fd-ts0002", "data-row-labels").left).toBeGreaterThanOrEqual(
    boxOf("fd-ts0002", "data-row-place-text").right,
  );

  await userEvent.hover(page.getByText("waits on fd-st0004 and 1 more"));
  await expect.element(page.getByText("Waits on fd-ts0003")).toBeVisible();
});

it("keeps the priority's column on a row without one, so its assignee starts in place", async () => {
  using _styles = appStyles();
  const rows = waiting.map((row, index) => (index === 2 ? { ...row, priority: null } : row));
  await using _screen = await render(<Rows rows={rows} />);

  expect(document.querySelector('[data-row="fd-ts0004"] [data-row-priority]')).toBeNull();
  expect(boxOf("fd-ts0004", "data-row-meta-assignee").left).toBe(
    boxOf("fd-ts0002", "data-row-meta-assignee").left,
  );
});

it("starts a row's labels in the same place whatever its assignee's name, or with none", async () => {
  using _styles = appStyles();
  const people: ReadonlyArray<Shown> = [
    { key: "fd-as0001", priority: "medium", assignee: ann },
    {
      key: "fd-as0002",
      priority: "medium",
      assignee: { id: "b", label: "Maximilian Schwarzenegger" },
    },
    { key: "fd-as0003", priority: "medium", assignee: null },
  ];
  await using _screen = await render(<Rows rows={people} />);

  const labels = leftsOf(people, "data-row-labels");
  expect(labels[1]).toBe(labels[0]);
  expect(labels[2]).toBe(labels[0]);
  // A long name is cut inside its column instead of pushing the columns after it.
  expect(boxOf("fd-as0002", "data-row-meta-assignee").right).toBeLessThanOrEqual(labels[1]!);
});
