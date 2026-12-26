import type {
  FactoryFinishedEnvironment,
  FactoryFleetEnvironment,
  FactoryIdleCounts,
  FactoryUpNextList,
} from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryNextStatus,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import {
  act,
  create,
  type ReactTestRenderer,
  type ReactTestRendererJSON,
} from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { forgetKeptValues } from "../kept-place";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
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

const environmentId = EnvironmentId.make("env-a");
const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");

const delivery = (
  id: string,
  projectId: ProjectId,
  status: FactoryDelivery["status"],
): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make(id),
  projectId,
  itemRef: { sourceId, itemId: WorkItemId.make(id) },
  childIds: [],
  status,
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-05T10:00:00.000Z",
  updatedAt: "2026-12-05T10:00:00.000Z",
  ...(status === "blocked"
    ? { needsYou: "Verify failed twice.", blockReason: "repeated_failure" as const }
    : {}),
});

const done = (id: string, projectId: ProjectId, pullRequest: number) =>
  ({
    deliveryId: FactoryDeliveryId.make(id),
    projectId,
    itemRef: { sourceId, itemId: WorkItemId.make(id) },
    status: "done",
    pullRequest: { number: pullRequest, url: `https://example.test/pull/${pullRequest}` },
    startedAt: "2026-12-05T10:00:00.000Z",
    endedAt: "2026-12-05T14:52:00.000Z",
    stage: "follow_through",
  }) as const;

const upNext = (projectId: ProjectId, count: number) =>
  ({
    environmentId,
    projectId,
    start: "automatic",
    more: false,
    rows: Array.from({ length: count }, (_, index) => ({
      item: { key: `${projectId}-queued-${index}` },
      source: { sourceId },
    })),
  }) as unknown as FactoryUpNextList;

// Project A: two need you and four run; project B: one needs you. Five queued, eight merged.
const fleet: { environments: ReadonlyArray<FactoryFleetEnvironment> } = {
  environments: [
    {
      environmentId,
      supported: true,
      deliveries: [
        delivery("a-blocked-1", projectA, "blocked"),
        delivery("a-blocked-2", projectA, "blocked"),
        delivery("a-run-1", projectA, "running"),
        delivery("a-run-2", projectA, "running"),
        delivery("a-run-3", projectA, "running"),
        delivery("a-run-4", projectA, "running"),
        delivery("b-blocked", projectB, "blocked"),
      ],
    },
  ],
};
const finished: ReadonlyArray<FactoryFinishedEnvironment> = [
  {
    environmentId,
    deliveries: [done("a-done", projectA, 12), done("b-done", projectB, 11)],
    done: 8,
    cancelled: 0,
  },
];

