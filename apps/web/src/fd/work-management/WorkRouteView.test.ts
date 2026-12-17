import {
  cloneElement,
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  workItemLinkTarget,
  workItemOwningProject,
  type WorkRowMetaPart,
} from "@t3tools/client-runtime/fd/work-management";
import { factoryFleet } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, type WorkPriority, WorkSourceId } from "@t3tools/contracts/fd/work-management";

type TestItem = {
  ref: { sourceId: string; itemId: string };
  key: string;
  title: string;
  status: string;
  blocked: boolean;
  blockedBy: ReadonlyArray<string>;
  labels: ReadonlyArray<string>;
  assignee?: { id: "me" | "someone"; label: string };
  priority: WorkPriority | null;
  updatedAt: string;
  worked?: boolean;
};
type PagedListInput = {
  environmentId: string;
  statuses: ReadonlyArray<string> | undefined;
  pageCount: number;
  search?: string;
  labels?: ReadonlyArray<string>;
  assignee?: "me";
  assignedTo?: string | null;
  types?: ReadonlyArray<string>;
  statusNames?: ReadonlyArray<string>;
  fixVersions?: ReadonlyArray<string>;
  sources?: ReadonlyArray<{ sourceId: string; kind: string }>;
};

const world = vi.hoisted(() => ({
  navigate: vi.fn(),
  back: vi.fn(),
  canGoBack: false,
  sources: vi.fn(),
  pagedList: vi.fn(),
  detail: vi.fn(),
  workflows: vi.fn(),
  openItems: vi.fn(),
  /** What Escape does on the page last rendered, as `useEscapeToGoBack` was handed it. */
  escape: undefined as (() => void) | undefined,
  projects: [] as Array<{ environmentId: string; id: string; title: string; isScratch: boolean }>,
  readable: [] as Array<string>,
  items: [] as Array<TestItem>,
  /** The types each source lists of its own. */
  typeNames: [] as Array<string>,
  pageSize: 100,
  links: [] as Array<{ ref: { sourceId: string; itemId: string }; threadId: string }>,
  shells: [] as Array<object>,
  writable: false,
  /** The Work features env-a advertises. */
  features: new Set<string>(),
  /** The source kinds env-a advertises. */
  sourceKinds: new Set<string>(),
  sourcesWritable: false,
  saveSource: vi.fn(),
  openProjectSettings: vi.fn(),
  passthrough: ({ children }: { children?: ReactNode }) => children ?? null,
  /** Factory's active deliveries, as its fleet lists them. */
  fleetRows: [] as Array<object>,
  /** Factory's resume command, as a Work row's Resume runs it. */
  resume: vi.fn(async (_input: object) => ({ _tag: "Success" })),
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mFallback,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => world.navigate,
  useRouter: () => ({ history: { back: world.back } }),
  useCanGoBack: () => world.canGoBack,
}));
// Escape navigation is covered by its own hook; this file checks what each page hands it.
vi.mock("./useEscapeToGoBack", () => ({
  useEscapeToGoBack: (onEscape?: () => void) => {
    world.escape = onEscape;
  },
}));
vi.mock("./useWorkUndoShortcut", () => ({ useWorkUndoShortcut: () => undefined }));
vi.mock("@effect/atom-react", async () => {
  // The page's own empty atoms read as they would; the mocked reads hand back their values.
  const { AtomRegistry } = await import("effect/reactivity");
  const registry = AtomRegistry.make();
  return {
    useAtomRefresh: () => () => undefined,
    useAtomValue: (atom: unknown) =>
      typeof atom === "object" && atom !== null && "keepAlive" in atom
        ? registry.get(atom as Parameters<typeof registry.get>[0])
        : Array.isArray(atom) ||
            atom instanceof Map ||
            (typeof atom === "object" && atom !== null && ("statuses" in atom || "more" in atom))
          ? atom
          : [],
  };
});
vi.mock("../../components/WorkspaceBreadcrumb", () => ({
  WorkspaceBreadcrumb: world.passthrough,
  WorkspaceBreadcrumbItem: world.passthrough,
  WorkspaceBreadcrumbSeparator: () => null,
  WorkspaceBreadcrumbText: world.passthrough,
}));
vi.mock("../../state/environments", () => ({
  useConnectedEnvironmentIds: () => ["env-a"],
  useEnvironments: () => ({
    environments: [
      { environmentId: "env-a", label: "This Mac" },
      { environmentId: "env-b", label: "Build server" },
    ],
  }),
}));
vi.mock("../../components/WorkspacePageContainer", () => ({
  WorkspacePageContainer: world.passthrough,
}));
vi.mock("../../components/WorkspacePageHeader", () => ({ WorkspacePageHeader: world.passthrough }));
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ render, children }: { render?: ReactElement; children?: ReactNode }) =>
    render === undefined ? (children ?? null) : cloneElement(render, {}, children),
}));
vi.mock("../../components/ui/input", () => ({
  Input: (props: object) => createElement("input", props),
}));
// The Filter menu's popup renders in place, so its options are found beside its trigger.
vi.mock("../../components/ui/popover", () => ({
  Popover: world.passthrough,
  PopoverPopup: world.passthrough,
  PopoverTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => createElement("button", props),
}));
vi.mock("../../components/ui/empty", () => ({
  Empty: world.passthrough,
  EmptyContent: world.passthrough,
  EmptyDescription: world.passthrough,
  EmptyHeader: world.passthrough,
  EmptyMedia: world.passthrough,
  EmptyTitle: world.passthrough,
}));
vi.mock("../../components/ui/input-group", () => ({
  InputGroup: world.passthrough,
  InputGroupAddon: world.passthrough,
  InputGroupInput: (props: object) => createElement("input", props),
}));
vi.mock("../../components/ui/refresh-icon", () => ({ RefreshIcon: () => null }));
vi.mock("../../components/ui/select", () => ({
  Select: world.passthrough,
  SelectItem: world.passthrough,
  SelectPopup: world.passthrough,
  SelectTrigger: world.passthrough,
  SelectValue: world.passthrough,
}));
vi.mock("../../components/ui/sidebar", () => ({ SidebarInset: world.passthrough }));
vi.mock("../../components/ui/skeleton", () => ({ Skeleton: () => null }));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: world.passthrough,
  TooltipPopup: () => null,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
}));
// The sort and source menus render their choices in place, beside their trigger.
vi.mock("../../components/ui/menu", () => ({
  Menu: world.passthrough,
  MenuPopup: world.passthrough,
  MenuTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
  MenuRadioGroup: (props: object) => createElement("div", { ...props, "data-menu-choices": true }),
  MenuRadioItem: (props: object) => createElement("div", props),
  MenuGroup: world.passthrough,
  MenuGroupLabel: world.passthrough,
  MenuCheckboxItem: (props: object) => createElement("div", props),
}));
vi.mock("../../components/ui/toggle-group", () => ({
  Toggle: world.passthrough,
  ToggleGroup: (props: object) => createElement("div", { ...props, "data-views": true }),
}));
vi.mock("../../env", () => ({ isElectron: false }));
// The test's window is a stub with no listeners; the rows' column choice needs none here.
vi.mock("../../hooks/useLocalStorage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useLocalStorage")>()),
  subscribeLocalStorageKey: () => () => undefined,
}));
vi.mock("../../hooks/useLiveRefresh", () => ({ useLiveRefresh: () => undefined }));
vi.mock("../../hooks/useNavigateBack", () => ({ useEscapeToGoBack: () => undefined }));
vi.mock("../../state/entities", () => ({
  useAllEnvironmentShellsBootstrapped: () => true,
  useProjects: () => world.projects,
  useThreadShells: () => world.shells,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (data: unknown) => ({ data, error: null, refresh: () => undefined }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === "saveSource"
      ? world.saveSource
      : (command as { tag?: string } | null)?.tag === "factoryResume"
        ? world.resume
        : () => undefined,
}));
vi.mock("../../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => () => undefined,
}));
vi.mock("./projectSettingsLink", () => ({
  useOpenProjectSettings: () => world.openProjectSettings,
}));
vi.mock("../../components/ui/alert", () => ({
  Alert: (props: object) => createElement("div", { ...props, role: "alert" }),
  AlertAction: world.passthrough,
  AlertDescription: world.passthrough,
}));
// Factory's real row signal reads its fleet and its project's settings from these.
vi.mock("../factory/hooks", () => ({
  useFactoryFleet: () => ({
    rows: world.fleetRows,
    environments: [{ environmentId: "env-a", supported: true, deliveries: [] }],
  }),
}));
vi.mock("../factory/state", () => ({
  factoryEnvironment: {
    settings: () => ({ pipeline: { start: "automatic" } }),
    resume: { tag: "factoryResume", permissionAtom: () => [true] },
  },
}));
vi.mock("../factory/FactoryMergePullRequest", () => ({
  FactoryMergeButton: () => null,
  useFactoryMerge: () => ({ offered: false }),
}));
vi.mock("./CreateWorkItemDialog", () => ({
  CreateWorkItemDialog: (props: object) =>
    createElement("aside", { ...props, "data-create": true }),
}));
vi.mock("./WorkVersionLine", () => ({
  WorkVersionLines: (props: object) => createElement("aside", { ...props, "data-version": true }),
}));
vi.mock("./WorkBoard", () => ({
  WorkBoard: (props: object) => createElement("aside", { ...props, "data-board": true }),
}));
vi.mock("./WorkItemDetail", () => ({
  WorkItemDetail: (props: object) => createElement("section", { ...props, "data-detail": true }),
}));
vi.mock("./shared", async (importOriginal) => ({
  workItemSignalTone: (await importOriginal<typeof import("./shared")>()).workItemSignalTone,
  SOURCE_KIND_LABELS: { markdown: "Markdown" },
  WorkRepairNotice: () => null,
  WorkSourceGlyph: () => null,
  WorkPriorityMark: () => null,
  WorkStatusBadge: () => null,
  WorkStatusMark: () => null,
  workCommandError: (result: { cause: string }) => result.cause,
}));
vi.mock("./state", () => ({
  useReadableWorkEnvironments: () => world.readable,
  useWorkSupport: () =>
    new Map([["env-a", { features: world.features, sourceKinds: world.sourceKinds }]]),
  useWorkWritable: (_: unknown, command: string) =>
    command === "saveSource" ? world.sourcesWritable : world.writable,
  workCommands: { refresh: "refresh", createItem: "createItem", saveSource: "saveSource" },
  workEnvironment: {
    sources: world.sources,
    pagedList: world.pagedList,
    detail: world.detail,
    links: () => ({ links: world.links }),
    breakdownProposals: () => new Map(),
    workflows: world.workflows,
    projectOpenItems: world.openItems,
    people: () => ({ people: [{ id: "acc-ada", label: "Ada" }] }),
    types: () => ({ types: world.typeNames }),
    versions: () => ({
      versions: [
        { id: "201", name: "1.4", releaseDate: null, released: false, archived: false },
        { id: "200", name: "1.3", releaseDate: "2026-11-01", released: true, archived: false },
      ],
    }),
  },
}));

import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import { Badge } from "../../components/ui/badge";
import { FactoryWorkRowSignal } from "../factory";
import { forgetKeptValues } from "../kept-place";
import { useWorkCommentDrafts } from "./commentDraft";
import { WorkStatusBadge } from "./shared";
import {
  newWorkItemSearch,
  validateWorkSearch,
  workListKeyStep,
  WorkRouteView,
} from "./WorkRouteView";

const PREFERENCES_KEY = "t3code:work-list-preferences";
const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const projectId = ProjectId.make("project-a");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const refOf = (itemId: string) => ({ sourceId, itemId: WorkItemId.make(itemId) });
const item = (itemId: string, patch: Partial<TestItem> = {}): TestItem => ({
  ref: refOf(itemId),
  key: itemId,
  title: itemId,
  status: "todo",
  blocked: false,
  blockedBy: [],
  labels: [],
  priority: null,
  updatedAt: "2026-10-31T00:00:00.000Z",
  ...patch,
});
const mine = { id: "me", label: "Me" } as const;
const theirs = { id: "someone", label: "Someone" } as const;
const project = (environmentId: EnvironmentId, title: string) => ({
  environmentId,
  id: projectId,
  title,
  isScratch: false,
});

let stored: Map<string, string>;
const setItem = vi.fn();
let views: Array<ReactTestRenderer> = [];

const open = async (raw: Record<string, unknown>) => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(createElement(WorkRouteView, { search: validateWorkSearch(raw) }));
  });
  views.push(view);
  return view;
};
const labelOf = (children: unknown) =>
  isValidElement<{ children?: unknown }>(children) ? children.props.children : children;
const linkTo = (itemId: string, environmentId: EnvironmentId = envA) =>
  workItemLinkTarget({ environmentId, projectId, ref: refOf(itemId) }).search;
const rows = (view: ReactTestRenderer) =>
  view.root
    .findAllByType("button")
    .filter((node) => "aria-current" in node.props)
    .map((node) => ({
      current: node.props["aria-current"] === "true",
      text: node
        .findAllByType("span")
        .flatMap((span) => span.children)
        .filter((child) => typeof child === "string")
        .join(" "),
    }));
const groups = (view: ReactTestRenderer) =>
  view.root
    .findAll((node) => node.type === "section" && node.props["aria-labelledby"] !== undefined)
    .map((group) => {
      const header = group
        .findByType("h2")
        .findAll((node) => node.type === "button" && "aria-expanded" in node.props)[0]!;
      return {
        name: String(header.findAllByType("span")[0]!.children.join("")),
        header: header
          .findAllByType("span")
          .flatMap((span) => span.children)
          .map(String)
          .join(""),
        open: header.props["aria-expanded"] as boolean,
        toggle: () => header.props.onClick(),
        rows: group
          .findAllByType("button")
          .filter((node) => "aria-current" in node.props)
          .map(
            (node) =>
              node
                .findAllByType("span")
                .flatMap((span) => span.children)
                .find((child) => typeof child === "string") as string,
          ),
      };
    });
const details = (view: ReactTestRenderer) =>
  view.root.findAllByType("section").filter((node) => node.props["data-detail"]);
const listReads = () => world.pagedList.mock.calls.map(([input]) => input as PagedListInput);
const isClosedRead = (input: PagedListInput) => input.statuses?.includes("done") === true;
/** The last read of the open statuses (or of a flat view's statuses). */
const lastListRead = () => listReads().findLast((input) => !isClosedRead(input));
const lastClosedRead = () => listReads().findLast(isClosedRead);
const buttonLabelled = (view: ReactTestRenderer, label: string) =>
  view.root.findAllByType("button").find((node) => labelOf(node.props.children) === label);
/** The Clear filters under the toolbar, which is there only while something is applied. */
const appliedClear = (view: ReactTestRenderer) =>
  view.root
    .findAll((node) => node.props["data-work-applied"] === true)
    .flatMap((applied) => applied.findAllByType("button"))
    .find((node) =>
      [node.props.children].flat().some((child) => labelOf(child) === "Clear filters"),
    );
/** The Filter menu's first-level rows, by field. */
const filterFields = (view: ReactTestRenderer) =>
  view.root
    .findAll((node) => node.type === "button" && node.props["data-filter-field"] !== undefined)
    .map((node) => node.props["data-filter-field"] as string);
/** Opens one field of the Filter menu, going back to its fields from another one first. */
const openFilterField = async (view: ReactTestRenderer, field: string) => {
  const back = view.root.findAll(
    (node) => node.type === "button" && node.props["aria-label"] === "Back to filters",
  )[0];
  if (back !== undefined) await act(async () => back.props.onClick());
  const row = view.root.find(
    (node) => node.type === "button" && node.props["data-filter-field"] === field,
  );
  await act(async () => row.props.onClick());
};

beforeEach(() => {
  vi.useFakeTimers();
  stored = new Map([[PREFERENCES_KEY, JSON.stringify({ view: "ready", assignedToMe: true })]]);
  setItem.mockImplementation((key: string, value: string) => void stored.set(key, value));
  vi.stubGlobal("window", {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem },
  });
  world.projects = [project(envA, "On this machine"), project(envB, "On the server")];
  world.readable = [envA, envB];
  world.items = [];
  world.typeNames = [];
  world.pageSize = 100;
  world.links = [];
  world.shells = [];
  world.writable = false;
  world.fleetRows = [];
  world.features = new Set(["sources", "items.unknown-status"]);
  world.sourceKinds = new Set(["markdown", "github"]);
  world.sourcesWritable = false;
  world.sources.mockImplementation(() => ({
    sources: [
      {
        sourceId,
        kind: "markdown",
        config: { kind: "markdown" },
        label: "Tasks",
        health: { status: "ok" },
        capabilities: {
          create: false,
          people: false,
          transitions: false,
          statuses: ["todo", "in_progress", "done", "cancelled"],
        },
      },
    ],
  }));
  world.workflows.mockImplementation(() => ({
    statuses: new Map(),
    priorities: new Map(),
    waiting: false,
  }));
  world.detail.mockImplementation(
    ({ input }: { input: { ref: { sourceId: string; itemId: string } } }) =>
      world.items.find((entry) => entry.ref.itemId === input.ref.itemId) ?? null,
  );
  // As the server serves it: the statuses a view asks for, a page at a time.
  world.pagedList.mockImplementation((input: PagedListInput) => {
    const matching = world.items.filter(
      (entry) =>
        (input.statuses === undefined || input.statuses.includes(entry.status)) &&
        (input.search === undefined || entry.title.includes(input.search)) &&
        (input.labels === undefined ||
          input.labels.every((label) => entry.labels.includes(label))) &&
        (input.assignee === undefined || entry.assignee?.id === input.assignee),
    );
    const shown = input.pageCount * world.pageSize;
    return [
      {
        sourceId,
        pages: {
          items: matching.slice(0, shown),
          nextCursor: shown < matching.length ? "next" : null,
          waiting: false,
          failed: false,
          stale: false,
          updatedAt: 1,
          total: null,
        },
      },
    ];
  });
});

afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  forgetKeptValues();
  views = [];
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("validateWorkSearch", () => {
  it("keeps known values and drops everything else", () => {
    expect(
      validateWorkSearch({
        project: "env:project",
        source: "s1",
        view: "done",
        q: "sync",
        sortBy: "priority",
        item: "s1:fd-7k3qa2",
        extra: "ignored",
      }),
    ).toEqual({
      project: "env:project",
      source: "s1",
      q: "sync",
      sortBy: "priority",
      item: "s1:fd-7k3qa2",
    });
    expect(validateWorkSearch({ view: "everything", q: 3, item: "", sortBy: "title" })).toEqual({});
    expect(validateWorkSearch({ sortBy: "updated" })).toEqual({});
  });

  it("keeps the New work item flag only as true", () => {
    expect(validateWorkSearch({ new: true })).toEqual({ new: true });
    expect(validateWorkSearch({ new: "true" })).toEqual({});
    expect(validateWorkSearch({ new: false })).toEqual({});
    expect(validateWorkSearch({ new: 1 })).toEqual({});
  });

  it("bounds free text from the URL", () => {
    expect(validateWorkSearch({ q: "x".repeat(500) }).q?.length).toBe(200);
  });

  it("keeps the back flag only as true and only with an item open", () => {
    expect(validateWorkSearch({ item: "s1:fd-1", back: true })).toEqual({
      item: "s1:fd-1",
      back: true,
    });
    expect(validateWorkSearch({ item: "s1:fd-1", back: "true" })).toEqual({ item: "s1:fd-1" });
    expect(validateWorkSearch({ back: true })).toEqual({});
  });

  it("keeps everything a Work item link carries", () => {
    const search = linkTo("fd-aaaaaa", envB);
    expect(validateWorkSearch(search)).toEqual(search);
  });
});

describe("the palette's New work item", () => {
  const creatable = () =>
    world.sources.mockImplementation(() => ({
      sources: [
        {
          sourceId,
          kind: "markdown",
          config: { kind: "markdown" },
          label: "Tasks",
          health: { status: "ok" },
          capabilities: { create: true, people: false, statuses: [] },
        },
      ],
    }));
  const dialog = (view: ReactTestRenderer) =>
    view.root.findAllByType("aside").find((node) => node.props["data-create"]);

  it("opens the create dialog on the first source that can create", async () => {
    world.writable = true;
    creatable();
    const view = await open({ project: "env-a:project-a", new: true });
    expect(dialog(view)?.props.source).toMatchObject({ sourceId });
  });

  it("clears the flag when the dialog closes", async () => {
    world.writable = true;
    creatable();
    const view = await open({ project: "env-a:project-a", new: true });
    await act(async () => dialog(view)?.props.onOpenChange(false));
    expect(world.navigate).toHaveBeenLastCalledWith({
      to: "/work",
      search: { project: "env-a:project-a" },
      replace: true,
    });
  });

  const onScreen = {
    project: "env-a:project-a",
    q: "sync",
    layout: "board",
    labels: ["ui"],
    assignedToMe: true,
    types: ["Bug"],
    statusNames: ["Open"],
    fixVersions: ["1.0"],
    sortBy: "priority",
  } as const;

  it("keeps the project, search, filters and layout of the Work page on screen", () => {
    expect(newWorkItemSearch({ pathname: "/work", search: onScreen })).toEqual({
      ...onScreen,
      new: true,
    });
  });

  it("opens the project used last from outside Work, carrying no other route's search", () => {
    expect(newWorkItemSearch({ pathname: "/pull-requests", search: { q: "fix" } })).toEqual({
      new: true,
    });
  });

  it("returns to the search on screen when the dialog opened over it closes", async () => {
    world.writable = true;
    creatable();
    const view = await open({ ...newWorkItemSearch({ pathname: "/work", search: onScreen }) });
    expect(dialog(view)?.props.source).toMatchObject({ sourceId });
    await act(async () => dialog(view)?.props.onOpenChange(false));
    expect(world.navigate).toHaveBeenLastCalledWith({
      to: "/work",
      search: onScreen,
      replace: true,
    });
  });

  it("stays closed where the New item button would not show", async () => {
    creatable();
    const view = await open({ project: "env-a:project-a", new: true });
    expect(dialog(view)?.props.source).toBeNull();
  });

  it("heads the project with New item, refresh, then the settings icon for its Work sources", async () => {
    world.writable = true;
    creatable();
    const view = await open({ project: "env-a:project-a" });
    const actions = view.root.find((node) => node.props["data-fd-page-actions"] === true);
    const buttons = actions.findAllByType("button");
    const textOf = (node: ReactTestInstance | string): string =>
      typeof node === "string" ? node : node.children.map(textOf).join("");
    expect(buttons.map((node) => node.props["aria-label"] ?? textOf(node))).toEqual([
      "New item",
      "Refresh work",
      "Open Work sources settings",
    ]);

    await act(async () => buttons[2]!.props.onClick());
    expect(world.openProjectSettings).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: envA, id: projectId }),
      "work-sources",
    );
  });

  it("stays closed without the flag", async () => {
    world.writable = true;
    creatable();
    const view = await open({ project: "env-a:project-a" });
    expect(dialog(view)?.props.source).toBeNull();
  });
});

describe("following a Work item link under a stored Ready view", () => {
  const threadId = ThreadId.make("worker");
  const shell = {
    id: threadId,
    title: "Worker",
    environmentId: envA,
    latestRun: { status: "running" },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    settledAt: null,
    archivedAt: null,
  };

  beforeEach(() => {
    world.items = [
      item("fd-active"),
      item("fd-inprog", { status: "in_progress" }),
      item("fd-done", { status: "done" }),
      item("fd-gone", { status: "cancelled" }),
      item("fd-blocked", { blocked: true }),
      item("fd-captured"),
    ];
    world.links = [{ ref: refOf("fd-active"), threadId }];
    world.shells = [shell];
  });

  it.each(["fd-active", "fd-inprog", "fd-done", "fd-gone", "fd-blocked", "fd-captured"])(
    "lists %s beside its detail and leaves the saved filter alone",
    async (itemId) => {
      const before = stored.get(PREFERENCES_KEY);
      const view = await open(linkTo(itemId));

      // Open items first; the done ones only once Done unfolds for the item the link opens.
      const done = itemId === "fd-done" || itemId === "fd-gone";
      expect(lastListRead()?.statuses).toEqual(["todo", "in_progress", "unknown"]);
      expect(lastClosedRead()?.statuses).toEqual(done ? ["done", "cancelled"] : undefined);
      expect(rows(view).filter((row) => row.current)).toEqual([
        { current: true, text: expect.stringContaining(itemId) },
      ]);
      // Done starts folded, unless it holds the item the link opens.
      const folded = done ? 0 : 2;
      expect(rows(view)).toHaveLength(world.items.length - folded);
      expect(details(view)).toHaveLength(1);
      expect(details(view)[0]!.props).toMatchObject({
        environmentId: envA,
        projectId,
        itemRef: refOf(itemId),
      });
      expect(setItem).not.toHaveBeenCalled();
      expect(stored.get(PREFERENCES_KEY)).toBe(before);
    },
  );

  it("lists every open item under its group for a plain visit, ignoring the stored view", async () => {
    const view = await open({ project: "env-a:project-a" });
    expect(lastListRead()?.statuses).toEqual(["todo", "in_progress", "unknown"]);
    expect(groups(view).map(({ header, rows: listed }) => ({ header, rows: listed }))).toEqual([
      { header: "In progress2", rows: ["fd-active", "fd-inprog"] },
      { header: "Not started2", rows: ["fd-captured", "fd-blocked"] },
      { header: "Done", rows: [] },
    ]);
  });

  it("shows no view tabs, and writes no view with the preferences it saves", async () => {
    const view = await open({ project: "env-a:project-a" });
    expect(
      view.root.findAll(
        (node) => node.props["data-views"] === true && node.props["aria-label"] !== "Layout",
      ),
    ).toEqual([]);
    const layout = view.root.find(
      (node) => node.props["data-views"] === true && node.props["aria-label"] === "Layout",
    );
    await act(async () => layout.props.onValueChange(["board"]));
    expect(JSON.parse(stored.get(PREFERENCES_KEY)!)).toEqual({
      assignedToMe: true,
      layout: "board",
    });
  });

  // A Markdown source serves 100 items a page and a remote one 50; the budget is five pages.
  it.each([
    ["Markdown", 100, 500],
    ["remote", 50, 250],
  ])(
    "lists an open %s item past the page budget first, without reading more pages",
    async (_, size, ahead) => {
      world.pageSize = size;
      world.items = [
        ...Array.from({ length: ahead }, (_, index) => item(`fd-first-${index}`)),
        item("fd-far"),
      ];
      const view = await open(linkTo("fd-far"));

      expect(lastListRead()?.pageCount).toBe(5);
      expect(lastClosedRead()).toBeUndefined();
      expect(world.detail).toHaveBeenLastCalledWith({
        environmentId: envA,
        input: { ref: refOf("fd-far") },
      });
      const shown = rows(view);
      expect(shown).toHaveLength(ahead + 1);
      expect(groups(view).find((group) => group.name === "Not started")?.rows[0]).toBe("fd-far");
      expect(shown.filter((row) => row.current)).toEqual([
        { current: true, text: expect.stringContaining("fd-far") },
      ]);
      expect(details(view)[0]!.props.itemRef).toEqual(refOf("fd-far"));
      expect(buttonLabelled(view, "Load more open items")).toBeDefined();
    },
  );

  it("reads one Done page for a done item behind every open one, unfolding Done", async () => {
    world.items = [
      ...Array.from({ length: 150 }, (_, index) =>
        item(`fd-closed-${index}`, { status: "done", updatedAt: "2026-11-30T00:00:00.000Z" }),
      ),
      ...Array.from({ length: 8 }, (_, index) => item(`fd-open-${index}`)),
      item("fd-far", { status: "done" }),
    ];
    const view = await open(linkTo("fd-far"));

    expect(lastClosedRead()?.pageCount).toBe(1);
    const done = groups(view).find((group) => group.name === "Done")!;
    // Its first page holds 100 newer done items; the linked one is listed first until reached.
    expect(done).toMatchObject({ header: "Done101+", open: true });
    expect(done.rows[0]).toBe("fd-far");
    expect(groups(view).find((group) => group.name === "Not started")?.rows).toHaveLength(8);
  });

  it("moves an open item into place once the pages reach it, listed once", async () => {
    world.pageSize = 30;
    world.items = [
      ...Array.from({ length: 150 }, (_, index) => item(`fd-first-${index}`)),
      item("fd-far"),
    ];
    const view = await open(linkTo("fd-far"));
    expect(rows(view)).toHaveLength(151);

    world.detail.mockClear();
    await act(async () => buttonLabelled(view, "Load more open items")!.props.onClick());

    expect(lastListRead()?.pageCount).toBe(6);
    expect(rows(view)).toHaveLength(151);
    expect(rows(view).filter((row) => row.current)).toEqual([
      { current: true, text: expect.stringContaining("fd-far") },
    ]);
    expect(buttonLabelled(view, "Load more open items")).toBeUndefined();
    expect(world.detail).not.toHaveBeenCalled();
  });

  it("does not list an item whose own read found nothing", async () => {
    world.pageSize = 30;
    world.items = Array.from({ length: 90 }, (_, index) => item(`fd-first-${index}`));
    const view = await open(linkTo("fd-missing"));
    expect(lastListRead()?.pageCount).toBe(3);
    expect(rows(view)).toHaveLength(90);
    expect(rows(view).filter((row) => row.current)).toEqual([]);
  });

  it("makes no read of its own for an item the pages already list", async () => {
    world.items = [item("fd-near"), item("fd-other")];
    const view = await open(linkTo("fd-near"));
    expect(world.detail).not.toHaveBeenCalled();
    expect(rows(view)).toHaveLength(2);
  });

  it("leaves the list alone while its first page loads", async () => {
    world.items = [item("fd-near")];
    world.pagedList.mockImplementation(() => [
      {
        sourceId,
        pages: {
          items: [],
          nextCursor: null,
          waiting: true,
          failed: false,
          stale: false,
          updatedAt: 0,
        },
      },
    ]);
    const view = await open(linkTo("fd-near"));
    expect(rows(view)).toEqual([]);
  });

  it("shows loading rows, not an empty state, until the project's sources are read", async () => {
    world.sources.mockImplementation(() => null);
    const unread = JSON.stringify((await open({ project: "env-a:project-a" })).toJSON());
    expect(unread).not.toContain("No items");
    expect(unread).not.toContain("No Work sources");

    world.sources.mockImplementation(() => ({ sources: [] }));
    const none = JSON.stringify((await open({ project: "env-a:project-a" })).toJSON());
    expect(none).toContain("No Work sources");
  });

  it("reads the open items to their end by itself and no done item until Done opens", async () => {
    world.pageSize = 30;
    world.items = [
      ...Array.from({ length: 60 }, (_, index) => item(`fd-closed-${index}`, { status: "done" })),
      ...Array.from({ length: 90 }, (_, index) => item(`fd-first-${index}`)),
    ];
    const view = await open({ project: "env-a:project-a" });
    expect(lastListRead()?.pageCount).toBe(3);
    expect(lastClosedRead()).toBeUndefined();
    expect(rows(view)).toHaveLength(90);
    expect(buttonLabelled(view, "Load more open items")).toBeUndefined();
  });

  it("lists an item whose status cannot be read with the open ones, Done still unread", async () => {
    world.items = [item("fd-broken", { status: "unknown" }), item("fd-done", { status: "done" })];
    const view = await open({ project: "env-a:project-a" });
    expect(groups(view).map(({ header, rows: listed }) => ({ header, rows: listed }))).toEqual([
      { header: "Not started1", rows: ["fd-broken"] },
      { header: "Done", rows: [] },
    ]);
    expect(lastClosedRead()).toBeUndefined();
  });

  it("asks a server without the unknown-status filter for the native open statuses alone", async () => {
    world.features = new Set(["sources"]);
    world.items = [item("fd-open"), item("fd-broken", { status: "unknown" })];
    const shown = await open({ project: "env-a:project-a" });
    expect(lastListRead()?.statuses).toEqual(["todo", "in_progress"]);
    expect(groups(shown).find((group) => group.name === "Not started")?.rows).toEqual(["fd-open"]);
  });

  it("reads further flat pages only while a filtered list comes up short", async () => {
    world.pageSize = 30;
    world.items = Array.from({ length: 90 }, (_, index) => item(`fd-first-${index}`));
    await open({ project: "env-a:project-a", q: "fd-first" });
    expect(lastListRead()?.pageCount).toBe(1);
  });

  it.each([
    ["a search", { q: "fd-first" }],
    ["another source", { source: "another-source" }],
  ])("leaves out an open item that %s has left out", async (_, narrowed) => {
    world.pageSize = 30;
    world.items = [
      ...Array.from({ length: 90 }, (_, index) => item(`fd-first-${index}`)),
      item("fd-done", { status: "done" }),
    ];
    const view = await open({
      project: "env-a:project-a",
      item: `${sourceId}:fd-done`,
      ...narrowed,
    });
    expect(world.detail).not.toHaveBeenCalled();
    expect(rows(view).filter((row) => row.current)).toEqual([]);
  });
});

