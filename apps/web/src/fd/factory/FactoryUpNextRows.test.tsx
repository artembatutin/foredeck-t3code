import { FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import {
  WorkItemId,
  type WorkItemRef,
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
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
    useMessages: () => gt.mFallback,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("../list-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../list-rows")>()),
  FdListRow: ({
    glyph,
    reference,
    status,
    meta,
    actions,
  }: {
    glyph?: ReactNode;
    reference?: ReactNode;
    status?: ReactNode;
    meta?: ReactNode;
    actions?: ReactNode;
  }) => (
    <div data-row={reference} data-meta={meta}>
      <span data-glyph>{glyph}</span>
      <span data-status>{status}</span>
      {actions}
    </div>
  ),
}));
vi.mock("../work-management", () => ({
  WorkSourceGlyph: () => <i data-source-glyph />,
  WorkPriorityMark: ({ priority }: { priority: { level: string } }) => (
    <i data-priority-mark={priority.level} />
  ),
  workPriorityLabel: (priority: { level: string }) => `priority ${priority.level}`,
}));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipPopup: () => null,
}));
vi.mock("./FactoryUpNextRowMenu", () => ({
  FactoryUpNextRowMenu: ({ item }: { item: { key: string } }) => <span data-menu={item.key} />,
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
const placeOf = (row: ReactTestInstance) => text(part(row, "data-glyph"));
const folds = (root: ReactTestInstance) =>
  root.findAll((node) => node.type === "button" && node.props["aria-expanded"] !== undefined);

describe("FactoryUpNextRows", () => {
  it("draws each row on one line, its place first where the glyph sits and its priority mark last", () => {
    const { root } = render(false);
    const shownRows = rows(root);
    expect(shownRows.map((row) => [row.props["data-row"], placeOf(row)])).toEqual([
      ["fd-ready1", "1"],
      ["fd-ready2", "2"],
    ]);
    for (const row of shownRows) expect(row.props["data-meta"]).toBeUndefined();
    const place = part(shownRows[0]!, "data-glyph").find(
      (node) => node.props["data-up-next-place"] !== undefined,
    );
    expect((place.props.className as string).split(" ")).toEqual(
      expect.arrayContaining(["text-right", "tabular-nums"]),
    );
    expect(
      part(shownRows[0]!, "data-status").findAll(
        (node) => node.props["data-priority-mark"] !== undefined,
      )[0]?.props["data-priority-mark"],
    ).toBe("high");
    expect(text(part(shownRows[0]!, "data-status"))).toBe("priority high");
    expect(part(shownRows[1]!, "data-status").children).toEqual([]);
  });

  it("shows the first five that can start and folds the rest under how many more", () => {
    const many = Array.from({ length: 7 }, (_, index) => ({
      item: item(`fd-many0${index + 1}`),
      source,
    }));
    const { root } = render(false, many);
    expect(rows(root).map((row) => [row.props["data-row"], placeOf(row)])).toEqual([
      ["fd-many01", "1"],
      ["fd-many02", "2"],
      ["fd-many03", "3"],
      ["fd-many04", "4"],
      ["fd-many05", "5"],
    ]);
    const [fold] = folds(root);
    expect(text(fold!)).toBe("2 more");
    act(() => fold!.props.onClick());
    expect(rows(root).map((row) => [row.props["data-row"], placeOf(row)])).toEqual([
      ["fd-many01", "1"],
      ["fd-many02", "2"],
      ["fd-many03", "3"],
      ["fd-many04", "4"],
      ["fd-many05", "5"],
      ["fd-many06", "6"],
      ["fd-many07", "7"],
    ]);
  });

  it("still names the item a row moved ahead for, on its one line", () => {
    const { root } = render(false, [{ item: item("fd-ahead1"), source, before: "fd-later1" }]);
    const [row] = rows(root);
    expect(row!.props["data-meta"]).toBeUndefined();
    expect(text(row!)).toContain("before fd-later1");
  });

  it("keeps an item waiting on its owner in place, unnumbered, saying it waits on you", () => {
    const owner = item("fd-owner1");
    const { root } = render(false, [
      { item: item("fd-first1"), source },
      { item: { ...owner, labels: [...owner.labels, FACTORY_NEEDS_OWNER_LABEL] }, source },
      { item: item("fd-secnd1"), source },
    ]);
    const shownRows = rows(root);
    expect(shownRows.map((row) => [row.props["data-row"], placeOf(row)])).toEqual([
      ["fd-first1", "1"],
      ["fd-owner1", ""],
      ["fd-secnd1", "2"],
    ]);
    expect(
      part(shownRows[1]!, "data-glyph").findAll((node) => node.props["data-source-glyph"] === true),
    ).toHaveLength(1);
    expect(text(shownRows[1]!)).toContain("Waits on you");
    expect(text(shownRows[0]!)).not.toContain("Waits on you");
    expect(text(shownRows[2]!)).not.toContain("Waits on you");
  });

  it("folds the waiting ones under a count", () => {
    const { root, toggled } = render(false);
    const fold = folds(root).at(-1)!;
    expect(fold.props["aria-expanded"]).toBe(false);
    expect(text(fold)).toBe("3 waiting on other items");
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
    const after = waiting.map((row) =>
      text(
        row.find(
          (node) =>
            node.type === "span" &&
            typeof node.props.className === "string" &&
            node.props.className.includes("whitespace-nowrap"),
        ),
      ),
    );
    expect(after).toEqual(["after fd-ready1", "after fd-ready2 and 2 more", "after fd-wait01"]);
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
