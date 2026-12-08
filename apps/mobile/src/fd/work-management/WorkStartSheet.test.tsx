import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  start: vi.fn(),
  features: new Set<string>(),
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ goBack: vi.fn() }),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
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
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ title, children }: { title?: string; children?: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p role="status">{message}</p>,
}));
vi.mock("../../state/entities", () => ({
  useProject: () => null,
  useServerConfigs: () => new Map(),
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
  useWorkItem: () => ({ item, query: { error: null, refresh: vi.fn() } }),
  useWorkSupport: () => new Map([[environmentId, { features: world.features }]]),
  useWorkWritable: () => true,
  workCommands: { startThread: "start-thread" },
}));
vi.mock("./useOpenWorkThread", () => ({ useOpenWorkThread: () => vi.fn() }));

import { WorkStartSheet } from "./WorkStartSheet";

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

const render = () =>
  act(() =>
    root.render(
      <WorkStartSheet
        {...({ route: { params: { environmentId, projectId } } } as Parameters<
          typeof WorkStartSheet
        >[0])}
      />,
    ),
  );
const modes = () =>
  [...container.querySelectorAll<HTMLButtonElement>("button[role='radio']")]
    .map((row) => row.getAttribute("aria-label"))
    .filter((label) => label !== "Project checkout" && label !== "New worktree");
const press = (label: string) =>
  act(async () => {
    container.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`)!.click();
  });
const workspaceSection = () => container.querySelector("section[aria-label='Where it works']");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.features.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the Start sheet's thread modes", () => {
  it("offers Break down where the server has it, in the project checkout only", async () => {
    world.features.add("threads.breakdown");
    world.start.mockReturnValue(new Promise(() => {}));
    render();

    expect(modes()).toEqual(["Implement", "Plan", "Scope", "Break down"]);
    expect(
      container.querySelector("button[aria-label='Implement']")?.getAttribute("aria-checked"),
    ).toBe("true");
    expect(workspaceSection()).not.toBeNull();

    await press("Break down");
    const breakdown = container.querySelector("button[aria-label='Break down']");
    expect(breakdown?.getAttribute("aria-checked")).toBe("true");
    expect(breakdown?.textContent).toBe(
      "Propose child items to review; nothing is created until you choose.",
    );
    expect(workspaceSection()).toBeNull();

    await press("Start thread");
    expect(world.start.mock.calls[0]?.[0].input).toMatchObject({
      mode: "breakdown",
      workspaceStrategy: { type: "root" },
    });
  });

  it("hides Break down from a server that does not know it", () => {
    render();

    expect(modes()).toEqual(["Implement", "Plan", "Scope"]);
    expect(workspaceSection()).not.toBeNull();
  });
});