const page = vi.hoisted(() => ({
  /** Replaces parts of the fleet's state for one test. */
  fleet: {} as Record<string, unknown>,
  showsFinished: true,
  showsUpNext: true,
  /** How project A's queued items start. */
  start: "automatic" as "automatic" | "owner",
  refresh: (() => {}) as () => void,
  openProjectSettings: vi.fn(),
  navigate: vi.fn(),
  /** What the open items of the projects the idle line reads wait on. */
  idle: null as FactoryIdleCounts | null,
  idleProjects: [] as ReadonlyArray<unknown>,
  /** Replaces the Up next lists for one test. */
  upNext: null as ReadonlyArray<FactoryUpNextList> | null,
  /** What every project's last automatic start found. */
  nextStatus: undefined as FactoryNextStatus | undefined,
  /** The project chosen on an earlier visit, as storage holds it. */
  remembered: null as string | null,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => page.navigate,
  useLocation: () => undefined,
}));
vi.mock("./hooks", () => ({
  useFactoryFleet: () => ({
    ...fleet,
    failed: [],
    disconnected: [],
    loading: false,
    ...page.fleet,
  }),
  useFactoryFinished: () => (page.showsFinished ? finished : []),
  useFactoryUpNext: () =>
    page.upNext ??
    (page.showsUpNext ? [{ ...upNext(projectA, 2), start: page.start }, upNext(projectB, 3)] : []),
  useRefreshFactoryFleet: () => page.refresh,
  useFactoryIdleCounts: (projects: ReadonlyArray<unknown>) => {
    page.idleProjects = projects;
    return page.idle;
  },
}));
vi.mock("./projectFilter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./projectFilter")>()),
  readRememberedFactoryProject: () => page.remembered,
  rememberFactoryProject: () => {},
}));
vi.mock("../../hooks/useLiveRefresh", () => ({ useLiveRefresh: () => {} }));
vi.mock("../../hooks/useNowMinute", () => ({ useNowMinute: () => "2026-12-05T15:00" }));
vi.mock("../../hooks/useSettings", () => ({
  useClientSettings: (select: (settings: { timestampFormat: string }) => unknown) =>
    select({ timestampFormat: "locale" }),
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [
    { environmentId, id: projectA, title: "Alpha" },
    { environmentId, id: projectB, title: "Beta" },
  ],
}));
vi.mock("../../state/environments", () => ({ useEnvironments: () => ({ environments: [] }) }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (query: unknown) => ({
    data: query === "nextStatus" ? page.nextStatus : undefined,
    error: null,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./state", () => ({
  factoryEnvironment: {
    settings: () => null,
    mainCheck: () => null,
    mainCheckRunning: () => null,
    nextStatus: () => "nextStatus",
  },
}));
vi.mock("../work-management", () => ({
  removeWorkLabel: vi.fn(),
  useOpenProjectSettings: () => page.openProjectSettings,
  useWorkToasts: () => ({}),
  useWorkWritable: () => false,
  useWorkRowQuickEdits: () => ({}),
  workCommands: { updateItem: {} },
  WorkItemDetail: () => null,
  WorkItemPanel: ({ children }: { children: ReactNode }) => (
    <div data-item-panel="">{children}</div>
  ),
  workLabelCounts: () => new Map(),
}));
// Rows are marked, so what the page says around them can be read apart from them.
vi.mock("../list-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../list-rows")>()),
  FdItemRow: ({ title }: { title: ReactNode }) => <div data-row="">{title}</div>,
  FdItemRowGrid: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FdListColumnsMenu: () => null,
}));
vi.mock("../project-menu", () => ({ FdNeedsYouCount: () => null, FdProjectMenu: () => null }));
vi.mock("./FactoryFleetListRow", () => ({
  FactoryFleetListRow: ({ row }: { row: { title: string } }) => <div data-row="">{row.title}</div>,
}));
vi.mock("./FactoryUpNextRows", () => ({
  FactoryUpNextRows: ({
    rows,
    reason,
    settings,
  }: {
    rows: ReadonlyArray<{ item: { key: string } }>;
    reason?: string | null;
    settings?: ReactNode;
  }) => (
    <div data-reason={reason ?? undefined}>
      <div data-row="">{rows.map((row) => row.item.key).join(" ")}</div>
      {settings}
    </div>
  ),
}));
vi.mock("./CheckMainNow", () => ({ CheckMainNow: () => null }));
vi.mock("./FactorySettingsLink", () => ({
  FactorySettingsLink: ({ section, text }: { section?: string; text?: boolean }) => (
    <a data-settings-link={section ?? "factory"} data-text={text === true} />
  ),
}));
vi.mock("../../components/WorkspaceBreadcrumb", () => ({
  WorkspaceBreadcrumb: ({ children }: { children: ReactNode }) => <nav>{children}</nav>,
  WorkspaceBreadcrumbItem: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("../../components/WorkspacePageContainer", () => ({
  WorkspacePageContainer: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("../../components/WorkspacePageHeader", () => ({
  WorkspacePageHeader: ({ children }: { children: ReactNode }) => <header>{children}</header>,
}));
vi.mock("../../components/ui/sidebar", () => ({
  SidebarInset: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/toggle-group", () => ({
  ToggleGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Toggle: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: { children?: ReactNode }) => <button type="button" {...props} />,
}));
vi.mock("../../components/ui/refresh-icon", () => ({ RefreshIcon: () => null }));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipPopup: () => null,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
}));
vi.mock("../../env", () => ({ isElectron: false }));

const { FactoryRouteView } = await import("./FactoryRouteView");

let renderer: ReactTestRenderer | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  forgetKeptValues();
  page.fleet = {};
  page.showsFinished = true;
  page.showsUpNext = true;
  page.start = "automatic";
  page.refresh = () => {};
  page.openProjectSettings.mockReset();
  page.navigate.mockReset();
  page.idle = null;
  page.idleProjects = [];
  page.upNext = null;
  page.nextStatus = undefined;
  page.remembered = null;
});

const render = () => {
  act(() => {
    renderer = create(<FactoryRouteView search={{}} />);
  });
  return renderer!.root;
};
const fdStates = (root: ReturnType<typeof render>, state: string) =>
  root.findAll((node) => typeof node.type === "string" && node.props["data-fd-state"] === state);
const textOf = (node: ReturnType<typeof render>): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

/** The page's shown text outside its rows, one string per element; a folded part is hidden. */
const textAroundRows = (node: ReactTestRendererJSON | string | null): Array<string> => {
  if (node === null) return [];
  if (typeof node === "string") return [node];
  if (node.props["data-row"] !== undefined || node.props.hidden === true) return [];
  return (node.children ?? []).flatMap(textAroundRows);
};

const timesSaid = (text: string, count: number) =>
  (text.match(new RegExp(`(?<![\\d#])${count}(?!\\d)`, "g")) ?? []).length;