describe("a project with nothing open", () => {
  const textOf = (node: ReactTestInstance | string): string =>
    typeof node === "string" ? node : node.children.map(textOf).join("");
  const nothingOpen = (view: ReactTestRenderer) =>
    view.root.findAll((node) => node.type === "div" && node.props["data-work-nothing-open"]);
  const ghostsIn = (node: ReactTestInstance) =>
    node.findAll((child) => child.props["data-fd-state"] === "list-loading");
  const doneSection = (view: ReactTestRenderer) =>
    view.root.find(
      (node) =>
        node.type === "section" &&
        node.props["aria-labelledby"] !== undefined &&
        textOf(node.findByType("h2")).startsWith("Done"),
    );

  beforeEach(() => {
    world.items = [
      item("fd-shipped", { status: "done", labels: ["bug"] }),
      item("fd-dropped", { status: "cancelled" }),
    ];
  });

  it("says Nothing open above Done and offers New item where the source can create", async () => {
    world.writable = true;
    world.sources.mockImplementation(() => ({
      sources: [
        {
          sourceId,
          kind: "markdown",
          config: { kind: "markdown" },
          label: "Tasks",
          health: { status: "ok" },
          capabilities: {
            create: true,
            people: false,
            transitions: false,
            statuses: ["todo", "in_progress", "done", "cancelled"],
          },
        },
      ],
    }));
    const view = await open({ project: "env-a:project-a" });
    const [line] = nothingOpen(view);
    expect(line).toBeDefined();
    expect(textOf(line!)).toBe("Nothing openNew item");
    expect(groups(view).map(({ header }) => header)).toEqual(["Done"]);
    // The New item beside it opens the same dialog the header's does.
    await act(async () => line!.findByType("button").props.onClick());
    expect(view.root.findAll((node) => node.props["data-create"] === true)).toHaveLength(1);
  });

  it("offers no New item where no source can create", async () => {
    const [line] = nothingOpen(await open({ project: "env-a:project-a" }));
    expect(textOf(line!)).toBe("Nothing open");
    expect(line!.findAllByType("button")).toHaveLength(0);
  });

  it("says nothing of it while an open item is listed", async () => {
    world.items = [...world.items, item("fd-open")];
    expect(nothingOpen(await open({ project: "env-a:project-a" }))).toHaveLength(0);
  });

  it("offers Clear filters when the filters leave only done items", async () => {
    world.items = [...world.items, item("fd-open")];
    const view = await open({ project: "env-a:project-a", labels: ["bug"] });
    expect(rows(view).map((row) => row.text)).toEqual([expect.stringContaining("fd-shipped")]);
    const [line] = nothingOpen(view);
    expect(textOf(line!)).toBe("Nothing open matches these filtersClear filters");
    world.navigate.mockClear();
    await act(async () => line!.findByType("button").props.onClick());
    expect(world.navigate).toHaveBeenCalled();
  });

  it("shows loading rows under Done while its first page is read", async () => {
    const served = world.pagedList.getMockImplementation()!;
    world.pagedList.mockImplementation((input: PagedListInput) =>
      isClosedRead(input)
        ? [
            {
              sourceId,
              pages: {
                items: [],
                nextCursor: null,
                waiting: true,
                failed: false,
                stale: false,
                updatedAt: 0,
                total: null,
              },
            },
          ]
        : served(input),
    );
    const view = await open({ project: "env-a:project-a" });
    expect(ghostsIn(doneSection(view))).toHaveLength(0);
    await act(async () =>
      groups(view)
        .find((group) => group.name === "Done")!
        .toggle(),
    );
    expect(lastClosedRead()?.pageCount).toBe(1);
    expect(textOf(doneSection(view).findByType("h2"))).toBe("Done");
    expect(ghostsIn(doneSection(view))).toHaveLength(1);
  });

  it("counts Done as part of the whole its source counted", async () => {
    world.pageSize = 1;
    world.pagedList.mockImplementation((input: PagedListInput) => {
      const matching = world.items.filter((entry) => input.statuses?.includes(entry.status));
      const shown = input.pageCount * world.pageSize;
      return [
        {
          sourceId,
          pages: {
            items: matching.slice(0, shown),
            nextCursor: shown < matching.length ? "next" : null,
            waiting: false,
            failed: false,
            stale: false,
            updatedAt: 1,
            total: matching.length,
          },
        },
      ];
    });
    const view = await open({ project: "env-a:project-a" });
    await act(async () =>
      groups(view)
        .find((group) => group.name === "Done")!
        .toggle(),
    );
    expect(textOf(doneSection(view).findByType("h2"))).toBe("Done 1 of 2");
    expect(ghostsIn(doneSection(view))).toHaveLength(0);
  });
});

describe("Work on a project without sources", () => {
  const text = (view: ReactTestRenderer) => JSON.stringify(view.toJSON());
  const textOf = (node: ReactTestInstance | string): string =>
    typeof node === "string" ? node : node.children.map(textOf).join("");
  const buttonReading = (view: ReactTestRenderer, label: string) =>
    view.root.findAllByType("button").find((node) => textOf(node) === label);
  const openEmpty = () => open({ project: "env-a:project-a" });

  beforeEach(() => {
    world.sourcesWritable = true;
    world.sources.mockImplementation(() => ({ sources: [] }));
  });

  it("adds the default Markdown source in one press, reading Adding… meanwhile", async () => {
    let settle!: (result: unknown) => void;
    world.saveSource.mockReturnValue(new Promise((resolve) => (settle = resolve)));
    const view = await openEmpty();
    expect(text(view)).toContain("Track this project's work");
    expect(text(view)).not.toContain("No Work sources");
    await act(async () => buttonReading(view, "Use .foredeck/work")!.props.onClick());
    expect(world.saveSource).toHaveBeenCalledWith({
      environmentId: envA,
      input: {
        projectId,
        label: "Tasks",
        config: { kind: "markdown", directory: ".foredeck/work", autoStart: true },
      },
    });
    expect(buttonReading(view, "Adding…")?.props.disabled).toBe(true);
    await act(async () => settle({ _tag: "Success", value: {} }));
    expect(buttonReading(view, "Adding…")).toBeUndefined();
  });

  it("shows why the source could not be added, keeping both buttons", async () => {
    world.saveSource.mockResolvedValue({ _tag: "Failure", cause: "The folder is not writable." });
    const view = await openEmpty();
    await act(async () => buttonReading(view, "Use .foredeck/work")!.props.onClick());
    expect(text(view)).toContain("The folder is not writable.");
    expect(buttonReading(view, "Use .foredeck/work")?.props.disabled).toBe(false);
    expect(buttonReading(view, "Open Work sources settings")).toBeDefined();
  });

  it("opens Settings at Work sources from Open Work sources settings", async () => {
    const view = await openEmpty();
    await act(async () => buttonReading(view, "Open Work sources settings")!.props.onClick());
    expect(world.openProjectSettings).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: envA, id: projectId }),
      "work-sources",
    );
  });

  it.each([
    ["without the Markdown kind", () => (world.sourceKinds = new Set(["github"]))],
    ["without the permission to change sources", () => (world.sourcesWritable = false)],
  ])("offers only Add a source %s", async (_, setUp) => {
    setUp();
    const view = await openEmpty();
    expect(text(view)).toContain("No Work sources");
    expect(buttonReading(view, "Use .foredeck/work")).toBeUndefined();
    expect(buttonReading(view, "Add a source")).toBeDefined();
  });
});

describe("a source that needs attention", () => {
  const textOf = (node: ReactTestInstance | string): string =>
    typeof node === "string" ? node : node.children.map(textOf).join("");
  const banner = (view: ReactTestRenderer) =>
    view.root
      .findAll((node) => node.type === "div" && node.props.role === "alert")
      .find((node) => textOf(node).includes("Tasks"));
  const needingToken = (health: object) =>
    world.sources.mockImplementation(() => ({
      sources: [
        {
          sourceId,
          kind: "markdown",
          config: { kind: "markdown" },
          label: "Tasks",
          health,
          capabilities: {
            create: false,
            people: false,
            transitions: false,
            statuses: ["todo", "in_progress", "done", "cancelled"],
          },
        },
      ],
    }));

  it("says what the source needs, then the server's message, and opens its settings", async () => {
    needingToken({ status: "auth_required", message: "The token was revoked." });
    const view = await open({ project: "env-a:project-a" });
    const alert = banner(view)!;
    expect(textOf(alert)).toContain("Tasks needs a token · The token was revoked.");
    expect(textOf(alert)).not.toContain("auth required");
    const settings = alert
      .findAllByType("button")
      .find((node) => textOf(node) === "Open Work sources settings")!;
    await act(async () => settings.props.onClick());
    expect(world.openProjectSettings).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: envA, id: projectId }),
      "work-sources",
    );
  });

  it("says when the next try is when the health carries one", async () => {
    needingToken({ status: "rate_limited", retryAt: "2099-01-01T12:00:00.000Z" });
    const view = await open({ project: "env-a:project-a" });
    expect(textOf(banner(view)!)).toMatch(/^Tasks is rate limited · Next try: \S/);
  });
});

describe("a Work item link's project", () => {
  beforeEach(() => {
    world.items = [item("fd-aaaaaa")];
  });

  it("lists an item of another project than its thread's, beside its detail", async () => {
    const owner = ProjectId.make("item-project");
    const source = world.sources.getMockImplementation()!();
    world.projects = [project(envA, "The thread's"), { ...project(envA, "The item's"), id: owner }];
    // As the server lists them: a project's own sources, none of another's.
    world.sources.mockImplementation(({ input }: { input: { projectId: string } }) =>
      input.projectId === owner ? source : { sources: [] },
    );

    const target = workItemLinkTarget({
      environmentId: envA,
      projectId: workItemOwningProject([{ sourceId, projectId: owner }], { sourceId })!,
      ref: refOf("fd-aaaaaa"),
    });
    const view = await open(target.search);

    expect(world.sources.mock.lastCall?.[0]).toMatchObject({
      environmentId: envA,
      input: { projectId: owner },
    });
    expect(details(view)[0]!.props).toMatchObject({
      environmentId: envA,
      projectId: owner,
      itemRef: refOf("fd-aaaaaa"),
    });
    expect(rows(view)).toEqual([{ current: true, text: expect.stringContaining("fd-aaaaaa") }]);
  });

  it("lists no row for an item of a source the page does not show, leaving it to the detail", async () => {
    world.sources.mockImplementation(() => ({ sources: [] }));
    const view = await open(linkTo("fd-aaaaaa"));
    expect(details(view)).toHaveLength(1);
    expect(rows(view)).toEqual([]);
  });

  it("opens in its own environment when two hold the same project id", async () => {
    const view = await open(linkTo("fd-aaaaaa", envB));
    expect(world.sources.mock.lastCall?.[0]).toMatchObject({ environmentId: envB });
    expect(lastListRead()?.environmentId).toBe(envB);
    expect(details(view)[0]!.props.environmentId).toBe(envB);
    expect(JSON.stringify(view.toJSON())).not.toContain("Project unavailable");
  });

  it.each([
    ["no client holds it", () => undefined],
    [
      "this client holds but cannot read its environment",
      () => {
        world.readable = [envA];
      },
    ],
  ])("says the project is unavailable when %s", async (_, arrange) => {
    arrange();
    const environmentId = world.readable.length === 1 ? envB : EnvironmentId.make("env-gone");
    const view = await open(linkTo("fd-aaaaaa", environmentId));

    expect(JSON.stringify(view.toJSON())).toContain("Project unavailable");
    // No other project's list or item stands in for it.
    expect(world.sources).not.toHaveBeenCalled();
    expect(world.pagedList).not.toHaveBeenCalled();
    expect(rows(view)).toEqual([]);
    expect(details(view)).toEqual([]);
    expect(setItem).not.toHaveBeenCalled();
  });

  it("offers a way out of an unavailable project, back to the saved filter", async () => {
    const view = await open(linkTo("fd-aaaaaa", EnvironmentId.make("env-gone")));
    const leave = view.root
      .findAllByType("button")
      .find((node) => labelOf(node.props.children) === "Open another project")!;
    await act(async () => leave.props.onClick());
    expect(world.navigate).toHaveBeenCalledWith({ to: "/work", search: {}, replace: true });
  });

  it("offers no way out when there is no other project", async () => {
    world.projects = [];
    const view = await open(linkTo("fd-aaaaaa"));
    expect(JSON.stringify(view.toJSON())).toContain("Project unavailable");
    expect(
      view.root
        .findAllByType("button")
        .filter((node) => labelOf(node.props.children) === "Open another project"),
    ).toEqual([]);
  });
});

describe("Escape in an open item's panel", () => {
  const panel = (view: ReactTestRenderer) =>
    view.root.find(
      (node) => node.type === "div" && node.props.onKeyDown && node.props.className === "contents",
    );
  const escapeKey = (defaultPrevented: boolean) => ({
    key: "Escape",
    defaultPrevented,
    target: {},
    preventDefault: vi.fn(),
  });

  beforeEach(() => {
    world.items = [item("fd-captured")];
    // The node test run has no DOM; the panel only asks whether the target is an element.
    vi.stubGlobal("Element", function Element() {});
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
  });

  it("closes the item when focus is on the panel body", async () => {
    const view = await open(linkTo("fd-captured"));
    world.navigate.mockClear();
    await act(async () => panel(view).props.onKeyDown(escapeKey(false)));
    expect(world.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: expect.not.objectContaining({ item: expect.anything() }) }),
    );
  });

  it("keeps the item open when an edit box inside already took the key", async () => {
    const view = await open(linkTo("fd-captured"));
    world.navigate.mockClear();
    await act(async () => panel(view).props.onKeyDown(escapeKey(true)));
    expect(world.navigate).not.toHaveBeenCalled();
  });

  /** The item area as the DOM would hold it: the shown rows or cards, and the list or board. */
  const itemArea = (shownRefs: ReadonlyArray<string>) => {
    const container = { focus: vi.fn() };
    const buttons = new Map(shownRefs.map((ref) => [ref, { focus: vi.fn() }]));
    const root = {
      querySelectorAll: (selector: string) =>
        selector === "[data-work-item]"
          ? [...buttons].map(([ref, button]) => ({
              getAttribute: () => ref,
              querySelector: () => button,
            }))
          : [],
      querySelector: (selector: string) => (selector === "[data-work-items]" ? container : null),
    };
    return { root, container, button: (ref: string) => buttons.get(ref)! };
  };
  const openWithArea = async (raw: Record<string, unknown>, area: ReturnType<typeof itemArea>) => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(createElement(WorkRouteView, { search: validateWorkSearch(raw) }), {
        createNodeMock: (element: ReactElement<{ className?: string; onKeyDown?: unknown }>) =>
          element.type === "div" &&
          element.props.className === "contents" &&
          element.props.onKeyDown === undefined
            ? area.root
            : null,
      });
    });
    views.push(view);
    return view;
  };
  const opened = (itemId: string) => linkTo("fd-captured").item.replace("fd-captured", itemId);

  it("puts focus back on the board card it was opened from when Escape closes it", async () => {
    const area = itemArea([opened("fd-other"), opened("fd-captured")]);
    await openWithArea({ ...linkTo("fd-captured"), layout: "board" }, area);
    await act(async () => world.escape!());
    expect(area.button(opened("fd-captured")).focus).toHaveBeenCalled();
    expect(area.button(opened("fd-other")).focus).not.toHaveBeenCalled();
    expect(area.container.focus).not.toHaveBeenCalled();
  });

  it("puts focus back on the board card when Escape is pressed inside the panel", async () => {
    const area = itemArea([opened("fd-captured")]);
    const view = await openWithArea({ ...linkTo("fd-captured"), layout: "board" }, area);
    await act(async () => panel(view).props.onKeyDown(escapeKey(false)));
    expect(area.button(opened("fd-captured")).focus).toHaveBeenCalled();
  });

  it("puts focus back on the list row when the panel's X closes it", async () => {
    const area = itemArea([opened("fd-captured")]);
    const view = await openWithArea(linkTo("fd-captured"), area);
    world.navigate.mockClear();
    const detail = view.root.find((node) => node.props["data-detail"] === true);
    await act(async () => detail.props.onClose());
    expect(world.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: expect.not.objectContaining({ item: expect.anything() }) }),
    );
    expect(area.button(opened("fd-captured")).focus).toHaveBeenCalled();
  });

  describe("an item opened from another page with back set", () => {
    afterEach(() => {
      world.canGoBack = false;
      world.back.mockClear();
    });

    it("goes back to that page from the X, Escape and Escape inside the panel", async () => {
      world.canGoBack = true;
      const view = await openWithArea({ ...linkTo("fd-captured"), back: true }, itemArea([]));
      world.navigate.mockClear();
      const detail = view.root.find((node) => node.props["data-detail"] === true);
      await act(async () => detail.props.onClose());
      await act(async () => world.escape!());
      await act(async () => panel(view).props.onKeyDown(escapeKey(false)));
      expect(world.back).toHaveBeenCalledTimes(3);
      expect(world.navigate).not.toHaveBeenCalled();
    });

    it("stays in Work, dropping the flag, when there is no page to go back to", async () => {
      const view = await openWithArea({ ...linkTo("fd-captured"), back: true }, itemArea([]));
      const detail = view.root.find((node) => node.props["data-detail"] === true);
      await act(async () => detail.props.onClose());
      expect(world.back).not.toHaveBeenCalled();
      expect(world.navigate.mock.lastCall?.[0].search).toEqual({ project: linkTo("x").project });
    });

    it("keeps a later close in Work once another item opens", async () => {
      world.canGoBack = true;
      const view = await openWithArea({ ...linkTo("fd-captured"), back: true }, itemArea([]));
      const detail = view.root.find((node) => node.props["data-detail"] === true);
      world.navigate.mockClear();
      await act(async () => detail.props.onOpenItem(refOf("fd-other")));
      expect(world.navigate.mock.lastCall?.[0].search).toMatchObject({ item: opened("fd-other") });
      expect(world.navigate.mock.lastCall?.[0].search).not.toHaveProperty("back");
    });
  });

  it("focuses the list or board when the item's row or card is no longer shown", async () => {
    for (const layout of [undefined, "board"]) {
      const area = itemArea([opened("fd-other")]);
      const view = await openWithArea({ ...linkTo("fd-captured"), layout }, area);
      const detail = view.root.find((node) => node.props["data-detail"] === true);
      await act(async () => detail.props.onClose());
      expect(area.container.focus).toHaveBeenCalled();
      expect(area.button(opened("fd-other")).focus).not.toHaveBeenCalled();
    }
  });
});

