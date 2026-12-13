import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import {
  WorkItemId,
  type WorkItemRef,
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { cloneElement, type ReactElement, type ReactNode } from "react";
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
    reference,
    meta,
    actions,
  }: {
    reference?: ReactNode;
    meta?: ReactNode;
    actions?: ReactNode;
  }) => (
    <div data-row={reference} data-meta={meta}>
      {actions}
    </div>
  ),
}));
vi.mock("../work-management", () => ({
  PRIORITY_LABELS: {},
  WorkSourceGlyph: () => null,
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children: ReactNode }) =>
    cloneElement(render, {}, children),
  TooltipPopup: ({ children }: { children: ReactNode }) => <span data-tooltip>{children}</span>,
}));

const { FactoryUpNextRows } = await import("./FactoryUpNextRows");

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const source = {
  sourceId,
  kind: "markdown",
  capabilities: { fields: ["labels"] },
} as unknown as WorkSource;

const item = (key: string, blockedBy: ReadonlyArray<string> = []): WorkItemSummary => ({
  ref: { sourceId, itemId: WorkItemId.make(`id-${key}`) },
  kind: "markdown",
  key,
  title: `Item ${key}`,
  status: "todo",
  nativeStatus: null,
  blocked: blockedBy.length > 0,
  priority: null,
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
  item("fd-ready1"),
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

const render = (waitingOpen: boolean) => {
  const opened: Array<WorkItemRef> = [];
  const toggled: Array<boolean> = [];
  act(() => {
    renderer = create(
      <FactoryUpNextRows
        rows={queue}
        waitingOpen={waitingOpen}
        onWaitingOpenChange={(open) => toggled.push(open)}
        removable={() => true}
        onOpen={(ref) => opened.push(ref)}
        onRemove={() => Promise.resolve(null)}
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

describe("FactoryUpNextRows", () => {
  it("numbers the items that can start and folds the waiting ones under a count", () => {
    const { root, toggled } = render(false);
    expect(rows(root).map((row) => [row.props["data-row"], row.props["data-meta"]])).toEqual([
      ["fd-ready1", "1"],
      ["fd-ready2", "2"],
    ]);
    const fold = root.find(
      (node) => node.type === "button" && node.props["aria-expanded"] !== undefined,
    );
    expect(fold.props["aria-expanded"]).toBe(false);
    expect(text(fold)).toBe("3 waiting on other items");
    act(() => fold.props.onClick());
    expect(toggled).toEqual([true]);
  });

  it("names what each waiting row waits for by key, and the key opens that item", () => {
    const { root, opened } = render(true);
    const waiting = rows(root).slice(2);
    expect(waiting.map((row) => [row.props["data-row"], row.props["data-meta"]])).toEqual([
      ["fd-wait01", ""],
      ["fd-wait02", ""],
      ["fd-wait03", ""],
    ]);
    const after = waiting.map((row) => text(row.findAllByType("span")[0]!));
    expect(after).toEqual(["after fd-ready1", "after fd-ready2 and 2 more", "after fd-wait01"]);
    const blocker = waiting[0]!.find(
      (node) => node.type === "button" && text(node) === "fd-ready1",
    );
    act(() => blocker.props.onClick());
    expect(opened).toEqual([{ sourceId, itemId: "id-fd-ready1" }]);
  });

  it("labels the remove control Remove from queue and shows it only on hover or focus", () => {
    const { root } = render(false);
    const removes = root.findAll(
      (node) =>
        node.type === "button" && node.props["aria-label"] === "Remove from queue" && shown(node),
    );
    expect(removes).toHaveLength(2);
    for (const remove of removes) {
      let wrapper = remove.parent;
      while (wrapper !== null && wrapper.type !== "span") wrapper = wrapper.parent;
      const shown = wrapper!.props.className as string;
      expect(shown.split(" ")).toEqual(
        expect.arrayContaining([
          "opacity-0",
          "group-hover/up-next:opacity-100",
          "focus-within:opacity-100",
        ]),
      );
    }
    const tooltips = root.findAll((node) => node.props["data-tooltip"] === true && shown(node));
    expect(tooltips.map(text)).toEqual(["Remove from queue", "Remove from queue"]);
  });
});
