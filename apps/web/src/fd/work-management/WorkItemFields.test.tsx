import { isValidElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vite-plus/test";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  WorkItemId,
  WorkSourceId,
  type WorkItemDetail,
} from "@t3tools/contracts/fd/work-management";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mFallback,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("../../components/ui/input", () => ({ Input: (props: object) => <input {...props} /> }));
vi.mock("../../components/ui/menu", () => {
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    Menu: passthrough,
    MenuPopup: passthrough,
    MenuRadioGroup: passthrough,
    MenuRadioItem: ({ children, value }: { children?: ReactNode; value: string }) => (
      <div data-radio-item={value}>{children}</div>
    ),
    MenuRadioItemIndicator: () => null,
    MenuTrigger: ({ children }: { children?: ReactNode }) => (
      <button data-menu-trigger>{children}</button>
    ),
  };
});
// The real picker is a Combobox, driven in WorkPersonPicker.browser.test.tsx; here its rows are
// plain buttons and its search a plain input.
vi.mock("./WorkSearchPicker", () => ({
  WorkSearchPicker: ({
    rows,
    query,
    onQueryChange,
    onPick,
  }: {
    rows: ReadonlyArray<{ key: string; label: string }>;
    query: string;
    onQueryChange: (query: string) => void;
    onPick: (row: unknown) => void;
  }) => (
    <>
      <input value={query} onChange={(event) => onQueryChange(event.target.value)} />
      {rows.map((row) => (
        <button key={row.key} type="button" onClick={() => onPick(row)}>
          {row.label}
        </button>
      ))}
    </>
  ),
}));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("./state", () => ({ workEnvironment: {} }));
import { WorkItemFieldControls, WorkRelationshipEditor } from "./WorkItemFields";

const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const item = (revision: string, blockedBy: ReadonlyArray<string>) =>
  ({
    ref,
    key: "fd-7k3qa2",
    revision,
    parent: null,
    blockedBy: blockedBy.map((id) => WorkItemId.make(id)),
  }) as unknown as WorkItemDetail;

const labelOf = (children: unknown) =>
  isValidElement<{ children?: unknown }>(children) ? children.props.children : children;
const buttonNamed = (view: ReactTestRenderer, label: string): ReactTestInstance =>
  view.root.findAll((node) => node.type === "button" && labelOf(node.props.children) === label)[0]!;
const input = (view: ReactTestRenderer) => view.root.findByType("input");

it("saves blocked-by against the revision the edit began at and recovers from a conflict", async () => {
  const update = vi.fn();
  const element = (detail: WorkItemDetail) => (
    <WorkRelationshipEditor item={detail} field="blockedBy" update={update} />
  );
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(element(item("r1", ["fd-aaaaaa"])));
  });
  await act(async () => buttonNamed(view, "Edit").props.onClick());
  expect(input(view).props.value).toBe("fd-aaaaaa");

  // Another client adds a blocker; the detail refreshes to r2 while the editor is open.
  await act(async () => view.update(element(item("r2", ["fd-aaaaaa", "fd-cccccc"]))));
  await act(async () => input(view).props.onChange({ target: { value: "fd-aaaaaa, fd-bbbbbb" } }));
  update.mockResolvedValueOnce({ _tag: "stale", current: null, message: "stale" });
  await act(async () => buttonNamed(view, "Save").props.onClick());
  expect(update).toHaveBeenLastCalledWith({
    blockedBy: ["fd-aaaaaa", "fd-bbbbbb"],
    expectedRevision: "r1",
  });

  // The conflict keeps the owner's text and shows the newer set; reapplying bases it on r2.
  expect(input(view).props.value).toBe("fd-aaaaaa, fd-bbbbbb");
  expect(buttonNamed(view, "Save").props.disabled).toBe(true);
  const reapply = buttonNamed(view, "Reapply my edit");
  expect(reapply.props.disabled).toBe(false);
  await act(async () => reapply.props.onClick());
  update.mockResolvedValueOnce({ _tag: "success", value: null });
  await act(async () => buttonNamed(view, "Save").props.onClick());
  expect(update).toHaveBeenLastCalledWith({
    blockedBy: ["fd-aaaaaa", "fd-bbbbbb"],
    expectedRevision: "r2",
  });
  expect(view.root.findAllByType("input")).toHaveLength(0);
  await act(async () => view.unmount());
});