describe("Work search navigation", () => {
  const searchInput = (view: ReactTestRenderer) =>
    view.root.findByProps({ "aria-label": "Search work" });
  const visit = async (view: ReactTestRenderer, search: Record<string, unknown>) => {
    await act(async () =>
      view.update(createElement(WorkRouteView, { search: validateWorkSearch(search) })),
    );
  };
  const type = async (view: ReactTestRenderer, value: string) => {
    await act(async () => searchInput(view).props.onChange({ target: { value } }));
  };
  const tick = async () =>
    act(async () => {
      vi.advanceTimersByTime(250);
    });

  it("clears an obsolete search and cancels pending typing when an item link opens", async () => {
    world.items = [item("fd-captured")];
    const view = await open({ project: "env-a:project-a", q: "obsolete" });
    await type(view, "pending obsolete");
    await visit(view, linkTo("fd-captured"));
    await tick();
    expect(searchInput(view).props.value).toBe("");
    expect(world.navigate).not.toHaveBeenCalled();
    expect(rows(view)).toEqual([{ current: true, text: expect.stringContaining("fd-captured") }]);
  });

  it("debounces ordinary typing and retains typing ahead of the route acknowledgement", async () => {
    const view = await open({ project: "env-a:project-a" });
    await type(view, "first");
    await tick();
    expect(world.navigate).toHaveBeenCalledTimes(1);
    await type(view, "first second");
    await visit(view, { project: "env-a:project-a", q: "first" });
    expect(searchInput(view).props.value).toBe("first second");
    await tick();
    expect(world.navigate).toHaveBeenLastCalledWith({
      to: "/work",
      search: { project: "env-a:project-a", q: "first second" },
      replace: true,
    });
    await visit(view, { project: "env-a:project-a", q: "first second" });
    await tick();
    expect(world.navigate).toHaveBeenCalledTimes(2);
  });

  it("keeps the typing deadline when the same route renders again", async () => {
    const search = { project: "env-a:project-a" };
    const view = await open(search);
    await type(view, "current query");
    await act(async () => {
      vi.advanceTimersByTime(125);
    });
    await visit(view, search);
    await act(async () => {
      vi.advanceTimersByTime(125);
    });
    expect(world.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/work",
      search: { ...search, q: "current query" },
      replace: true,
    });
  });

  it("back and forward restore each URL search without writing it back", async () => {
    const view = await open({ project: "env-a:project-a", q: "second" });
    await type(view, "discard this draft");
    await visit(view, { project: "env-a:project-a", q: "first" });
    expect(searchInput(view).props.value).toBe("first");
    await tick();
    await visit(view, { project: "env-a:project-a", q: "second" });
    expect(searchInput(view).props.value).toBe("second");
    await tick();
    expect(world.navigate).not.toHaveBeenCalled();
  });
});

describe("the Work filter toolbar", () => {
  const textOf = (node: ReactTestInstance | string): string =>
    typeof node === "string" ? node : node.children.map(textOf).join("");
  const controlsRow = (view: ReactTestRenderer) =>
    view.root.find((node) => node.props["data-work-controls"] === true);
  // A field's value rows in the (inline-mocked) Filter menu lead with the applied ones by design,
  // so they are the menu's content, not the toolbar's controls.
  const controlsOf = (view: ReactTestRenderer) =>
    controlsRow(view)
      .findAll(
        (node) =>
          (node.type === "button" && node.props["data-filter-option"] !== true) ||
          node.type === "input" ||
          node.type === "ul" ||
          node.props["data-views"] === true,
      )
      .map(
        (node) =>
          `${node.type}:${node.props["data-filter-field"] ?? node.props["aria-label"] ?? textOf(node)}`,
      );
  const appliedRow = (view: ReactTestRenderer) =>
    view.root.find((node) => node.props["data-work-applied"] === true);

  beforeEach(() => {
    stored = new Map([[PREFERENCES_KEY, JSON.stringify({ view: "ready", assignedToMe: false })]]);
    world.sources.mockImplementation(() => ({
      sources: [
        {
          sourceId,
          kind: "github",
          config: { kind: "github" },
          label: "Issues",
          health: { status: "ok" },
          capabilities: { create: false, people: true },
        },
      ],
    }));
  });

  it("keeps the same controls in the same order whether or not a filter is applied", async () => {
    const plain = await open({ project: "env-a:project-a" });
    const filtered = await open({ project: "env-a:project-a", labels: ["bug"], q: "x" });

    expect(controlsOf(plain)).toEqual([
      "button:Open search",
      "input:Search work",
      "button:Filter",
      "input:Find a filter",
      "button:assignee",
      "button:labels",
      "button:Sort: Updated",
      "button:Columns",
      "div:Layout",
    ]);
    // Only the Filter button changes, to count the fields applied: the label, not the search.
    expect(controlsOf(filtered)).toEqual(
      controlsOf(plain).map((control) =>
        control === "button:Filter" ? "button:Filter1" : control,
      ),
    );
    const count = (view: ReactTestRenderer) =>
      controlsRow(view)
        .findAll((node) => node.props["data-filter-count"] !== undefined)
        .map(textOf);
    expect(count(plain)).toEqual([]);
    expect(count(filtered)).toEqual(["1"]);
    expect(controlsOf(plain).filter((control) => control.includes("Assigned to me"))).toEqual([]);
  });

  it("keeps every control on one row at 730 px, the sort naming its order until the search folds", async () => {
    const view = await open({ project: "env-a:project-a" });
    const row = controlsRow(view);
    const classes = String(row.props.className).split(/\s+/);
    expect(classes).toContain("flex");
    expect(classes.filter((name) => name.includes("wrap"))).toEqual([]);

    // The search folds to its icon only below the toolbar width its container query names.
    const searchIcon = row.find(
      (node) => node.type === "button" && node.props["aria-label"] === "Open search",
    );
    const fold = /@max-\[(\d+(?:\.\d+)?)rem\]\/work-toolbar:inline-flex/.exec(
      String(searchIcon.props.className),
    );
    expect(fold).not.toBeNull();
    expect(Number(fold![1]) * 16).toBeLessThan(730);
    expect(String(searchIcon.props.className).split(/\s+/)).toContain("hidden");

    const sort = row.find(
      (node) => node.type === "button" && node.props["data-work-sort"] === true,
    );
    expect(sort.props["aria-label"]).toBe("Sort: Updated");
    expect(textOf(sort)).toBe("Updated");
    // The order's name gives way at the width the search does, leaving the icon and its label.
    const name = sort.find((node) => node.type === "span" && textOf(node) === "Updated");
    expect(String(name.props.className).split(/\s+/)).toContain(
      `@max-[${fold![1]}rem]/work-toolbar:hidden`,
    );
    const choices = row.find(
      (node) => node.props["data-menu-choices"] === true && node.props.value === "updated",
    );
    await act(async () => choices.props.onValueChange("priority"));
    expect(world.navigate).toHaveBeenLastCalledWith({
      to: "/work",
      search: { project: "env-a:project-a", sortBy: "priority" },
      replace: true,
    });
  });

  it("offers Clear filters under the toolbar, after the chips, only while a filter is applied", async () => {
    const clearsIn = (node: ReactTestInstance) =>
      node.findAllByType("button").filter((button) => textOf(button) === "Clear filters");
    const plain = await open({ project: "env-a:project-a" });
    expect(clearsIn(plain.root)).toEqual([]);
    expect(appliedRow(plain).findAllByType("button")).toEqual([]);

    world.items = [item("fd-aaaaaa", { title: "Fix the box", labels: ["bug"] })];
    const filtered = await open({ project: "env-a:project-a", labels: ["bug"], q: "x" });
    expect(clearsIn(controlsRow(filtered))).toEqual([]);
    const applied = appliedRow(filtered);
    expect(clearsIn(applied)).toHaveLength(1);
    expect(clearsIn(applied)[0]!.props.disabled).not.toBe(true);
    const order = applied.findAll(
      (node) =>
        (node.type === "ul" && node.props["aria-label"] === "Applied filters") ||
        (node.type === "button" && textOf(node) === "Clear filters"),
    );
    expect(order.map((node) => node.type)).toEqual(["ul", "button"]);

    await act(async () => clearsIn(applied)[0]!.props.onClick());
    expect(world.navigate).toHaveBeenLastCalledWith({
      to: "/work",
      search: { project: "env-a:project-a", assignedToMe: false },
      replace: true,
    });
  });

  it("leaves one clear control when a search matches nothing, and the one under the toolbar when it matches", async () => {
    const clears = (node: ReactTestInstance) =>
      node
        .findAllByType("button")
        .filter((button) => /^Clear (search|filters)$/.test(textOf(button)));
    world.items = [item("fd-aaaaaa", { title: "Fix the login form" })];

    const nothing = await open({ project: "env-a:project-a", q: "zzzz" });
    expect(JSON.stringify(nothing.toJSON())).toContain("Nothing matches");
    expect(clears(nothing.root).map(textOf)).toEqual(["Clear search"]);
    // The empty list offers its own, so the row under the toolbar holds none.
    expect(clears(appliedRow(nothing))).toEqual([]);

    const found = await open({ project: "env-a:project-a", q: "login" });
    expect(clears(found.root).map(textOf)).toEqual(["Clear filters"]);
    expect(clears(appliedRow(found))).toHaveLength(1);
  });

  it("lists an applied label's chip outside the controls row", async () => {
    const plain = await open({ project: "env-a:project-a" });
    expect(plain.root.findAll((node) => node.props["aria-label"] === "Applied filters")).toEqual(
      [],
    );

    const filtered = await open({ project: "env-a:project-a", labels: ["bug"] });
    const chips = filtered.root.find(
      (node) => node.type === "ul" && node.props["aria-label"] === "Applied filters",
    );
    expect(textOf(chips)).toBe("Label: bug");
    expect(
      controlsRow(filtered).findAll(
        (node) => node.type === "ul" && node.props["aria-label"] === "Applied filters",
      ),
    ).toEqual([]);
  });
});

describe("Work label and assignee filters", () => {
  const textOf = (node: ReactTestInstance | string): string =>
    typeof node === "string" ? node : node.children.map(textOf).join("");
  beforeEach(() => {
    world.sources.mockImplementation(() => ({
      sources: [
        {
          sourceId,
          kind: "github",
          config: { kind: "github" },
          label: "Issues",
          health: { status: "ok" },
          capabilities: { create: false, people: true },
        },
      ],
    }));
    world.items = [
      item("mine-auth", { labels: ["auth", "urgent"], assignee: mine }),
      item("their-auth", { labels: ["auth", "urgent"], assignee: theirs }),
      item("mine-ui", { labels: ["ui"], assignee: mine }),
    ];
  });

  it("combines saved assignment with all selected labels and clears both", async () => {
    const view = await open({ project: "env-a:project-a", labels: ["urgent", "auth"] });
    expect(rows(view).map((row) => row.text)).toEqual([expect.stringContaining("mine-auth")]);
    expect(lastListRead()).toMatchObject({ assignee: "me", labels: ["auth", "urgent"] });
    await act(async () => appliedClear(view)!.props.onClick());
    const next = world.navigate.mock.lastCall?.[0].search;
    await act(async () => view.update(createElement(WorkRouteView, { search: next })));
    expect(rows(view)).toHaveLength(3);
    expect(lastListRead()?.assignee).toBeUndefined();
    expect(lastListRead()?.labels).toEqual([]);
  });

  it("applies labels absent from the first page and resets pagination", async () => {
    world.pageSize = 30;
    world.items = [
      ...Array.from({ length: 35 }, (_, index) => item(`other-${index}`, { assignee: mine })),
      item("matching", { labels: ["later"], assignee: mine }),
    ];
    const view = await open({ project: "env-a:project-a" });
    const more = view.root
      .findAllByType("button")
      .find((node) => labelOf(node.props.children) === "Load more items")!;
    await act(async () => more.props.onClick());
    expect(lastListRead()?.pageCount).toBe(2);
    await openFilterField(view, "labels");
    const input = view.root.findByProps({ "aria-label": "Find a filter" });
    await act(async () => input.props.onChange({ target: { value: "lat" } }));
    // The label the second page's item carries is offered with its count.
    const add = view.root
      .findAllByType("button")
      .find((node) => node.props["aria-pressed"] === false && textOf(node) === "later1")!;
    await act(async () => add.props.onClick());
    const next = world.navigate.mock.lastCall?.[0].search;
    await act(async () => view.update(createElement(WorkRouteView, { search: next })));
    expect(lastListRead()?.pageCount).toBe(1);
    expect(rows(view).map((row) => row.text)).toEqual([expect.stringContaining("matching")]);
  });

  it("opens a linked item outside the saved assigned-to-me filter without changing that preference", async () => {
    const view = await open(linkTo("their-auth"));
    expect(lastListRead()?.assignee).toBeUndefined();
    expect(rows(view).filter((row) => row.current)).toEqual([
      { current: true, text: expect.stringContaining("their-auth") },
    ]);
    expect(JSON.parse(stored.get(PREFERENCES_KEY)!).assignedToMe).toBe(true);
    expect(setItem).not.toHaveBeenCalled();
  });

  it("saves an explicit assignment choice and writes no view", async () => {
    const view = await open({ project: "env-a:project-a" });
    await openFilterField(view, "assignee");
    const toggle = view.root
      .findAllByType("button")
      .find((node) => node.props["aria-pressed"] !== undefined && textOf(node) === "Me")!;
    expect(toggle.props["aria-pressed"]).toBe(true);
    await act(async () => toggle.props.onClick());
    const next = world.navigate.mock.lastCall?.[0].search;
    await act(async () => view.update(createElement(WorkRouteView, { search: next })));
    expect(rows(view)).toHaveLength(3);
    expect(JSON.parse(stored.get(PREFERENCES_KEY)!)).toEqual({ assignedToMe: false });
  });
});

