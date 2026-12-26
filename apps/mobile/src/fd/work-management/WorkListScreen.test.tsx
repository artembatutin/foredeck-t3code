/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { WorkPagedListInput } from "@t3tools/client-runtime/fd/work-management";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

const world = vi.hoisted(() => ({
  navigate: vi.fn(),
  savePreferences: vi.fn(),
  preferences: { assignedToMe: false } as { view?: string; assignedToMe: boolean },
  pagedList: vi.fn(),
  /** The Work features env-a advertises. */
  features: new Set<string>(),
  /** The source kinds env-a advertises. */
  sourceKinds: new Set<string>(),
  sourcesWritable: false,
  /** Whether items may be created. */
  itemsWritable: false,
  saveSource: vi.fn(),
  projects: [{ environmentId: "env-a", id: "project-a", title: "Project", isScratch: false }],
  sources: [] as Array<{
    sourceId: string;
    kind: string;
    label: string;
    capabilities: { people: boolean; create: boolean };
    health: { status: string };
  }>,
  items: [] as Array<{
    ref: { sourceId: string; itemId: string };
    key: string;
    title: string;
    status: string;
    blocked: boolean;
    blockedBy: string[];
    labels: string[];
    updatedAt: null;
    priority: null;
    assignee: { id: string; label: string };
    held?: { outcome: string; ended: string };
  }>,
}));
const { Button } = vi.hoisted(() => ({
  Button: ({
    children,
    accessibilityLabel,
    accessibilityState,
    label,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel?: string;
    accessibilityState?: { expanded?: boolean };
    label?: string;
    onPress?: () => void;
  }) => (
    <button
      aria-label={accessibilityLabel ?? label}
      aria-expanded={accessibilityState?.expanded}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: Button,
  useWindowDimensions: () => ({ width: 390 }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (value: unknown) => (Array.isArray(value) || value instanceof Map ? value : []),
  useAtomRefresh: () => () => undefined,
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: world.navigate }),
  useFocusEffect: () => undefined,
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: ({
    data,
    renderItem,
  }: {
    data: ReadonlyArray<{ key: string }>;
    renderItem: (props: { item: { key: string } }) => ReactNode;
  }) => (
    <div aria-label="Work items">
      {data.map((item) => (
        <div key={item.key}>{renderItem({ item })}</div>
      ))}
    </div>
  ),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: ({ accessibilityLabel }: { accessibilityLabel?: string }) => (
    <span data-loading={accessibilityLabel} />
  ),
}));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onInput={(event) => onChangeText(event.currentTarget.value)}
      readOnly
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({ Button }));
vi.mock("../../components/ui/Chip", () => ({ Chip: Button }));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: (props: {
    title: string;
    action?: ReactNode;
    actionLabel?: string;
    onAction?: () => void;
  }) => (
    <div aria-label="Empty state">
      <span>{props.title}</span>
      {props.action ??
        (props.actionLabel && props.onAction ? (
          <Button label={props.actionLabel} onPress={props.onAction} />
        ) : null)}
    </div>
  ),
}));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../features/layout/workspace/ListFilterMenu", () => ({
  ListFilterMenu: ({
    accessibilityLabel,
    actions,
    onSelect,
  }: {
    accessibilityLabel: string;
    actions: ReadonlyArray<{ id: string; title: string; state?: string }>;
    onSelect: (id: string) => void;
  }) => (
    <select
      aria-label={accessibilityLabel}
      value={actions.find((action) => action.state === "on")?.id ?? ""}
      onChange={(event) => onSelect(event.currentTarget.value)}
    >
      <option value="" />
      {actions.map((action) => (
        <option key={action.id} value={action.id}>
          {action.title}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../state/entities", () => ({
  useProjects: () => world.projects,
  useThreadShells: () => [],
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (data: unknown) => ({ data, refresh: () => undefined, error: null }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) =>
    command === "saveSource" ? world.saveSource : () => undefined,
}));
vi.mock("./preferences", () => ({
  loadWorkListPreferences: () => world.preferences,
  saveWorkListPreferences: world.savePreferences,
}));
// Status marks draw through react-native-svg, which these tests do not load.
vi.mock("./WorkStatusMark", () => ({
  WorkStatusMark: () => null,
  useWorkStatusWorkflows: () => new Map(),
}));
vi.mock("./shared", () => ({
  WorkRepairNotice: () => null,
  workCommandError: (result: { cause: string }) => result.cause,
  STATUS_LABELS: { todo: "To do", in_progress: "In progress", done: "Done" },
}));
vi.mock("./state", () => ({
  useWorkSupport: () =>
    new Map([["env-a", { features: world.features, sourceKinds: world.sourceKinds }]]),
  useReadableWorkEnvironments: () => ["env-a"],
  useWorkWritable: (_: unknown, command: string) =>
    command === "saveSource" ? world.sourcesWritable : world.itemsWritable,
  useWorkShellsKnown: () => true,
  workCommands: { refresh: "refresh", createItem: "create", saveSource: "saveSource" },
  workEnvironment: {
    sources: () => ({ sources: world.sources }),
    links: () => ({ links: [] }),
    pagedList: world.pagedList,
    breakdownProposals: () => new Map(),
  },
}));
import { WorkListScreen } from "./WorkListScreen";

let root: Root;
let container: HTMLDivElement;
const source = (sourceId: string, kind: string, people: boolean) => ({
  sourceId,
  kind,
  label: sourceId,
  capabilities: { people, create: false },
  health: { status: "ok" },
});
const row = (id: string, sourceId: string, labels: string[], assignee = "me") => ({
  ref: { sourceId, itemId: id },
  key: id,
  title: id,
  status: "todo",
  blocked: false,
  blockedBy: [] as string[],
  labels,
  updatedAt: null,
  priority: null,
  assignee: { id: assignee, label: assignee },
});
const texts = () => container.querySelector('[aria-label="Work items"]')?.textContent;
const press = (label: string) =>
  act(() =>
    (container.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement).click(),
  );
const change = (label: string, value: string) =>
  act(() => {
    const input = container.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(
      new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }),
    );
  });
