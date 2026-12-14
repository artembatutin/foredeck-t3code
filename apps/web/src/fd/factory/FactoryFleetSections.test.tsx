import type { FactoryFleetGroups } from "@t3tools/client-runtime/fd/factory";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; its <T> renders the English source here.
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  T: ({ children }: { children?: unknown }) => children ?? null,
}));

import { FactoryFleetSections } from "./FactoryFleetSections";

interface Row {
  readonly key: string;
  readonly title: string;
}

let renderer: ReactTestRenderer | undefined;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const render = (groups: FactoryFleetGroups<Row>) => {
  act(() => {
    renderer = create(
      <FactoryFleetSections
        groups={groups}
        renderRow={(row) => <div role="listitem">{row.title}</div>}
      />,
    );
  });
  return renderer!;
};

const textOf = (node: ReactTestRenderer["root"]): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

const headings = (tree: ReactTestRenderer) => tree.root.findAllByType("h2").map(textOf);

const sectionRows = (tree: ReactTestRenderer) =>
  tree.root
    .findAllByType("section")
    .map((section) =>
      section.findAll((node) => node.props.role === "listitem").map((item) => textOf(item)),
    );

const row = (key: string): Row => ({ key, title: key });

describe("FactoryFleetSections", () => {
  it("heads what needs you before what runs, in the order given, each heading counting its rows", () => {
    const tree = render({
      needsYou: [row("blocked-oldest"), row("blocked-recent")],
      running: [row("run-newest"), row("run-middle"), row("run-oldest")],
    });
    expect(headings(tree)).toEqual(["Needs you 2", "Running 3"]);
    expect(sectionRows(tree)).toEqual([
      ["blocked-oldest", "blocked-recent"],
      ["run-newest", "run-middle", "run-oldest"],
    ]);
  });

  it("draws only Running when nothing waits on the owner", () => {
    const tree = render({ needsYou: [], running: [row("run")] });
    expect(headings(tree)).toEqual(["Running 1"]);
    expect(sectionRows(tree)).toEqual([["run"]]);
  });

  it("draws only Needs you when nothing runs, its count with no separator", () => {
    const tree = render({ needsYou: [row("a"), row("b"), row("c")], running: [] });
    expect(headings(tree)).toEqual(["Needs you 3"]);
    const count = tree.root
      .findByType("h2")
      .findAll((node) => node.type === "span" && node.props.className?.includes("tabular-nums"));
    expect(count.map(textOf)).toEqual(["3"]);
  });
});