describe("the Work Filter menu", () => {
  const textOf = (node: ReactTestInstance | string): string =>
    typeof node === "string" ? node : node.children.map(textOf).join("");
  const chips = (view: ReactTestRenderer) =>
    view.root
      .findAll((node) => node.type === "ul" && node.props["aria-label"] === "Applied filters")
      .flatMap((list) =>
        list
          .findAllByType("button")
          .filter((chip) => chip.props["aria-label"] === undefined)
          .map((chip) => textOf(chip)),
      );
  // Matched by its name alone; a count may follow it.
  const option = (view: ReactTestRenderer, text: string) =>
    view.root
      .findAllByType("button")
      .find(
        (node) =>
          node.props["aria-pressed"] !== undefined &&
          textOf(node.findAllByType("span")[0]!) === text,
      );
  const countOf = (view: ReactTestRenderer, text: string) => {
    const spans = option(view, text)?.findAllByType("span") ?? [];
    return spans.length > 1 ? textOf(spans[1]!) : undefined;
  };
  const sections = (view: ReactTestRenderer) =>
    view.root
      .findAll((node) => node.type === "section" && node.props["aria-label"] !== undefined)
      .map((node) => node.props["aria-label"]);
  const follow = async (view: ReactTestRenderer) => {
    const next = world.navigate.mock.lastCall?.[0].search;
    await act(async () => view.update(createElement(WorkRouteView, { search: next })));
    return next as Record<string, unknown>;
  };

  beforeEach(() => {
    world.features = new Set(["sources", "items.unknown-status", "items.filters"]);
    world.sources.mockImplementation(() => ({
      sources: [
        {
          sourceId,
          kind: "jira",
          config: { kind: "jira" },
          label: "Issues",
          health: { status: "ok" },
          capabilities: { create: false, people: true, filters: ["assignee", "type", "status"] },
        },
      ],
    }));
    world.workflows.mockImplementation(() => ({
      statuses: new Map([[sourceId, [{ id: "3", name: "In Review", status: "in_progress" }]]]),
      priorities: new Map(),
      waiting: false,
    }));
  });

  it("is one menu of assignee, type, status and labels, without an Assigned to me toggle", async () => {
    stored = new Map([[PREFERENCES_KEY, JSON.stringify({ assignedToMe: false })]]);
    // A status the listed items carry is offered above the fold of every other status.
    world.items = [
      item("PROJ-1", {
        nativeType: { id: "1", name: "Bug" },
        nativeStatus: { id: "2", name: "In Review" },
      } as Partial<TestItem>),
    ];
    const view = await open({ project: "env-a:project-a" });
    const menus = view.root.findAllByType("button").filter((node) => textOf(node) === "Filter");
    expect(menus).toHaveLength(1);
    expect(filterFields(view)).toEqual(["assignee", "type", "status", "labels"]);
    // The first level lists each field as a section of its top values, titled to open it.
    expect(sections(view)).toEqual(["Assignee", "Type", "Status", "Labels"]);
    const offered = async (field: string, texts: ReadonlyArray<string>) => {
      await openFilterField(view, field);
      return texts.map((text) => option(view, text) !== undefined);
    };
    expect(await offered("assignee", ["Me", "Unassigned"])).toEqual([true, true]);
    expect(await offered("type", ["Bug"])).toEqual([true]);
    expect(await offered("status", ["In Review"])).toEqual([true]);
    expect(
      view.root.findAllByType("button").some((node) => textOf(node) === "Assigned to me"),
    ).toBe(false);
  });

  it("reads a stored Assigned to me as Assignee: Me", async () => {
    stored = new Map([[PREFERENCES_KEY, JSON.stringify({ assignedToMe: true })]]);
    const view = await open({ project: "env-a:project-a" });
    expect(chips(view)).toEqual(["Assignee: Me"]);
    await openFilterField(view, "assignee");
    expect(option(view, "Me")?.props["aria-pressed"]).toBe(true);
    expect(lastListRead()).toMatchObject({ assignee: "me" });
  });

  it("narrows the list to a person found by search, which replaces Me", async () => {
    stored = new Map([[PREFERENCES_KEY, JSON.stringify({ assignedToMe: true })]]);
    const view = await open({ project: "env-a:project-a" });
    await openFilterField(view, "assignee");
    const find = view.root.findByProps({ "aria-label": "Find a filter" });
    await act(async () => find.props.onChange({ target: { value: "ad" } }));
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    await act(async () => option(view, "Ada")!.props.onClick());
    const next = await follow(view);
    expect(next).toMatchObject({ assignedToMe: false, assignee: { id: "acc-ada", label: "Ada" } });
    expect(chips(view)).toEqual(["Assignee: Ada"]);
    expect(lastListRead()).toMatchObject({ assignedTo: "acc-ada" });
    expect(lastListRead()?.assignee).toBeUndefined();
    expect(JSON.parse(stored.get(PREFERENCES_KEY)!).assignedToMe).toBe(false);
  });

  it("removes one chip and leaves the other filters applied", async () => {
    stored = new Map([[PREFERENCES_KEY, JSON.stringify({ assignedToMe: false })]]);
    const view = await open({
      project: "env-a:project-a",
      assignee: "unassigned",
      types: ["Bug", "Task"],
      statusNames: ["In Review"],
      labels: ["auth"],
    });
    expect(chips(view)).toEqual([
      "Assignee: Unassigned",
      "Type: 2 types",
      "Status: In Review",
      "Label: auth",
    ]);
    expect(lastListRead()).toMatchObject({
      assignedTo: null,
      types: ["Bug", "Task"],
      statusNames: ["In Review"],
      labels: ["auth"],
    });
    const chip = view.root.findByProps({ "aria-label": "Remove filter Type: 2 types" });
    await act(async () => chip.props.onClick());
    await follow(view);
    expect(chips(view)).toEqual(["Assignee: Unassigned", "Status: In Review", "Label: auth"]);
    expect(lastListRead()).toMatchObject({
      assignedTo: null,
      types: [],
      statusNames: ["In Review"],
      labels: ["auth"],
    });
  });

  it("offers no status filter on the board, whose columns are the statuses", async () => {
    stored = new Map([[PREFERENCES_KEY, JSON.stringify({ assignedToMe: false })]]);
    const view = await open({
      project: "env-a:project-a",
      layout: "board",
      statusNames: ["In Review"],
    });
    expect(filterFields(view)).not.toContain("status");
    expect(chips(view)).toEqual([]);
    expect(lastListRead()?.statusNames).toEqual([]);
  });

  it("offers only what a source applies, and nothing new from a server without the feature", async () => {
    world.features = new Set(["sources", "items.unknown-status"]);
    const view = await open({ project: "env-a:project-a", types: ["Bug"] });
    expect(filterFields(view)).toEqual(["assignee", "labels"]);
    await openFilterField(view, "assignee");
    expect(option(view, "Me")).toBeDefined();
    expect(option(view, "Unassigned")).toBeUndefined();
    expect(chips(view)).toEqual(["Assignee: Me"]);
    expect(lastListRead()?.types).toEqual([]);
  });

  describe("by fix version", () => {
    const markdownId = WorkSourceId.make("0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");
    beforeEach(() => {
      world.sources.mockImplementation(() => ({
        sources: [
          {
            sourceId,
            kind: "jira",
            config: { kind: "jira" },
            label: "Issues",
            health: { status: "ok" },
            capabilities: {
              create: false,
              people: true,
              statuses: [],
              filters: ["assignee", "type", "status", "version"],
            },
          },
          {
            sourceId: markdownId,
            kind: "markdown",
            config: { kind: "markdown" },
            label: "Tasks",
            health: { status: "ok" },
            capabilities: { create: false, people: false, statuses: [], filters: ["assignee"] },
          },
        ],
      }));
      stored = new Map([[PREFERENCES_KEY, JSON.stringify({ assignedToMe: false })]]);
    });
    const versionLines = (view: ReactTestRenderer) =>
      view.root.findAll((node) => node.type === "aside" && node.props["data-version"] === true);

    it("offers unreleased versions with released ones folded, and narrows the list to one", async () => {
      const view = await open({ project: "env-a:project-a" });
      expect(filterFields(view)).toContain("version");
      await openFilterField(view, "version");
      expect(option(view, "1.4")).toBeDefined();
      expect(option(view, "1.3")).toBeUndefined();
      const fold = view.root.find(
        (node) => node.type === "button" && textOf(node) === "Released (1)",
      );
      await act(async () => fold.props.onClick());
      expect(option(view, "1.3")).toBeDefined();
      await act(async () => option(view, "1.4")!.props.onClick());
      const next = await follow(view);
      expect(next).toMatchObject({ fixVersions: ["1.4"] });
      expect(chips(view)).toEqual(["Fix version: 1.4"]);
    });

    it("asks only the Jira source for that fix version, the Markdown source contributing nothing", async () => {
      const view = await open({ project: "env-a:project-a", fixVersions: ["1.4"] });
      const read = lastListRead();
      expect(read).toMatchObject({ fixVersions: ["1.4"] });
      expect(read?.sources?.map((source) => source.sourceId)).toEqual([sourceId]);
      expect(versionLines(view).map((line) => [line.props.sourceId, line.props.names])).toEqual([
        [sourceId, ["1.4"]],
      ]);
    });

    it("reads both sources again once the version filter is removed", async () => {
      const view = await open({ project: "env-a:project-a", fixVersions: ["1.4"] });
      const chip = view.root.findByProps({ "aria-label": "Remove filter Fix version: 1.4" });
      await act(async () => chip.props.onClick());
      await follow(view);
      expect(lastListRead()?.sources?.map((source) => source.sourceId)).toEqual([
        sourceId,
        markdownId,
      ]);
      expect(versionLines(view)).toEqual([]);
    });

    it("hands every chosen version to the version lines, following a rename of one", async () => {
      const view = await open({ project: "env-a:project-a", fixVersions: ["1.4", "1.3"] });
      expect(lastListRead()).toMatchObject({ fixVersions: ["1.4", "1.3"] });
      const [lines] = versionLines(view);
      expect(lines?.props.names).toEqual(["1.4", "1.3"]);
      await act(async () => lines!.props.onRenamed("1.3", "1.3.1"));
      expect(await follow(view)).toMatchObject({ fixVersions: ["1.4", "1.3.1"] });
    });
  });

  describe("types, counts and a project's own filters", () => {
    const typed = (itemId: string, type: string, status = "In Review") =>
      item(itemId, {
        nativeType: { id: type, name: type },
        nativeStatus: { id: status, name: status },
      } as Partial<TestItem>);

    beforeEach(() => {
      stored = new Map([[PREFERENCES_KEY, JSON.stringify({ assignedToMe: false })]]);
    });

    it("lists every type of the project under a version filter, muting those it leaves out", async () => {
      world.features = new Set([
        "sources",
        "items.unknown-status",
        "items.filters",
        "sources.types",
      ]);
      world.sources.mockImplementation(() => ({
        sources: [
          {
            sourceId,
            kind: "jira",
            config: { kind: "jira" },
            label: "Issues",
            health: { status: "ok" },
            capabilities: {
              create: false,
              people: true,
              filters: ["assignee", "type", "status", "version"],
            },
          },
        ],
      }));
      world.typeNames = ["Bug", "Epic", "Story"];
      // The server's answer to the version filter: its stories alone.
      world.items = [typed("PROJ-1", "Story")];
      const view = await open({ project: "env-a:project-a", fixVersions: ["1.4"] });
      await openFilterField(view, "type");
      expect(
        ["Bug", "Epic", "Story"].map((type) => [
          type,
          option(view, type)?.props["data-muted"] === true,
          countOf(view, type),
        ]),
      ).toEqual([
        ["Bug", true, "0"],
        ["Epic", true, "0"],
        ["Story", false, "1"],
      ]);
      await openFilterField(view, "status");
      expect(countOf(view, "In Review")).toBe("1");
    });

    it("counts the board's loaded cards beside each type, muting a type with none", async () => {
      world.features = new Set([
        "sources",
        "items.unknown-status",
        "items.filters",
        "sources.types",
      ]);
      world.typeNames = ["Bug", "Epic", "Story"];
      world.items = [typed("PROJ-1", "Story"), typed("PROJ-2", "Story"), typed("PROJ-3", "Bug")];
      // Its done columns are folded, so their cards are unread, as on a board just opened.
      const view = await open({ project: "env-a:project-a", layout: "board" });
      await openFilterField(view, "type");
      expect(
        ["Bug", "Epic", "Story"].map((type) => [
          type,
          option(view, type)?.props["data-muted"] === true,
          countOf(view, type),
        ]),
      ).toEqual([
        ["Bug", false, "1"],
        ["Epic", true, "0"],
        ["Story", false, "2"],
      ]);
    });

    it("counts the board's loaded cards under its other filters while done ones remain", async () => {
      world.pageSize = 1;
      world.items = [
        { ...typed("PROJ-1", "Bug"), labels: ["auth"] },
        { ...typed("PROJ-2", "Story"), labels: ["ui"] },
        { ...typed("PROJ-3", "Story"), labels: ["auth"] },
        { ...typed("PROJ-4", "Bug"), labels: ["auth"], status: "done" },
        { ...typed("PROJ-5", "Bug"), labels: ["auth"], status: "done" },
      ];
      // The filter reads the done columns too, one page of them so far.
      const view = await open({ project: "env-a:project-a", layout: "board", labels: ["auth"] });
      await openFilterField(view, "type");
      expect([countOf(view, "Bug"), countOf(view, "Story")]).toEqual(["2", "1"]);
    });

    it("keeps the Type section and its options while the list reloads after a choice", async () => {
      world.items = [
        { ...typed("PROJ-1", "Bug"), labels: ["auth"] },
        { ...typed("PROJ-2", "Story"), labels: ["auth"] },
      ];
      // Filtered, the list is flat and read whole, so its counts are known.
      const view = await open({ project: "env-a:project-a", labels: ["auth"] });
      await openFilterField(view, "type");
      expect([countOf(view, "Bug"), countOf(view, "Story")]).toEqual(["1", "1"]);
      world.pagedList.mockImplementation(() => [
        {
          sourceId,
          pages: {
            items: [],
            nextCursor: null,
            waiting: true,
            failed: false,
            stale: false,
            updatedAt: 0,
          },
        },
      ]);
      await act(async () => option(view, "Story")!.props.onClick());
      await follow(view);
      expect(sections(view)).toEqual(["Type"]);
      expect(["Bug", "Story"].map((type) => option(view, type) !== undefined)).toEqual([
        true,
        true,
      ]);
      // A count of a list still being read is not known, so nothing is muted for it.
      expect([countOf(view, "Bug"), option(view, "Bug")?.props["data-muted"]]).toEqual([
        undefined,
        undefined,
      ]);
    });

    it("reopens a project from Projects with the filters, search and sort it was left with", async () => {
      const gamma = ProjectId.make("project-gamma");
      const key = `env-a:${gamma}`;
      world.projects = [
        { environmentId: envA, id: gamma, title: "Gamma", isScratch: false },
        project(envA, "Other"),
      ];
      const reopen = async () => {
        await act(async () => buttonLabelled(projectView, "Projects")!.props.onClick());
        expect(world.navigate).toHaveBeenLastCalledWith({ to: "/work", search: {} });
        await act(async () => projectView.unmount());
        const page = await open({});
        const row = page.root.find(
          (node) => node.type === "div" && node.props["data-work-project"] === key,
        );
        await act(async () => row.findByType("button").props.onClick());
        return open(world.navigate.mock.lastCall?.[0].search);
      };

      let projectView = await open({
        project: key,
        types: ["Bug"],
        labels: ["auth"],
        q: "login",
        sortBy: "priority",
      });
      projectView = await reopen();
      expect(chips(projectView)).toEqual(["Type: Bug", "Label: auth"]);
      expect(lastListRead()).toMatchObject({ search: "login", types: ["Bug"], labels: ["auth"] });
      expect(world.navigate.mock.lastCall?.[0].search).toMatchObject({
        project: key,
        q: "login",
        sortBy: "priority",
      });

      // Nothing matches, so the one clear control is the empty list's own.
      const clears = projectView.root
        .findAllByType("button")
        .filter((node) => /^Clear (search|filters)$/.test(textOf(node)));
      expect(clears.map(textOf)).toEqual(["Clear filters"]);
      await act(async () => clears[0]!.props.onClick());
      await follow(projectView);
      expect(chips(projectView)).toEqual([]);
      projectView = await reopen();
      expect(chips(projectView)).toEqual([]);
      expect(lastListRead()?.search).toBeUndefined();
    });
  });
});

describe("a row holding an unsent comment", () => {
  const unsentMarks = (view: ReactTestRenderer, itemId: string) =>
    view.root
      .find(
        (node) => node.type === "div" && node.props["data-work-item"] === `${sourceId}:${itemId}`,
      )
      .findAll((node) => node.type === "svg" && node.props["aria-label"] === "Unsent comment");

  afterEach(() => useWorkCommentDrafts.setState({ byKey: {} }));

  it("shows a pencil until the draft is emptied", async () => {
    world.items = [item("fd-a"), item("fd-b")];
    useWorkCommentDrafts.setState({
      byKey: { [`env-a:${sourceId}:fd-a`]: { body: "half a thought", mentions: [] } },
    });
    const view = await open({ project: "env-a:project-a" });
    expect(unsentMarks(view, "fd-a")).toHaveLength(1);
    expect(unsentMarks(view, "fd-b")).toHaveLength(0);

    await act(async () => useWorkCommentDrafts.setState({ byKey: {} }));
    expect(unsentMarks(view, "fd-a")).toHaveLength(0);
  });
});

describe("Work list order", () => {
  it("holds its rows in place when a refetch returns an edited item as the newer", async () => {
    world.items = [
      item("fd-a", { updatedAt: "2026-12-02T00:00:00.000Z" }),
      item("fd-b", { updatedAt: "2026-12-01T00:00:00.000Z" }),
    ];
    const search = validateWorkSearch({ project: "env-a:project-a" });
    const view = await open({ project: "env-a:project-a" });
    expect(rows(view).map((row) => row.text)).toEqual([
      expect.stringContaining("fd-a"),
      expect.stringContaining("fd-b"),
    ]);

    world.items = [
      world.items[0]!,
      item("fd-b", { updatedAt: "2026-12-03T00:00:00.000Z", labels: ["edited"] }),
    ];
    await act(async () => view.update(createElement(WorkRouteView, { search })));

    expect(rows(view).map((row) => row.text)).toEqual([
      expect.stringContaining("fd-a"),
      expect.stringContaining("fd-b"),
    ]);
  });
});

