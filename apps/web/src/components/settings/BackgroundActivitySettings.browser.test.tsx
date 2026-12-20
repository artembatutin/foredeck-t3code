import { render } from "../../../test/render";
import {
  DEFAULT_UNIFIED_SETTINGS,
  type BackgroundActivitySettings,
} from "@t3tools/contracts/settings";
import * as Duration from "effect/Duration";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../index.css";

const state = vi.hoisted(() => ({
  backgroundActivity: undefined as BackgroundActivitySettings | undefined,
}));

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    backgroundActivity: state.backgroundActivity ?? DEFAULT_UNIFIED_SETTINGS.backgroundActivity,
  })) as never,
  useScopedSettingsMixed: () => false,
  useUpdateScopedSettings: () => vi.fn(),
  useScopedSettingsWriteAllowed: () => true,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => {
    const environment = { environmentId: "env-1", label: "env-1" };
    return {
      scope: { kind: "environment", environmentIds: ["env-1"] },
      environment,
      environments: [environment],
      connectedEnvironments: [environment],
    };
  }) as never,
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsRow: (({ description, control }: { description: ReactNode; control: ReactNode }) => (
    <div>
      <p data-testid="row-description">{description}</p>
      {control}
    </div>
  )) as never,
}));

import { BackgroundActivitySettingsRow } from "./BackgroundActivitySettings";

describe("BackgroundActivitySettingsRow", () => {
  it("says Battery saver turns automatic Git fetch off", async () => {
    state.backgroundActivity = { schemaVersion: 1, profile: "battery-saver", overrides: {} };
    // The row reads no route state.
    await using _screen = await render(<BackgroundActivitySettingsRow />, { router: false });

    await expect
      .element(page.getByTestId("row-description"))
      .toHaveTextContent(
        "Also pauses background probes when the host or client is on battery, and turns automatic Git fetch off.",
      );
  });

  it("does not mention Git fetch for Balanced", async () => {
    state.backgroundActivity = { schemaVersion: 1, profile: "balanced", overrides: {} };
    await using _screen = await render(<BackgroundActivitySettingsRow />, { router: false });

    const description = page.getByTestId("row-description");
    await expect
      .element(description)
      .toHaveTextContent("Pauses probes for idle clients, locked hosts, or low power mode.");
    await expect.element(description).not.toHaveTextContent("Git fetch");
  });

  it("says in the Advanced dialog that a Git fetch interval of 0 turns it off", async () => {
    state.backgroundActivity = {
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "balanced",
      overrides: { automaticGitFetchInterval: Duration.seconds(0) },
    };
    await using _screen = await render(<BackgroundActivitySettingsRow />, { router: false });

    await userEvent.click(
      page.getByRole("button", { name: "Configure advanced background activity" }),
    );

    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByText("Refresh remote branch status in the background. 0 turns it off."))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("textbox", { name: "Git fetch interval in seconds" }))
      .toHaveValue("0");
  });
});
