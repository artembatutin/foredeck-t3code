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
      <FactoryFleetSections groups={groups} renderRow={(row) => <span>{row.title}</span>} />,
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
  it("heads what needs you before what runs, in the order given, leaving counts to the summary line", () => {
    const tree = render({
      needsYou: [row("blocked-oldest"), row("blocked-recent")],
      running: [row("run-newest"), row("run-middle"), row("run-oldest")],
    });
    expect(headings(tree)).toEqual(["Needs you", "Running"]);
    expect(sectionRows(tree)).toEqual([
      ["blocked-oldest", "blocked-recent"],
      ["run-newest", "run-middle", "run-oldest"],
    ]);
  });

  it("draws only Running when nothing waits on the owner", () => {
    const tree = render({ needsYou: [], running: [row("run")] });
    expect(headings(tree)).toEqual(["Running"]);
    expect(sectionRows(tree)).toEqual([["run"]]);
  });

  it("draws only Needs you when nothing runs", () => {
    const tree = render({ needsYou: [row("blocked")], running: [] });
    expect(headings(tree)).toEqual(["Needs you"]);
  });
});