describe("grouping the list by whose move it is", () => {
  const shellOf = (id: string, patch: object) => ({
    id: ThreadId.make(id),
    title: id,
    environmentId: envA,
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    settledAt: null,
    archivedAt: null,
    ...patch,
  });
  const summary = (view: ReactTestRenderer) =>
    groups(view).map(({ header, open, rows: listed }) => ({ header, open, rows: listed }));

  beforeEach(() => {
    world.items = [
      item("fd-done-1", { status: "done", updatedAt: "2026-10-31T09:00:00.000Z" }),
      item("fd-asks", { status: "in_progress", updatedAt: "2026-10-31T08:00:00.000Z" }),
      item("fd-new", { updatedAt: "2026-10-31T07:00:00.000Z" }),
      item("fd-runs", { status: "in_progress", updatedAt: "2026-10-31T06:00:00.000Z" }),
      item("fd-gone", { status: "cancelled", updatedAt: "2026-10-31T05:00:00.000Z" }),
      item("fd-later", { updatedAt: "2026-10-31T04:00:00.000Z" }),
    ];
    world.links = [
      { ref: refOf("fd-asks"), threadId: "asks" },
      { ref: refOf("fd-runs"), threadId: "runs" },
    ];
    world.shells = [
      shellOf("asks", { hasPendingUserInput: true }),
      shellOf("runs", { latestRun: { status: "running" } }),
    ];
  });

  it("puts items under counted headers in order, Done folded and the others open", async () => {
    const shown = await open({ project: "env-a:project-a" });
    expect(summary(shown)).toEqual([
      { header: "Needs you1", open: true, rows: ["fd-asks"] },
      { header: "In progress1", open: true, rows: ["fd-runs"] },
      { header: "Not started2", open: true, rows: ["fd-new", "fd-later"] },
      // Unread until it is unfolded, so it counts nothing yet.
      { header: "Done", open: false, rows: [] },
    ]);
    expect(shown.root.findAll((node) => node.props.role === "list")).toHaveLength(1);
    expect(lastClosedRead()).toBeUndefined();
  });

  it("opens Done on click and folds it again", async () => {
    const view = await open({ project: "env-a:project-a" });
    await act(async () =>
      groups(view)
        .find((group) => group.name === "Done")!
        .toggle(),
    );
    expect(groups(view).at(-1)).toMatchObject({
      header: "Done2",
      open: true,
      rows: ["fd-done-1", "fd-gone"],
    });
    await act(async () =>
      groups(view)
        .find((group) => group.name === "Needs you")!
        .toggle(),
    );
    expect(groups(view)[0]).toMatchObject({ open: false, rows: [] });
    await act(async () =>
      groups(view)
        .find((group) => group.name === "Done")!
        .toggle(),
    );
    expect(groups(view).at(-1)).toMatchObject({ open: false, rows: [] });
  });

  it("counts every open item exactly, and Done n+ once read while more pages exist", async () => {
    // One item a page: the four open items fit the automatic budget of five.
    world.pageSize = 1;
    const view = await open({ project: "env-a:project-a" });
    expect(groups(view).map((group) => group.header)).toEqual([
      "Needs you1",
      "In progress1",
      "Not started2",
      "Done",
    ]);
    expect(buttonLabelled(view, "Load more open items")).toBeUndefined();
    expect(buttonLabelled(view, "Load more items")).toBeUndefined();

    await act(async () =>
      groups(view)
        .find((group) => group.name === "Done")!
        .toggle(),
    );
    expect(groups(view).at(-1)).toMatchObject({ header: "Done1+", rows: ["fd-done-1"] });
    await act(async () => buttonLabelled(view, "Load more done items")!.props.onClick());
    expect(lastClosedRead()?.pageCount).toBe(2);
    expect(groups(view).at(-1)).toMatchObject({ header: "Done2", rows: ["fd-done-1", "fd-gone"] });
    expect(buttonLabelled(view, "Load more done items")).toBeUndefined();
  });

  it("marks open groups n+ and offers more under the last one when the budget stops them", async () => {
    world.pageSize = 1;
    world.items = [
      ...world.items,
      item("fd-older", { updatedAt: "2026-10-31T03:00:00.000Z" }),
      item("fd-oldest", { updatedAt: "2026-10-31T02:00:00.000Z" }),
    ];
    const view = await open({ project: "env-a:project-a" });
    expect(lastListRead()?.pageCount).toBe(5);
    expect(groups(view).map((group) => group.header)).toEqual([
      "Needs you1+",
      "In progress1+",
      "Not started3+",
      "Done",
    ]);
    await act(async () => buttonLabelled(view, "Load more open items")!.props.onClick());
    expect(lastListRead()?.pageCount).toBe(6);
    expect(groups(view).find((group) => group.name === "Not started")?.header).toBe("Not started4");
  });

  it.each([
    ["a search", { q: "fd-" }],
    ["a label filter", { labels: ["work"] }],
  ])("shows All as one flat list in one read while %s is on", async (_, filter) => {
    world.items = world.items.map((entry) => ({ ...entry, labels: ["work"] }));
    const view = await open({ project: "env-a:project-a", ...filter });
    expect(groups(view)).toEqual([]);
    expect(rows(view).map(({ text }) => text.split(" ")[0])).toEqual([
      "fd-done-1",
      "fd-asks",
      "fd-new",
      "fd-runs",
      "fd-gone",
      "fd-later",
    ]);
    expect(listReads().every((input) => input.statuses === undefined)).toBe(true);
  });

  it("lists the item a search names by its key first, then the rest in the list's order", async () => {
    world.items = [
      item("fd-newer", { title: "After fd-later", updatedAt: "2026-11-01T00:00:00.000Z" }),
      ...world.items,
    ];
    const view = await open({ project: "env-a:project-a", q: "fd-later" });
    expect(groups(view)).toEqual([]);
    expect(rows(view).map(({ text }) => text.split(" ")[0])).toEqual(["fd-later", "fd-newer"]);
  });

  it("brings the groups and Done's fold back once the search is cleared", async () => {
    const view = await open({ project: "env-a:project-a", q: "fd-done" });
    expect(groups(view)).toEqual([]);
    expect(rows(view).map(({ text }) => text.split(" ")[0])).toEqual(["fd-done-1"]);
    await act(async () =>
      view.update(
        createElement(WorkRouteView, {
          search: validateWorkSearch({ project: "env-a:project-a" }),
        }),
      ),
    );
    expect(summary(view).map(({ header, open }) => ({ header, open }))).toEqual([
      { header: "Needs you1", open: true },
      { header: "In progress1", open: true },
      { header: "Not started2", open: true },
      { header: "Done", open: false },
    ]);
  });

  it("comes back with its folds as they were left, after another page was open", async () => {
    const toggle = (view: ReactTestRenderer, name: string) =>
      act(async () =>
        groups(view)
          .find((group) => group.name === name)!
          .toggle(),
      );
    const left = await open({ project: "env-a:project-a" });
    await toggle(left, "Needs you");
    await toggle(left, "Done");
    const folds = summary(left).map(({ open }) => open);
    expect(folds).toEqual([false, true, true, true]);
    await act(async () => left.unmount());
    views = [];
    const back = await open({ project: "env-a:project-a" });
    expect(summary(back).map(({ open }) => open)).toEqual(folds);
  });

  it("opens on All, Needs you first, with no stored view", async () => {
    stored = new Map();
    const view = await open({ project: "env-a:project-a" });
    expect(groups(view).map((group) => group.name)).toEqual([
      "Needs you",
      "In progress",
      "Not started",
      "Done",
    ]);
  });

  it("ignores a stored Ready view, grouping the list with Done folded and unread", async () => {
    stored = new Map([[PREFERENCES_KEY, JSON.stringify({ view: "ready", assignedToMe: false })]]);
    const view = await open({ project: "env-a:project-a" });
    expect(summary(view).map(({ header, open }) => ({ header, open }))).toEqual([
      { header: "Needs you1", open: true },
      { header: "In progress1", open: true },
      { header: "Not started2", open: true },
      { header: "Done", open: false },
    ]);
    expect(lastClosedRead()).toBeUndefined();
    await act(async () =>
      groups(view)
        .find((group) => group.name === "Done")!
        .toggle(),
    );
    expect(lastClosedRead()?.statuses).toEqual(["done", "cancelled"]);
    expect(groups(view).at(-1)?.rows).toEqual(["fd-done-1", "fd-gone"]);
  });

  it("lists in-progress items no thread waits on under In progress", async () => {
    // A settled thread's link leaves the project's link list; the item still says it was worked on.
    world.items = [
      item("fd-alone", {
        status: "in_progress",
        updatedAt: "2026-10-31T10:00:00.000Z",
        worked: true,
      }),
      item("fd-by-hand", { status: "in_progress", updatedAt: "2026-10-31T09:00:00.000Z" }),
      ...world.items,
    ];
    const view = await open({ project: "env-a:project-a" });
    expect(groups(view)[0]).toMatchObject({ name: "Needs you", rows: ["fd-asks"] });
    // Whoever works on it moves it next, whether a thread once worked on it or it moved by hand.
    expect(groups(view).find((group) => group.name === "In progress")?.rows).toEqual(
      expect.arrayContaining(["fd-alone", "fd-by-hand"]),
    );
  });

  it("places rows by the hint the injected row signal's module gives", async () => {
    const hints: Record<string, "yours" | "working" | "queued"> = {
      "fd-new": "queued",
      "fd-later": "yours",
      "fd-done-1": "working",
    };
    const rowSignal = Object.assign(() => null, {
      GroupHints: ({
        children,
      }: {
        children: (hintOf: (entry: { key: string }) => string | null) => ReactNode;
      }) => children((entry) => hints[entry.key] ?? null),
    });
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(WorkRouteView, {
          search: validateWorkSearch({ project: "env-a:project-a" }),
          rowSignal: rowSignal as never,
        }),
      );
    });
    views.push(view);
    expect(summary(view)).toEqual([
      { header: "Needs you2", open: true, rows: ["fd-asks", "fd-later"] },
      { header: "In progress1", open: true, rows: ["fd-runs"] },
      { header: "Queued1", open: true, rows: ["fd-new"] },
      { header: "Done", open: false, rows: [] },
    ]);
  });
});

describe("an item another item holds", () => {
  const held = (itemId: string) =>
    item(itemId, { blocked: true, blockedBy: ["fd-first"], updatedAt: "2026-10-30T00:00:00.000Z" });
  /** A row signal that hints `queued` for the keys given and places them as Factory does. */
  const queueing = (queued: ReadonlyArray<string>, badge?: { key: string; text: string }) =>
    Object.assign(
      ({ item: shown, fallback }: { item: TestItem; fallback: ReactNode }) =>
        badge?.key === shown.key ? createElement("span", null, badge.text) : fallback,
      {
        GroupHints: ({
          children,
        }: {
          children: (hintOf: (entry: { key: string }) => string | null) => ReactNode;
        }) => children((entry) => (queued.includes(entry.key) ? "queued" : null)),
        queuePlaces: (
          items: ReadonlyArray<TestItem>,
          keyOf: (ref: { sourceId: string; itemId: string }) => string | undefined,
        ) =>
          items.map((entry) => ({
            item: entry,
            place: entry.blocked
              ? {
                  kind: "after",
                  key: keyOf({ sourceId, itemId: entry.blockedBy[0]! }) ?? entry.blockedBy[0],
                }
              : { kind: "next" },
          })),
      },
    );
  const show = async (raw: Record<string, unknown>, rowSignal?: unknown) => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(WorkRouteView, {
          search: validateWorkSearch(raw),
          ...(rowSignal === undefined ? {} : { rowSignal: rowSignal as never }),
        }),
      );
    });
    views.push(view);
    return view;
  };
  /** Every text a row's button holds, its accessible name, however deep it sits. */
  const deepText = (node: ReactTestInstance): string =>
    node.children.map((child) => (typeof child === "string" ? child : deepText(child))).join(" ");
  const rowOf = (view: ReactTestRenderer, key: string) =>
    deepText(
      view.root
        .find(
          (node) =>
            node.props["data-work-item"] !== undefined &&
            String(node.props["data-work-item"]).endsWith(`:${key}`),
        )
        .find((node) => node.type === "button" && "aria-current" in node.props),
    );
  const occurrences = (text: string, part: string) => text.split(part).length - 1;
  const boardPlace = (view: ReactTestRenderer, key: string) => {
    const props = view.root.findAllByType("aside").find((node) => node.props["data-board"])!.props;
    const entries = props.entries as ReadonlyArray<{ item: TestItem }>;
    const meta = (props.metaOf as (entry: { item: TestItem }) => ReadonlyArray<WorkRowMetaPart>)(
      entries.find((entry) => entry.item.key === key)!,
    );
    const place = meta.find((part) => part.kind === "place");
    return place?.kind === "place" ? place.text : undefined;
  };

  beforeEach(() => {
    world.items = [item("fd-first"), held("fd-held")];
  });

  it("says what its row waits on instead of Blocked", async () => {
    const view = await show({ project: "env-a:project-a" });
    const text = rowOf(view, "fd-held");
    expect(text).not.toContain("Blocked");
    expect(text).toContain("waits on fd-first");
    expect(rowOf(view, "fd-first")).not.toContain("waits on");
  });

  it("names a queued row's blocker once, as its place", async () => {
    const view = await show({ project: "env-a:project-a" }, queueing(["fd-held"]));
    const text = rowOf(view, "fd-held");
    expect(occurrences(text, "after fd-first")).toBe(1);
    expect(text).not.toContain("waits on");
    expect(text).not.toContain("Blocked");
  });

  it("hands the board's cards the text their rows show", async () => {
    world.items = [...world.items, held("fd-queued")];
    const view = await show(
      { project: "env-a:project-a", layout: "board" },
      queueing(["fd-queued"]),
    );
    expect(boardPlace(view, "fd-held")).toBe("waits on fd-first");
    expect(boardPlace(view, "fd-queued")).toBe("after fd-first");
    expect(boardPlace(view, "fd-first")).toBeUndefined();
  });

  it("keeps the Blocked mark of a delivery that waits on the owner", async () => {
    world.items = [...world.items, item("fd-owner")];
    const view = await show(
      { project: "env-a:project-a" },
      queueing([], { key: "fd-owner", text: "Blocked" }),
    );
    expect(rowOf(view, "fd-owner")).toContain("Blocked");
    expect(rowOf(view, "fd-held")).not.toContain("Blocked");
  });
});

describe("a new search while its read is out", () => {
  const serve = world.pagedList.getMockImplementation;
  /** Holds every read of a search out, as the server does until it answers. */
  const holdSearchReads = () => {
    const answer = serve()!;
    world.pagedList.mockImplementation((input: PagedListInput) =>
      input.search === undefined
        ? answer(input)
        : [
            {
              sourceId,
              pages: {
                items: [],
                nextCursor: null,
                waiting: true,
                failed: false,
                stale: false,
                updatedAt: 0,
              },
            },
          ],
    );
    return () => world.pagedList.mockImplementation(answer);
  };
  const visit = async (view: ReactTestRenderer, search: Record<string, unknown>) => {
    await act(async () =>
      view.update(createElement(WorkRouteView, { search: validateWorkSearch(search) })),
    );
  };
  const keys = (view: ReactTestRenderer) => rows(view).map(({ text }) => text.split(" ")[0]);
  const skeleton = (view: ReactTestRenderer) =>
    JSON.stringify(view.toJSON()).includes("Loading work items");

  beforeEach(() => {
    world.items = [
      item("fd-aaaaaa", { title: "Fix the login form", updatedAt: "2026-10-31T03:00:00.000Z" }),
      item("fd-bbbbbb", {
        title: "Write the guide",
        labels: ["Login"],
        updatedAt: "2026-10-31T02:00:00.000Z",
      }),
      item("fd-cccccc", { title: "Tidy the board", updatedAt: "2026-10-31T01:00:00.000Z" }),
    ];
  });

  it("narrows the rows on screen by title and label, with no skeleton, then takes the answer", async () => {
    const view = await open({ project: "env-a:project-a" });
    expect(keys(view)).toEqual(["fd-aaaaaa", "fd-bbbbbb", "fd-cccccc"]);
    const answer = holdSearchReads();
    await visit(view, { project: "env-a:project-a", q: "LOGIN" });
    expect(lastListRead()?.search).toBe("LOGIN");
    expect(skeleton(view)).toBe(false);
    expect(keys(view)).toEqual(["fd-aaaaaa", "fd-bbbbbb"]);
    // The server matches titles alone here, so its answer drops the label match.
    answer();
    await visit(view, { project: "env-a:project-a", q: "login" });
    expect(keys(view)).toEqual(["fd-aaaaaa"]);
  });

  it("narrows a search further from the last answer, listing a key match first", async () => {
    world.items = [
      item("fd-dddddd", {
        title: "After the fd-cccccc fix",
        updatedAt: "2026-11-01T00:00:00.000Z",
      }),
      ...world.items,
    ];
    const view = await open({ project: "env-a:project-a", q: "the" });
    expect(keys(view)).toEqual(["fd-dddddd", "fd-aaaaaa", "fd-bbbbbb", "fd-cccccc"]);
    holdSearchReads();
    await visit(view, { project: "env-a:project-a", q: "fd-cccccc" });
    expect(skeleton(view)).toBe(false);
    expect(keys(view)).toEqual(["fd-cccccc", "fd-dddddd"]);
  });

  it("keeps rows of another list out of a search's wait", async () => {
    const view = await open({ project: "env-a:project-a" });
    holdSearchReads();
    await visit(view, { project: "env-a:project-a", labels: ["Login"], q: "login" });
    expect(keys(view)).toEqual([]);
    expect(skeleton(view)).toBe(true);
  });

  it("narrows the board's cards in each column", async () => {
    world.items = [
      ...world.items,
      item("fd-eeeeee", { title: "Login copy", status: "in_progress" }),
    ];
    const view = await open({ project: "env-a:project-a", layout: "board" });
    const cards = () =>
      (
        view.root.findAllByType("aside").find((node) => node.props["data-board"])!.props
          .entries as ReadonlyArray<{ item: { key: string; status: string } }>
      ).map((entry) => `${entry.item.key}:${entry.item.status}`);
    expect(cards()).toHaveLength(4);
    holdSearchReads();
    await visit(view, { project: "env-a:project-a", layout: "board", q: "login" });
    expect(skeleton(view)).toBe(false);
    expect(cards().toSorted()).toEqual([
      "fd-aaaaaa:todo",
      "fd-bbbbbb:todo",
      "fd-eeeeee:in_progress",
    ]);
  });
});

