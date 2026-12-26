import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { type ServerProvider } from "@t3tools/contracts/server";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as Schema from "effect/Schema";
import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vite-plus/test";

type SettingsRowProps = Record<
  "title" | "description" | "status" | "resetAction" | "control" | "children",
  ReactNode
> & { id?: string };

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mSource,
    useLocale: () => "en",
    T: passthrough,
    Var: passthrough,
  };
});

const SETTINGS = Schema.decodeSync(FactoryProjectSettings)({
  verifyCommand: { executable: "vp", args: ["test"] },
  roles: {
    planner: { instanceId: "claudeAgent", model: "planner-model" },
    author: { instanceId: "claudeAgent", model: "author-model" },
  },
  pipeline: { planApproval: "automatic" },
});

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

/** What the form reads: the settings, and whether this connection may run command discovery. */
const world = {
  settings: SETTINGS as FactoryProjectSettings | null,
  providers: [] as ReadonlyArray<ServerProvider>,
  discover: false,
  /** The settings read's error, once it failed. */
  error: null as string | null,
  refresh: vi.fn(),
};

const DISCOVERY = {
  scripts: "found",
  packageManager: "pnpm",
  lockfiles: ["pnpm-lock.yaml"],
  defaultSetup: null,
  omittedScripts: 0,
  proposals: [
    {
      id: "script:check",
      label: "pnpm run check",
      source: "script",
      purpose: "any",
      command: { executable: "pnpm", args: ["run", "check"] },
    },
  ],
};

const discover = vi.hoisted(() => vi.fn());

const save = vi.hoisted(() =>
  vi.fn(async (request: { input: { settings: unknown } }) => ({
    _tag: "Success" as const,
    value: request.input.settings,
  })),
);

