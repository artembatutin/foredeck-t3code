/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  navigate: vi.fn(),
  features: new Set<string>(["proposals"]),
  proposal: null as null | {
    state: "open" | "closed";
    entries: ReadonlyArray<{ outcome?: { type: "created" | "failed" } }>;
  },
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Pressable: ({
    children,
    accessibilityLabel,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel: string;
    onPress: () => void;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: world.navigate }),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: { proposal: world.proposal }, error: null }),
}));
vi.mock("./state", () => ({
  useWorkReadable: () => true,
  useWorkSupport: () => new Map([["env-a", { features: world.features }]]),
  workEnvironment: { proposal: (request: object) => request },
}));

import { ThreadProposalRow } from "./ThreadProposalRow";

const environmentId = EnvironmentId.make("env-a");
const threadId = ThreadId.make("thread-a");

let root: Root;
let container: HTMLElement;

const render = () =>
  act(() => root.render(<ThreadProposalRow environmentId={environmentId} threadId={threadId} />));
const row = () => container.querySelector<HTMLButtonElement>("button");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.features = new Set(["proposals"]);
  world.proposal = { state: "open", entries: [{}, {}, {}] };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a thread's proposal row", () => {
  it("shows an open proposal and opens its sheet", () => {
    render();
    expect(row()?.textContent).toBe("Proposed items · 3");
    act(() => row()!.click());
    expect(world.navigate).toHaveBeenCalledWith("WorkProposal", { environmentId, threadId });
  });

  it("counts the created items once some exist", () => {
    world.proposal = {
      state: "open",
      entries: [{ outcome: { type: "created" } }, { outcome: { type: "failed" } }, {}],
    };
    render();
    expect(row()?.textContent).toBe("Proposed items · 3 · 1 of 3 created");
  });

  it("shows nothing without a proposal", () => {
    world.proposal = null;
    render();
    expect(row()).toBeNull();
  });

  it("shows nothing for a closed proposal", () => {
    world.proposal = { state: "closed", entries: [{}] };
    render();
    expect(row()).toBeNull();
  });

  it("shows nothing on a server without proposals", () => {
    world.features = new Set(["links"]);
    render();
    expect(row()).toBeNull();
  });
});
