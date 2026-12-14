import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its messages to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mFallback };
});

const { WorkListGroupSection } = await import("./WorkListGroupSection");

let renderer: ReactTestRenderer | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

const render = (props: {
  count: number | null;
  more?: boolean;
  total?: number | null;
  open?: boolean;
}) => {
  const onToggle = vi.fn();
  act(() => {
    renderer = create(
      <WorkListGroupSection
        group="needs-you"
        count={props.count}
        more={props.more ?? false}
        total={props.total ?? null}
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

  it("says how many of the whole the loaded count is, where the sources counted it", () => {
    const { root } = render({ count: 100, more: true, total: 411 });
    expect(textOf(root.findByType("h2"))).toBe("Needs you 100 of 411");
  });

  it("shows loading rows while its read is out, and none once its count is in", () => {
    const ghosts = (root: ReactTestInstance) =>
      root.findAll((node) => node.props["data-fd-state"] === "list-loading");
    const loading = render({ count: null });
    expect(textOf(loading.root.findByType("h2"))).toBe("Needs you");
    expect(ghosts(loading.root)).toHaveLength(1);
    expect(ghosts(render({ count: 3 }).root)).toHaveLength(0);
    expect(ghosts(render({ count: null, open: false }).root)).toHaveLength(0);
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
