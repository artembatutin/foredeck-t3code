import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, T: passthrough, Var: passthrough };
});

const { WorkListFailure } = await import("./WorkListFailure");

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

describe("WorkListFailure", () => {
  it("names the sources in the shared failure, whose Retry reads the list again", () => {
    const retry = vi.fn();
    let view!: ReactTestRenderer;
    act(() => {
      view = create(
        <WorkListFailure sources={["Tasks", "Bugs"]} retrying={false} onRetry={retry} />,
      );
    });
    const root = view.root;
    const failure = root.find(
      (node) => typeof node.type === "string" && node.props["data-fd-state"] === "failure",
    );
    expect(failure.props.role).toBe("alert");
    expect(textOf(failure)).toContain("Could not read Tasks, Bugs.");
    const button = failure.find((node) => node.type === "button" && textOf(node) === "Retry");
    act(() => button.props.onClick());
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => view.unmount());
  });
});
