import type {
  FactoryFinishedEnvironment,
  FactoryFleetEnvironment,
  FactoryUpNextList,
} from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import type { ReactNode } from "react";
import {
  act,
  create,
  type ReactTestRenderer,
  type ReactTestRendererJSON,
} from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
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

// Project A: two need you and four run; project B: one needs you. Five queued, seven merged.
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
    done: 7,
    cancelled: 0,
  },
];

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("./hooks", () => ({
  useFactoryFleet: () => ({ ...fleet, failed: [], disconnected: [], loading: false }),
  useFactoryFinished: () => finished,
  useFactoryUpNext: () => [upNext(projectA, 2), upNext(projectB, 3)],
  useRefreshFactoryFleet: () => () => {},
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
  useEnvironmentQuery: () => ({ data: undefined, error: null }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./state", () => ({
  factoryEnvironment: {
    settings: () => null,
    mainCheck: () => null,
    mainCheckRunning: () => null,
    nextStatus: () => null,
  },
}));
vi.mock("../work-management", () => ({
  removeWorkLabel: vi.fn(),
  useWorkToasts: () => ({}),
  useWorkWritable: () => false,
  workCommands: { updateItem: {} },
}));
// Rows are marked, so what the page says around them can be read apart from them.
vi.mock("../list-rows", () => ({
  FdListRow: ({ title }: { title: ReactNode }) => <div data-row="">{title}</div>,
  FdListRowGrid: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  FdListRowGridItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("./FactoryFleetListRow", () => ({
  FactoryFleetListRow: ({ title }: { title: ReactNode }) => <div data-row="">{title}</div>,
}));
vi.mock("./FactoryFleetRowMeta", () => ({ FactoryFleetRowMeta: () => null }));
vi.mock("./FactoryUpNextRows", () => ({
  FactoryUpNextRows: ({ rows }: { rows: ReadonlyArray<{ item: { key: string } }> }) => (
    <div data-row="">{rows.map((row) => row.item.key).join(" ")}</div>
  ),
}));
vi.mock("./CheckMainNow", () => ({ CheckMainNow: () => null }));
vi.mock("./FactorySettingsLink", () => ({ FactorySettingsLink: () => null }));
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
  Button: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
}));
vi.mock("../../env", () => ({ isElectron: false }));

const { FactoryRouteView } = await import("./FactoryRouteView");

let renderer: ReactTestRenderer | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

/** The page's text outside its rows, one string per element. */
const textAroundRows = (node: ReactTestRendererJSON | string | null): Array<string> => {
  if (node === null) return [];
  if (typeof node === "string") return [node];
  if (node.props["data-row"] !== undefined) return [];
  return (node.children ?? []).flatMap(textAroundRows);
};

const timesSaid = (text: string, count: number) =>
  (text.match(new RegExp(`(?<![\\d#])${count}(?!\\d)`, "g")) ?? []).length;

describe("FactoryRouteView", () => {
  it("says each count once outside the rows, with deliveries in two projects", () => {
    act(() => {
      renderer = create(<FactoryRouteView search={{}} />);
    });
    const json = renderer!.toJSON();
    const text = (Array.isArray(json) ? json : [json]).flatMap(textAroundRows).join(" ");

    expect(text).toContain("3 need you");
    expect(timesSaid(text, 3)).toBe(1);
    expect(text).toContain("5 queued");
    expect(timesSaid(text, 5)).toBe(1);
    expect(text).toContain("7 merged");
    expect(timesSaid(text, 7)).toBe(1);
    expect(text).toContain("4 running");
    expect(timesSaid(text, 4)).toBe(1);
  });
});
