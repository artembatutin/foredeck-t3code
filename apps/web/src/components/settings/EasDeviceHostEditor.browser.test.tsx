import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { newEasDeviceHost } from "./easDeviceHostsSettings.logic";

vi.mock(import("../../state/device"), async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const accountAtom = Atom.make(AsyncResult.initial());
  return {
    deviceEasAccountCheck: (() => accountAtom) as never,
    deviceEnvironment: { easAccount: { label: "easAccount" } } as never,
  };
});
vi.mock(import("./SecretSourceInput"), () => ({
  useSecretSources: () => [],
  SecretSourceInput: (() => <input />) as never,
}));

import { EasDeviceHostEditor } from "./EasDeviceHostEditor";

describe("EasDeviceHostEditor", () => {
  it("leaves a cleared limit field empty and keeps Save off until a number is entered", async () => {
    await using _screen = await render(
      <EasDeviceHostEditor
        environmentId={EnvironmentId.make("local")}
        host={newEasDeviceHost("eas")}
        isNew
        removed={false}
        busy={false}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );

    const saveButton = page.getByRole("button", { name: "Save host" });
    await expect.element(saveButton).not.toBeDisabled();

    const input = page.getByLabelText("Sessions at once");
    await userEvent.clear(input);
    await expect.element(input).toHaveDisplayValue("");
    await expect.element(saveButton).toBeDisabled();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Sessions at once must be from 1 to 20.");

    await userEvent.type(input, "5");
    await expect.element(input).toHaveDisplayValue("5");
    await expect.element(saveButton).not.toBeDisabled();
  });

  const renderEditor = () =>
    render(
      <EasDeviceHostEditor
        environmentId={EnvironmentId.make("local")}
        host={newEasDeviceHost("eas")}
        isNew
        removed={false}
        busy={false}
        onSave={() => {}}
        onClose={() => {}}
      />,
    );

  const typeLimit = async (label: string, value: string) => {
    const input = page.getByLabelText(label);
    await userEvent.clear(input);
    await userEvent.type(input, value);
  };

  it("names the limit that is out of range and the range it takes", async () => {
    await using _screen = await renderEditor();
    const saveButton = page.getByRole("button", { name: "Save host" });

    await typeLimit("Sessions at once", "30");
    await expect.element(saveButton).toBeDisabled();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Sessions at once must be from 1 to 20.");

    await typeLimit("Sessions at once", "5");
    await expect.element(saveButton).not.toBeDisabled();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();

    await typeLimit("Session minutes", "200");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Session minutes must be from 1 to 115.");
  });

  it("names the first limit out of range, in the order the fields show", async () => {
    await using _screen = await renderEditor();

    await typeLimit("Idle minutes", "90");
    await typeLimit("Sessions at once", "30");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Sessions at once must be from 1 to 20.");
  });

  it("names an idle limit out of range before comparing it with session minutes", async () => {
    await using _screen = await renderEditor();

    await typeLimit("Idle minutes", "90");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Idle minutes must be from 1 to 60.");

    await typeLimit("Idle minutes", "40");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Idle minutes must be smaller than session minutes.");
  });

  it("asks for a label when every limit is in range", async () => {
    await using _screen = await renderEditor();

    await userEvent.clear(page.getByLabelText("Name"));
    await expect.element(page.getByRole("alert")).toHaveTextContent("Give the host a label.");
  });
});
