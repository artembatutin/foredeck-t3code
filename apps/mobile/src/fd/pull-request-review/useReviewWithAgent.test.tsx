/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import * as Cause from "effect/Cause";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const world = vi.hoisted(() => ({
  writable: true,
  start: vi.fn(),
  openDetail: vi.fn(),
  alert: vi.fn(),
}));

vi.mock("react-native", () => ({ Alert: { alert: world.alert } }));
vi.mock("../../features/layout/useOpenWorkspaceDetail", () => ({
  useOpenWorkspaceDetail: () => world.openDetail,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => world.start }));
vi.mock("./state", () => ({
  agentReviewCommands: { start: "start" },
  useAgentReviewWritable: () => world.writable,
}));

import { type ReviewWithAgentAction, useReviewWithAgent } from "./useReviewWithAgent";

const target = {
  environmentId: "env-a",
  projectId: "project-a",
  repository: "group/app",
  number: 12,
  host: "gitlab.example.com",
};

let root: Root;
let container: HTMLElement;
let action: ReviewWithAgentAction | null = null;

function Probe() {
  // oxlint-disable-next-line react/globals -- the test reads the hook's latest result.
  action = useReviewWithAgent(target);
  return null;
}

const render = () => act(() => root.render(<Probe />));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  world.writable = true;
  action = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Review with agent", () => {
  it("starts a review of the pull request and opens its thread", async () => {
    world.start.mockResolvedValue({ _tag: "Success", value: { threadId: "thread-review" } });
    render();
    expect(action?.title).toBe("Review with agent");
    await act(async () => action!.start());
    expect(world.start).toHaveBeenCalledWith({
      environmentId: "env-a",
      input: {
        projectId: "project-a",
        repository: "group/app",
        number: 12,
        host: "gitlab.example.com",
      },
    });
    expect(world.openDetail).toHaveBeenCalledWith({
      name: "Thread",
      params: { environmentId: "env-a", threadId: "thread-review" },
    });
    expect(world.alert).not.toHaveBeenCalled();
  });

  it("says why a start was refused and opens nothing", async () => {
    world.start.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new Error("No checkout for this project")),
    });
    render();
    await act(async () => action!.start());
    expect(world.openDetail).not.toHaveBeenCalled();
    expect(world.alert).toHaveBeenCalledTimes(1);
    expect(world.alert).toHaveBeenCalledWith(
      "Could not start the review",
      "No checkout for this project",
    );
  });

  it("is not offered where this device cannot start one", () => {
    world.writable = false;
    render();
    expect(action).toBeNull();
  });
});
