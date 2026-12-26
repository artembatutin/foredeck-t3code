import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  mutateProviderInstance: vi.fn(),
  config: null as unknown,
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => state.config) as never,
      mutateProviderInstance: "mutateProviderInstance" as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: "mutateProviderInstance") => state[command]) as never,
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { UsageAccessPrompt } from "@t3tools/client-runtime/state/usage-access";
import { UsageAccessQuestion } from "./UsageAccessDialog";

const environmentId = EnvironmentId.make("primary");
const prompt = (driver: string): UsageAccessPrompt => ({
  environmentId,
  environmentLabel: "cups",
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
});

it("says what each agent's access reads and saves only the agents left on", async () => {
  state.config = Atom.make({ settings: { providerInstances: {} } });
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageAccessQuestion prompts={[prompt("claudeAgent"), prompt("codex")]} />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText("Session history and sign-in")).toBeVisible();
  await expect.element(screen.getByText("Session history", { exact: true })).toBeVisible();
  await expect
    .element(
      screen.getByText(
        "Foredeck reads these from each agent, system-wide. Pick which agents to allow.",
      ),
    )
    .toBeVisible();
  expect(screen.getByRole("switch").elements()).toHaveLength(2);

  await screen.getByRole("switch", { name: /Codex/ }).click();
  await screen.getByRole("button", { name: "Allow", exact: true }).click();
  await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalledTimes(2));

  const saved = state.mutateProviderInstance.mock.calls.map(
    ([call]) => call.input.providerInstanceMutation.instance,
  );
  expect(saved).toEqual([
    { driver: "claudeAgent", usageAccess: "allowed" },
    { driver: "codex", usageAccess: "denied" },
  ]);
});

it.each([
  ["Allow", "allowed"],
  ["Don't allow", "denied"],
] as const)(
  "asks about a single agent with no switch, and %s saves it as %s",
  async (button, usageAccess) => {
    state.config = Atom.make({ settings: { providerInstances: {} } });
    state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success(undefined));
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageAccessQuestion prompts={[prompt("codex")]} />
      </RegistryContext.Provider>,
    );
    await expect
      .element(
        screen.getByText("Foredeck reads these from each agent, system-wide.", { exact: true }),
      )
      .toBeVisible();
    expect(screen.getByText("Pick which agents to allow.", { exact: false }).elements()).toEqual(
      [],
    );
    expect(screen.getByRole("switch").elements()).toEqual([]);
    await expect.element(screen.getByRole("button", { name: "Allow", exact: true })).toBeEnabled();

    await screen.getByRole("button", { name: button, exact: true }).click();
    await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalledTimes(1));
    expect(state.mutateProviderInstance.mock.calls[0]?.[0].input.providerInstanceMutation).toEqual({
      operation: "upsert",
      instanceId: "codex",
      instance: { driver: "codex", usageAccess },
    });
  },
);

it("forgets a decline once the question drops to the one agent left, so Allow saves it as allowed", async () => {
  state.config = Atom.make({ settings: { providerInstances: {} } });
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  const question = (prompts: readonly UsageAccessPrompt[]) => (
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageAccessQuestion prompts={prompts} />
    </RegistryContext.Provider>
  );
  await using screen = await render(question([prompt("claudeAgent"), prompt("codex")]));
  await screen.getByRole("switch", { name: /Codex/ }).click();

  await screen.rerender(question([prompt("codex")]));
  await expect
    .element(
      screen.getByText("Foredeck reads these from each agent, system-wide.", { exact: true }),
    )
    .toBeVisible();
  expect(screen.getByRole("switch").elements()).toEqual([]);
  await expect.element(screen.getByRole("button", { name: "Allow", exact: true })).toBeEnabled();

  await screen.getByRole("button", { name: "Allow", exact: true }).click();
  await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalledTimes(1));
  expect(
    state.mutateProviderInstance.mock.calls[0]?.[0].input.providerInstanceMutation.instance,
  ).toEqual({
    driver: "codex",
    usageAccess: "allowed",
  });
});
