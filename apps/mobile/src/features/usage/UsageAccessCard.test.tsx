/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const { mutate } = vi.hoisted(() => ({
  mutate: vi.fn(async (_request: unknown) => ({ _tag: "Success" as const })),
}));

type ButtonProps = { label: string; disabled?: boolean; loading?: boolean; onPress: () => void };
type SwitchProps = {
  accessibilityLabel: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
};

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => new Map() }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, disabled, loading, onPress }: ButtonProps) => (
    <button
      type="button"
      disabled={Boolean(disabled || loading)}
      aria-busy={Boolean(loading)}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: ({ title, detail }: { title: string; detail: string }) => (
    <header>
      <h2>{title}</h2>
      <p data-testid="detail">{detail}</p>
    </header>
  ),
}));
vi.mock("../settings/components/ProblemRow", () => ({
  ProblemRow: ({ reason }: { reason: string }) => <p role="alert">{reason}</p>,
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({ label, accessory }: { label: string; accessory?: ReactNode }) => (
    <div data-testid="row">
      <span>{label}</span>
      {accessory}
    </div>
  ),
}));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: ({ accessibilityLabel, value, onValueChange }: SwitchProps) => (
    <input
      type="checkbox"
      role="switch"
      aria-label={accessibilityLabel}
      checked={value}
      onChange={(event) => onValueChange(event.currentTarget.checked)}
    />
  ),
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ children }: { children?: ReactNode }) => <section>{children}</section>,
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: { get: () => ({ settings: { providerInstances: {} } }) },
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { providersByEnvironmentAtom: {} },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { mutateProviderInstance: {}, configValueAtom: () => ({}) },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mutate }));

import type { UsageAccessPrompt } from "@t3tools/client-runtime/state/usage-access";
import { UsageAccessCard } from "./UsageAccessCard";

const prompt = (instanceId: string, driver: string): UsageAccessPrompt =>
  ({
    environmentId: "env-1" as EnvironmentId,
    environmentLabel: "Laptop",
    instanceId: instanceId as ProviderInstanceId,
    driver: driver as ProviderDriverKind,
  }) as UsageAccessPrompt;

const savedAccess = () =>
  mutate.mock.calls.map(([request]) => {
    const { input } = request as {
      input: {
        providerInstanceMutation: { instanceId: string; instance: { usageAccess: string } };
      };
    };
    return [
      input.providerInstanceMutation.instanceId,
      input.providerInstanceMutation.instance.usageAccess,
    ];
  });

async function renderCard(prompts: readonly UsageAccessPrompt[]) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<UsageAccessCard prompts={prompts} />));
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((element) => element.textContent === label)!;
  return {
    container,
    detail: () => container.querySelector("[data-testid=detail]")?.textContent ?? "",
    switches: () => container.querySelectorAll("[role=switch]"),
    press: (label: string) => act(async () => button(label).click()),
    button,
    unmount: () => act(() => root.unmount()),
  };
}

afterEach(() => {
  mutate.mockClear();
});

describe("UsageAccessCard", () => {
  it("asks about a single agent with Allow and Don't allow alone", async () => {
    const card = await renderCard([prompt("claude", "claudeAgent")]);
    try {
      expect(card.switches()).toHaveLength(0);
      expect(card.detail()).toContain("reads these from each agent, system-wide.");
      expect(card.detail()).not.toContain("Pick the agents");
      expect(card.button("Allow").disabled).toBe(false);

      await card.press("Allow");
      expect(savedAccess()).toEqual([["claude", "allowed"]]);

      mutate.mockClear();
      await card.press("Don't allow");
      expect(savedAccess()).toEqual([["claude", "denied"]]);
    } finally {
      await card.unmount();
    }
  });

  it("greys Allow for a single agent only while saving", async () => {
    let finish = (_value: { _tag: "Success" }) => {};
    mutate.mockImplementationOnce(
      () => new Promise<{ _tag: "Success" }>((resolve) => (finish = resolve)),
    );
    const card = await renderCard([prompt("claude", "claudeAgent")]);
    try {
      await card.press("Allow");
      expect(card.button("Allow").disabled).toBe(true);
      await act(async () => finish({ _tag: "Success" }));
      expect(card.button("Allow").disabled).toBe(false);
    } finally {
      await card.unmount();
    }
  });

  it.each([
    ["Don't allow", "Allow"],
    ["Allow", "Don't allow"],
  ])("puts the spinner on %s alone while its answer saves", async (pressed, other) => {
    let finish = (_value: { _tag: "Success" }) => {};
    mutate.mockImplementationOnce(
      () => new Promise<{ _tag: "Success" }>((resolve) => (finish = resolve)),
    );
    const card = await renderCard([prompt("claude", "claudeAgent")]);
    const busy = (label: string) => card.button(label).getAttribute("aria-busy");
    try {
      await card.press(pressed);
      expect(busy(pressed)).toBe("true");
      expect(card.button(other).disabled).toBe(true);
      expect(busy(other)).toBe("false");
      await act(async () => finish({ _tag: "Success" }));
      expect(busy(pressed)).toBe("false");
      expect(busy(other)).toBe("false");
    } finally {
      await card.unmount();
    }
  });

  it("allows the single agent left after it was declined in a longer list", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    const root = createRoot(container);
    const claude = prompt("claude", "claudeAgent");
    try {
      await act(async () =>
        root.render(<UsageAccessCard prompts={[claude, prompt("codex", "codex")]} />),
      );
      const claudeSwitch = container.querySelectorAll<HTMLInputElement>("[role=switch]")[0]!;
      await act(async () => claudeSwitch.click());
      await act(async () => root.render(<UsageAccessCard prompts={[claude]} />));
      const allow = [...container.querySelectorAll("button")].find(
        (b) => b.textContent === "Allow",
      )!;
      expect(allow.disabled).toBe(false);
      await act(async () => allow.click());
      expect(savedAccess()).toEqual([["claude", "allowed"]]);
    } finally {
      act(() => root.unmount());
    }
  });

  it("keeps a switch per agent with two agents", async () => {
    const card = await renderCard([prompt("claude", "claudeAgent"), prompt("codex", "codex")]);
    try {
      expect(card.switches()).toHaveLength(2);
      expect(card.detail()).toContain("Pick the agents whose usage Foredeck may read.");

      const codexSwitch = card.switches()[1] as HTMLInputElement;
      await act(async () => codexSwitch.click());
      await card.press("Allow");
      expect(savedAccess()).toEqual([
        ["claude", "allowed"],
        ["codex", "denied"],
      ]);
    } finally {
      await card.unmount();
    }
  });
});