it("offers people already assigned on the list when the source cannot search people", async () => {
  // The picker debounces its people search on window timers, which the node renderer lacks.
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const update = vi.fn().mockResolvedValue({ _tag: "success", value: null });
  const detail = {
    ref,
    assignee: null,
    capabilities: { people: false },
  } as unknown as WorkItemDetail;
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkItemFieldControls
        environmentId={"env-a" as EnvironmentId}
        item={detail}
        can={(field) => field === "assignee"}
        update={update}
        assigneeSuggestions={[
          { id: "amy", label: "Amy" },
          { id: "zoe", label: "Zoe" },
        ]}
      />,
    );
  });
  expect(buttonNamed(view, "Amy")).toBeDefined();
  expect(buttonNamed(view, "Zoe")).toBeDefined();

  await act(async () => input(view).props.onChange({ target: { value: "zo" } }));
  expect(buttonNamed(view, "Amy")).toBeUndefined();
  expect(buttonNamed(view, "Assign to zo")).toBeDefined();
  await act(async () => input(view).props.onChange({ target: { value: "Zoe" } }));
  expect(buttonNamed(view, "Assign to Zoe")).toBeUndefined();

  await act(async () => buttonNamed(view, "Zoe").props.onClick());
  expect(update).toHaveBeenCalledWith({ assignee: "zoe" });
  await act(async () => view.unmount());
  vi.unstubAllGlobals();
});

it("marks the priority button and every row of its menu with that priority's own mark", async () => {
  const detail = { ref, priority: "high" } as unknown as WorkItemDetail;
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkItemFieldControls
        environmentId={"env-a" as EnvironmentId}
        item={detail}
        can={(field) => field === "priority"}
        update={vi.fn()}
      />,
    );
  });
  const markOf = (node: ReactTestInstance) =>
    node
      .findAll((part) => part.type === "svg" && part.props["data-priority-mark"] !== undefined)
      .map((part) => part.props["data-priority-mark"] as string);
  const button = view.root.find((node) => node.props["data-menu-trigger"] === true);
  expect(markOf(button)).toEqual(["high"]);
  expect(
    view.root
      .findAll((node) => node.type === "div" && node.props["data-radio-item"] !== undefined)
      .map((row) => [row.props["data-radio-item"], markOf(row)]),
  ).toEqual([
    ["high", ["high"]],
    ["medium", ["medium"]],
    ["low", ["low"]],
    ["none", ["none"]],
  ]);
  await act(async () => view.unmount());
});

it("lists a Jira source's own priorities in its scheme's order and writes the one chosen", async () => {
  const scheme = [
    { id: "1", name: "Critical", level: "high" },
    { id: "2", name: "Blocker", level: "high" },
    { id: "3", name: "Major", level: "high" },
    { id: "4", name: "Normal", level: "medium" },
    { id: "6", name: "Minor", level: "low" },
    { id: "7", name: "Trivial", level: "low" },
  ] as const;
  const detail = {
    ref,
    priority: "medium",
    nativePriority: { id: "4", name: "Normal" },
  } as unknown as WorkItemDetail;
  const update = vi.fn().mockResolvedValue({ _tag: "success", value: null });
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkItemFieldControls
        environmentId={"env-a" as EnvironmentId}
        item={detail}
        can={(field) => field === "priority"}
        update={update}
        priorities={scheme}
      />,
    );
  });
  const textOf = (node: ReactTestInstance): string =>
    node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
  const button = view.root.find((node) => node.props["data-menu-trigger"] === true);
  expect(textOf(button)).toBe("Normal");
  expect(
    view.root
      .findAll((node) => node.type === "div" && node.props["data-radio-item"] !== undefined)
      .map((row) => textOf(row)),
  ).toEqual(["Critical", "Blocker", "Major", "Normal", "Minor", "Trivial", "No priority"]);
  const group = view.root.find((node) => typeof node.props.onValueChange === "function");
  expect(group.props.value).toBe("4");
  await act(async () => group.props.onValueChange("3"));
  expect(update).toHaveBeenCalledWith({ nativePriority: "3" });
  await act(async () => group.props.onValueChange("none"));
  expect(update).toHaveBeenLastCalledWith({ nativePriority: null });
  await act(async () => view.unmount());
});

