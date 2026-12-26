/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  start: vi.fn(),
  features: new Set<string>(),
  item: {} as Record<string, unknown>,
  // The project's resolved settings; null leaves the project unknown.
  settings: null as null | object,
  providers: null as null | ReadonlyArray<object>,
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: vi.fn() }),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => world.providers }));
vi.mock("@t3tools/shared/projectSettings", () => ({
  resolveProjectSettings: (settings: object) => ({ settings }),
}));
vi.mock("@t3tools/client-runtime/fd/multirepo", () => ({ usesSharedCheckouts: () => false }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppTextInput: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button aria-label={label} disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: ({
    label,
    description,
    selected,
    onPress,
  }: {
    label: string;
    description?: string;
    selected: boolean;
    onPress: () => void;
  }) => (
    <button role="radio" aria-label={label} aria-checked={selected} onClick={onPress}>
      {description}
    </button>
  ),
}));
vi.mock("../../components/ui/ListRowLayout", () => ({ ListRowLayout: () => null }));
vi.mock("../../components/ui/ListToggleRow", () => ({
  ListToggleRow: ({
    label,
    value,
    onValueChange,
  }: {
    label: string;
    value: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      role="switch"
      aria-label={label}
      aria-checked={value}
      onClick={() => onValueChange(!value)}
    />
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({
    title,
    footer,
    children,
  }: {
    title?: string;
    footer?: string;
    children?: ReactNode;
  }) => (
    <section aria-label={title}>
      {children}
      {footer === undefined ? null : <small>{footer}</small>}
    </section>
  ),
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    actions,
    onPressAction,
    children,
  }: {
    actions: ReadonlyArray<{ id: string; title: string; state: "on" | "off" }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    children?: ReactNode;
  }) => (
    <div>
      {children}
      {actions.map((action) => (
        <button
          key={action.id}
          role="menuitemradio"
          aria-label={action.title}
          aria-checked={action.state === "on"}
          onClick={() => onPressAction({ nativeEvent: { event: action.id } })}
        />
      ))}
    </div>
  ),
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p role="status">{message}</p>,
}));
vi.mock("../../state/entities", () => ({
  useProject: () => (world.settings === null ? null : { id: "project-a" }),
  useServerConfigs: () =>
    world.settings === null ? new Map() : new Map([[environmentId, { settings: world.settings }]]),
  useThreadShells: () => [],
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { providersValueAtom: () => null },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => world.start }));
vi.mock("./shared", () => ({
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Rows: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  WorkSheet: ({ footer, children }: { footer?: ReactNode; children?: ReactNode }) => (
    <div>
      {children}
      <footer>{footer}</footer>
    </div>
  ),
}));
vi.mock("./state", () => ({
  useWorkItem: () => ({
    item: { ...item, ...world.item },
    query: { error: null, refresh: vi.fn() },
  }),
  useWorkSupport: () => new Map([[environmentId, { features: world.features }]]),
  useWorkWritable: () => true,
  workCommands: { startThread: "start-thread" },
}));
vi.mock("./useOpenWorkThread", () => ({ useOpenWorkThread: () => vi.fn() }));

import { type WorkStartAction, WorkStartSheet } from "./WorkStartSheet";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const item = {
  ref: {
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    itemId: WorkItemId.make("fd-aaaaaa"),
  },
  kind: "markdown" as const,
  key: "fd-aaaaaa",
  title: "An epic",
  links: [],
};

let root: Root;
let container: HTMLElement;

// An action, like Factory's Deliver, that offers its own body.
const Deliver: WorkStartAction = ({ children }) =>
  children(<p data-testid="deliver">Deliver body</p>);

const render = (startAction?: WorkStartAction) =>
  act(() =>
    root.render(
      <WorkStartSheet
        {...({ route: { params: { environmentId, projectId } } } as Parameters<
          typeof WorkStartSheet
        >[0])}
        startAction={startAction}
      />,
    ),
  );
const modes = () =>
  [...container.querySelectorAll<HTMLButtonElement>("button[role='radio']")]
    .map((row) => row.getAttribute("aria-label"))
    .filter((label) => label !== "Project checkout" && label !== "New worktree");
const chosen = () =>
  container
    .querySelector(
      "button[role='radio'][aria-checked='true']:not([aria-label='Project checkout']):not([aria-label='New worktree'])",
    )
    ?.getAttribute("aria-label");
const planFirst = () =>
  container.querySelector<HTMLButtonElement>("button[aria-label='Plan first']");
