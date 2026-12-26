/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { WorkItemId, type WorkItemParent } from "@t3tools/contracts/fd/work-management";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({ openUrl: vi.fn() }));

// Rows as the browser elements a press and a screen reader act on.
vi.mock("react-native", () => ({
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
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
interface RowProps {
  label: string;
  description?: string;
  detail?: string;
  meta?: ReactNode;
}
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: (props: RowProps) => (
    <>
      <span data-row={props.label}>
        {[props.description, props.detail].filter(Boolean).join(" | ")}
      </span>
      {props.meta}
    </>
  ),
}));
vi.mock("../../components/ui/ListRow", async () => {
  const { ListRowLayout } = await import("../../components/ui/ListRowLayout");
  return {
    ListRow: (props: RowProps & { onPress: () => void }) => (
      <div>
        <button aria-label={`row ${props.label}`} onClick={props.onPress} />
        <ListRowLayout {...props} />
      </div>
    ),
  };
});
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: harness.openUrl }));
// Status marks draw through react-native-svg, which these tests do not load.
vi.mock("./WorkStatusMark", () => ({
  WorkStatusMark: () => null,
  useWorkStatusWorkflows: () => new Map(),
}));
vi.mock("./shared", () => ({}));

import { WorkParentRow } from "./WorkParentRow";

const initiative: WorkItemParent = {
  key: "INIT-1",
  title: "Revenue initiative",
  status: "in_progress",
  url: "https://acme.atlassian.net/browse/INIT-1",
  inSource: false,
};

let root: Root;
let container: HTMLElement;
const onEdit = vi.fn();
const onOpenItem = vi.fn();

const render = (
  item: { parent: WorkItemId | null; parentSummary?: WorkItemParent },
  editable: boolean,
) =>
  act(() =>
    root.render(
      <WorkParentRow item={item} editable={editable} onEdit={onEdit} onOpenItem={onOpenItem} />,
    ),
  );
const rows = () => [...container.querySelectorAll("[data-row='Parent']")];
const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label='${label}']`);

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

describe("the Parent row", () => {
  it("is one row on an editable item: it edits, and opens a parent elsewhere by its URL", () => {
    render({ parent: WorkItemId.make("INIT-1"), parentSummary: initiative }, true);
    expect(rows().map((row) => row.textContent)).toEqual(["INIT-1 Revenue initiative"]);
    act(() => button("row Parent")!.click());
    expect(onEdit).toHaveBeenCalledTimes(1);
    act(() => button("Open link")!.click());
    expect(harness.openUrl).toHaveBeenCalledWith(initiative.url, "markdown-link");
    expect(onOpenItem).not.toHaveBeenCalled();
  });

  it("opens a parent of the item's own source in Work", () => {
    const parent = WorkItemId.make("PROJ-1");
    render({ parent, parentSummary: { ...initiative, key: "PROJ-1", inSource: true } }, false);
    expect(rows()).toHaveLength(1);
    act(() => button("row Parent")!.click());
    expect(onOpenItem).toHaveBeenCalledWith(parent);
    expect(harness.openUrl).not.toHaveBeenCalled();
  });

  it("has no row without a parent, and says the bare id without a parent summary", () => {
    render({ parent: null }, true);
    expect(rows()).toHaveLength(0);
    render({ parent: WorkItemId.make("fd-aaaaaa") }, true);
    expect(rows().map((row) => row.textContent)).toEqual(["fd-aaaaaa"]);
    render({ parent: WorkItemId.make("fd-aaaaaa") }, false);
    expect(rows().map((row) => row.textContent)).toEqual(["fd-aaaaaa"]);
    render({ parent: null }, false);
    expect(rows()).toHaveLength(0);
  });
});