/** The nearest element of `type` holding `node`. */
const closest = (node: ReactTestInstance, type: string) => {
  let at = node.parent;
  while (at !== null && at.type !== type) at = at.parent;
  return at!;
};
/** The classes on what wraps a relationship row's Edit button. */
const editRevealClasses = (view: ReactTestRenderer) =>
  String(closest(buttonNamed(view, "Edit"), "span").props.className ?? "").split(" ");
const HOVER_REVEAL = [
  "pointer-fine:opacity-0",
  "pointer-fine:group-hover/relation:opacity-100",
  "pointer-fine:group-focus-within/relation:opacity-100",
];

it("shows Edit on hover or focus of a relationship row that has a value", async () => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkRelationshipEditor
        item={item("r1", ["fd-aaaaaa"])}
        field="blockedBy"
        update={vi.fn()}
      />,
    );
  });
  // The row is the group the reveal answers to.
  const row = closest(buttonNamed(view, "Edit"), "div");
  expect(String(row.props.className).split(" ")).toContain("group/relation");
  expect(editRevealClasses(view)).toEqual(expect.arrayContaining(HOVER_REVEAL));
  // A row showing its value through `display`, such as the parent's key and title, does the same.
  await act(async () =>
    view.update(
      <WorkRelationshipEditor
        item={item("r1", [])}
        field="parent"
        update={vi.fn()}
        display={<span>fd-pppppp Plan</span>}
      />,
    ),
  );
  expect(editRevealClasses(view)).toEqual(expect.arrayContaining(HOVER_REVEAL));
  await act(async () => view.unmount());
});

it("keeps Edit shown on an empty relationship row, the one Add parent or blocker opens", async () => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkRelationshipEditor item={item("r1", [])} field="blockedBy" update={vi.fn()} />,
    );
  });
  expect(editRevealClasses(view)).not.toContain("pointer-fine:opacity-0");
  await act(async () =>
    view.update(<WorkRelationshipEditor item={item("r1", [])} field="parent" update={vi.fn()} />),
  );
  expect(editRevealClasses(view)).not.toContain("pointer-fine:opacity-0");
  await act(async () => view.unmount());
});

it("ends a blocked-by edit on Escape without closing the panel, focusing its Edit button", async () => {
  const update = vi.fn();
  const focused: Array<unknown> = [];
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(
      <WorkRelationshipEditor item={item("r1", ["fd-aaaaaa"])} field="blockedBy" update={update} />,
      {
        createNodeMock: (element) =>
          element.type === "button" ? { focus: () => focused.push(element.props) } : null,
      },
    );
  });
  await act(async () => buttonNamed(view, "Edit").props.onClick());
  await act(async () => input(view).props.onChange({ target: { value: "fd-bbbbbb" } }));
  const event = {
    key: "Escape",
    nativeEvent: { isComposing: false },
    defaultPrevented: false,
    preventDefault: () => {
      event.defaultPrevented = true;
    },
    stopPropagation: vi.fn(),
  };
  await act(async () => input(view).props.onKeyDown(event));
  // A consumed key is one the panel and the page's Escape leave alone.
  expect(event.defaultPrevented).toBe(true);
  expect(view.root.findAllByType("input")).toHaveLength(0);
  expect(update).not.toHaveBeenCalled();
  expect(focused).toEqual([buttonNamed(view, "Edit").props]);
  await act(async () => buttonNamed(view, "Edit").props.onClick());
  expect(input(view).props.value).toBe("fd-aaaaaa");
  await act(async () => view.unmount());
});
