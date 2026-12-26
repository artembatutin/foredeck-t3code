/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { factoryStageStrip } from "@t3tools/client-runtime/fd/factory";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import * as Schema from "effect/Schema";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SETTINGS = vi.hoisted(() => ({ value: null as unknown }));
const PROVIDERS = vi.hoisted(() => ({ value: [] as unknown }));
/** Each choice menu as last rendered, so a test can pick one of its actions. */
const MENUS = vi.hoisted(
  () =>
    [] as Array<{
      actions: ReadonlyArray<{ id: string; state: string }>;
      onPressAction: (event: { nativeEvent: { event: string } }) => void;
    }>,
);
/** Each text input, toggle row and button as last rendered, so a test can drive it. */
const CONTROLS = vi.hoisted(() => ({
  inputs: [] as Array<{
    accessibilityLabel?: string;
    value?: string;
    onChangeText?: (text: string) => void;
  }>,
  toggles: [] as Array<{
    label?: unknown;
    value?: boolean;
    onValueChange?: (value: boolean) => void;
  }>,
  buttons: [] as Array<{ label?: unknown; disabled?: boolean; onPress?: () => void }>,
}));
/** What the settings write was asked to save. */
const SAVE = vi.hoisted(() => ({
  calls: [] as Array<{ input: { settings: unknown } }>,
}));
/** Whether this connection may run command discovery, and what it answers. */
const DISCOVER = vi.hoisted(() => ({ permitted: false, run: (() => undefined) as () => unknown }));

/** Renders a mocked control's own text, then its children. */
// A declaration, so the hoisted mocks below can name it.
function echo({
  children,
  ...props
}: {
  children?: ReactNode;
  label?: unknown;
  title?: unknown;
  description?: unknown;
  footer?: unknown;
  message?: unknown;
}) {
  return (
    <div>
      {[props.label, props.title, props.description, props.footer, props.message]
        .filter((text) => typeof text === "string")
        .join("\n")}
      {children}
    </div>
  );
}

vi.mock("react-native", () => ({
  View: echo,
  Pressable: echo,
  Platform: { OS: "ios" },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: vi.fn() }) }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) =>
    atom === "providers"
      ? PROVIDERS.value
      : atom === "discoverCommands:permission"
        ? DISCOVER.permitted
        : true,
  useAtomSet: () => vi.fn(),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: echo }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: echo,
  AppTextInput: (props: (typeof CONTROLS.inputs)[number]) => {
    CONTROLS.inputs.push(props);
    return null;
  },
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: (typeof CONTROLS.buttons)[number]) => {
    CONTROLS.buttons.push(props);
    return echo(props);
  },
}));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: echo }));
vi.mock("../../components/ui/ErrorBanner", () => ({ ErrorBanner: echo }));
vi.mock("../../components/ui/IconButton", () => ({ IconButton: () => null }));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: echo }));
vi.mock("../../components/ui/ListRowLayout", () => ({ ListRowLayout: echo }));
vi.mock("../../components/ui/ListSection", () => ({ ListSection: echo }));
vi.mock("../../components/ui/ListToggleRow", () => ({
  ListToggleRow: (props: (typeof CONTROLS.toggles)[number]) => {
    CONTROLS.toggles.push(props);
    return echo(props);
  },
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: (props: (typeof MENUS)[number] & { children?: ReactNode }) => {
    MENUS.push(props);
    return echo(props);
  },
}));
vi.mock("../../components/ui/Notice", () => ({ Notice: echo }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: echo }));
vi.mock("../../features/settings/components/SettingsScreen", () => ({ SettingsScreen: echo }));
vi.mock("../../features/settings/scheduledTaskPresentation", () => ({
  formatScheduledTaskInterval: () => "every 10 min",
}));
vi.mock("../../features/settings/settings-navigation", () => ({ openSettings: vi.fn() }));
vi.mock("@t3tools/client-runtime/relative-time", () => ({
  formatRelativeTimeLabel: () => "just now",
}));
vi.mock("../../state/entities", () => ({
  useProject: () => null,
  useServerConfigs: () => new Map(),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    data: query === "settings" ? SETTINGS.value : null,
    error: null,
    refresh: () => undefined,
  }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    providersValueAtom: () => "providers",
    scheduledTasksLive: () => "scheduledTasks",
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command?: { permissionAtom?: () => string }) =>
    command?.permissionAtom?.() === "discoverCommands:permission"
      ? () => Promise.resolve(DISCOVER.run())
      : command?.permissionAtom?.() === "setSettings:permission"
        ? (request: (typeof SAVE.calls)[number]) => {
            SAVE.calls.push(request);
            return Promise.resolve({ _tag: "Success", value: request.input.settings });
          }
        : vi.fn(),
}));
vi.mock("../../state/workspace", () => ({
  useWorkspaceEnvironments: () => [{ environmentId: "env-a", connectionState: "connected" }],
}));
vi.mock("./state", () => ({
  factorySetupRefusalAtom: "setupRefusal",
  // Each read is a tag naming it; each command's grant is that name with `:permission`.
  factoryEnvironment: new Proxy(
    {},
    {
      get: (_target, name) =>
        Object.assign(() => String(name), {
          permissionAtom: () => `${String(name)}:permission`,
        }),
    },
  ),
}));