const render = () =>
  act(() =>
    root.render(
      <WorkListScreen
        route={{
          params: {
            environmentId: EnvironmentId.make("env-a"),
            projectId: ProjectId.make("project-a"),
          },
        }}
      />,
    ),
  );
beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  world.preferences = { assignedToMe: false };
  world.features = new Set(["sources", "items.unknown-status"]);
  world.sourceKinds = new Set(["markdown", "github"]);
  world.sourcesWritable = true;
  world.itemsWritable = false;
  world.saveSource.mockResolvedValue({ _tag: "Success", value: {} });
  world.sources = [source("remote", "github", true), source("local", "markdown", false)];
  world.items = [
    row("mine-auth", "remote", ["auth"]),
    row("theirs-auth", "remote", ["auth"], "someone"),
    row("mine-ui", "remote", ["ui"]),
    row("local-auth", "local", ["auth"]),
  ];
  world.pagedList.mockImplementation((input: WorkPagedListInput) =>
    input.sources.map((source) => ({
      sourceId: source.sourceId,
      pages: {
        items: world.items.filter(
          (item) =>
            item.ref.sourceId === source.sourceId &&
            (input.statuses === undefined ||
              input.statuses.some((status) => status === item.status)) &&
            (input.labels ?? []).every((label) => item.labels.includes(label)) &&
            (input.assignee !== "me" || item.assignee.id === "me"),
        ),
        waiting: false,
        nextCursor: null,
        failed: false,
        updatedAt: 1,
        total: null,
      },
    })),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("mobile Work filters", () => {
  it("combines labels and assigned-to-me, excludes unsupported sources and resets both", () => {
    render();
    expect(texts()).toContain("local-auth");
    change("Filter by labels", "\u0000other");
    change("Label to filter by", " auth, auth ");
    press("Apply label");
    expect(texts()).not.toContain("mine-ui");
    expect(texts()).toContain("theirs-auth");
    change("Filter by assignee", "me");
    expect(texts()).toContain("mine-auth");
    expect(texts()).not.toContain("theirs-auth");
    expect(texts()).not.toContain("local-auth");
    expect(world.pagedList.mock.lastCall?.[0]).toMatchObject({
      labels: ["auth"],
      assignee: "me",
      pageCount: 1,
    });
    expect(world.savePreferences).toHaveBeenLastCalledWith({ assignedToMe: true });
    press("Clear filters");
    expect(texts()).toContain("mine-ui");
    expect(texts()).toContain("theirs-auth");
    expect(texts()).toContain("local-auth");
  });

  it("hides assignment when the source cannot identify the signed-in owner", () => {
    world.sources = [source("local", "markdown", false)];
    render();
    expect(container.querySelector('[aria-label="Filter by assignee"]')).toBeNull();
    change("Filter by labels", "auth");
    expect(texts()).toContain("local-auth");
    expect(texts()).not.toContain("mine-ui");
    expect(world.pagedList.mock.lastCall?.[0].assignee).toBeUndefined();
  });

  it("reads one source when the owner picks it, and every source again on All sources", () => {
    render();
    change("Filter by source", "local");
    expect(texts()).toContain("local-auth");
    expect(texts()).not.toContain("mine-ui");
    expect(world.pagedList.mock.lastCall?.[0].sources).toEqual([
      { sourceId: "local", kind: "markdown" },
    ]);
    change("Filter by source", "\u0000all");
    expect(texts()).toContain("mine-ui");
  });
});

describe("a mobile Work row another item holds", () => {
  it("says what it waits on instead of Blocked, in its text and its name", () => {
    world.items = [
      row("mine-auth", "remote", ["auth"]),
      { ...row("mine-held", "remote", ["auth"]), blocked: true, blockedBy: ["mine-auth"] },
    ];
    render();
    expect(texts()).toContain("waits on mine-auth");
    expect(texts()).not.toContain("Blocked");
    const held = container.querySelector('button[aria-label^="mine-held"]');
    expect(held?.getAttribute("aria-label")).toContain("waits on mine-auth");
    expect(held?.getAttribute("aria-label")).not.toContain("blocked");
  });
});

describe("mobile Work statuses", () => {
  it.each([
    ["a server that takes the unknown-status filter", true, ["todo", "in_progress", "unknown"]],
    ["an older server, which would refuse it", false, ["todo", "in_progress"]],
  ])("asks %s for the open statuses", (_, advertised, statuses) => {
    world.features = new Set(advertised ? ["sources", "items.unknown-status"] : ["sources"]);
    render();
    expect(world.pagedList.mock.lastCall?.[0].statuses).toEqual(statuses);
  });
});

describe("mobile Work without sources", () => {
  const emptyText = () => container.querySelector('[aria-label="Empty state"]')?.textContent;

  beforeEach(() => {
    world.sources = [];
  });

  it("adds the default Markdown source in one tap and keeps the settings link", async () => {
    render();
    expect(emptyText()).toContain("Track this project's work");
    await act(async () => press("Use .foredeck/work"));
    expect(world.saveSource).toHaveBeenCalledWith({
      environmentId: "env-a",
      input: {
        projectId: "project-a",
        label: "Tasks",
        config: { kind: "markdown", directory: ".foredeck/work", autoStart: true },
      },
    });
    press("Open project settings");
    expect(world.navigate).toHaveBeenCalledWith("SettingsProjectOverview");
  });

  it("shows why the source could not be added and keeps both buttons", async () => {
    world.saveSource.mockResolvedValue({
      _tag: "Failure",
      cause: "The folder is outside the project.",
    });
    render();
    await act(async () => press("Use .foredeck/work"));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "The folder is outside the project.",
    );
    expect(container.querySelector('button[aria-label="Use .foredeck/work"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Open project settings"]')).not.toBeNull();
  });

  it.each([
    ["without the Markdown kind", () => (world.sourceKinds = new Set(["github"]))],
    ["without the permission to change sources", () => (world.sourcesWritable = false)],
  ])("points at Settings alone %s", (_, setUp) => {
    setUp();
    render();
    expect(emptyText()).toContain("No Work sources");
    expect(container.querySelector('button[aria-label="Use .foredeck/work"]')).toBeNull();
    expect(container.querySelector('button[aria-label="Open project settings"]')).not.toBeNull();
  });
});

