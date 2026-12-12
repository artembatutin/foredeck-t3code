import type { FactoryFleetState } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { type FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => {
  const succeed = () => vi.fn(async (_input: unknown) => ({ _tag: "Success", value: null }));
  return {
    fleet: null as unknown,
    refresh: vi.fn(),
    navigate: vi.fn(),
    openDetail: vi.fn(),
    alert: vi.fn(),
    permitted: { stop: true, resume: true, cancel: true, rejectPlan: true } as Record<
      string,
      boolean
    >,
    commands: { stop: succeed(), resume: succeed(), cancel: succeed() } as Record<
      string,
      ReturnType<typeof succeed>
    >,
  };
});

vi.mock("react-native", () => ({
  Alert: { alert: host.alert },
  View: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  // A row opens on press; its more button is a menu's trigger, which has no press of its own.
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) => (
    <div role={onPress ? "listitem" : "button"} aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </div>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    accessibilityLabel,
    disabled,
    onPress,
  }: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={accessibilityLabel ?? label}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    children,
    actions,
    shouldOpenOnLongPress,
    onPressAction,
  }: {
    children?: ReactNode;
    actions: ReadonlyArray<{ id: string; title: string; attributes?: { disabled?: boolean } }>;
    shouldOpenOnLongPress?: boolean;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <div data-menu={shouldOpenOnLongPress ? "longPress" : "more"}>
      {children}
      <menu>
        {actions.map((action) => (
          <li key={action.id}>
            <button
              type="button"
              data-action={action.id}
              disabled={action.attributes?.disabled}
              onClick={() => onPressAction({ nativeEvent: { event: action.id } })}
            >
              {action.title}
            </button>
          </li>
        ))}
      </menu>
    </div>
  ),
}));
vi.mock("../../features/layout/useOpenWorkspaceDetail", () => ({
  useOpenWorkspaceDetail: () => host.openDetail,
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { name: string }) => host.commands[command.name],
}));
vi.mock("./useFactoryMerge", () => ({
  useFactoryMerge: () => ({ offered: false, merging: false, error: null, confirm: vi.fn() }),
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
  useAtomValue: (atom: string) =>
    atom.startsWith("permitted:") ? host.permitted[atom.slice("permitted:".length)] : host.fleet,
  useAtomRefresh: () => host.refresh,
}));
vi.mock("@react-navigation/native", () => ({
  useFocusEffect: () => undefined,
  useNavigation: () => ({ navigate: host.navigate, goBack: vi.fn() }),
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
vi.mock("../../state/entities", () => ({
  useProjects: () => [],
  useQuietThreadShell: () => null,
}));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../state/workspace", () => ({
  useWorkspaceEnvironments: () => [
    { environmentId: "env-a", environmentLabel: "Laptop", connectionState: "connected" },
  ],
}));
vi.mock("./state", () => {
  const command = (name: string) => ({ name, permissionAtom: () => `permitted:${name}` });
  return {
    factoryEnvironment: {
      settings: () => "settings",
      nextStatus: () => "nextStatus",
      stop: command("stop"),
      resume: command("resume"),
      cancel: command("cancel"),
      rejectPlan: command("rejectPlan"),
    },
    factoryFleetAtom: "fleet",
  };
});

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
  vi.clearAllMocks();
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

  it("puts Resume on a blocked row, and pressing it resumes that delivery", async () => {
    await render(fleetOf([delivery("one"), delivery("stuck", { status: "blocked" })]));

    const resume = container.querySelector<HTMLButtonElement>("button[aria-label^='Resume']");
    expect(resume?.textContent).toBe("Resume");
    expect(resume?.disabled).toBe(false);
    await act(async () => resume?.click());

    expect(host.commands.resume).toHaveBeenCalledTimes(1);
    expect(host.commands.resume).toHaveBeenCalledWith({
      environmentId,
      input: { deliveryId: FactoryDeliveryId.make("stuck") },
    });
    expect(host.navigate).not.toHaveBeenCalled();
  });

  it("offers a running row Stop and Cancel by long press and its more button, and no Resume", async () => {
    await render(fleetOf([delivery("one")]));

    expect(container.querySelector("button[aria-label^='Resume']")).toBeNull();
    const entries = (menu: string) =>
      [...container.querySelectorAll(`[data-menu=${menu}] [data-action]`)].map(
        (node) => node.textContent,
      );
    expect(entries("longPress")).toEqual(["Stop after this stage", "Open item", "Cancel delivery"]);
    expect(entries("more")).toEqual(entries("longPress"));
    expect(
      container.querySelector("[data-menu=more] [role=button]")?.getAttribute("aria-label"),
    ).toBe("More actions for item-one");

    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-menu=more] [data-action=stop]")?.click(),
    );
    expect(host.commands.stop).toHaveBeenCalledWith({
      environmentId,
      input: { deliveryId: FactoryDeliveryId.make("one") },
    });
  });

  it("asks before cancelling, and cancels only once the owner confirms", async () => {
    await render(fleetOf([delivery("one")]));

    await act(async () =>
      container.querySelector<HTMLButtonElement>("[data-menu=more] [data-action=cancel]")?.click(),
    );
    expect(host.alert).toHaveBeenCalledTimes(1);
    expect(host.commands.cancel).not.toHaveBeenCalled();
    const [title, , buttons] = host.alert.mock.calls[0] as [
      string,
      string,
      ReadonlyArray<{ text: string; style?: string; onPress?: () => void }>,
    ];
    expect(title).toBe("Cancel the delivery of item-one?");
    expect(buttons.map((button) => button.text)).toEqual(["Keep it", "Cancel delivery"]);

    await act(async () => buttons.find((button) => button.style === "destructive")?.onPress?.());
    expect(host.commands.cancel).toHaveBeenCalledWith({
      environmentId,
      input: { deliveryId: FactoryDeliveryId.make("one") },
    });
  });

  it("still opens the item when the row itself is tapped", async () => {
    await render(fleetOf([delivery("one")]));

    await act(async () => container.querySelector<HTMLElement>("[role=listitem]")?.click());
    expect(host.navigate).toHaveBeenCalledWith("WorkItem", {
      environmentId,
      projectId,
      sourceId,
      itemId: WorkItemId.make("item-one"),
    });
  });
});
