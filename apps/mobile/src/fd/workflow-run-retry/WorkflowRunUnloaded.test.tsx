/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  // The testing entry renders the English source with no provider and no React.
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT };
});
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { readonly children?: ReactNode }) => <span>{props.children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    readonly label: string;
    readonly loading?: boolean;
    readonly onPress: () => void;
  }) => (
    <button aria-busy={props.loading === true} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));

import { WorkflowRunUnloaded } from "./WorkflowRunUnloaded";

afterEach(() => vi.unstubAllGlobals());

function render(element: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(element));
  return { container, unmount: () => act(() => root.unmount()) };
}

it("offers Try again under the error of a run that failed to load, which reads it again", () => {
  const onRetry = vi.fn();
  const { container, unmount } = render(
    <WorkflowRunUnloaded error="Connection lost" isPending={false} onRetry={onRetry} />,
  );
  expect(container.textContent).toContain("Could not load the run");
  expect(container.textContent).toContain("Connection lost");
  const button = container.querySelector("button");
  expect(button?.textContent).toBe("Try again");
  expect(button?.getAttribute("aria-busy")).toBe("false");
  act(() => button?.click());
  expect(onRetry).toHaveBeenCalledTimes(1);
  unmount();
});

it("shows Try again as loading while the run is read again, keeping the title and error", () => {
  const { container, unmount } = render(
    <WorkflowRunUnloaded error="Connection lost" isPending onRetry={() => {}} />,
  );
  expect(container.textContent).toContain("Could not load the run");
  expect(container.textContent).toContain("Connection lost");
  expect(container.querySelector("button")?.getAttribute("aria-busy")).toBe("true");
  unmount();
});

it("offers no button while the run loads for the first time", () => {
  const { container, unmount } = render(
    <WorkflowRunUnloaded error={null} isPending onRetry={() => {}} />,
  );
  expect(container.textContent).toContain("Loading the run…");
  expect(container.querySelector("button")).toBeNull();
  unmount();
});
