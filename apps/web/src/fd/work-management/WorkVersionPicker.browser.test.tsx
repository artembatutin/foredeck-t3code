import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WorkSourceId, type WorkVersion } from "@t3tools/contracts/fd/work-management";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const world = vi.hoisted(() => ({ versions: [] as Array<WorkVersion>, canCreate: true }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) =>
    atom === null
      ? { data: null, error: null }
      : { data: { versions: world.versions }, error: null },
}));
vi.mock("./state", () => ({
  useWorkWritable: () => world.canCreate,
  workCommands: { createVersion: {} },
  workEnvironment: { versions: () => ({}) },
}));

import { render } from "../../../test/render";
import { WorkVersionPicker } from "./WorkFixVersions";

const version = (name: string, releaseDate: string | null = null): WorkVersion => ({
  id: name,
  name,
  releaseDate,
  released: false,
  archived: false,
});

const renderPicker = (current: ReadonlyArray<string>) => {
  const calls = { onAdd: vi.fn(), onRemove: vi.fn(), onCreate: vi.fn() };
  return render(
    <WorkVersionPicker
      environmentId={EnvironmentId.make("environment")}
      sourceId={WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4")}
      current={current}
      {...calls}
    />,
  ).then((screen) => Object.assign(screen, calls));
};
const findField = () => page.getByRole("combobox", { name: "Find a version" });
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((row) => row.textContent);
const open = async () => {
  await userEvent.click(page.getByRole("combobox", { name: "Add version" }));
  await expect.element(findField()).toHaveFocus();
};

it("lists the item's versions first and picks the second row on Down then Enter", async () => {
  world.versions = [version("1.4"), version("2.0"), version("1.5", "2027-01-15")];
  await using screen = await renderPicker(["1.4"]);
  await open();
  await expect.poll(rows).toEqual(["1.4", "1.5 2027-01-15", "2.0"]);
  await expect
    .element(page.getByRole("option", { name: "1.4" }))
    .toHaveAttribute("data-chosen", "true");
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(screen.onAdd).toHaveBeenCalledWith("1.5");
  expect(screen.onRemove).not.toHaveBeenCalled();
});

it("removes a version the item has when its row is picked", async () => {
  world.versions = [version("1.4"), version("2.0")];
  await using screen = await renderPicker(["1.4"]);
  await open();
  await userEvent.keyboard("{Enter}");
  expect(screen.onRemove).toHaveBeenCalledWith("1.4");
  expect(screen.onAdd).not.toHaveBeenCalled();
});

it("never applies typed text on Enter until the create row is highlighted", async () => {
  world.versions = [version("1.4")];
  await using screen = await renderPicker([]);
  await open();
  await userEvent.fill(findField(), "3.0");
  await expect.poll(rows).toEqual(["Create version 3.0"]);
  await userEvent.keyboard("{Enter}");
  await expect.element(findField()).toBeVisible();
  expect(page.getByRole("textbox", { name: "Version name" }).elements()).toHaveLength(0);
  await userEvent.keyboard("{ArrowDown}{Enter}");
  const name = page.getByRole("textbox", { name: "Version name" });
  await expect.element(name).toHaveValue("3.0");
  await userEvent.click(page.getByRole("button", { name: "Create" }));
  expect(screen.onCreate).toHaveBeenCalledWith({ name: "3.0", releaseDate: "" });
  expect(screen.onAdd).not.toHaveBeenCalled();
});

it("says so when no version matches where it cannot create one", async () => {
  world.versions = [version("1.4")];
  world.canCreate = false;
  using _restore = { [Symbol.dispose]: () => void (world.canCreate = true) };
  await using screen = await renderPicker([]);
  await open();
  await userEvent.fill(findField(), "zz");
  await expect.element(page.getByText("No version matches.")).toBeVisible();
  expect(rows()).toEqual([]);
  await userEvent.keyboard("{Enter}");
  expect(screen.onAdd).not.toHaveBeenCalled();
});
