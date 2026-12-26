/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { WorkItemId, type WorkItemRelated } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({ alert: vi.fn() }));

// Rows as the browser elements a press and a screen reader act on.
vi.mock("react-native", () => ({
  Alert: { alert: harness.alert },
  Pressable: ({
    children,
    accessibilityLabel,
    onPress,
  }: {
    children?: ReactNode;
    accessibilityLabel: string;
    onPress: () => void;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <i data-symbol={name} />,
}));
vi.mock("../../components/ui/ListRow", () => ({
  ListRow: (props: {
    label: string;
    description?: string;
    leading?: ReactNode;
    meta?: ReactNode;
    onPress: () => void;
  }) => (
    <div data-row={props.label}>
      <button aria-label={`row ${props.description ?? props.label}`} onClick={props.onPress} />
      {props.leading}
      <span data-description>{props.description}</span>
      {props.meta}
    </div>
  ),
}));
vi.mock("../../i18n/messages", () => ({ m: (message: string) => message }));
// Status marks draw through react-native-svg, which these tests do not load: a mark is its status.
vi.mock("./WorkStatusMark", () => ({
  WorkStatusMark: ({ status }: { status: { status: string } }) => <i data-symbol={status.status} />,
}));
vi.mock("./shared", () => ({
  STATUS_LABELS: { done: "Done", in_progress: "In progress" },
}));

import { useWorkRelatedRows } from "./useWorkRelatedRows";

type Item = Parameters<typeof useWorkRelatedRows>[0]["item"];
const id = WorkItemId.make;
const onEdit = vi.fn();
const onOpenItem = vi.fn();

function Harness({ item, editable }: { item: Item; editable: boolean }) {
  const rows = useWorkRelatedRows({
    item,
    editable: { parent: editable, blockedBy: editable },
    onEdit,
    onOpenItem,
  });
  return <>{rows}</>;
}

let root: Root;
let container: HTMLElement;
const render = (item: Item, editable: boolean) =>
  act(() => root.render(<Harness item={item} editable={editable} />));
const rows = () =>
  [...container.querySelectorAll<HTMLElement>("[data-row]")].map((row) => ({
    label: row.dataset.row,
    text: row.querySelector("[data-description]")?.textContent ?? "",
    symbol: row.querySelector<HTMLElement>("[data-symbol]")?.dataset.symbol ?? null,
  }));
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`);

const done = (key: string): WorkItemRelated => ({ itemId: id(key), key, status: "done" });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("the related rows", () => {
  it("shows each done blocker with its status, opens it, and has no empty row", () => {
    render(
      {
        parent: id("fd-pppppp"),
        blockedBy: [id("fd-h6e1n3"), id("fd-web5z8")],
        blocking: [],
        related: [done("fd-h6e1n3"), done("fd-web5z8")],
      },
      false,
    );
    expect(rows()).toEqual([
      { label: "Blocked by", text: "fd-h6e1n3 · Done", symbol: "done" },
      { label: "Blocked by", text: "fd-web5z8 · Done", symbol: "done" },
    ]);
    act(() => button("row fd-web5z8 · Done")!.click());
    expect(onOpenItem).toHaveBeenCalledWith(id("fd-web5z8"));
  });

  it("edits an editable blocker on press and opens it from its trailing button", () => {
    render(
      {
        parent: id("fd-pppppp"),
        blockedBy: [id("fd-h6e1n3")],
        blocking: [id("fd-st0013")],
        related: [done("fd-h6e1n3")],
      },
      true,
    );
    expect(rows()).toEqual([
      { label: "Blocked by", text: "fd-h6e1n3 · Done", symbol: "done" },
      { label: "Blocking", text: "fd-st0013", symbol: null },
    ]);
    act(() => button("row fd-h6e1n3 · Done")!.click());
    expect(onEdit).toHaveBeenCalledWith("blockedBy");
    act(() => button("Open fd-h6e1n3 in Work")!.click());
    expect(onOpenItem).toHaveBeenCalledWith(id("fd-h6e1n3"));
    act(() => button("row fd-st0013")!.click());
    expect(onOpenItem).toHaveBeenCalledWith(id("fd-st0013"));
  });

  it("adds an empty relation from one Add parent or blocker row", () => {
    render({ parent: id("fd-pppppp"), blockedBy: [], blocking: [], related: [] }, true);
    expect(rows().map((row) => row.label)).toEqual(["Add parent or blocker"]);
    act(() => button("row Add parent or blocker")!.click());
    expect(onEdit).toHaveBeenCalledWith("blockedBy");

    render({ parent: null, blockedBy: [], blocking: [] }, true);
    act(() => button("row Add parent or blocker")!.click());
    expect(onEdit).not.toHaveBeenCalledWith("parent");
    const choices = harness.alert.mock.calls[0]![2] as ReadonlyArray<{
      text: string;
      onPress?: () => void;
    }>;
    expect(choices.map((choice) => choice.text)).toEqual(["Parent", "Blocked by", "Cancel"]);
    act(() => choices[0]!.onPress!());
    expect(onEdit).toHaveBeenCalledWith("parent");

    render({ parent: null, blockedBy: [], blocking: [] }, false);
    expect(rows()).toEqual([]);
  });
});