describe("workListKeyStep", () => {
  it("moves down and up one row inside the list", () => {
    expect(workListKeyStep("ArrowDown", 1, 4)).toBe(2);
    expect(workListKeyStep("ArrowUp", 1, 4)).toBe(0);
  });

  it("does nothing past either end", () => {
    expect(workListKeyStep("ArrowDown", 3, 4)).toBeNull();
    expect(workListKeyStep("ArrowUp", 0, 4)).toBeNull();
  });

  it("jumps to the ends with Home and End", () => {
    expect(workListKeyStep("Home", 2, 4)).toBe(0);
    expect(workListKeyStep("End", 1, 4)).toBe(3);
    expect(workListKeyStep("Home", 0, 4)).toBeNull();
    expect(workListKeyStep("End", 3, 4)).toBeNull();
  });

  it("ignores other keys", () => {
    for (const key of ["Enter", " ", "Escape", "ArrowLeft", "ArrowRight", "Tab", "j"]) {
      expect(workListKeyStep(key, 1, 4)).toBeNull();
    }
  });
});

describe("the board layout", () => {
  const board = (view: ReactTestRenderer) =>
    view.root.findAllByType("aside").find((node) => node.props["data-board"]);
  const viewTabs = (view: ReactTestRenderer) =>
    view.root.findAll(
      (node) => node.props["data-views"] === true && node.props["aria-label"] === "View",
    );
  const layoutSwitch = (view: ReactTestRenderer) =>
    view.root.findAll(
      (node) => node.props["data-views"] === true && node.props["aria-label"] === "Layout",
    )[0]!;

  it("opens the layout a link names, whatever this device keeps", async () => {
    world.items = [item("fd-aaaaaa")];
    const view = await open({ project: "env-a:project-a", layout: "board" });
    expect(board(view)).toBeDefined();
    expect(rows(view)).toEqual([]);
    expect(viewTabs(view)).toEqual([]);
    expect(layoutSwitch(view).props.value).toEqual(["board"]);
  });

  it("offers the row columns in the list layout only", async () => {
    const columnMenus = (view: ReactTestRenderer) =>
      view.root.findAll(
        (node) => node.type === "button" && node.props["data-fd-list-columns"] === true,
      );
    expect(columnMenus(await open({ project: "env-a:project-a" }))).toHaveLength(1);
    expect(columnMenus(await open({ project: "env-a:project-a", layout: "board" }))).toEqual([]);
  });

  it("opens the layout this device kept when the link names none", async () => {
    world.items = [item("fd-aaaaaa")];
    stored.set(PREFERENCES_KEY, JSON.stringify({ assignedToMe: false, layout: "board" }));
    const view = await open({ project: "env-a:project-a" });
    expect(board(view)).toBeDefined();

    const linked = await open({ project: "env-a:project-a", layout: "list" });
    expect(board(linked)).toBeUndefined();
    expect(rows(linked)).toHaveLength(1);
  });

  it("keeps the layout picked on the device and in the link", async () => {
    const view = await open({ project: "env-a:project-a" });
    expect(board(view)).toBeUndefined();
    await act(async () => layoutSwitch(view).props.onValueChange(["board"]));
    expect(JSON.parse(stored.get(PREFERENCES_KEY)!)).toMatchObject({ layout: "board" });
    expect(world.navigate).toHaveBeenLastCalledWith({
      to: "/work",
      search: { project: "env-a:project-a", layout: "board" },
      replace: true,
    });
    expect(validateWorkSearch({ layout: "board" })).toEqual({ layout: "board" });
    expect(validateWorkSearch({ layout: "grid" })).toEqual({});
  });

  it("shows four Work status columns when the server lists no workflows", async () => {
    world.items = [item("fd-aaaaaa")];
    const view = await open({ project: "env-a:project-a", layout: "board" });
    expect(world.workflows).toHaveBeenCalledWith(expect.objectContaining({ supported: false }));
    expect(
      (board(view)!.props.columns as ReadonlyArray<{ status: string }>).map(
        (column) => column.status,
      ),
    ).toEqual(["todo", "in_progress", "done", "cancelled"]);
  });

  it("reads a first page of done items for the folded columns' counts, and offers no Load more there", async () => {
    world.items = [item("fd-aaaaaa", { labels: ["ui"] }), item("fd-done", { status: "done" })];
    const view = await open({ project: "env-a:project-a", layout: "board" });
    expect(lastClosedRead()).toMatchObject({ statuses: ["done", "cancelled"], pageCount: 1 });
    expect(lastListRead()).toMatchObject({ statuses: ["todo", "in_progress", "unknown"] });
    expect(board(view)!.props.openColumns).toEqual(new Set());
    expect(board(view)!.props.counts).toMatchObject({ closedLoaded: true });
    expect(board(view)!.props.loadMore.closed).toBeUndefined();
  });

  it("hands the board New item for its Nothing open line, only where it can create", async () => {
    world.items = [item("fd-done", { status: "done" })];
    const readOnly = await open({ project: "env-a:project-a", layout: "board" });
    expect(board(readOnly)!.props.onNewItem).toBeUndefined();

    world.writable = true;
    world.sources.mockImplementation(() => ({
      sources: [
        {
          sourceId,
          kind: "markdown",
          config: { kind: "markdown" },
          label: "Tasks",
          health: { status: "ok" },
          capabilities: { create: true, people: false, statuses: [] },
        },
      ],
    }));
    const view = await open({ project: "env-a:project-a", layout: "board" });
    await act(async () => board(view)!.props.onNewItem());
    const dialog = view.root.findAllByType("aside").find((node) => node.props["data-create"]);
    expect(dialog?.props.source).toMatchObject({ sourceId });
  });

  it("tells the board its open read failed, so it does not say Nothing open", async () => {
    world.items = [item("fd-done", { status: "done" })];
    const view = await open({ project: "env-a:project-a", layout: "board" });
    expect(board(view)!.props.counts).toMatchObject({ openFailed: false });

    const served = world.pagedList.getMockImplementation()!;
    world.pagedList.mockImplementation((input: PagedListInput) =>
      isClosedRead(input)
        ? served(input)
        : served(input).map((list: { pages: object }) => ({
            ...list,
            pages: { ...list.pages, items: [], nextCursor: null, failed: true },
          })),
    );
    const failed = await open({ project: "env-a:project-a", layout: "board" });
    expect(board(failed)!.props.counts).toMatchObject({ openMore: false, openFailed: true });
  });

  it("reads done items with the list's filters once a done column is opened", async () => {
    world.items = [item("fd-aaaaaa", { labels: ["ui"] }), item("fd-done", { status: "done" })];
    const view = await open({ project: "env-a:project-a", layout: "board" });
    const done = (
      board(view)!.props.columns as ReadonlyArray<{ key: string; status: string }>
    ).find((column) => column.status === "done")!;
    await act(async () => board(view)!.props.onToggleColumn(done));
    expect(board(view)!.props.openColumns).toEqual(new Set([done.key]));
    expect(lastClosedRead()).toMatchObject({ statuses: ["done", "cancelled"] });
  });

  it("reads and hands the board a done item a search finds", async () => {
    world.items = [item("fd-aaaaaa"), item("fd-done", { status: "done" })];
    const view = await open({ project: "env-a:project-a", layout: "board", q: "fd-done" });
    expect(lastClosedRead()).toMatchObject({
      statuses: ["done", "cancelled"],
      search: "fd-done",
    });
    const shown = board(view)!.props.entries as ReadonlyArray<{ item: { key: string } }>;
    expect(shown.map((entry) => entry.item.key)).toEqual(["fd-done"]);
    expect(board(view)!.props.matchKey).toEqual(expect.any(String));
    expect(board(view)!.props.openColumns).toEqual(new Set());
  });

  it("says nothing matches a board search, and clears it", async () => {
    world.items = [item("fd-aaaaaa"), item("fd-done", { status: "done" })];
    const view = await open({ project: "env-a:project-a", layout: "board", q: "nothing" });
    expect(board(view)).toBeUndefined();
    expect(JSON.stringify(view.toJSON())).toContain("Nothing matches");
    const clear = view.root
      .findAllByType("button")
      .find((node) => [node.props.children].flat().includes("Clear search"))!;
    await act(async () => clear.props.onClick());
    expect(world.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: expect.not.objectContaining({ q: expect.anything() }) }),
    );
  });
});

describe("the page of projects", () => {
  const alpha = ProjectId.make("project-alpha");
  const beta = ProjectId.make("project-beta");
  const alphaSource = WorkSourceId.make("0b3d6a3e-1c55-4b71-9a1e-5d6c7e8f9a01");
  const betaSource = WorkSourceId.make("0b3d6a3e-1c55-4b71-9a1e-5d6c7e8f9a02");
  const sourceOf = (id: WorkSourceId, patch: object = {}) => ({
    sourceId: id,
    kind: "markdown",
    config: { kind: "markdown" },
    label: "Tasks",
    health: { status: "ok" },
    capabilities: { create: true, people: false, statuses: ["todo", "in_progress", "done"] },
    ...patch,
  });
  const openItem = (source: WorkSourceId, itemId: string, status: string, worked?: true) => ({
    ref: { sourceId: source, itemId: WorkItemId.make(itemId) },
    status,
    labels: [],
    ...(worked === undefined ? {} : { worked }),
  });
  const projectRows = (view: ReactTestRenderer) =>
    view.root
      .findAll((node) => node.type === "div" && node.props["data-work-project"] !== undefined)
      .map((row) => ({
        key: row.props["data-work-project"] as string,
        text: textOf(row),
        counts: row.findAll((node) => node.props["data-work-counts"] === true).map(textOf)[0],
        open: () => row.findByType("button").props.onClick(),
      }));
  const textOf = (node: ReactTestInstance): string =>
    node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

  beforeEach(() => {
    world.features = new Set(["sources", "items.unknown-status", "items.open"]);
    world.projects = [
      { environmentId: envA, id: beta, title: "Beta", isScratch: false },
      { environmentId: envA, id: alpha, title: "Alpha", isScratch: false },
      { environmentId: envA, id: ProjectId.make("scratch"), title: "Scratch", isScratch: true },
    ];
    world.sources.mockImplementation(({ input }: { input: { projectId?: string } }) => ({
      sources:
        input.projectId === alpha
          ? [sourceOf(alphaSource)]
          : input.projectId === beta
            ? [
                sourceOf(betaSource, {
                  kind: "jira",
                  config: { kind: "jira" },
                  label: "PROJ",
                  health: { status: "auth_required" },
                }),
              ]
            : [],
    }));
    world.links = [
      { ref: { sourceId: alphaSource, itemId: WorkItemId.make("fd-runs") }, threadId: "runs" },
    ];
    world.shells = [
      {
        id: ThreadId.make("runs"),
        title: "runs",
        environmentId: envA,
        latestRun: { status: "running" },
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        settledAt: null,
        archivedAt: null,
      },
    ];
    world.openItems.mockImplementation(({ sourceIds }: { sourceIds: ReadonlyArray<string> }) =>
      sourceIds[0] === alphaSource
        ? {
            items: [
              openItem(alphaSource, "fd-new", "todo"),
              openItem(alphaSource, "fd-later", "todo"),
              // In progress with no open thread left waits on whoever works on it, as the list
              // groups it; its settled thread's link is not in the project's link list.
              openItem(alphaSource, "fd-alone", "in_progress", true),
              openItem(alphaSource, "fd-by-hand", "in_progress"),
              openItem(alphaSource, "fd-runs", "in_progress"),
            ],
            more: false,
            waiting: false,
          }
        : { items: [openItem(betaSource, "PROJ-1", "todo")], more: true, waiting: false },
    );
  });

  it("lists every readable project with its counts when the link names none", async () => {
    const view = await open({});
    expect(projectRows(view).map(({ key, counts }) => ({ key, counts }))).toEqual([
      // Each count is read out with its column's name, then shown as a number, or nothing for 0.
      { key: `env-a:${alpha}`, counts: "Needs you 0In progress 33To do 22" },
      // A count past what was read says so.
      { key: `env-a:${beta}`, counts: "Needs you 0+0+In progress 0+0+To do 1+1+" },
    ]);
    expect(projectRows(view)[1]!.text).toContain("PROJ needs a token");
    // One environment: no row names it.
    expect(projectRows(view)[0]!.text).not.toContain("This Mac");
    expect(world.openItems).toHaveBeenCalledWith({ environmentId: envA, sourceIds: [alphaSource] });
    expect(world.pagedList).not.toHaveBeenCalled();
    expect(rows(view).filter((row) => row.text.includes("fd-"))).toEqual([]);
  });

  it("names each project's environment when they come from several", async () => {
    world.projects = [
      { environmentId: envA, id: alpha, title: "Alpha", isScratch: false },
      { environmentId: envB, id: beta, title: "Beta", isScratch: false },
    ];
    const view = await open({});
    expect(projectRows(view).map(({ text }) => text)).toEqual([
      expect.stringContaining("This Mac"),
      expect.stringContaining("Build server"),
    ]);
  });

  it("shows a project without sources, which opens on the usual empty state", async () => {
    world.projects = [
      { environmentId: envA, id: alpha, title: "Alpha", isScratch: false },
      { environmentId: envA, id: ProjectId.make("empty"), title: "Empty", isScratch: false },
    ];
    const view = await open({});
    expect(projectRows(view)[1]).toMatchObject({
      text: "EmptyNo Work sources. Add one in the project's settings.",
      counts: undefined,
    });
    const project = await open({ project: "env-a:empty" });
    expect(JSON.stringify(project.toJSON())).toContain("No Work sources");
  });

  it("counts nothing on a server that cannot answer them", async () => {
    world.features = new Set(["sources", "items.unknown-status"]);
    const view = await open({});
    expect(projectRows(view).map(({ counts }) => counts)).toEqual([undefined, undefined]);
    expect(world.openItems).not.toHaveBeenCalled();
  });

  it("opens the only project without a page", async () => {
    world.projects = [{ environmentId: envA, id: alpha, title: "Alpha", isScratch: false }];
    world.sources.mockImplementation(() => ({ sources: [sourceOf(alphaSource)] }));
    const view = await open({});
    expect(projectRows(view)).toEqual([]);
    expect(lastListRead()).toBeDefined();
    expect(buttonLabelled(view, "Projects")).toBeUndefined();
  });

  it("opens the project a link names without the page", async () => {
    const view = await open({ project: `env-a:${beta}` });
    expect(projectRows(view)).toEqual([]);
    expect(world.sources).toHaveBeenLastCalledWith({
      environmentId: envA,
      input: { projectId: beta, includeDisconnected: false },
    });
  });

  it("opens a chosen project in the layout last used, and Projects comes back", async () => {
    stored.set(PREFERENCES_KEY, JSON.stringify({ assignedToMe: false, layout: "board" }));
    const page = await open({});
    await act(async () => projectRows(page)[0]!.open());
    expect(world.navigate).toHaveBeenLastCalledWith({
      to: "/work",
      search: { project: `env-a:${alpha}` },
    });
    expect(JSON.parse(stored.get(PREFERENCES_KEY)!)).toMatchObject({
      project: `env-a:${alpha}`,
      layout: "board",
    });

    const project = await open({ project: `env-a:${alpha}` });
    expect(
      project.root.findAllByType("aside").find((node) => node.props["data-board"]),
    ).toBeDefined();
    await act(async () => buttonLabelled(project, "Projects")!.props.onClick());
    expect(world.navigate).toHaveBeenLastCalledWith({ to: "/work", search: {} });
    world.navigate.mockClear();
    // Escape with no item open goes the same way.
    await act(async () => world.escape?.());
    expect(world.navigate).toHaveBeenLastCalledWith({ to: "/work", search: {} });
  });

  it("closes an open item on Escape before it leaves the project", async () => {
    // The node test run has no frames; closing hands focus back on the next one.
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => run());
    await open({ project: `env-a:${alpha}`, item: `${alphaSource}:fd-new` });
    await act(async () => world.escape?.());
    expect(world.navigate).toHaveBeenLastCalledWith({
      to: "/work",
      search: { project: `env-a:${alpha}` },
      replace: true,
    });
  });

  it("keeps New work item on the project last used", async () => {
    world.writable = true;
    stored.set(PREFERENCES_KEY, JSON.stringify({ assignedToMe: false, project: `env-a:${beta}` }));
    const view = await open({ new: true });
    expect(projectRows(view)).toEqual([]);
    const dialog = view.root.findAllByType("aside").find((node) => node.props["data-create"]);
    expect(dialog?.props).toMatchObject({ projectId: beta, source: { sourceId: betaSource } });
  });
});

