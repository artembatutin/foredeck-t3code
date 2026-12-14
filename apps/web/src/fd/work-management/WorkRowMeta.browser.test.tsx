import appCss from "~/index.css?inline";
import { workRowMeta } from "@t3tools/client-runtime/fd/work-management";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { FdListRow } from "../list-rows";
import { WorkRowMeta } from "./WorkRowMeta";

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

const rows = [
  { key: "fd-ts0002", place: "waits on fd-ts0001" },
  { key: "fd-ts0003", place: "waits on fd-st0004 and 1 more" },
  { key: "fd-ts0004", place: undefined },
] as const;

function Rows({ withPriority = true }: { withPriority?: boolean }) {
  return (
    <div style={{ width: 640 }}>
      {rows.map(({ key, place }, index) => (
        <div key={key} data-row={key}>
          <FdListRow
            glyph={null}
            reference={key}
            title={`Title of ${key}`}
            meta={
              <WorkRowMeta
                priorityScheme={null}
                prioritySlot
                parts={workRowMeta({
                  item: {
                    priority: withPriority || index !== 2 ? "medium" : null,
                    labels: ["ui"],
                    assignee: { id: "a", label: "Ann" },
                  },
                  sourceLabel: "Tasks",
                  sourceCount: 1,
                  ownedLabels: [],
                  place,
                  placeTitle: place === undefined ? undefined : `Waits on ${key}`,
                })}
              />
            }
            onSelect={() => undefined}
          />
        </div>
      ))}
    </div>
  );
}

const leftOf = (key: string, text: string) => {
  const row = document.querySelector(`[data-row="${key}"]`)!;
  const element = [...row.querySelectorAll("[data-row-meta] *")].find(
    (candidate) => candidate.childElementCount === 0 && candidate.textContent === text,
  );
  expect(element, `${text} in ${key}`).toBeDefined();
  return element!.getBoundingClientRect().left;
};

it("starts a row's priority and labels in the same place whether it waits on one item, two or none", async () => {
  using _styles = appStyles();
  await using _screen = await render(<Rows />);

  // The priority's mark, which leads its word.
  const priorities = rows.map(
    ({ key }) =>
      document.querySelector(`[data-row="${key}"] [data-row-meta] svg`)!.getBoundingClientRect()
        .left,
  );
  expect(priorities[1]).toBe(priorities[0]);
  expect(priorities[2]).toBe(priorities[0]);
  const assignees = rows.map(({ key }) => leftOf(key, "· Ann"));
  expect(assignees[1]).toBe(assignees[0]);
  expect(assignees[2]).toBe(assignees[0]);

  await userEvent.hover(page.getByText("· waits on fd-st0004 and 1 more"));
  await expect.element(page.getByText("Waits on fd-ts0003")).toBeVisible();
});

it("keeps the priority's slot on a row without one, so its assignee starts in place", async () => {
  using _styles = appStyles();
  await using _screen = await render(<Rows withPriority={false} />);

  expect(leftOf("fd-ts0004", "· Ann")).toBe(leftOf("fd-ts0002", "· Ann"));
});

const people = [
  { key: "fd-as0001", assignee: { id: "a", label: "Ann" } },
  { key: "fd-as0002", assignee: { id: "b", label: "Maximilian Schwarzenegger" } },
  { key: "fd-as0003", assignee: null },
] as const;

it("starts a row's labels in the same place whatever its assignee's name, or with none", async () => {
  using _styles = appStyles();
  await using _screen = await render(
    <div style={{ width: 640 }}>
      {people.map(({ key, assignee }) => (
        <div key={key} data-row={key}>
          <FdListRow
            glyph={null}
            reference={key}
            title={`Title of ${key}`}
            meta={
              <WorkRowMeta
                priorityScheme={null}
                prioritySlot
                assigneeSlot
                parts={workRowMeta({
                  item: { priority: "medium", labels: ["ui"], assignee },
                  sourceLabel: "Tasks",
                  sourceCount: 1,
                  ownedLabels: [],
                })}
              />
            }
            onSelect={() => undefined}
          />
        </div>
      ))}
    </div>,
  );

  const labels = people.map(({ key }) => leftOf(key, "· ui"));
  expect(labels[1]).toBe(labels[0]);
  expect(labels[2]).toBe(labels[0]);
});
