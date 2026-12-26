import { FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import {
  WorkItemId,
  type WorkItemRef,
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; this resolves its hooks to English like `m()` does.
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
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
vi.mock("../work-management", () => ({}));
// The row's anatomy and editing are `FactoryWorkRowParity.browser.test`'s; here only what Up next hands it.
vi.mock("./FactoryItemRow", () => ({
  FactoryItemRow: ({
    item,
    state,
    renderMenuItems,
  }: {
    item: { key: string };
    state?: ReactNode;
    renderMenuItems?: () => ReactNode;
  }) => (
    <div data-row={item.key}>
      <span data-state>{state}</span>
      {renderMenuItems?.()}
    </div>
  ),
}));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipPopup: () => null,
}));
vi.mock("./FactoryUpNextRowMenu", () => ({
  FactoryUpNextRowActions: ({ item }: { item: { key: string } }) => <span data-menu={item.key} />,
}));

const { FactoryUpNextRows } = await import("./FactoryUpNextRows");

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const source = {
  sourceId,
  kind: "markdown",
  capabilities: { fields: ["labels"] },
} as unknown as WorkSource;

const item = (
  key: string,
  blockedBy: ReadonlyArray<string> = [],
  priority: WorkItemSummary["priority"] = null,
): WorkItemSummary => ({
  ref: { sourceId, itemId: WorkItemId.make(`id-${key}`) },
  kind: "markdown",
  key,
  title: `Item ${key}`,
  status: "todo",
  nativeStatus: null,
  blocked: blockedBy.length > 0,
  priority,
  labels: [FACTORY_AUTOPILOT_LABEL],
  assignee: null,
  parent: null,
  blockedBy: blockedBy.map((blocker) => WorkItemId.make(blocker)),
  url: null,
  updatedAt: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  revision: "r1",
  invalid: null,
});

const queue = [
  item("fd-ready1", [], "high"),
  item("fd-wait01", ["id-fd-ready1"]),
  item("fd-ready2"),
  item("fd-wait02", ["id-fd-elsewh", "id-fd-ready2", "id-fd-ready1"]),
  item("fd-wait03", ["id-fd-wait01"]),
].map((entry) => ({ item: entry, source }));

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const render = (
  waitingOpen: boolean,
  entries: ReadonlyArray<{ item: WorkItemSummary; source: WorkSource; before?: string }> = queue,
) => {
  const opened: Array<WorkItemRef> = [];
  const toggled: Array<boolean> = [];
  act(() => {
    renderer = create(
      <FactoryUpNextRows
        environmentId={EnvironmentId.make("environment-1")}
        projectId={ProjectId.make("project-1")}
        rows={entries}
        waitingOpen={waitingOpen}
        onWaitingOpenChange={(open) => toggled.push(open)}
        removable={() => true}
        toasts={{ add: () => "toast", close: () => {} } as never}
        onOpen={(ref) => opened.push(ref)}
      />,
    );
  });
  return { root: renderer!.root, opened, toggled };
};

const text = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
/** Folded rows stay in the document, hidden, so a row is shown when no ancestor hides it. */
const shown = (node: ReactTestInstance): boolean =>
  node.parent === null ? true : node.parent.props.hidden !== true && shown(node.parent);
const rows = (root: ReactTestInstance) =>
  root.findAll(
    (node) => node.type === "div" && node.props["data-row"] !== undefined && shown(node),
  );

const part = (row: ReactTestInstance, name: string) =>
  row.find((node) => node.type === "span" && node.props[name] === true);
const stateOf = (row: ReactTestInstance) => text(part(row, "data-state"));
const folds = (root: ReactTestInstance) =>
  root.findAll((node) => node.type === "button" && node.props["aria-expanded"] !== undefined);

describe("FactoryUpNextRows", () => {
  it("says where each row that can start stands", () => {
    const { root } = render(false);
    const shownRows = rows(root);
    expect(shownRows.map((row) => [row.props["data-row"], stateOf(row)])).toEqual([
      ["fd-ready1", "Queued 1st"],
      ["fd-ready2", "Queued 2nd"],
    ]);
  });

  it("cuts each list at eight rows, the rest shown and taken away by the line under it", () => {
    const keys = Array.from({ length: 10 }, (_, index) => `fd-many${index + 1}`);
    const { root } = render(
      false,
      keys.map((key) => ({ item: item(key), source })),
    );
    const places = () => rows(root).map((row) => [row.props["data-row"], stateOf(row)]);
    const ordinals = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th", "10th"];
    const all = keys.map((key, index) => [key, `Queued ${ordinals[index]}`]);
    const line = () => folds(root).at(-1)!;
    expect(places()).toEqual(all.slice(0, 8));
    expect(text(line())).toBe("Show 2 more");
    act(() => line().props.onClick());
    expect(places()).toEqual(all);
    expect(text(line())).toBe("Show fewer");
    act(() => line().props.onClick());
    expect(places()).toEqual(all.slice(0, 8));
  });

  it("still names the item a row moved ahead for", () => {
    const { root } = render(false, [{ item: item("fd-ahead1"), source, before: "fd-later1" }]);
    const [row] = rows(root);
    expect(stateOf(row!)).toBe("Queued 1stbefore fd-later1");
  });

  it("keeps an item waiting on its owner in place, unnumbered, saying it waits on you", () => {
    const owner = item("fd-owner1");
    const { root } = render(false, [
      { item: item("fd-first1"), source },
      { item: { ...owner, labels: [...owner.labels, FACTORY_NEEDS_OWNER_LABEL] }, source },
      { item: item("fd-secnd1"), source },
    ]);
    const shownRows = rows(root);
    expect(shownRows.map((row) => [row.props["data-row"], stateOf(row)])).toEqual([
      ["fd-first1", "Queued 1st"],
      ["fd-owner1", "Waits on you"],
      ["fd-secnd1", "Queued 2nd"],
    ]);
  });

  it("folds the waiting ones under their own counted heading", () => {
    const { root, toggled } = render(false);
    const fold = folds(root).at(-1)!;
    expect(fold.props["aria-expanded"]).toBe(false);
    expect(text(fold)).toBe("Waiting on other items 3");
    act(() => fold.props.onClick());
    expect(toggled).toEqual([true]);
  });

  it("names what each waiting row waits for by key, and the key opens that item", () => {
    const { root, opened } = render(true);
    const waiting = rows(root).slice(2);
    expect(waiting.map((row) => row.props["data-row"])).toEqual([
      "fd-wait01",
      "fd-wait02",
      "fd-wait03",
    ]);
    expect(waiting.map(stateOf)).toEqual([
      "Waits on fd-ready1",
      "Waits on fd-ready2and 2 more",
      "Waits on fd-wait01",
    ]);
    const blocker = waiting[0]!.find(
      (node) => node.type === "button" && text(node) === "fd-ready1",
    );
    act(() => blocker.props.onClick());
    expect(opened).toEqual([{ sourceId, itemId: "id-fd-ready1" }]);
  });

  it("gives every row its menu", () => {
    const { root } = render(true);
    expect(
      root
        .findAll((node) => node.props["data-menu"] !== undefined)
        .map((n) => n.props["data-menu"]),
    ).toEqual(["fd-ready1", "fd-ready2", "fd-wait01", "fd-wait02", "fd-wait03"]);
  });
});
