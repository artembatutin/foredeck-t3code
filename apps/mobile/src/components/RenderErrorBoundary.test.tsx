/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  ScrollView: ({ children }: { children?: ReactNode }) => children,
  View: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("./ui/AppText", () => ({ AppText: () => null }));
vi.mock("./ui/Button", () => ({ Button: () => null }));
vi.mock("../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));

import { RenderErrorBoundary } from "./RenderErrorBoundary";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

function Broken(): ReactNode {
  throw new Error("render failed");
}

it("logs a caught render error on the device", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});

  await act(async () => {
    root.render(
      <RenderErrorBoundary renderFallback={({ details }) => <pre>{details}</pre>}>
        <Broken />
      </RenderErrorBoundary>,
    );
  });

  expect(container.textContent).toContain("render failed");
  expect(logged).toHaveBeenCalledWith(
    "[render] a screen failed to render",
    expect.objectContaining({ message: "render failed" }),
    expect.any(String),
  );
});
