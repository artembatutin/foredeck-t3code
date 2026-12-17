import appCss from "~/index.css?inline";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { FdListRow, FdListRowGrid, FdListTable } from "../list-rows";
import { WorkItemGlyph } from "./WorkItemListRow";

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

const workflow = [
  { id: "1", name: "Backlog", status: "todo" },
  { id: "2", name: "In Draft", status: "todo" },
] as const;

it("names a list row's status when its mark is hovered, and draws it as its workflow does", async () => {
  using _styles = appStyles();
  await using _screen = await render(
    <div style={{ width: 900 }}>
      <FdListTable>
        <FdListRowGrid>
          <div className="col-span-full grid grid-cols-subgrid">
            <FdListRow
              glyph={
                <WorkItemGlyph status={{ status: "todo", name: "In Draft" }} workflow={workflow} />
              }
              reference="FD-1"
              title="A drafted item"
              cells={[]}
              onSelect={() => undefined}
              aside={{}}
            />
          </div>
        </FdListRowGrid>
      </FdListTable>
    </div>,
  );

  const mark = page.getByRole("img", { name: "In Draft" });
  expect(mark.element().querySelector("[data-status-mark]")?.getAttribute("data-status-mark")).toBe(
    "draft-1",
  );
  await expect.element(page.getByText("In Draft")).not.toBeInTheDocument();
  await userEvent.hover(mark);
  await expect.element(page.getByText("In Draft")).toBeVisible();
});
