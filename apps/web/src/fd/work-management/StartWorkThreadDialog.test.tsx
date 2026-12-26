import { createElement, isValidElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  onOpenChange: vi.fn(),
  features: new Set<string>(),
  // The project's resolved settings; null leaves the project unknown.
  settings: null as null | object,
  providers: [] as ReadonlyArray<object>,
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mSource,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../../components/ui/checkbox", () => ({
  Checkbox: (props: object) => createElement("input", { ...props, type: "checkbox" }),
}));
vi.mock("../../components/ui/dialog", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Dialog: (props: { children?: ReactNode; onOpenChange: (open: boolean) => void }) =>
      createElement("dialog", props),
    DialogDescription: passthrough,
    DialogFooter: passthrough,
    DialogHeader: passthrough,
    DialogPanel: passthrough,
    DialogPopup: passthrough,
    DialogTitle: passthrough,
  };
});
vi.mock("../../components/ui/select", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null;
  return {
    Select: (props: { children?: ReactNode }) => createElement("fieldset", props),
    SelectItem: passthrough,
    SelectPopup: passthrough,
    SelectTrigger: passthrough,
    SelectValue: passthrough,
  };
});
vi.mock("../../components/ui/textarea", () => ({ Textarea: () => null }));
vi.mock("../../components/ui/toggle-group", () => ({
  Toggle: ({ value, children }: { value: string; children?: ReactNode }) =>
    createElement("span", { "data-toggle": value }, children),
  ToggleGroup: (props: object) => createElement("div", props),
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => (mocks.settings === null ? [] : [{ environmentId: "env-a", id: "project-a" }]),
  useServerConfigs: () =>
    mocks.settings === null ? new Map() : new Map([["env-a", { settings: mocks.settings }]]),
}));
vi.mock("@t3tools/shared/projectSettings", () => ({
  resolveProjectSettings: (settings: object) => ({ settings }),
}));
vi.mock("../../state/environments", () => ({
  useEnvironmentProviders: () => new Map([["env-a", mocks.providers]]),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.start }));
vi.mock("./shared", () => ({ workCommandError: () => "failed" }));
vi.mock("./state", () => ({
  useWorkSupport: () => new Map([["env-a", { features: mocks.features }]]),
  useWorkWritable: () => true,
  workCommands: { startThread: "start-thread" },
}));

import { type StartWorkThreadAction, StartWorkThreadDialog } from "./StartWorkThreadDialog";

const target = {
  environmentId: EnvironmentId.make("env-a"),
  projectId: ProjectId.make("project-a"),
  item: {
    ref: {
      sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
      itemId: WorkItemId.make("fd-aaaaaa"),
    },
    kind: "markdown" as const,
    key: "fd-aaaaaa",
    title: "An item",
  },
  openThreadId: null,
};

// An action, like Factory's Deliver, whose run never settles.
const Deliver: StartWorkThreadAction = ({ disabled, run, children }) =>
  children({
    fields: createElement("p", { "data-testid": "deliver-fields" }, "Factory fields"),
    primary: createElement(
      "button",
      { "data-testid": "deliver", disabled, onClick: () => void run(() => new Promise(() => {})) },
      "Deliver",
    ),
  });
// An action, like Factory's for an item it cannot deliver, that offers nothing.
const Nothing: StartWorkThreadAction = ({ children }) => children(null);

let views: Array<ReactTestRenderer> = [];
const render = async (
  action: StartWorkThreadAction = Deliver,
  item: Partial<(typeof target)["item"]> & {
    readonly nativeType?: { readonly id: string; readonly name: string };
    readonly children?: ReadonlyArray<unknown>;
  } = {},
) => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <StartWorkThreadDialog
        target={{ ...target, item: { ...target.item, ...item } }}
        action={action}
        onOpenChange={mocks.onOpenChange}
      />,
    );
  });
  views.push(view);
  return view;
};
const labelOf = (children: unknown): unknown =>
  isValidElement<{ children?: unknown }>(children) ? labelOf(children.props.children) : children;
