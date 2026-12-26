import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import ProjectScriptsControl from "./ProjectScriptsControl";

it("names the panel's run group, its chevron and its add row as project actions", async () => {
  await using screen = await render(
    <ProjectScriptsControl
      environmentId={EnvironmentId.make("test")}
      displayMode="panel"
      scripts={[
        {
          id: "local-check",
          name: "Local check",
          command: "echo local",
          icon: "play",
          runOnWorktreeCreate: false,
        },
      ]}
      onRunScript={() => {}}
      onAddScript={async () => AsyncResult.success(undefined)}
      onUpdateScript={async () => AsyncResult.success(undefined)}
      onDeleteScript={async () => AsyncResult.success(undefined)}
    />,
  );

  const group = screen.getByRole("group", { name: "Project actions" });
  await expect.element(group).toBeVisible();
  const chevron = group.getByRole("button", { name: "Choose project action" });
  await expect.element(chevron).toBeVisible();
  expect(screen.getByRole("group", { name: "Project scripts" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Script actions" }).query()).toBeNull();

  await chevron.click();
  await expect.element(page.getByRole("menuitem", { name: "Add project action" })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Add project script" }).query()).toBeNull();
  expect(page.getByText("Script actions").query()).toBeNull();
  expect(page.getByText("Add project script").query()).toBeNull();
});

it("labels the panel's add button Add project action when there is no action", async () => {
  await using screen = await render(
    <ProjectScriptsControl
      environmentId={EnvironmentId.make("test")}
      displayMode="panel"
      scripts={[]}
      onRunScript={() => {}}
      onAddScript={async () => AsyncResult.success(undefined)}
      onUpdateScript={async () => AsyncResult.success(undefined)}
      onDeleteScript={async () => AsyncResult.success(undefined)}
    />,
  );

  const button = screen.getByRole("button", { name: "Add project action" });
  await expect.element(button).toBeVisible();
  await expect.element(button).toHaveTextContent("Add project action");
  expect(screen.getByText("Add project script").query()).toBeNull();
});
