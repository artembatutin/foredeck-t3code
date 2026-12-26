import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const world = vi.hoisted(() => ({ setLink: vi.fn() }));
vi.mock("../../state/entities", () => ({
  useQuietThreadShells: () =>
    ["Fix login", "Write docs", "Ship release"].map((title, index) => ({
      environmentId: "environment",
      projectId: "project",
      id: `thread-${index + 1}`,
      title,
      archivedAt: null,
    })),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => world.setLink }));
vi.mock("./state", () => ({ workCommands: { setLink: {} } }));

import { render } from "../../../test/render";
import { LinkThreadDialog } from "./LinkThreadDialog";

const itemRef = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("PROJ-7"),
};
const renderDialog = () =>
  render(
    <LinkThreadDialog
      open
      environmentId={EnvironmentId.make("environment")}
      projectId={ProjectId.make("project")}
      itemRef={itemRef}
      linkedThreadIds={[]}
      onOpenChange={() => {}}
    />,
  );
const search = () => page.getByRole("combobox", { name: "Search threads" });

it("moves the highlight with the arrow keys and links the highlighted thread on Enter", async () => {
  world.setLink.mockResolvedValue({ _tag: "Success", value: null });
  await using _screen = await renderDialog();
  await expect.element(search()).toHaveFocus();
  await expect
    .element(page.getByRole("option", { name: "Fix login" }))
    .toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  await expect
    .element(page.getByRole("option", { name: "Ship release" }))
    .toHaveAttribute("data-highlighted");
  await userEvent.keyboard("{ArrowUp}{Enter}");
  expect(world.setLink).toHaveBeenCalledWith({
    environmentId: "environment",
    input: { ref: itemRef, threadId: ThreadId.make("thread-2"), action: "link" },
  });
});

it("says so when no thread matches", async () => {
  await using _screen = await renderDialog();
  await userEvent.fill(search(), "zzz");
  await expect.element(page.getByText("No matching threads.")).toBeVisible();
});