vi.mock("@effect/atom-react", () => ({
  // Every grant and feature on; command discovery only where a test turns it on.
  useAtomValue: (atom: unknown) =>
    atom === "providers" ? world.providers : atom === "discover" ? world.discover : true,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
const serverConfigs = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../state/entities", () => ({ useServerConfigs: () => serverConfigs }));
vi.mock("../../state/environments", () => ({
  useConnectedEnvironmentIds: () => ["env-a"],
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    data: query === "settings" ? world.settings : null,
    error: query === "settings" ? world.error : null,
    refresh: query === "settings" ? world.refresh : () => undefined,
  }),
}));
vi.mock("../../state/server", () => ({
  providersIgnoringCheckedAtAtom: () => "providers",
  providersByEnvironmentIgnoringCheckedAtAtom: "providersByEnvironment",
  serverEnvironment: { scheduledTasksLive: () => "scheduledTasks" },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command?: { name?: string }) =>
    command?.name === "setSettings"
      ? save
      : command?.name === "discoverCommands"
        ? discover
        : vi.fn(),
}));
vi.mock("../../hooks/useSettings", () => ({ useClientSettings: () => "locale" }));
vi.mock("../../components/settings/settingsLayout", () => ({
  SettingsSection: ({
    id,
    title,
    children,
  }: {
    id: string;
    title: string;
    children?: ReactNode;
  }) => (
    <section id={id}>
      <h2>{title}</h2>
      {children}
    </section>
  ),
  SettingsRow: ({
    id,
    title,
    description,
    status,
    resetAction,
    control,
    children,
  }: SettingsRowProps) => (
    <div id={id}>
      <h3>{title}</h3>
      <p>{description}</p>
      <p>{status}</p>
      {resetAction}
      {control}
      {children}
    </div>
  ),
  SettingResetButton: ({ ariaLabel, ...props }: { ariaLabel: string }) => (
    <button aria-label={ariaLabel} {...props} />
  ),
  useSettingsSearchTarget: () => undefined,
}));
vi.mock("../setting-help", () => ({ SettingHelp: () => null }));
vi.mock("../settings-model-picker", () => ({
  SettingsModelPicker: (props: object) => <div data-model-picker {...props} />,
  useProjectDefaultModel: () => null,
}));
vi.mock("./CheckMainNow", () => ({
  CheckMainNow: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("./hooks", () => ({ useClearFactorySetupRefusal: () => () => undefined }));
vi.mock("./state", () => ({
  factoryEnvironment: {
    supported: () => "supported",
    pipeline: () => "pipeline",
    settings: () => "settings",
    deliveries: () => "deliveries",
    buildBehind: () => "buildBehind",
    mainCheck: () => "mainCheck",
    mainCheckRunning: () => "mainCheckRunning",
    setSettings: { name: "setSettings", permissionAtom: () => "write" },
    discoverCommands: { name: "discoverCommands", permissionAtom: () => "discover" },
  },
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("../../components/ui/checkbox", () => ({
  Checkbox: (props: object) => <input type="checkbox" {...props} />,
}));
vi.mock("../../components/ui/input", () => ({ Input: (props: object) => <input {...props} /> }));
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("../../components/ui/switch", () => ({
  Switch: (props: object) => <input type="checkbox" {...props} />,
}));
vi.mock("../../components/ui/select", () => {
  const Part = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select: ({ children }: { children?: ReactNode }) => <div data-select>{children}</div>,
    SelectItem: Part,
    SelectPopup: Part,
    SelectTrigger: Part,
    SelectValue: Part,
  };
});
vi.mock("../../components/ui/toggle-group", () => ({
  ToggleGroup: ({ children, ...props }: { children?: ReactNode }) => (
    <div role="group" {...props}>
      {children}
    </div>
  ),
  Toggle: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));

import { FactorySettings } from "./FactorySettings";

const project = {
  environmentId: EnvironmentId.make("env-a"),
  id: ProjectId.make("project-a"),
} as EnvironmentProject;

const render = () => {
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(<FactorySettings project={project} environmentLabel="Local" />);
  });
  if (renderer === undefined) throw new Error("Nothing rendered.");
  return renderer;
};

const textOf = (renderer: ReactTestRenderer) => JSON.stringify(renderer.toJSON());

describe("FactorySettings", () => {
  it("shows no Planner picker and no Approve plan row; Models names author and reviewer", () => {
    const renderer = render();
    const text = textOf(renderer);
    expect(
      renderer.root
        .findAll((node) => node.type === "div" && node.props["data-model-picker"] === true)
        .map((node) => [node.props.ariaLabel, node.props.defaultLabel]),
    ).toStrictEqual([
      ["Author model", "Project default"],
      ["Reviewer model", "Same as author"],
    ]);
    expect(text).not.toMatch(/planner/i);
    expect(text).not.toMatch(/approve plan/i);
  });

  it("writes the stored planner model and plan approval back unchanged on save", async () => {
    save.mockClear();
    const renderer = render();
    const effort = renderer.root.find(
      (node) => node.props.value === "xhigh" && node.props.onValueChange !== undefined,
    );
    act(() => effort.props.onValueChange("high"));
    const saveButton = renderer.root.find(
      (node) => node.type === "button" && node.props.children === "Save",
    );
    await act(async () => saveButton.props.onClick());

    expect(save).toHaveBeenCalledOnce();
    const saved = save.mock.calls[0]![0].input.settings as FactoryProjectSettings;
    expect(saved.highRiskEffort).toBe("high");
    expect(saved.roles.planner).toEqual(SETTINGS.roles.planner);
    expect(saved.pipeline.planApproval).toBe("automatic");
  });

  it("names the project's own script an empty Verify field runs, else says it is required", async () => {
    world.settings = { ...SETTINGS, verifyCommand: null };
    world.discover = true;
    try {
      discover.mockResolvedValue({ _tag: "Success", value: DISCOVERY });
      let renderer: ReactTestRenderer | undefined;
      await act(async () => {
        renderer = create(<FactorySettings project={project} environmentLabel="Local" />);
      });
      expect(textOf(renderer!)).toContain(
        "Leave it empty to run pnpm run check, the project's own script.",
      );
      expect(textOf(renderer!)).not.toContain("Required before delivering.");

      discover.mockResolvedValue({ _tag: "Success", value: { ...DISCOVERY, proposals: [] } });
      await act(async () => {
        renderer = create(<FactorySettings project={project} environmentLabel="Local" />);
      });
      expect(textOf(renderer!)).toContain("Required before delivering.");
    } finally {
      world.settings = SETTINGS;
      world.discover = false;
    }
  });

  it("applies another author model at once and names only the options it dropped", () => {
    const select = (id: string, label: string, value: string, valueLabel: string) => ({
      id,
      label,
      type: "select" as const,
      options: [{ id: value, label: valueLabel }],
    });
    const effort = select("reasoningEffort", "Effort", "high", "High");
    const tier = select("serviceTier", "Service tier", "priority", "Priority");
    world.providers = [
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
          ["both", [effort, tier]],
          ["effort-only", [effort]],
        ].map(([slug, optionDescriptors]) => ({
          slug,
          name: String(slug).toUpperCase(),
          isCustom: false,
          capabilities: { optionDescriptors },
        })),
        slashCommands: [],
        skills: [],
      } as unknown as ServerProvider,
    ];
    world.settings = WITH_OPTIONS;
    const choice = (model: string) => ({ ...WITH_OPTIONS.roles.author!, model });
    const noDecisionButtons = (text: string) => {
      expect(text).not.toContain("Keep these options");
      expect(text).not.toContain("Remove them");
      expect(text).not.toContain("Keep the old model");
    };
    try {
      const renderer = render();
      const authorModel = () =>
        renderer.root.find(
          (node) => node.type === "div" && node.props.ariaLabel === "Author model",
        );
      noDecisionButtons(textOf(renderer));

      act(() => authorModel().props.onChange(choice("effort-only")));
      expect(authorModel().props.value.model).toBe("effort-only");
      const changed = textOf(renderer);
      expect(changed).toContain(
        "Dropped, as the new model does not offer them: Service tier: Priority.",
      );
      noDecisionButtons(changed);

      act(() => authorModel().props.onChange(choice("both")));
      expect(authorModel().props.value.model).toBe("both");
      expect(textOf(renderer)).not.toContain("Dropped,");
    } finally {
      world.providers = [];
      world.settings = SETTINGS;
    }
  });

  it("shows the three branch settings, each with its line, and saves what the owner sets", async () => {
    save.mockClear();
    const renderer = render();
    const text = textOf(renderer);
    expect(text).toContain("Top-level items start from");
    expect(text).toContain(
      "An item with no parent starts from the remote's default branch, freshly fetched.",
    );
    expect(text).toContain("Parent branch pattern");
    expect(text).toContain("is its key,");
    expect(text).toContain("Parent pull request as draft");
    expect(text).toContain(
      "Opens a parent branch's pull request as a draft once all its children are done.",
    );

    const start = renderer.root.findByProps({ "aria-label": "Top-level items start from" });
    expect(start.props.value).toEqual(["default"]);
    act(() => start.props.onValueChange(["checkout"]));
    expect(textOf(renderer)).toContain(
      "An item with no parent starts from what the project folder has checked out.",
    );
    const pattern = renderer.root.findByProps({ "aria-label": "Parent branch pattern" });
    expect(pattern.props.value).toBe("release/{key}");
    act(() => pattern.props.onChange({ target: { value: "epic/{key}-{slug}" } }));
    const draftSwitch = renderer.root.find(
      (node) =>
        node.type === "input" && node.props["aria-label"] === "Parent pull request as draft",
    );
    act(() => draftSwitch.props.onCheckedChange(true));

    const saveButton = renderer.root.find(
      (node) => node.type === "button" && node.props.children === "Save",
    );
    await act(async () => saveButton.props.onClick());
    expect(save).toHaveBeenCalledOnce();
    const saved = save.mock.calls[0]![0].input.settings as FactoryProjectSettings;
    expect(saved.branches).toEqual({
      topLevelStart: "checkout",
      parentBranchPattern: "epic/{key}-{slug}",
      parentPullRequestDraft: true,
    });
  });

  it("edits what an ended delivery leaves only where the server cleans up", async () => {
    expect(textOf(render())).not.toContain("After a delivery");

    serverConfigs.set(project.environmentId, {
      environment: { capabilities: { branchHygiene: true } },
    });
    const renderer = render();
    expect(textOf(renderer)).toContain("Automatically delete head branches");
    const onCancel = renderer.root.find(
      (node) =>
        node.props["aria-label"] === "A cancelled delivery's branch" &&
        node.props.onValueChange !== undefined,
    );
    expect(onCancel.props.value).toEqual(["keep_local"]);
    act(() => onCancel.props.onValueChange(["delete"]));
    const saveButton = renderer.root.find(
      (node) => node.type === "button" && node.props.children === "Save",
    );
    await act(async () => saveButton.props.onClick());
    const saved = save.mock.calls.at(-1)![0].input.settings as FactoryProjectSettings;
    expect(saved.cleanup).toEqual({
      deleteRemoteAfterMerge: true,
      deleteLocalAfterMerge: true,
      removeWorktree: true,
      onCancel: "delete",
      proposeAfterDays: null,
    });
    serverConfigs.clear();
  });

  it("refuses to save a parent branch pattern without {key} and says why", () => {
    const renderer = render();
    const pattern = renderer.root.findByProps({ "aria-label": "Parent branch pattern" });
    act(() => pattern.props.onChange({ target: { value: "release/{slug}" } }));
    expect(textOf(renderer)).toContain("Include {key}, so each parent gets a branch of its own.");
    const saveButton = renderer.root.find(
      (node) => node.type === "button" && node.props.children === "Save",
    );
    expect(saveButton.props.disabled).toBe(true);
  });

  it("gives every block a link can name an element with that id", () => {
    serverConfigs.set(project.environmentId, {
      environment: { capabilities: { branchHygiene: true } },
    });
    const renderer = render();
    for (const id of [
      "factory",
      "factory-commands",
      "factory-verify",
      "factory-setup",
      "factory-main-check",
      "factory-models",
      "factory-pipeline",
      "factory-branches",
      "factory-after-delivery",
      "factory-limits",
    ]) {
      expect(
        renderer.root.findAll((node) => typeof node.type === "string" && node.props.id === id),
        id,
      ).toHaveLength(1);
    }
    serverConfigs.clear();
  });

  describe("before the settings are read", () => {
    const fdStates = (renderer: ReactTestRenderer, state: string) =>
      renderer.root.findAll(
        (node) => typeof node.type === "string" && node.props["data-fd-state"] === state,
      );
    const read = (settings: FactoryProjectSettings | null, error: string | null) => {
      world.settings = settings;
      world.error = error;
      world.refresh.mockClear();
    };

    it("shows a failed read as the shared failure, whose Retry reads the settings again", () => {
      read(null, "The server refused.");
      try {
        const renderer = render();
        const [failure] = fdStates(renderer, "failure");
        expect(failure).toBeDefined();
        const text = (node: ReactTestInstance): string =>
          node.children.map((child) => (typeof child === "string" ? child : text(child))).join("");
        const retry = failure!.find((node) => node.type === "button" && text(node) === "Retry");
        act(() => retry.props.onClick());
        expect(world.refresh).toHaveBeenCalledTimes(1);
        expect(textOf(renderer)).toContain("The server refused.");
      } finally {
        read(SETTINGS, null);
      }
    });

    it("draws the load as a section skeleton, not loading text", () => {
      read(null, null);
      try {
        const renderer = render();
        expect(fdStates(renderer, "section-loading")).toHaveLength(1);
        expect(renderer.root.findAll((node) => node.type === "p")).toHaveLength(0);
      } finally {
        read(SETTINGS, null);
      }
    });
  });
});