const button = (view: ReactTestRenderer, label: string) =>
  view.root
    .findAllByType("button")
    .find((node) => labelOf(node.props.children) === label || node.children.includes(label));
const click = (node: ReactTestInstance) =>
  act(async () => {
    node.props.onClick();
  });
const pathControl = (view: ReactTestRenderer) =>
  view.root.findAllByProps({ "aria-label": "Start choice" }).find((node) => node.type === "div");
const choosePath = (view: ReactTestRenderer, path: "breakdown" | "deliver" | "thread") =>
  act(async () => {
    pathControl(view)!.props.onValueChange([path]);
  });
const offeredChoices = (view: ReactTestRenderer) =>
  pathControl(view)
    ?.findAllByType("span")
    .map((node) => node.props["data-toggle"]);
const planFirst = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "input" && node.props["aria-label"] === "Plan first");
const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
  mocks.features.clear();
  mocks.settings = null;
  mocks.providers = [];
  vi.resetAllMocks();
});

describe("starting an item another way", () => {
  it("leaves the Start thread label alone while holding every control", async () => {
    const view = await render();
    await click(view.root.findByProps({ "data-testid": "deliver" }));

    expect(view.root.findByProps({ "data-testid": "deliver" }).props.disabled).toBe(true);
    expect(button(view, "Cancel")?.props.disabled).toBe(true);
    expect(pathControl(view)?.props.disabled).toBe(true);
    view.root.findByType("dialog").props.onOpenChange(false);
    expect(mocks.onOpenChange).not.toHaveBeenCalled();
    await choosePath(view, "thread");
    expect(button(view, "Starting…")).toBeUndefined();
    expect(button(view, "Start thread")?.props.disabled).toBe(true);
  });

  it("says Starting… on the thread button while the thread starts", async () => {
    mocks.start.mockReturnValue(new Promise(() => {}));
    const view = await render();
    await choosePath(view, "thread");
    await click(button(view, "Start thread")!);

    expect(button(view, "Starting…")?.props.disabled).toBe(true);
    expect(pathControl(view)?.props.disabled).toBe(true);
    await choosePath(view, "deliver");
    expect(view.root.findByProps({ "data-testid": "deliver" }).props.disabled).toBe(true);
  });
});

describe("choosing a path", () => {
  it("opens on the action's path with its primary and no Start thread", async () => {
    const view = await render();

    expect(pathControl(view)?.props.value).toEqual(["deliver"]);
    expect(view.root.findAllByProps({ "data-testid": "deliver" })).toHaveLength(1);
    expect(view.root.findAllByProps({ "data-testid": "deliver-fields" })).toHaveLength(1);
    expect(button(view, "Start thread")).toBeUndefined();
  });

  it("shows Start thread and not the action's primary on the thread path", async () => {
    const view = await render();
    await choosePath(view, "thread");

    expect(pathControl(view)?.props.value).toEqual(["thread"]);
    expect(button(view, "Start thread")?.props.disabled).toBe(false);
    expect(view.root.findAllByProps({ "data-testid": "deliver" })).toHaveLength(0);
    expect(view.root.findAllByProps({ "data-testid": "deliver-fields" })).toHaveLength(0);
  });

  it("gives the thread form and no path control when the action offers nothing", async () => {
    const view = await render(Nothing);

    expect(pathControl(view)).toBeUndefined();
    expect(button(view, "Start thread")?.props.disabled).toBe(false);
  });
});