describe("the mobile Work list's groups", () => {
  const headers = () =>
    [...container.querySelectorAll("button[aria-expanded]")].map((button) =>
      button.getAttribute("aria-label"),
    );

  beforeEach(() => {
    world.items = [
      row("todo-item", "remote", ["auth"]),
      { ...row("working-item", "remote", ["auth"]), status: "in_progress" },
      {
        ...row("held-item", "remote", ["auth"]),
        status: "in_progress",
        held: { outcome: "finished", ended: "delivery" },
      },
      { ...row("done-item", "remote", []), status: "done" },
    ];
  });

  it("shows no view menu, and groups the list even under a stored Ready view", () => {
    world.preferences = { view: "ready", assignedToMe: false };
    render();
    expect(container.querySelector('[aria-label="Choose a view"]')).toBeNull();
    expect(headers()).toEqual(["Needs you, 1", "In progress, 1", "Not started, 1", "Done"]);
    expect(texts()).toContain("todo-item");
  });

  it("shows the list under web's headers with their counts, Done folded until tapped", () => {
    render();
    expect(headers()).toEqual(["Needs you, 1", "In progress, 1", "Not started, 1", "Done"]);
    expect(texts()).toContain("held-item");
    expect(texts()).not.toContain("done-item");
    press("Done");
    expect(world.pagedList.mock.lastCall?.[0].statuses).toEqual(["done", "cancelled"]);
    expect(headers()).toEqual(["Needs you, 1", "In progress, 1", "Not started, 1", "Done, 1"]);
    expect(texts()).toContain("done-item");
  });

  it("lists a searched or filtered list flat", () => {
    render();
    change("Filter by labels", "\u0000other");
    change("Label to filter by", "auth");
    press("Apply label");
    expect(texts()).toContain("held-item");
    expect(texts()).toContain("todo-item");
    expect(headers()).toEqual([]);
    press("Clear filters");
    expect(headers()).not.toEqual([]);
  });

  it("shows a Needs you row's state and its ask line, not the tracker's status", () => {
    const ask = "Enable GitHub Actions on the repository and add the dependency secret";
    const Signal = Object.assign(() => <span>Needs you</span>, {
      Line: ({ item }: { item: { key: string } }) =>
        item.key === "held-item" ? <span>{ask}</span> : null,
    });
    act(() =>
      root.render(
        <WorkListScreen
          route={{
            params: {
              environmentId: EnvironmentId.make("env-a"),
              projectId: ProjectId.make("project-a"),
            },
          }}
          rowSignal={Signal}
        />,
      ),
    );
    const held = container.querySelector('button[aria-label^="held-item"]');
    expect(held?.textContent).toContain(ask);
    expect(held?.textContent).not.toContain("In progress");
    expect(held?.getAttribute("aria-label")).not.toContain("In progress");
    // Out of Needs you the row keeps the tracker's status.
    const working = container.querySelector('button[aria-label^="working-item"]');
    expect(working?.textContent).toContain("In progress");
  });

  it("calls a merged delivery Merged on its row", () => {
    render();
    const held = container.querySelector('button[aria-label^="held-item"]');
    expect(held?.textContent).toContain("Merged");
    expect(held?.getAttribute("aria-label")).toContain("Merged");
    expect(held?.textContent).not.toContain("Finished, review");
  });
});

