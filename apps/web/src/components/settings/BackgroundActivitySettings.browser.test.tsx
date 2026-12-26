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
  mixed: false,
}));

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() => ({
    ...DEFAULT_UNIFIED_SETTINGS,
    backgroundActivity: state.backgroundActivity ?? DEFAULT_UNIFIED_SETTINGS.backgroundActivity,
  })) as never,
  useScopedSettingsMixed: () => state.mixed,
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
  SettingsRow: (({
    description,
    resetAction,
    control,
  }: {
    description: ReactNode;
    resetAction: ReactNode;
    control: ReactNode;
  }) => (
    <div>
      <p data-testid="row-description">{description}</p>
      {resetAction}
      {control}
    </div>
  )) as never,
}));

import { BackgroundActivitySettingsRow } from "./BackgroundActivitySettings";

describe("BackgroundActivitySettingsRow", () => {
  it("says Battery saver turns automatic Git fetch off", async () => {
    state.backgroundActivity = { schemaVersion: 1, profile: "battery-saver", overrides: {} };
    state.mixed = false;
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
    state.mixed = false;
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
    state.mixed = false;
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

  it("says the selected environments differ instead of describing one profile", async () => {
    state.backgroundActivity = { schemaVersion: 1, profile: "balanced", overrides: {} };
    state.mixed = true;
    await using _screen = await render(<BackgroundActivitySettingsRow />, { router: false });

    const description = page.getByTestId("row-description");
    await expect
      .element(description)
      .toHaveTextContent(
        "The selected environments use different profiles. Choose one to set it on all of them.",
      );
    await expect.element(description).not.toHaveTextContent("Pauses probes");
  });

  it("offers the reset when the selected environments differ and the first is on the default", async () => {
    state.backgroundActivity = undefined;
    state.mixed = true;
    await using _screen = await render(<BackgroundActivitySettingsRow />, { router: false });

    await expect
      .element(page.getByRole("button", { name: "Reset background activity to default" }))
      .toBeVisible();
  });

  it("offers no reset on the default when the environments agree", async () => {
    state.backgroundActivity = undefined;
    state.mixed = false;
    await using _screen = await render(<BackgroundActivitySettingsRow />, { router: false });

    await expect
      .element(page.getByTestId("row-description"))
      .toHaveTextContent("Pauses probes for idle clients, locked hosts, or low power mode.");
    await expect
      .element(page.getByRole("button", { name: "Reset background activity to default" }))
      .not.toBeInTheDocument();
  });

  it("says in the Advanced dialog that a Provider health interval of 0 turns it off", async () => {
    state.backgroundActivity = {
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "balanced",
      overrides: { providerHealthRefreshInterval: Duration.seconds(0) },
    };
    state.mixed = false;
    await using _screen = await render(<BackgroundActivitySettingsRow />, { router: false });

    await userEvent.click(
      page.getByRole("button", { name: "Configure advanced background activity" }),
    );

    await expect
      .element(
        page
          .getByRole("dialog")
          .getByText(
            "Refresh provider availability, versions, and auth state. Model catalog updates follow Provider update checks. 0 turns it off.",
          ),
      )
      .toBeVisible();
  });
});
