import appCss from "~/index.css?inline";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkItemSummary,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, error: null }),
}));
vi.mock("./state", () => ({
  workCommands: {
    updateItem: "updateItem",
    setStatus: "setStatus",
    restoreResult: "restoreResult",
  },
  workEnvironment: { detail: "detail", people: () => ({}) },
}));
vi.mock("./useWorkToasts", () => ({ useWorkToasts: () => ({ add: () => "toast" }) }));

import { render } from "../../../test/render";
import { FdItemRowGrid, FdListTable } from "../list-rows";
import { useWorkItemListRow, WorkItemListRowView } from "./WorkItemListRow";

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

const item = {
  ref: {
    sourceId: WorkSourceId.make("22222222-2222-4222-8222-222222222222"),
    itemId: WorkItemId.make("FD-1"),
  },
  kind: "markdown",
  key: "FD-1",
  title: "A drafted item",
  status: "todo",
  nativeStatus: { id: "2", name: "In Draft" },
  blocked: false,
  priority: null,
  labels: [],
  assignee: null,
  parent: null,
  blockedBy: [],
  url: null,
  updatedAt: null,
  revision: "r1",
  invalid: null,
} as unknown as WorkItemSummary;

function Row() {
  const { edits, listItemProps, menu } = useWorkItemListRow({
    environmentId: EnvironmentId.make("env-a"),
    item,
    edit: {
      source: null,
      canWrite: false,
      priorities: null,
      update: vi.fn(),
      suggestions: () => [],
      status: null,
    },
  });
  return (
    <div {...listItemProps} className="col-span-full grid grid-cols-subgrid">
      <WorkItemListRowView
        edits={edits}
        item={item}
        statusWorkflow={workflow}
        metaParts={[]}
        priorityScheme={null}
        onOpen={() => undefined}
      />
      {menu}
    </div>
  );
}

it("names a list row's status when its mark is hovered, and draws it as its workflow does", async () => {
  using _styles = appStyles();
  await using screen = await render(
    <div style={{ width: 900 }}>
      <FdListTable>
        <FdItemRowGrid>
          <Row />
        </FdItemRowGrid>
      </FdListTable>
    </div>,
    { router: false },
  );

  const mark = screen.container.querySelector<HTMLElement>("[data-status-mark]")!;
  expect(mark.getAttribute("data-status-mark")).toBe("draft-1");
  const popup = () => document.querySelector('[data-slot="tooltip-popup"]');
  expect(popup()).toBeNull();
  await userEvent.hover(mark);
  await expect.poll(() => popup()?.textContent).toBe("In Draft");
});