describe("the three choices", () => {
  const epic = { nativeType: { id: "10000", name: "Epic" } };
  const workspaceControl = (view: ReactTestRenderer) =>
    view.root.findAllByProps({ "aria-label": "Workspace" });

  it("offers Break down, Deliver and Thread in that order, and no Scope", async () => {
    mocks.features.add("threads.breakdown");
    const view = await render();

    expect(offeredChoices(view)).toEqual(["breakdown", "deliver", "thread"]);
    expect(view.root.findAll((node) => node.props["data-toggle"] === "scope")).toHaveLength(0);
    expect(view.root.findAll((node) => node.children.includes("Scope"))).toHaveLength(0);
  });

  it("opens an epic on Break down, in the project checkout only", async () => {
    mocks.features.add("threads.breakdown");
    mocks.start.mockReturnValue(new Promise(() => {}));
    const view = await render(Deliver, epic);

    expect(pathControl(view)?.props.value).toEqual(["breakdown"]);
    expect(workspaceControl(view)).toHaveLength(0);
    expect(planFirst(view)).toHaveLength(0);
    expect(
      view.root.findAll(
        (node) =>
          node.type === "p" &&
          node.children.includes(
            "Propose child items to review; nothing is created until you choose.",
          ),
      ),
    ).toHaveLength(1);

    await click(button(view, "Start thread")!);
    expect(mocks.start.mock.calls[0]?.[0].input).toMatchObject({
      mode: "breakdown",
      workspaceStrategy: { type: "root" },
    });
  });

  it("opens an item with children on Break down", async () => {
    mocks.features.add("threads.breakdown");
    const view = await render(Deliver, { children: [{ id: "child" }] });

    expect(pathControl(view)?.props.value).toEqual(["breakdown"]);
  });

  it("opens on Thread where nothing is delivered, and an epic there skips a missing Break down", async () => {
    const view = await render(Nothing, epic);

    expect(pathControl(view)).toBeUndefined();
    expect(planFirst(view)).toHaveLength(1);
    expect(workspaceControl(view).length).toBeGreaterThan(0);
  });

  it("starts Implement without Plan first and Plan with it", async () => {
    mocks.start.mockReturnValue(new Promise(() => {}));
    const view = await render(Nothing);
    await click(button(view, "Start thread")!);
    expect(mocks.start.mock.calls[0]?.[0].input).toMatchObject({ mode: "implement" });

    const next = await render(Nothing);
    await act(async () => {
      planFirst(next)[0]!.props.onCheckedChange(true);
    });
    await click(button(next, "Start thread")!);
    expect(mocks.start.mock.calls[1]?.[0].input).toMatchObject({ mode: "plan" });
  });

  it("shows no model picker and no model line where the project is not known yet", async () => {
    const view = await render(Nothing);

    expect(view.root.findAllByProps({ "data-testid": "start-model-line" })).toHaveLength(0);
    expect(view.root.findAllByType("fieldset")).toHaveLength(0);
  });

  it("shows the model picker and no model line where the project has no default", async () => {
    mocks.settings = {
      providerInstances: {},
      projectSettingsOverrides: {},
      defaultModelSelection: null,
      defaultThreadEnvMode: "local",
    };
    const view = await render(Nothing);

    expect(view.root.findAllByProps({ "data-testid": "start-model-line" })).toHaveLength(0);
    expect(view.root.findAllByProps({ "aria-label": "Thread model" }).length).toBeGreaterThan(0);
  });
});

