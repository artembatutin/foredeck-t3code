import { EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import ProjectScriptsControl, { type ProjectScriptActionResult } from "./ProjectScriptsControl";

it.each(["edit", "dismiss", "newer import fails first"] as const)(
  "keeps a failed import from replacing a newer action after %s",
  async (nextAction) => {
    const older = Promise.withResolvers<ProjectScriptActionResult>();
    const newer = Promise.withResolvers<ProjectScriptActionResult>();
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
        fileScripts={[
          { name: "Shared build", command: "echo build" },
          { name: "Shared lint", command: "echo lint" },
        ]}
        onRunScript={() => {}}
        onAddScript={({ name }) => (name === "Shared build" ? older.promise : newer.promise)}
        onUpdateScript={async () => AsyncResult.success(undefined)}
        onDeleteScript={async () => AsyncResult.success(undefined)}
      />,
    );

    const actions = screen.getByRole("button", { name: "Choose project action" });
    const dialog = page.getByRole("dialog");
    const name = dialog.getByRole("textbox", { name: "Name" });
    const failure = AsyncResult.failure<void, unknown>(
      Cause.fail(new Error("Settings write failed")),
    );

    await actions.click();
    await page.getByRole("menuitem", { name: /Shared build/ }).click();
    await actions.click();

    switch (nextAction) {
      case "edit":
        await page.getByRole("button", { name: "Edit Local check" }).click();
        await act(async () => older.resolve(failure));
        expect(name.query()).toHaveProperty("value", "Local check");
        break;
      case "dismiss":
        await page.getByRole("menuitem", { name: "Add project action" }).click();
        await expect.element(dialog).toBeVisible();
        await userEvent.keyboard("{Escape}");
        await expect.element(dialog).not.toBeInTheDocument();
        await act(async () => older.resolve(failure));
        expect(dialog.query() === null).toBe(true);
        break;
      case "newer import fails first":
        await page.getByRole("menuitem", { name: /Shared lint/ }).click();
        await act(async () => newer.resolve(failure));
        await act(async () => older.resolve(failure));
        expect(name.query()).toHaveProperty("value", "Shared lint");
        break;
    }
  },
);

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