describe("FactoryRouteView", () => {
  it("writes the project remembered from an earlier visit into its link, which Settings reads", () => {
    const project = `${environmentId}:${projectB}`;
    page.remembered = project;
    act(() => {
      renderer = create(<FactoryRouteView search={{ q: "fix" }} />);
    });
    expect(page.navigate).toHaveBeenCalledWith({
      to: "/factory",
      search: { q: "fix", project },
      replace: true,
    });
  });

  it("leaves a link that names its project, or all, as it is", () => {
    page.remembered = `${environmentId}:${projectB}`;
    for (const project of ["all", `${environmentId}:${projectA}`]) {
      act(() => {
        renderer = create(<FactoryRouteView search={{ project }} />);
      });
      act(() => renderer?.unmount());
    }
    expect(page.navigate).not.toHaveBeenCalled();
  });

  it("says each count once outside the rows, with deliveries in two projects", () => {
    act(() => {
      renderer = create(<FactoryRouteView search={{}} />);
    });
    const json = renderer!.toJSON();
    const text = (Array.isArray(json) ? json : [json]).flatMap(textAroundRows).join(" ");

    expect(text).toMatch(/Needs you\s+3/);
    expect(timesSaid(text, 3)).toBe(1);
    expect(text).toContain("8 merged");
    // The note that the server cut the list ends the list, which is no longer folded.
    expect(text).toContain("Showing the newest 2 of 8.");
    expect(timesSaid(text.replace("Showing the newest 2 of 8.", ""), 8)).toBe(1);
    expect(text).toMatch(/Running\s+4/);
    expect(timesSaid(text, 4)).toBe(1);
  });

  it("shows a failed read as the shared failure, whose Retry reads the deliveries again", () => {
    page.refresh = vi.fn();
    page.fleet = { failed: [environmentId] };
    const root = render();
    const [failure] = fdStates(root, "failure");
    expect(failure).toBeDefined();
    expect(textOf(failure!)).toContain("Could not read deliveries on env-a.");
    const retry = failure!.findAll((node) => node.type === "button" && textOf(node) === "Retry");
    expect(retry).toHaveLength(1);
    act(() => retry[0]!.props.onClick());
    expect(page.refresh).toHaveBeenCalledTimes(1);
    // What runs is unknown, so the page does not say nothing does.
    expect(textOf(root)).not.toMatch(/Nothing running|No active deliveries/);
  });

  it("draws the first load as the list skeleton", () => {
    page.fleet = {
      environments: [{ environmentId, supported: true, deliveries: null }],
      loading: true,
    };
    page.showsFinished = false;
    page.showsUpNext = false;
    const root = render();
    expect(fdStates(root, "list-loading")).toHaveLength(1);
  });

  it("says no active deliveries in the shared empty state, with Open Work, when nothing finished", () => {
    page.fleet = { environments: [{ environmentId, supported: true, deliveries: [] }] };
    page.showsFinished = false;
    page.showsUpNext = false;
    const root = render();
    const empty = fdStates(root, "empty");
    expect(empty).toHaveLength(1);
    expect(textOf(empty[0]!)).toContain("No active deliveries");
    expect(textOf(empty[0]!)).toContain("Open Work");
    expect(textOf(root)).not.toContain("Nothing running");
  });

  it("says nothing runs on one line with Open Work above what finished, without the empty state", () => {
    page.fleet = { environments: [{ environmentId, supported: true, deliveries: [] }] };
    page.showsUpNext = false;
    const root = render();
    expect(fdStates(root, "empty")).toEqual([]);
    const [idle] = root.findAll(
      (node) => node.type === "div" && /^Nothing running.*Open Work$/.test(textOf(node)),
    );
    expect(idle).toBeDefined();
    expect(textOf(idle!)).toBe("Nothing runningOpen Work");
    const text = textOf(root);
    expect(text.indexOf("Nothing running")).toBeLessThan(
      text.indexOf("Finished in the last 24 hours"),
    );
  });

  it("says what the chosen project's open items wait on when nothing runs or is queued", () => {
    page.fleet = { environments: [{ environmentId, supported: true, deliveries: [] }] };
    page.showsUpNext = false;
    page.idle = { open: 11, more: false, waitOnItem: 5, waitOnOwner: 0 };
    act(() => {
      renderer = create(<FactoryRouteView search={{ project: `${environmentId}:${projectB}` }} />);
    });
    const [idle] = renderer!.root.findAll(
      (node) => node.type === "p" && /^Nothing running/.test(textOf(node)),
    );
    expect(textOf(idle!)).toBe("Nothing running. 11 open, none queued: 5 wait on another item.");
    expect(page.idleProjects).toEqual([{ environmentId, projectId: projectB }]);
  });

  it("opens the chosen project's Work list from the idle line, and the projects page with All", () => {
    page.fleet = { environments: [{ environmentId, supported: true, deliveries: [] }] };
    page.showsUpNext = false;
    const openWork = () => {
      const [button] = renderer!.root.findAll(
        (node) => node.type === "button" && textOf(node) === "Open Work",
      );
      act(() => button!.props.onClick());
    };
    const project = `${environmentId}:${projectB}`;
    act(() => {
      renderer = create(<FactoryRouteView search={{ project }} />);
    });
    openWork();
    expect(page.navigate).toHaveBeenLastCalledWith({ to: "/work", search: { project } });

    act(() => renderer?.unmount());
    act(() => {
      renderer = create(<FactoryRouteView search={{ project: "all" }} />);
    });
    openWork();
    expect(page.navigate).toHaveBeenLastCalledWith({ to: "/work", search: {} });
    // With every project shown, the line reads no project's items.
    expect(page.idleProjects).toEqual([]);
  });

  it("says nothing matches a search, and clears it without losing the project", () => {
    const project = `${environmentId}:${projectB}`;
    act(() => {
      renderer = create(<FactoryRouteView search={{ project, q: "no such title" }} />);
    });
    const [empty] = fdStates(renderer!.root, "empty");
    expect(textOf(empty!)).toContain("Nothing matches “no such title”");
    expect(textOf(renderer!.root)).not.toContain("Nothing running");
    act(() => empty!.findByType("button").props.onClick());
    expect(page.navigate).toHaveBeenLastCalledWith({
      to: "/factory",
      search: { project },
      replace: true,
    });
  });

  it("leaves the newest pull request out of the finished heading on every tab while its row is shown", () => {
    const heading = (root: ReturnType<typeof render>) =>
      root
        .findAllByType("h2")
        .map(textOf)
        .find((text) => text.startsWith("Finished"));
    expect(heading(render())).toBe("Finished in the last 24 hours · 8 merged");
    act(() => renderer?.unmount());
    act(() => {
      renderer = create(<FactoryRouteView search={{ project: `${environmentId}:${projectB}` }} />);
    });
    expect(heading(renderer!.root)).toBe("Finished in the last 24 hours · 1 merged");
  });

  it("heads the page with refresh, then the settings icon, which opens the project's Factory settings", () => {
    page.refresh = vi.fn();
    const root = render();
    const [actions] = root.findAll(
      (node) => typeof node.type === "string" && node.props["data-fd-page-actions"] === true,
    );
    expect(actions).toBeDefined();
    const buttons = actions!.findAll((node) => node.type === "button");
    expect(buttons.map((node) => node.props["aria-label"])).toEqual([
      "Refresh deliveries",
      "Open Factory settings",
    ]);

    act(() => buttons[0]!.props.onClick());
    expect(page.refresh).toHaveBeenCalledTimes(1);
    act(() => buttons[1]!.props.onClick());
    expect(page.openProjectSettings).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId, id: projectA }),
      "factory",
    );
    // The settings live in the header, not beside a sentence that names none.
    expect(root.findAll((node) => node.props["data-settings-link"] !== undefined)).toEqual([]);
  });

  it("says in Up next's heading that the owner starts each item, not as a warning", () => {
    page.start = "owner";
    const root = render();
    const reasons = root.findAll((node) => node.props["data-reason"] !== undefined);
    expect(new Set(reasons.map((node) => node.props["data-reason"]))).toEqual(
      new Set(["you start each item"]),
    );
    expect(textOf(root)).not.toContain("waits for you to start");
  });

  it("says what holds the queue when no row can be shown, and opens the file it names", () => {
    page.showsFinished = false;
    const ref = { sourceId, itemId: WorkItemId.make("fd-e00003") };
    page.upNext = [{ ...upNext(projectA, 0), unread: true }];
    page.nextStatus = {
      attempt: {
        type: "nothing_ready",
        incomplete: true,
        holding: {
          sourceId,
          source: "Tasks",
          item: { ref, key: "fd-e00003", files: ["fd-e00003.md"], problem: "conflict_markers" },
        },
      },
      finishedAt: "2026-12-05T14:00:00.000Z",
    };
    const root = render();

    const reasons = root.findAll((node) => node.props["data-reason"] !== undefined);
    expect(reasons.map((node) => node.props["data-reason"])).toEqual([
      "nothing starts: Work cannot read fd-e00003.md in Tasks (unresolved merge conflict markers). Fix it in Work.",
    ]);
    const open = reasons[0]!.findByType("button");
    expect(textOf(open)).toBe("Open fd-e00003");
    act(() => open.props.onClick());
    expect(page.navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/factory",
        search: expect.objectContaining({ item: `${sourceId}:fd-e00003` }),
      }),
    );
  });
});