describe("the model line", () => {
  const defaultSettings = () => ({
    providerInstances: {},
    projectSettingsOverrides: {
      "project-a": {
        providerInstances: { "work-claude": { enabled: true }, "work-other": { enabled: false } },
      },
    },
    defaultModelSelection: { instanceId: "work-claude", model: "claude-opus" },
    defaultThreadEnvMode: "local",
  });
  const provider = (instanceId: string, displayName: string, models: Array<object>) => ({
    instanceId,
    driver: "claudeAgent",
    displayName,
    availability: "available",
    enabled: true,
    models,
  });
  const withDefault = () => {
    mocks.settings = defaultSettings();
    mocks.providers = [
      provider("work-claude", "Work Claude", [
        { slug: "claude-opus", name: "Opus" },
        { slug: "claude-haiku", name: "Haiku" },
      ]),
      // The project turns this provider off, so its models are not offered.
      provider("work-other", "Other", [{ slug: "other-model", name: "Other model" }]),
    ];
  };
  const picker = (view: ReactTestRenderer) => view.root.findAllByType("fieldset");
  const offered = (view: ReactTestRenderer) =>
    picker(view)[0]!
      .findAll((node) => typeof node.type === "function" && node.props.value !== undefined)
      .map((node) => node.props.value as string);
  const line = (view: ReactTestRenderer) =>
    view.root.findAllByProps({ "data-testid": "start-model-line" }).map(textOf);
  const pick = (view: ReactTestRenderer, model: string) =>
    act(async () => {
      picker(view)[0]!.props.onValueChange(JSON.stringify(["work-claude", model]));
    });

  it("holds the model picker, set to the project's default model", async () => {
    withDefault();
    const view = await render(Nothing);

    expect(picker(view)).toHaveLength(1);
    expect(picker(view)[0]!.props.value).toBe(JSON.stringify(["work-claude", "claude-opus"]));
    expect(view.root.findAllByProps({ "aria-label": "Thread model" }).length).toBeGreaterThan(0);
    expect(offered(view)).toEqual([
      JSON.stringify(["work-claude", "claude-opus"]),
      JSON.stringify(["work-claude", "claude-haiku"]),
    ]);
    expect(line(view)).toEqual(["Runs on Work Claude · Opus, the project's default model."]);
  });

  it("sends a picked model for this start alone and leaves the project settings alone", async () => {
    withDefault();
    const before = structuredClone(mocks.settings);
    mocks.start.mockReturnValue(new Promise(() => {}));
    const view = await render(Nothing);
    await pick(view, "claude-haiku");

    expect(picker(view)[0]!.props.value).toBe(JSON.stringify(["work-claude", "claude-haiku"]));
    expect(line(view)).toEqual(["Runs on Work Claude · Haiku."]);
    await click(button(view, "Start thread")!);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.start.mock.calls[0]?.[0].input.modelSelection).toEqual({
      instanceId: "work-claude",
      model: "claude-haiku",
    });
    expect(mocks.settings).toEqual(before);
  });

  it("starts Break down and Plan first on the picked model too", async () => {
    mocks.features.add("threads.breakdown");
    withDefault();
    mocks.start.mockReturnValue(new Promise(() => {}));
    const view = await render(Nothing, { nativeType: { id: "10000", name: "Epic" } });
    await pick(view, "claude-haiku");
    await click(button(view, "Start thread")!);
    expect(mocks.start.mock.calls[0]?.[0].input).toMatchObject({
      mode: "breakdown",
      modelSelection: { instanceId: "work-claude", model: "claude-haiku" },
    });

    const next = await render(Nothing);
    await act(async () => {
      planFirst(next)[0]!.props.onCheckedChange(true);
    });
    await pick(next, "claude-haiku");
    await click(button(next, "Start thread")!);
    expect(mocks.start.mock.calls[1]?.[0].input).toMatchObject({
      mode: "plan",
      modelSelection: { instanceId: "work-claude", model: "claude-haiku" },
    });
  });

  it("sends no model when the line is left alone, as before", async () => {
    withDefault();
    mocks.start.mockReturnValue(new Promise(() => {}));
    const view = await render(Nothing);
    await click(button(view, "Start thread")!);

    expect(mocks.start.mock.calls[0]?.[0].input).not.toHaveProperty("modelSelection");
  });

  it("shows the picker on Break down and Thread but not on Deliver", async () => {
    mocks.features.add("threads.breakdown");
    withDefault();
    const view = await render(Deliver);
    expect(pathControl(view)?.props.value).toEqual(["deliver"]);
    expect(picker(view)).toHaveLength(0);

    await choosePath(view, "breakdown");
    expect(picker(view)).toHaveLength(1);
    await choosePath(view, "thread");
    expect(picker(view)).toHaveLength(1);
    await choosePath(view, "deliver");
    expect(picker(view)).toHaveLength(0);
  });

  it("resets the pick when the dialog opens for another item", async () => {
    withDefault();
    const view = await render(Nothing);
    await pick(view, "claude-haiku");
    await act(async () => {
      view.update(
        <StartWorkThreadDialog
          target={{ ...target, item: { ...target.item, key: "fd-bbbbbb", title: "Another" } }}
          action={Nothing}
          onOpenChange={mocks.onOpenChange}
        />,
      );
    });

    expect(picker(view)[0]!.props.value).toBe(JSON.stringify(["work-claude", "claude-opus"]));
    expect(line(view)).toEqual(["Runs on Work Claude · Opus, the project's default model."]);
  });
});
