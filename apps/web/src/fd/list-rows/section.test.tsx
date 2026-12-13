import { useState } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { FdFold, FdListSection } from "./index";

let renderer: ReactTestRenderer | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const mount = (element: React.ReactElement) => {
  act(() => {
    renderer = create(element);
  });
  return renderer!.root;
};

/** Text a reader sees: hidden subtrees left out. */
const textOf = (node: ReactTestInstance): string =>
  node.props.hidden === true
    ? ""
    : node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

const rows = ["a", "b", "c"].map((key) => <div key={key} data-row="">{`row ${key}`}</div>);

function Foldable() {
  const [open, setOpen] = useState(true);
  return (
    <FdListSection label="Needs you" count={3} fold={{ open, onOpenChange: setOpen }}>
      {rows}
    </FdListSection>
  );
}

describe("FdListSection", () => {
  it("puts the count right after the label, with no separator", () => {
    const root = mount(
      <FdListSection label="Needs you" count={3}>
        {rows}
      </FdListSection>,
    );
    expect(textOf(root.findByType("h2"))).toBe("Needs you 3");
    const count = root.findByType("h2").findAll((node) => node.type === "span")[1]!;
    expect(textOf(count)).toBe("3");
    expect(count.props.className).toContain("tabular-nums");
    expect(textOf(root.findByType("h2"))).not.toContain("·");
    expect(root.findByType("section").props["aria-labelledby"]).toBe(
      root.findByType("h2").props.id,
    );
  });

  it("marks a partial count and puts secondary text after it", () => {
    const root = mount(
      <FdListSection label="Up next" count={4} more secondary={["t3code", "starts at 9:00"]}>
        {rows}
      </FdListSection>,
    );
    expect(textOf(root.findByType("h2"))).toBe("Up next 4+ · t3code · starts at 9:00");
  });

  it("keeps the heading of a list's only section, with no fold when not asked for one", () => {
    const root = mount(<FdListSection label="Running">{rows}</FdListSection>);
    expect(textOf(root.findByType("h2"))).toBe("Running");
    expect(root.findAllByType("button")).toEqual([]);
  });

  it("folds from its heading: aria-expanded follows, and the rows go", () => {
    const root = mount(<Foldable />);
    const fold = root.findByType("h2").findByType("button");
    expect(fold.props["aria-expanded"]).toBe(true);
    expect(root.findAll((node) => node.props["data-row"] !== undefined)).toHaveLength(3);
    act(() => fold.props.onClick());
    expect(fold.props["aria-expanded"]).toBe(false);
    expect(root.findAll((node) => node.props["data-row"] !== undefined)).toHaveLength(0);
    act(() => fold.props.onClick());
    expect(fold.props["aria-expanded"]).toBe(true);
    expect(root.findAll((node) => node.props["data-row"] !== undefined)).toHaveLength(3);
  });
});

describe("FdFold", () => {
  it("is a button, not a native details, whose content stays in the document hidden", () => {
    const root = mount(<FdFold summary="Details">inside</FdFold>);
    expect(root.findAll((node) => node.type === "details" || node.type === "summary")).toEqual([]);
    const button = root.findByType("button");
    expect(button.props["aria-expanded"]).toBe(false);
    const body = root.find((node) => node.props.id === button.props["aria-controls"]);
    expect(body.props.hidden).toBe(true);
    expect(body.children).toEqual(["inside"]);
    act(() => button.props.onClick());
    expect(button.props["aria-expanded"]).toBe(true);
    expect(body.props.hidden).toBe(false);
  });

  it("follows open when controlled and reports each toggle", () => {
    const changes: Array<boolean> = [];
    const root = mount(
      <FdFold summary="3 waiting" open={false} onOpenChange={(open) => changes.push(open)}>
        inside
      </FdFold>,
    );
    act(() => root.findByType("button").props.onClick());
    expect(changes).toEqual([true]);
    expect(root.findByType("button").props["aria-expanded"]).toBe(false);
  });
});
