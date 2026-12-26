import { isValidElement, type ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vite-plus/test";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
    useMessages: () => gt.mSource,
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
import { WorkItemFieldControls } from "./WorkItemFields";

const ref = {
  sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
  itemId: WorkItemId.make("fd-7k3qa2"),
};
const labelOf = (children: unknown) =>
  isValidElement<{ children?: unknown }>(children) ? children.props.children : children;
const buttonNamed = (view: ReactTestRenderer, label: string): ReactTestInstance =>
  view.root.findAll((node) => node.type === "button" && labelOf(node.props.children) === label)[0]!;
const input = (view: ReactTestRenderer) => view.root.findByType("input");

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