import { FactorySettingsScreen } from "./FactorySettingsScreen";

const SAVED = Schema.decodeSync(FactoryProjectSettings)({
  verifyCommand: { executable: "vp", args: ["test"] },
  roles: { planner: { instanceId: "claudeAgent", model: "planner-model" } },
  pipeline: { planApproval: "automatic" },
});
SETTINGS.value = SAVED;

/** The author on a model with two saved options. */
const WITH_OPTIONS = Schema.decodeSync(FactoryProjectSettings)({
  roles: {
    author: {
      instanceId: "codex",
      model: "both",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "serviceTier", value: "priority" },
      ],
    },
  },
});

const DISCOVERY = {
  scripts: "found",
  packageManager: "pnpm",
  lockfiles: ["pnpm-lock.yaml"],
  defaultSetup: null,
  omittedScripts: 0,
  proposals: [
    {
      id: "script:test",
      label: "pnpm run test",
      source: "script",
      purpose: "any",
      command: { executable: "pnpm", args: ["run", "test"] },
    },
  ],
};

const screen = (
  <FactorySettingsScreen
    route={
      {
        key: "factory",
        name: "FactorySettings",
        params: { environmentId: "env-a", projectId: "project-a" },
      } as never
    }
  />
);

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("FactorySettingsScreen", () => {
  it("shows no Planner model and no Approve plan row; the models help names author and reviewer", () => {
    act(() =>
      root.render(
        <FactorySettingsScreen
          route={
            {
              key: "factory",
              name: "FactorySettings",
              params: {
                environmentId: "env-a",
                projectId: "project-a",
              },
            } as never
          }
        />,
      ),
    );
    const text = container.textContent ?? "";
    expect(text).toContain("Author model");
    expect(text).toContain("Reviewer model");
    expect(text).toContain("Merge");
    expect(text).toContain("the reviewer's default is the author's");
    expect(text).not.toMatch(/planner/i);
    expect(text).not.toMatch(/approve plan/i);
  });

  it("lists the queue choice, then the stage strip's steps under its names, and no Follow-through", () => {
    act(() => root.render(screen));
    // Each mocked row draws its label as its first line; the section draws its title first.
    const firstLine = (node: Element) =>
      node.firstChild?.nodeType === Node.TEXT_NODE
        ? node.firstChild.textContent?.split("\n")[0]
        : "";
    const section = [...container.querySelectorAll("div")].find(
      (node) => firstLine(node) === "Pipeline",
    );
    if (section === undefined) throw new Error("No Pipeline section.");
    const rows = [...section.querySelectorAll("div")]
      .map(firstLine)
      .filter((row): row is string => Boolean(row));
    const strip = factoryStageStrip({ status: "running", stageRuns: [], childIds: [] }).map(
      (step) => step.label,
    );
    expect(strip).toStrictEqual(["Author", "Verify", "Review", "Pull request", "Merge"]);
    expect(rows).toStrictEqual([
      "Start queued items",
      "Authorize the rater's proposals",
      "Author",
      "Verify",
      "Review",
      "Code review",
      "Add reviewer",
      "Pull request",
      "Merge",
    ]);
    expect(rows.filter((row) => strip.includes(row))).toStrictEqual(strip);
    expect(section.textContent).not.toMatch(/follow-through/i);
  });

  it("names the project's own script an empty Verify field runs, else says it is required", async () => {
    SETTINGS.value = { ...SAVED, verifyCommand: null };
    DISCOVER.permitted = true;
    try {
      DISCOVER.run = () => ({ _tag: "Success", value: DISCOVERY });
      await act(async () => root.render(screen));
      expect(container.textContent).toContain(
        "Leave it empty to run pnpm run test, the project's own script.",
      );
      expect(container.textContent).not.toContain("Required before delivering.");

      act(() => root.unmount());
      root = createRoot(container);
      DISCOVER.run = () => ({ _tag: "Success", value: { ...DISCOVERY, proposals: [] } });
      await act(async () => root.render(screen));
      expect(container.textContent).toContain("Required before delivering.");
    } finally {
      SETTINGS.value = SAVED;
      DISCOVER.permitted = false;
    }
  });

  it("applies another author model at once and names only the options it dropped", () => {
    const select = (id: string, label: string, value: string, valueLabel: string) => ({
      id,
      label,
      type: "select",
      options: [{ id: value, label: valueLabel }],
    });
    const effort = select("reasoningEffort", "Effort", "high", "High");
    const tier = select("serviceTier", "Service tier", "priority", "Priority");
    PROVIDERS.value = [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-10T09:00:00.000Z",
        models: [
          { slug: "both", optionDescriptors: [effort, tier] },
          { slug: "effort-only", optionDescriptors: [effort] },
        ].map(({ slug, optionDescriptors }) => ({
          slug,
          name: slug.toUpperCase(),
          isCustom: false,
          capabilities: { optionDescriptors },
        })),
        slashCommands: [],
        skills: [],
      },
    ];
    SETTINGS.value = WITH_OPTIONS;
    const value = (model: string) => JSON.stringify(["codex", model]);
    const authorModel = () => {
      const menu = MENUS.findLast((entry) =>
        entry.actions.some(
          (action) =>
            (action.id === value("both") || action.id === value("effort-only")) &&
            action.state === "on",
        ),
      );
      if (menu === undefined) throw new Error("No author model menu.");
      return menu;
    };
    const noDecisionButtons = (text: string) => {
      expect(text).not.toContain("Keep these options");
      expect(text).not.toContain("Remove them");
      expect(text).not.toContain("Keep the old model");
    };
    try {
      act(() => root.render(screen));
      noDecisionButtons(container.textContent ?? "");

      act(() => authorModel().onPressAction({ nativeEvent: { event: value("effort-only") } }));
      expect(authorModel().actions.find((action) => action.state === "on")?.id).toBe(
        value("effort-only"),
      );
      const changed = container.textContent ?? "";
      expect(changed).toContain(
        "Dropped, as the new model does not offer them: Service tier: Priority.",
      );
      noDecisionButtons(changed);

      act(() => authorModel().onPressAction({ nativeEvent: { event: value("both") } }));
      expect(authorModel().actions.find((action) => action.state === "on")?.id).toBe(value("both"));
      expect(container.textContent).not.toContain("Dropped,");
    } finally {
      PROVIDERS.value = [];
      SETTINGS.value = SAVED;
    }
  });

  it("shows the three branch settings, each with its line, and saves what the owner sets", async () => {
    SAVE.calls.length = 0;
    act(() => root.render(screen));
    const text = container.textContent ?? "";
    expect(text).toContain("Branches");
    expect(text).toContain("Top-level items start from");
    expect(text).toContain(
      "An item with no parent starts from the remote's default branch, freshly fetched.",
    );
    expect(text).toContain("Parent pull request as draft");
    expect(text).toContain(
      "Opens a parent branch's pull request as a draft once all its children are done.",
    );
    expect(text).toContain("Parent branch pattern");
    expect(text).toContain("is its key,");

    const startMenu = () => {
      const menu = MENUS.findLast((entry) =>
        entry.actions.some((action) => action.id === "checkout"),
      );
      if (menu === undefined) throw new Error("No Top-level items start from menu.");
      return menu;
    };
    expect(startMenu().actions.find((action) => action.state === "on")?.id).toBe("default");
    act(() => startMenu().onPressAction({ nativeEvent: { event: "checkout" } }));
    expect(container.textContent).toContain(
      "An item with no parent starts from what the project folder has checked out.",
    );
    const pattern = () => {
      const input = CONTROLS.inputs.findLast(
        (entry) => entry.accessibilityLabel === "Parent branch pattern",
      );
      if (input === undefined) throw new Error("No Parent branch pattern field.");
      return input;
    };
    expect(pattern().value).toBe("release/{key}");
    act(() => pattern().onChangeText?.("epic/{key}-{slug}"));
    const draftToggle = CONTROLS.toggles.findLast(
      (entry) => entry.label === "Parent pull request as draft",
    );
    expect(draftToggle?.value).toBe(false);
    act(() => draftToggle?.onValueChange?.(true));

    const saveButton = CONTROLS.buttons.findLast((entry) => entry.label === "Save");
    await act(async () => saveButton?.onPress?.());
    expect(SAVE.calls).toHaveLength(1);
    const saved = SAVE.calls[0]!.input.settings as FactoryProjectSettings;
    expect(saved.branches).toEqual({
      topLevelStart: "checkout",
      parentBranchPattern: "epic/{key}-{slug}",
      parentPullRequestDraft: true,
    });
  });

  it("refuses to save a parent branch pattern without {key} and says why", () => {
    act(() => root.render(screen));
    const input = CONTROLS.inputs.findLast(
      (entry) => entry.accessibilityLabel === "Parent branch pattern",
    );
    act(() => input?.onChangeText?.("release/{slug}"));
    expect(container.textContent).toContain(
      "Include {key}, so each parent gets a branch of its own.",
    );
    expect(CONTROLS.buttons.findLast((entry) => entry.label === "Save")?.disabled).toBe(true);
  });
});