const press = (label: string) =>
  act(async () => {
    container.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`)!.click();
  });
const workspaceSection = () => container.querySelector("section[aria-label='Where it works']");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.features.clear();
  world.item = {};
  world.settings = null;
  world.providers = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the Start sheet's choices", () => {
  const epic = { nativeType: { id: "10000", name: "Epic" } };

  it("offers Break down, Deliver and Thread in that order, and no Scope", () => {
    world.features.add("threads.breakdown");
    render(Deliver);

    expect(modes()).toEqual(["Break down", "Deliver", "Thread"]);
    expect(container.querySelector("button[aria-label='Scope']")).toBeNull();
  });

  it("opens an epic on Break down, in the project checkout only", async () => {
    world.features.add("threads.breakdown");
    world.item = epic;
    world.start.mockReturnValue(new Promise(() => {}));
    render(Deliver);

    expect(chosen()).toBe("Break down");
    expect(container.querySelector("button[aria-label='Break down']")?.textContent).toBe(
      "Propose child items to review; nothing is created until you choose.",
    );
    expect(workspaceSection()).toBeNull();
    expect(planFirst()).toBeNull();

    await press("Start thread");
    expect(world.start.mock.calls[0]?.[0].input).toMatchObject({
      mode: "breakdown",
      workspaceStrategy: { type: "root" },
    });
  });

  it("opens an item with children on Break down", () => {
    world.features.add("threads.breakdown");
    world.item = { children: [{ id: "child" }] };
    render(Deliver);

    expect(chosen()).toBe("Break down");
  });

  it("opens a story on Deliver, with the action's body and no Start thread", () => {
    world.features.add("threads.breakdown");
    render(Deliver);

    expect(chosen()).toBe("Deliver");
    expect(container.querySelector("[data-testid='deliver']")).not.toBeNull();
    expect(container.querySelector("button[aria-label='Start thread']")).toBeNull();
  });

  it("opens on Thread where nothing is delivered and the server lacks Break down", () => {
    world.item = epic;
    render();

    expect(modes()).toEqual([]);
    expect(planFirst()).not.toBeNull();
    expect(workspaceSection()).not.toBeNull();
  });

  it("starts an Implement thread without Plan first", async () => {
    world.start.mockReturnValue(new Promise(() => {}));
    render();
    await press("Start thread");
    expect(world.start.mock.calls[0]?.[0].input).toMatchObject({ mode: "implement" });
  });

  it("starts a Plan thread with Plan first", async () => {
    world.start.mockReturnValue(new Promise(() => {}));
    render();
    await act(async () => planFirst()!.click());
    expect(planFirst()?.getAttribute("aria-checked")).toBe("true");
    await press("Start thread");
    expect(world.start.mock.calls[0]?.[0].input).toMatchObject({ mode: "plan" });
  });
});

describe("the Start sheet's model line", () => {
  const provider = (instanceId: string, displayName: string, models: Array<object>) => ({
    instanceId,
    driver: "claudeAgent",
    displayName,
    availability: "available",
    enabled: true,
    models,
  });
  const withDefault = () => {
    world.settings = {
      providerInstances: {},
      projectSettingsOverrides: {
        "project-a": {
          providerInstances: { "work-claude": { enabled: true }, "work-other": { enabled: false } },
        },
      },
      defaultModelSelection: { instanceId: "work-claude", model: "claude-opus" },
      defaultThreadEnvMode: "local",
    };
    world.providers = [
      provider("work-claude", "Work Claude", [
        { slug: "claude-opus", name: "Opus" },
        { slug: "claude-haiku", name: "Haiku" },
      ]),
      // The project turns this provider off, so its models are not offered.
      provider("work-other", "Other", [{ slug: "other-model", name: "Other model" }]),
    ];
  };
  const modelSection = () => container.querySelector("section[aria-label='Model']");
  const modelChoices = () =>
    [...container.querySelectorAll<HTMLButtonElement>("button[role='menuitemradio']")].map(
      (row) => [row.getAttribute("aria-label"), row.getAttribute("aria-checked")],
    );
  const line = () => modelSection()?.querySelector("small")?.textContent;

  it("holds the model picker, set to the project's default model", () => {
    withDefault();
    render();

    expect(modelSection()).not.toBeNull();
    expect(modelChoices()).toEqual([
      ["Work Claude · Opus", "true"],
      ["Work Claude · Haiku", "false"],
    ]);
    expect(line()).toBe("Runs on Work Claude · Opus, the project's default model.");
  });

  it("sends a picked model for this start alone and leaves the project settings alone", async () => {
    withDefault();
    const before = structuredClone(world.settings);
    world.start.mockReturnValue(new Promise(() => {}));
    render();
    await press("Work Claude · Haiku");

    expect(modelChoices()).toEqual([
      ["Work Claude · Opus", "false"],
      ["Work Claude · Haiku", "true"],
    ]);
    expect(line()).toBe("Runs on Work Claude · Haiku.");
    await press("Start thread");
    expect(world.start).toHaveBeenCalledTimes(1);
    expect(world.start.mock.calls[0]?.[0].input.modelSelection).toEqual({
      instanceId: "work-claude",
      model: "claude-haiku",
    });
    expect(world.settings).toEqual(before);
  });

  it("starts Break down on the picked model too", async () => {
    world.features.add("threads.breakdown");
    world.item = { nativeType: { id: "10000", name: "Epic" } };
    withDefault();
    world.start.mockReturnValue(new Promise(() => {}));
    render(Deliver);
    await press("Work Claude · Haiku");
    await press("Start thread");

    expect(world.start.mock.calls[0]?.[0].input).toMatchObject({
      mode: "breakdown",
      modelSelection: { instanceId: "work-claude", model: "claude-haiku" },
    });
  });

  it("sends no model when the line is left alone, as before", async () => {
    withDefault();
    world.start.mockReturnValue(new Promise(() => {}));
    render();
    await press("Start thread");

    expect(world.start.mock.calls[0]?.[0].input).not.toHaveProperty("modelSelection");
  });

  it("shows the picker on Break down and Thread but not on Deliver", async () => {
    world.features.add("threads.breakdown");
    withDefault();
    render(Deliver);
    expect(chosen()).toBe("Deliver");
    expect(modelSection()).toBeNull();

    await press("Break down");
    expect(modelSection()).not.toBeNull();
    await press("Thread");
    expect(modelSection()).not.toBeNull();
    await press("Deliver");
    expect(modelSection()).toBeNull();
  });
});
