import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type WorkPerson, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null, error: null }) }));
vi.mock("./state", () => ({ workEnvironment: { people: () => ({}) } }));

import { render } from "../../../test/render";
import { WorkPersonPicker } from "./WorkItemFields";

const amy = { id: "amy", label: "Amy" };
const bob = { id: "bob", label: "Bob" };
const zoe = { id: "zoe", label: "Zoe" };

const renderPicker = async (chosen: WorkPerson | null) => {
  const onChoose = vi.fn();
  const screen = await render(
    <WorkPersonPicker
      environmentId={EnvironmentId.make("environment")}
      sourceId={WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4")}
      searchable={false}
      suggestions={[amy, bob, zoe]}
      label={chosen?.label ?? "Unassigned"}
      chosen={chosen}
      unassign={chosen !== null}
      onChoose={onChoose}
    />,
  );
  return Object.assign(screen, { onChoose });
};
const findField = () => page.getByRole("combobox", { name: "Find a person" });
const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((row) => row.textContent);
const open = async (label: string) => {
  await userEvent.click(page.getByRole("combobox", { name: `Assignee: ${label}` }));
  await expect.element(findField()).toHaveFocus();
};

it("lists the assignee first and picks the second row on Down then Enter", async () => {
  await using screen = await renderPicker(bob);
  await open("Bob");
  await expect.poll(rows).toEqual(["Bob", "Amy", "Zoe", "Unassign"]);
  await expect
    .element(page.getByRole("option", { name: "Bob" }))
    .toHaveAttribute("data-chosen", "true");
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(screen.onChoose).toHaveBeenCalledWith(amy);
  await expect.element(findField()).not.toBeInTheDocument();
});

it("assigns a typed name only from its own highlighted row", async () => {
  await using screen = await renderPicker(null);
  await open("Unassigned");
  await userEvent.fill(findField(), "Kim");
  await expect.poll(rows).toEqual(["Assign to Kim"]);
  await userEvent.keyboard("{Enter}");
  expect(screen.onChoose).not.toHaveBeenCalled();
  await userEvent.keyboard("{ArrowDown}{Enter}");
  expect(screen.onChoose).toHaveBeenCalledWith({ id: "Kim", label: "Kim" });
});

it("closes on Escape without choosing", async () => {
  await using screen = await renderPicker(bob);
  await open("Bob");
  await userEvent.keyboard("{Escape}");
  await expect.element(findField()).not.toBeInTheDocument();
  expect(screen.onChoose).not.toHaveBeenCalled();
});
