import type { FactoryFleetState } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({ fleet: null as unknown, refresh: vi.fn() }));

vi.mock("react-native", () => ({
  View: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  Pressable: ({ children }: { children?: ReactNode }) => <div role="listitem">{children}</div>,
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: <Item,>({
    data,
    renderItem,
    ListHeaderComponent,
    ListEmptyComponent,
  }: {
    data: ReadonlyArray<Item>;
    renderItem: (entry: { item: Item }) => ReactNode;
    ListHeaderComponent: ReactNode;
    ListEmptyComponent: ReactNode;
  }) => (
    <div>
      {ListHeaderComponent}
      {data.length === 0 ? ListEmptyComponent : data.map((item) => renderItem({ item }))}
    </div>
  ),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => host.fleet,
  useAtomRefresh: () => host.refresh,
}));
vi.mock("@react-navigation/native", () => ({
  useFocusEffect: () => undefined,
  useNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn() }),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppBar", () => ({ AppBar: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    className,
    accessibilityRole,
  }: {
    children?: ReactNode;
    className?: string;
    accessibilityRole?: string;
  }) =>
    accessibilityRole === "header" ? (
      <h2>{children}</h2>
    ) : (
      <span className={className}>{children}</span>
    ),
}));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: ({ title }: { title: string }) => <p>{title}</p>,
}));
vi.mock("../../components/ui/ErrorBanner", () => ({ ErrorBanner: () => null }));
vi.mock("../../components/ui/Notice", () => ({ Notice: () => null }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("../../lib/clock", () => ({
  useNowMinuteMs: () => Date.parse("2026-12-12T11:00:00.000Z"),
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../state/entities", () => ({ useProjects: () => [] }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../state/workspace", () => ({ useWorkspaceEnvironments: () => [] }));
vi.mock("./state", () => ({
  factoryEnvironment: { settings: () => "settings", nextStatus: () => "nextStatus" },
  factoryFleetAtom: "fleet",
}));

import { FactoryListScreen } from "./FactoryListScreen";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");

const delivery = (id: string, overrides: Partial<FactoryDelivery> = {}): FactoryDelivery => ({
  deliveryId: FactoryDeliveryId.make(id),
  projectId,
  itemRef: { sourceId, itemId: WorkItemId.make(`item-${id}`) },
  childIds: [],
  status: "running",
  rounds: { fix: 0, review: 0 },
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  createdAt: "2026-12-12T08:00:00.000Z",
  updatedAt: "2026-12-12T08:00:00.000Z",
  ...overrides,
});

const fleetOf = (deliveries: ReadonlyArray<FactoryDelivery>): FactoryFleetState => ({
  environments: [{ environmentId, supported: true, deliveries }],
  loading: false,
  refreshing: false,
  failed: [],
  disconnected: [],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const render = async (fleet: FactoryFleetState) => {
  host.fleet = fleet;
  await act(async () => root.render(<FactoryListScreen />));
};

const headings = () => [...container.querySelectorAll("h2")].map((node) => node.textContent);

describe("FactoryListScreen", () => {
  it("heads the deliveries waiting on you, then the running ones, each with its count", async () => {
    await render(
      fleetOf([delivery("one"), delivery("stuck", { status: "blocked" }), delivery("two")]),
    );

    expect(headings()).toEqual(["Needs you · 1", "Running · 2"]);
    const order = [...container.querySelectorAll("h2, [role=listitem]")].map((node) =>
      node.tagName === "H2" ? node.textContent : "row",
    );
    expect(order).toEqual(["Needs you · 1", "row", "Running · 2", "row", "row"]);
  });

  it("leaves out a heading with no rows under it", async () => {
    await render(fleetOf([delivery("one"), delivery("two")]));

    expect(headings()).toEqual(["Running · 2"]);
  });

  it("leads with the summary line, what needs you in the warning tone", async () => {
    await render(
      fleetOf([delivery("one"), delivery("two"), delivery("stuck", { status: "blocked" })]),
    );

    const summary = container.querySelector(".tabular-nums");
    expect(summary?.textContent).toBe("2 running · 1 needs you");
    const warning = [...container.querySelectorAll(".text-adaptive-amber-700-300")].map(
      (node) => node.textContent,
    );
    expect(warning).toContain("1 needs you");
    expect(warning).not.toContain("2 running");
  });

  it("keeps its empty state when nothing is in progress", async () => {
    await render(fleetOf([]));

    expect(headings()).toEqual([]);
    expect(container.querySelector(".tabular-nums")).toBeNull();
    expect(container.textContent).toContain("No active deliveries");
  });

  it("says why a delivery is blocked in a sentence, for how long, and draws its stages", async () => {
    await render(
      fleetOf([
        delivery("stuck", {
          status: "blocked",
          stage: { name: "verify", kind: "command" },
          needsYou: "Verify could not start its command (FactoryVerifyCommandError).",
          updatedAt: "2026-12-12T08:00:00.000Z",
        }),
      ]),
    );

    const row = container.querySelector("[role=listitem]");
    expect(row?.textContent).toContain("Verify could not start its command.");
    expect(row?.textContent).not.toContain("FactoryVerifyCommandError");
    expect(row?.textContent).toContain("Verify · blocked 3h");
    const marks = [...(row?.querySelectorAll("[class*='-1.5']") ?? [])].map((node) =>
      node.className.includes("danger")
        ? "failed"
        : node.className.includes("w-3")
          ? "current"
          : "other",
    );
    expect(marks).toContain("failed");
    expect(marks.length).toBeGreaterThan(1);
  });
});