describe("a Work item just created", () => {
  type ReadState = { items: ReadonlyArray<object>; waiting: boolean; failed: boolean };
  let read: ReadState;
  const created = {
    ...item("PROJ-7", { title: "Ship it", updatedAt: "2026-12-11T00:00:00.000Z" }),
    assignee: null,
    nativeStatus: null,
  };
  const list = { project: "env-a:project-a" };
  const create = async (view: ReactTestRenderer, search: Record<string, unknown> = list) => {
    const dialog = view.root.findAllByType("aside").find((node) => node.props["data-create"])!;
    await act(async () => dialog.props.onCreated(created));
    // The navigation is mocked, so the page is handed the search the create asked for.
    await act(async () =>
      view.update(
        createElement(WorkRouteView, {
          search: validateWorkSearch({ ...search, item: `${sourceId}:PROJ-7` }),
        }),
      ),
    );
  };
  const alerts = (view: ReactTestRenderer) =>
    view.root
      .findAll((node) => node.type === "div" && node.props.role === "alert")
      .map((node) =>
        [node, ...node.findAll(() => true)]
          .flatMap((child) => child.children)
          .filter((child) => typeof child === "string")
          .join(""),
      );

  beforeEach(() => {
    world.writable = true;
    read = { items: [item("fd-old")], waiting: false, failed: false };
    world.sources.mockImplementation(() => ({
      sources: [
        {
          sourceId,
          kind: "jira",
          config: { kind: "jira" },
          label: "TSC",
          health: { status: "ok" },
          capabilities: { create: true, people: false, statuses: ["todo", "done"] },
        },
      ],
    }));
    world.pagedList.mockImplementation(() => [
      {
        sourceId,
        pages: {
          items: read.items,
          nextCursor: null,
          waiting: read.waiting,
          failed: read.failed,
          stale: false,
          updatedAt: read.waiting ? 0 : 1,
        },
      },
    ]);
  });

  it("is listed first and selected before any read lists it", async () => {
    const view = await open(list);
    read = { items: [], waiting: true, failed: false };
    world.detail.mockImplementation(() => null);
    await create(view);

    expect(rows(view)[0]).toEqual({ current: true, text: expect.stringContaining("PROJ-7") });
    expect(details(view)[0]!.props.itemRef).toEqual(refOf("PROJ-7"));
    expect(alerts(view).join("")).not.toContain("filter");
  });

  it("is listed once when a read lists it too", async () => {
    const view = await open(list);
    await create(view);
    await act(async () => {
      read = { items: [created, item("fd-old")], waiting: false, failed: false };
      view.update(
        createElement(WorkRouteView, {
          search: validateWorkSearch({ ...list, item: `${sourceId}:PROJ-7` }),
        }),
      );
    });
    expect(rows(view).filter((row) => row.text.includes("PROJ-7"))).toHaveLength(1);
  });

  it("shows no read failure while the read after it is in flight, and one that settles failed", async () => {
    const view = await open(list);
    // The last items read stay listed while the read is retried.
    read = { items: [item("fd-old")], waiting: true, failed: true };
    await create(view);
    expect(alerts(view).join("")).not.toContain("Could not read");
    expect(rows(view).map((row) => row.text)).toEqual([
      expect.stringContaining("PROJ-7"),
      expect.stringContaining("fd-old"),
    ]);

    read = { items: [item("fd-old")], waiting: false, failed: true };
    await create(view);
    expect(alerts(view).join("")).toContain("Could not read");
  });

  it("stays listed with a note when a filter leaves it out", async () => {
    const filtered = { ...list, labels: ["urgent"] };
    const view = await open(filtered);
    read = { items: [], waiting: false, failed: false };
    await create(view, filtered);

    expect(rows(view)[0]).toEqual({ current: true, text: expect.stringContaining("PROJ-7") });
    expect(alerts(view).join("")).toContain("A filter hides");
    expect(alerts(view).join("")).toContain("PROJ-7");
  });

  it("leaves at the first change of a filter, and stays gone once the filter is back", async () => {
    const filtered = { ...list, labels: ["urgent"] };
    const view = await open(filtered);
    read = { items: [], waiting: false, failed: false };
    world.detail.mockImplementation(() => created);
    await create(view, filtered);
    expect(rows(view)[0]?.text).toContain("PROJ-7");

    const refiltered = { ...list, labels: ["docs"], item: `${sourceId}:PROJ-7` };
    await act(async () =>
      view.update(createElement(WorkRouteView, { search: validateWorkSearch(refiltered) })),
    );
    expect(rows(view).some((row) => row.text.includes("PROJ-7"))).toBe(false);
    expect(alerts(view).join("")).not.toContain("A filter hides");

    await act(async () =>
      view.update(
        createElement(WorkRouteView, {
          search: validateWorkSearch({ ...filtered, item: `${sourceId}:PROJ-7` }),
        }),
      ),
    );
    expect(rows(view).some((row) => row.text.includes("PROJ-7"))).toBe(false);
  });

  it("is its live summary while kept, so a status change moves its card", async () => {
    const filtered = { ...list, labels: ["urgent"], layout: "board" };
    const view = await open(filtered);
    read = { items: [], waiting: false, failed: false };
    world.detail.mockImplementation(() => created);
    await create(view, filtered);
    const card = () =>
      (
        view.root.findAllByType("aside").find((node) => node.props["data-board"])!.props
          .entries as ReadonlyArray<{ item: { key: string; status: string } }>
      ).find((entry) => entry.item.key === "PROJ-7");
    expect(card()?.item.status).toBe("todo");

    world.detail.mockImplementation(() => ({ ...created, status: "in_progress" }));
    await act(async () =>
      view.update(
        createElement(WorkRouteView, {
          search: validateWorkSearch({ ...filtered, item: `${sourceId}:PROJ-7` }),
        }),
      ),
    );
    expect(card()?.item.status).toBe("in_progress");
  });

  it("leaves with its note when Dismiss is pressed, the note no longer asking for a refresh", async () => {
    const filtered = { ...list, labels: ["urgent"] };
    const view = await open(filtered);
    read = { items: [], waiting: false, failed: false };
    await create(view, filtered);
    expect(alerts(view).join("")).not.toContain("refresh");

    await act(async () => buttonLabelled(view, "Dismiss")!.props.onClick());
    expect(alerts(view).join("")).not.toContain("A filter hides");
    expect(rows(view).some((row) => row.text.includes("PROJ-7"))).toBe(false);
  });
});

describe("a row under Factory's group headers", () => {
  /** A fleet row as Factory lists it, with only what a Work row reads. */
  const fleetRow = (
    itemId: string,
    delivery: { status: string; word: string; tone: string; yours: boolean; stage?: string },
    needsYou?: string,
  ) => ({
    environmentId: envA,
    itemRef: refOf(itemId),
    presentation: { word: delivery.word, tone: delivery.tone, yours: delivery.yours },
    deliveryStatus: delivery.status,
    stage: delivery.stage,
    needsYou,
    pullRequestLine: undefined,
    action: null,
  });
  const show = async (raw: Record<string, unknown>) => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        createElement(WorkRouteView, {
          search: validateWorkSearch({ project: "env-a:project-a", ...raw }),
          rowSignal: FactoryWorkRowSignal as never,
        }),
      );
    });
    views.push(view);
    return view;
  };
  const deepText = (node: ReactTestInstance): string =>
    node.children.map((child) => (typeof child === "string" ? child : deepText(child))).join(" ");
  const rowOf = (view: ReactTestRenderer, key: string) =>
    deepText(
      view.root
        .find(
          (node) =>
            node.props["data-work-item"] !== undefined &&
            String(node.props["data-work-item"]).endsWith(`:${key}`),
        )
        .find((node) => node.type === "button" && "aria-current" in node.props),
    );
  const groupOf = (view: ReactTestRenderer, key: string) =>
    groups(view).find((group) => group.rows.includes(key))?.name;
  const occurrences = (text: string, part: string) => text.split(part).length - 1;

  beforeEach(() => {
    world.items = [
      item("fd-queued", { labels: [FACTORY_AUTOPILOT_LABEL], title: "Cache plans" }),
      item("fd-blocked", { title: "Fix login" }),
      item("fd-running", { title: "Port sync" }),
    ];
    world.fleetRows = [
      fleetRow(
        "fd-blocked",
        { status: "blocked", word: "Blocked", tone: "yours", yours: true },
        "Tests fail on main.",
      ),
      fleetRow("fd-running", {
        status: "running",
        word: "Running",
        tone: "working",
        yours: false,
        stage: "Author",
      }),
    ];
  });

  it("shows a queued row's place under Queued without a Queued badge, and the badge in a search", async () => {
    const grouped = await show({});
    expect(groupOf(grouped, "fd-queued")).toBe("Queued");
    const text = rowOf(grouped, "fd-queued");
    expect(text).toContain("Next");
    expect(text).not.toContain("Queued");

    const found = await show({ q: "Cache" });
    expect(groups(found)).toEqual([]);
    expect(rowOf(found, "fd-queued")).toContain("Queued");
  });

  /** A blocked delivery of an item, listed as Factory's fleet lists it. */
  const blockedRow = (itemId: string, block: Partial<FactoryDelivery>) =>
    factoryFleet([
      {
        environmentId: envA,
        supported: true,
        deliveries: [
          {
            deliveryId: FactoryDeliveryId.make(`delivery-${itemId}`),
            projectId,
            itemRef: refOf(itemId),
            childIds: [],
            status: "blocked",
            rounds: { fix: 0, review: 0 },
            threads: {},
            receipts: [],
            reviews: [],
            stageRuns: [],
            createdAt: "2026-12-13T00:00:00.000Z",
            updatedAt: "2026-12-13T00:00:00.000Z",
            ...block,
          },
        ],
      },
    ])[0]!;

  it("says Needs you and the owner's question on a row blocked on their decision", async () => {
    world.items = [
      item("fd-ask", {
        title: "Run the workflow",
        status: "in_progress",
        nativeStatus: { id: "doing", name: "In development" },
      } as Partial<TestItem>),
    ];
    world.fleetRows = [
      blockedRow("fd-ask", {
        blockReason: "owner_decision",
        needsYou: [
          "The reviewer needs your decision to go on:",
          "- Criterion 1 (The workflow runs on push (main only)): Enable GitHub Actions on the repository and add the dependency secret",
          "Answer in a comment on the item, then Resume.",
        ].join("\n"),
      }),
    ];
    const view = await show({});
    expect(groupOf(view, "fd-ask")).toBe("Needs you");
    const text = rowOf(view, "fd-ask");
    expect(text).toContain("Needs you");
    expect(text).toContain("Enable GitHub Actions on the repository and add the dependency secret");
    expect(text).not.toContain("needs your decision");
    // The tracker's status stays in the panel.
    expect(text).not.toContain("In development");
    expect(text).not.toContain("Blocked");
  });

  it("says the reviewer's owner action on a row its review blocked on the same findings", async () => {
    world.items = [item("fd-review", { title: "Run the workflow", status: "in_progress" })];
    const ask = "Enable GitHub Actions on the repository and add the dependency secret";
    world.fleetRows = [
      blockedRow("fd-review", {
        blockReason: "repeated_failure",
        stage: { name: "review", kind: "agent" },
        needsYou:
          "The review blocked on the same findings after a repair, so Factory stopped repairing.",
        reviews: [
          {
            headSha: "0123456789abcdef0123456789abcdef01234567",
            verdict: "changes-required",
            blocking: true,
            findings: { high: 0, medium: 0, low: 0 },
            reviewedAt: "2026-12-13T00:00:00.000Z",
            details: {
              findings: [],
              criteria: [
                {
                  criterion: 1,
                  status: "untested",
                  detail: "actions/permissions returns enabled: false.",
                  ownerDecision: ask,
                },
              ],
              missingEvidence: [],
              omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
            },
          },
        ],
      }),
    ];
    const text = rowOf(await show({}), "fd-review");
    expect(text).toContain(ask);
    expect(text).toContain("Needs you");
    expect(text).not.toContain("stopped repairing");
  });

  it("says Factory stopped and Blocked, not Needs you, on a row blocked with no ask", async () => {
    world.items = [item("fd-stopped", { title: "Fix login", status: "in_progress" })];
    world.fleetRows = [
      blockedRow("fd-stopped", {
        blockReason: "repeated_failure",
        needsYou:
          "The review blocked on the same findings after a repair, so Factory stopped repairing.",
      }),
    ];
    const view = await show({});
    expect(groupOf(view, "fd-stopped")).toBe("Needs you");
    const text = rowOf(view, "fd-stopped");
    expect(text).toContain(
      "Factory stopped: The review blocked on the same findings after a repair",
    );
    expect(text).toContain("Blocked");
    expect(text).not.toContain("Needs you");
  });

  it("says a delivery's state once, as a word and a glyph tone, its one badge the item's status", async () => {
    world.items = [item("fd-stopped", { title: "Fix login", status: "in_progress" })];
    world.fleetRows = [
      blockedRow("fd-stopped", {
        blockReason: "repeated_failure",
        needsYou: "Verify failed the same way after a repair, so Factory stopped repairing.",
      }),
    ];
    const view = await show({});
    expect(groupOf(view, "fd-stopped")).toBe("Needs you");
    const row = view.root.find(
      (node) =>
        node.props["data-work-item"] !== undefined &&
        String(node.props["data-work-item"]).endsWith(":fd-stopped"),
    );
    const marked = (attribute: string) =>
      row.findAll((node) => typeof node.type === "string" && node.props[attribute] !== undefined);
    expect(marked("data-row-delivery-state").map((node) => deepText(node).trim())).toEqual([
      "Blocked",
    ]);
    expect(marked("data-row-glyph-tone").map((node) => node.props["data-row-glyph-tone"])).toEqual([
      "attention",
    ]);
    // Its one badge is the item's own status; the delivery draws none.
    expect(row.findAllByType(WorkStatusBadge).map((node) => node.props.status.status)).toEqual([
      "in_progress",
    ]);
    expect(row.findAllByType(Badge)).toEqual([]);
  });

  it("shows each row's own status at the right under every group, as Factory's rows do", async () => {
    world.items = [
      item("fd-queued", { labels: [FACTORY_AUTOPILOT_LABEL], title: "Cache plans" }),
      item("fd-running", { title: "Port sync", status: "in_progress" }),
      item("fd-idle", { title: "Write docs" }),
    ];
    const view = await show({});
    const statusOf = (key: string) =>
      view.root
        .find(
          (node) =>
            node.props["data-work-item"] !== undefined &&
            String(node.props["data-work-item"]).endsWith(`:${key}`),
        )
        .findAllByType(WorkStatusBadge)
        .map((node) => node.props.status.status);
    expect(groupOf(view, "fd-queued")).toBe("Queued");
    expect(statusOf("fd-queued")).toEqual(["todo"]);
    expect(groupOf(view, "fd-running")).toBe("In progress");
    expect(statusOf("fd-running")).toEqual(["in_progress"]);
    expect(groupOf(view, "fd-idle")).toBe("Not started");
    expect(statusOf("fd-idle")).toEqual(["todo"]);
  });

  const resumeOf = (view: ReactTestRenderer, key: string) =>
    view.root.findAll(
      (node) =>
        node.type === "button" && node.props["aria-label"] === `Resume the delivery of ${key}`,
    )[0];

  it("offers Resume on a row Factory stopped with no ask, and resumes its delivery", async () => {
    world.items = [item("fd-stopped", { title: "Fix login", status: "in_progress" })];
    world.fleetRows = [
      blockedRow("fd-stopped", {
        blockReason: "repeated_failure",
        stage: { name: "verify", kind: "command" },
        needsYou: "Verify failed the same way after a repair, so Factory stopped repairing.",
      }),
    ];
    const view = await show({});
    const resume = resumeOf(view, "fd-stopped");
    expect(resume).toBeDefined();
    await act(async () => resume!.props.onClick());
    expect(world.resume).toHaveBeenCalledWith({
      environmentId: envA,
      input: { deliveryId: "delivery-fd-stopped" },
    });
  });

  it("offers no Resume on a row that asks the owner first", async () => {
    world.items = [item("fd-ask", { title: "Run the workflow", status: "in_progress" })];
    world.fleetRows = [
      blockedRow("fd-ask", {
        blockReason: "owner_decision",
        needsYou:
          "The author needs your decision to go on:\n- Pick the release channel\nAnswer in a comment on the item, then Resume.",
      }),
    ];
    expect(resumeOf(await show({}), "fd-ask")).toBeUndefined();
  });

  it("names a running delivery's stage once under In progress", async () => {
    const view = await show({});
    expect(groupOf(view, "fd-running")).toBe("In progress");
    const text = rowOf(view, "fd-running");
    expect(occurrences(text, "Author")).toBe(1);
    expect(text).not.toContain("Running");

    const found = await show({ q: "Port" });
    expect(rowOf(found, "fd-running")).toContain("Running · Author");
  });
});
