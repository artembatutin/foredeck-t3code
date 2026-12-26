/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  navigate: vi.fn(),
  supported: true,
  proposal: null as null | {
    state: "open" | "closed";
    verdict: "comment" | "approve" | "request-changes";
    concerns: ReadonlyArray<object>;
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
  useAgentReviewSupported: () => world.supported,
  agentReviewEnvironment: { proposal: (request: object) => request },
}));

import { ThreadReviewRow } from "./ThreadReviewRow";

const environmentId = EnvironmentId.make("env-a");
const threadId = ThreadId.make("thread-a");

let root: Root;
let container: HTMLElement;

const render = () =>
  act(() => root.render(<ThreadReviewRow environmentId={environmentId} threadId={threadId} />));
const row = () => container.querySelector<HTMLButtonElement>("button");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.supported = true;
  world.proposal = { state: "open", verdict: "request-changes", concerns: [{}, {}, {}] };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a review thread's row", () => {
  it("shows the verdict and concern count and opens the review sheet", () => {
    render();
    expect(row()?.textContent).toBe("Agent review · 3 · Request changes");
    act(() => row()!.click());
    expect(world.navigate).toHaveBeenCalledWith("AgentReview", { environmentId, threadId });
  });

  it("shows nothing before the agent proposed a review", () => {
    world.proposal = null;
    render();
    expect(row()).toBeNull();
  });

  it("shows nothing for a closed review", () => {
    world.proposal = { state: "closed", verdict: "approve", concerns: [] };
    render();
    expect(row()).toBeNull();
  });

  it("shows nothing on a server without Agent review", () => {
    world.supported = false;
    render();
    expect(row()).toBeNull();
  });
});
