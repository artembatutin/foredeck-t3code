import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its messages to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  return { ...gt, useMessages: () => gt.mFallback };
});

const { WorkListGroupSection } = await import("./WorkListGroupSection");

let renderer: ReactTestRenderer | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

const render = (props: { count: number | null; more?: boolean; open?: boolean }) => {
  const onToggle = vi.fn();
  act(() => {
    renderer = create(
      <WorkListGroupSection
        group="needs-you"
        count={props.count}
        more={props.more ?? false}
        open={props.open ?? true}
        onToggle={onToggle}
        footer={null}
      >
        {["fd-1", "fd-2", "fd-3"].map((key) => (
          <div key={key} role="listitem">
            {key}
          </div>
        ))}
      </WorkListGroupSection>,
    );
  });
  return { root: renderer!.root, onToggle };
};

const rows = (root: ReactTestInstance) => root.findAll((node) => node.props.role === "listitem");

describe("WorkListGroupSection", () => {
  it("heads three rows Needs you 3, the count after the label with no separator", () => {
    const { root } = render({ count: 3 });
    expect(rows(root)).toHaveLength(3);
    expect(textOf(root.findByType("h2"))).toBe("Needs you 3");
    const count = root
      .findByType("h2")
      .findAll((node) => node.props.className?.includes("tabular-nums"));
    expect(count.map(textOf)).toEqual(["3"]);
  });

  it("marks a count of the items loaded so far", () => {
    const { root } = render({ count: 3, more: true });
    expect(textOf(root.findByType("h2"))).toBe("Needs you 3+");
  });

  it("folds from its heading and hides its rows", () => {
    const { root, onToggle } = render({ count: 3, open: false });
    const fold = root.findByType("h2").findByType("button");
    expect(fold.props["aria-expanded"]).toBe(false);
    expect(rows(root)).toHaveLength(0);
    act(() => fold.props.onClick());
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
