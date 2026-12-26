import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { act, render } from "../../../test/render";
import { ProviderModelsSection } from "./ProviderModelsSection";

vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

function section(props: Partial<ComponentProps<typeof ProviderModelsSection>>) {
  return (
    <ProviderModelsSection
      instanceId={ProviderInstanceId.make("claude")}
      driverKind={ProviderDriverKind.make("claude")}
      models={[]}
      customModels={[]}
      canManageCustomModels
      hiddenModels={[]}
      favoriteModels={[]}
      modelOrder={[]}
      onChange={async () => true}
      onHiddenModelsChange={() => {}}
      onFavoriteModelsChange={() => {}}
      onToggleFavorite={() => {}}
      onModelOrderChange={() => {}}
      {...props}
    />
  );
}

it("keeps custom model drafts until they save, so a failed save can be retried", async () => {
  const saves: Array<(saved: boolean) => void> = [];
  const onChange = () => new Promise<boolean>((resolve) => saves.push(resolve));
  const kept = { slug: "kept-model", name: "kept-model", capabilities: null };
  await using screen = await render(
    section({ onChange, models: [{ ...kept, isCustom: true }], customModels: [kept] }),
  );
  const addCustomModel = screen.getByRole("button", { name: "Add custom model" });
  const input = screen.getByRole("textbox");
  const add = screen.getByRole("button", { name: "Add", exact: true });

  await userEvent.click(addCustomModel);
  await userEvent.type(input, "my-model{Enter}");
  await expect.element(add).toBeDisabled();
  await userEvent.keyboard("{Enter}");
  expect(saves).toHaveLength(1);
  await act(() => saves[0]!(false));
  await expect.element(add).toBeEnabled();
  await expect.element(input).toHaveValue("my-model");

  await userEvent.click(add);
  await act(() => saves[1]!(true));
  await expect.element(input).not.toBeInTheDocument();

  // A save the user cancelled must not close the draft opened after it.
  await userEvent.click(addCustomModel);
  await userEvent.type(input, "other-model{Enter}");
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await userEvent.click(addCustomModel);
  await act(() => saves[2]!(true));
  await expect.element(add).toBeEnabled();

  await userEvent.click(screen.getByRole("button", { name: "More actions for kept-model" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Edit name and options" }));
  const displayName = screen.getByRole("textbox", { name: "Display name", exact: true });
  await expect.element(displayName).toHaveFocus();
  await userEvent.fill(displayName, "Renamed");
  await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
  await act(() => saves[3]!(false));
  await expect.element(displayName).toHaveValue("Renamed");
  await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
  await act(() => saves[4]!(true));
  await expect.element(displayName).not.toBeInTheDocument();
});

it("offers no Add custom model to a session that cannot manage custom models", async () => {
  await using screen = await render(section({ canManageCustomModels: false }));
  await expect.element(screen.getByText(/^No models yet\./)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Add custom model" }))
    .not.toBeInTheDocument();
});

it("offers no Disable all to a session that cannot write preferences", async () => {
  const model = (slug: string) => ({ slug, name: slug, isCustom: false, capabilities: null });
  await using screen = await render(
    section({ models: [model("first"), model("second")], canWritePreferences: false }),
  );
  await expect.element(screen.getByText("first")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Disable all" })).not.toBeInTheDocument();
});

it("names the custom model field and links its error for screen readers", async () => {
  await using screen = await render(section({}));
  await userEvent.click(screen.getByRole("button", { name: "Add custom model" }));
  const input = screen.getByRole("textbox", { name: "Model ID" });
  await expect.element(input).not.toHaveAttribute("aria-invalid", "true");

  await userEvent.type(input, "{Enter}");
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Enter a model ID.");
  await expect.element(input).toHaveAttribute("aria-invalid", "true");
  await expect.element(input).toHaveAccessibleDescription("Enter a model ID.");
});

it("keeps a custom option id typed through a preset's id until a preset is picked", async () => {
  const kept = {
    slug: "kept-model",
    name: "kept-model",
    capabilities: {
      optionDescriptors: [
        {
          id: "effort",
          label: "Reasoning",
          type: "select" as const,
          options: [{ id: "high", label: "High", isDefault: true }],
        },
      ],
    },
  };
  await using screen = await render(
    section({
      driverKind: ProviderDriverKind.make("claudeAgent"),
      models: [{ ...kept, isCustom: true }],
      customModels: [kept],
    }),
  );
  await userEvent.click(screen.getByRole("button", { name: "More actions for kept-model" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Edit name and options" }));
  const pickers = screen.getByRole("combobox", { name: "Option id" });
  await expect.element(pickers.first()).toHaveTextContent("effort");
  await expect.element(screen.getByRole("textbox", { name: "Option id" })).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Custom option" }));
  const idField = screen.getByRole("textbox", { name: "Option id" });
  await userEvent.type(idField, "effortLevel");
  await expect.element(idField).toHaveValue("effortLevel");
  await expect.element(pickers.nth(1)).toHaveTextContent("Custom…");
  await userEvent.clear(idField);
  await userEvent.type(idField, "effort");
  await expect.element(idField).toHaveValue("effort");

  await userEvent.click(pickers.nth(1));
  await userEvent.click(screen.getByRole("option", { name: /^effort/ }));
  await expect.element(idField).not.toBeInTheDocument();
  await expect.element(pickers.nth(1)).toHaveTextContent("effort");
  await expect
    .element(screen.getByRole("textbox", { name: "Option label" }).nth(1))
    .toHaveValue("Reasoning");

  await userEvent.click(pickers.nth(1));
  await userEvent.click(screen.getByRole("option", { name: "Custom…" }));
  await expect.element(idField).toHaveValue("");
});