describe("a mobile Work project with nothing open", () => {
  const headers = () =>
    [...container.querySelectorAll("button[aria-expanded]")].map((button) =>
      button.getAttribute("aria-label"),
    );

  beforeEach(() => {
    world.sources = [source("local", "markdown", false)];
    world.items = [
      { ...row("shipped", "local", ["auth"]), status: "done" },
      { ...row("dropped", "local", []), status: "cancelled" },
    ];
  });

  it("says Nothing open above Done, with no New item where items cannot be created", () => {
    world.sources = [
      { ...source("local", "markdown", false), capabilities: { people: false, create: true } },
    ];
    render();
    expect(texts()).toContain("Nothing open");
    expect(headers()).toEqual(["Done"]);
    expect(container.querySelector('button[aria-label="New item"]')).toBeNull();
  });

  it("opens the create sheet from the New item beside it", () => {
    world.itemsWritable = true;
    world.sources = [
      { ...source("local", "markdown", false), capabilities: { people: false, create: true } },
    ];
    render();
    press("New item");
    expect(world.navigate).toHaveBeenCalledWith("WorkCreate", {
      environmentId: "env-a",
      projectId: "project-a",
    });
  });

  it("says nothing of it while an open item is listed", () => {
    world.items = [...world.items, row("open-one", "local", [])];
    render();
    expect(texts()).not.toContain("Nothing open");
  });

  it("says nothing open matches when the filters leave only done items", () => {
    world.items = [...world.items, row("open-one", "local", [])];
    render();
    change("Filter by labels", "\u0000other");
    change("Label to filter by", "auth");
    press("Apply label");
    expect(texts()).toContain("shipped");
    expect(texts()).not.toContain("open-one");
    expect(texts()).toContain("Nothing open matches these filters");
  });

  it("shows a loading row under Done while its first page is read", () => {
    const served = world.pagedList.getMockImplementation()!;
    world.pagedList.mockImplementation((input: WorkPagedListInput) =>
      input.statuses?.includes("done") === true
        ? input.sources.map((entry) => ({
            sourceId: entry.sourceId,
            pages: {
              items: [],
              waiting: true,
              nextCursor: null,
              failed: false,
              updatedAt: 0,
              total: null,
            },
          }))
        : served(input),
    );
    render();
    expect(container.querySelector('[data-loading="Loading work"]')).toBeNull();
    press("Done");
    expect(headers()).toEqual(["Done"]);
    expect(container.querySelector('[data-loading="Loading work"]')).not.toBeNull();
  });

  it("counts Done as part of the whole its source counted", () => {
    const served = world.pagedList.getMockImplementation()!;
    world.pagedList.mockImplementation((input: WorkPagedListInput) =>
      served(input).map((list: { sourceId: string; pages: { items: Array<unknown> } }) => ({
        ...list,
        pages: {
          ...list.pages,
          items: list.pages.items.slice(0, 1),
          nextCursor: list.pages.items.length > 1 ? "1" : null,
          total: list.pages.items.length,
        },
      })),
    );
    render();
    press("Done");
    expect(headers()).toEqual(["Done, 1 of 2"]);
  });
});
