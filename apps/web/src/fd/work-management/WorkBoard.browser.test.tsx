import appCss from "~/index.css?inline";
import { workBoardColumns } from "@t3tools/client-runtime/fd/work-management";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const setStatus = vi.hoisted(() =>
  vi.fn<(call: { input: Record<string, unknown> }) => Promise<unknown>>(),
);

vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => setStatus }));
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("./state", () => ({
  workCommands: { setStatus: "setStatus", restoreResult: "restoreResult" },
  workEnvironment: { detail: "detail" },
}));
vi.mock("./useWorkToasts", () => ({ useWorkToasts: () => ({ add: () => undefined }) }));

import { WorkBoard, type WorkBoardEntry } from "./WorkBoard";

const tasks = WorkSourceId.make("22222222-2222-4222-8222-222222222222");
const source = {
  sourceId: tasks,
  kind: "markdown",
  label: "Tasks",
  capabilities: {
    create: true,
    statuses: ["todo", "in_progress", "done", "cancelled"],
    fields: [],
    comments: "add",
    transitions: false,
    people: false,
  },
} as unknown as WorkSource;
const columns = workBoardColumns([
  {
    sourceId: tasks,
    statuses: [
      { id: "todo", name: "To do", status: "todo" },
      { id: "in_progress", name: "In progress", status: "in_progress" },
      { id: "review", name: "Review", status: "in_progress" },
      { id: "testing", name: "Testing", status: "in_progress" },
      { id: "done", name: "Done", status: "done" },
    ],
  },
]);
/** A Markdown project's board: two open columns, then Done and Cancelled. */
const markdownColumns = workBoardColumns([
  {
    sourceId: tasks,
    statuses: [
      { id: "todo", name: "To do", status: "todo" },
      { id: "in_progress", name: "In progress", status: "in_progress" },
      { id: "done", name: "Done", status: "done" },
      { id: "cancelled", name: "Cancelled", status: "cancelled" },
    ],
  },
]);
const card = (itemId: string): WorkBoardEntry => ({
  source,
  item: {
    ref: { sourceId: tasks, itemId: WorkItemId.make(itemId) },
    kind: "markdown",
    key: itemId,
    title: `Title of ${itemId}`,
    status: "todo",
    nativeStatus: null,
    blocked: false,
    priority: null,
    labels: [],
    assignee: null,
    parent: null,
    blockedBy: [],
    url: null,
    updatedAt: null,
    revision: "r1",
    invalid: null,
  } as unknown as WorkItemSummary,
});
const started = (itemId: string): WorkBoardEntry => ({
  ...card(itemId),
  item: { ...card(itemId).item, status: "in_progress" } as unknown as WorkItemSummary,
});

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

/** The board where the Work page puts it: under the controls, in a page of a given size. */
const renderBoard = (
  entries: ReadonlyArray<WorkBoardEntry>,
  {
    width = 1000,
    compact = false,
    selected,
    board = columns,
  }: {
    width?: number;
    compact?: boolean;
    selected?: string;
    board?: ReturnType<typeof workBoardColumns>;
  } = {},
) =>
  render(
    <div
      data-testid="page"
      className="flex h-[600px] flex-col gap-4 overflow-y-auto"
      style={{ width }}
    >
      <div className="h-10 shrink-0" />
      <WorkBoard
        environmentId={EnvironmentId.make("env-a")}
        columns={board}
        entries={entries}
        canMove
        compact={compact}
        openColumns={new Set()}
        onToggleColumn={() => undefined}
        counts={{ openMore: false, closedLoaded: true, closedMore: false }}
        isSelected={(item) => item.key === selected}
        onSelect={() => undefined}
        renderSignal={() => null}
        onStale={() => undefined}
        toastAnchor={{ current: null }}
      />
    </div>,
    { router: false }, // a layout fixture with no links or route hooks
  );

const columnNamed = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;

const pointer = (type: string, x: number, y: number) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    isPrimary: true,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    pointerId: 1,
    pointerType: "mouse",
    clientX: x,
    clientY: y,
  });

describe("the Work board", () => {
  it("runs every column to the bottom of the page, with and without cards", async () => {
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-1"), card("fd-2")]);
    const page = screen.getByTestId("page").element() as HTMLElement;
    const board = screen.getByRole("list").element() as HTMLElement;
    const withCards = columnNamed(screen.container, "To do");
    const empty = columnNamed(screen.container, "In progress");

    expect(board.getBoundingClientRect().bottom).toBe(page.getBoundingClientRect().bottom);
    const floor =
      board.getBoundingClientRect().bottom -
      Number.parseFloat(getComputedStyle(board).paddingBottom);
    expect(withCards.getBoundingClientRect().bottom).toBe(floor);
    expect(empty.getBoundingClientRect().bottom).toBe(floor);
  });

  it("drops a card let go under a column's last card into that column", async () => {
    setStatus.mockReset().mockReturnValue(new Promise(() => undefined));
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-1"), card("fd-2")]);
    const held = screen.container.querySelector<HTMLElement>("[data-work-item$=':fd-1']")!;
    const target = columnNamed(screen.container, "In progress");
    const start = held.getBoundingClientRect();
    const column = target.getBoundingClientRect();
    const page = (screen.getByTestId("page").element() as HTMLElement).getBoundingClientRect();
    // Low in the page, far under the empty column's header.
    const x = column.left + column.width / 2;
    const y = page.bottom - 30;
    // Empty, it is narrow until the card is over it.
    expect(column.width).toBe(160);

    // Outside act(): dnd-kit measures the columns in effects between the pointer's moves.
    held.dispatchEvent(pointer("pointerdown", start.left + 10, start.top + 10));
    held.dispatchEvent(pointer("pointermove", start.left + 30, start.top + 10));
    await vi.waitFor(() => expect(held.className).toContain("opacity-40"));
    held.dispatchEvent(pointer("pointermove", x, y));
    // Once the card is over it, it widens for the rest of the drag; the pointer follows it there.
    await vi.waitFor(() =>
      expect(target.getBoundingClientRect().width).toBeGreaterThanOrEqual(288),
    );
    const widened = target.getBoundingClientRect();
    const dropX = widened.left + widened.width / 2;
    held.dispatchEvent(pointer("pointermove", dropX, y));
    // The column shows the card is over it once the board has measured it under the pointer.
    await vi.waitFor(() => expect(target.className).toContain("ring-1"));
    held.dispatchEvent(pointer("pointerup", dropX, y));

    expect(setStatus).toHaveBeenCalledTimes(1);
    expect(setStatus.mock.calls[0]![0].input).toMatchObject({ status: "in_progress" });
  });

  it("starts a drag from the card's body, with no drag handle on it", async () => {
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-1")]);
    const held = screen.container.querySelector<HTMLElement>("[data-work-item$=':fd-1']")!;
    expect(held.querySelector("[aria-label^='Drag']")).toBeNull();
    const title = [...held.querySelectorAll("span")].find(
      (span) => span.textContent === "Title of fd-1",
    )!;
    const at = title.getBoundingClientRect();
    title.dispatchEvent(pointer("pointerdown", at.left + 4, at.top + 4));
    title.dispatchEvent(pointer("pointermove", at.left + 30, at.top + 4));
    await vi.waitFor(() => expect(held.className).toContain("opacity-40"));
    title.dispatchEvent(pointer("pointerup", at.left + 30, at.top + 4));
  });

  it("shows Move to only while the card is hovered or has focus", async () => {
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-1"), card("fd-2")]);
    const held = screen.container.querySelector<HTMLElement>("[data-work-item$=':fd-1']")!;
    const moveTo = held.querySelector<HTMLElement>("[aria-label='Move fd-1 to']")!;
    const actions = moveTo.parentElement!;
    expect(moveTo.isConnected).toBe(true);
    expect(getComputedStyle(actions).opacity).toBe("0");

    await userEvent.hover(held, { force: true });
    expect(getComputedStyle(actions).opacity).toBe("1");
    await userEvent.unhover(held, { force: true });
    expect(getComputedStyle(actions).opacity).toBe("0");

    held.querySelector<HTMLElement>("[data-board-card]")!.focus();
    expect(getComputedStyle(actions).opacity).toBe("1");
  });

  it("keeps its columns wide with no item open", async () => {
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-1")], { width: 420 });
    expect(columnNamed(screen.container, "To do").getBoundingClientRect().width).toBe(288);
  });

  it("keeps each column wide enough to read a card beside an open item, scrolling sideways", async () => {
    // What the board gets beside the item panel in the desktop app's default window.
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-fqd7q9")], { width: 416, compact: true });
    const board = screen.getByRole("list").element() as HTMLElement;
    const open = columnNamed(screen.container, "To do");
    const key = open.querySelector<HTMLElement>("[data-work-item] .font-mono")!;

    expect(getComputedStyle(open).minWidth).toBe("224px");
    expect(open.getBoundingClientRect().width).toBeGreaterThanOrEqual(224);
    expect(key.scrollWidth).toBeLessThanOrEqual(key.clientWidth);
    expect(board.scrollWidth).toBeGreaterThan(board.clientWidth);
  });

  it("folds a closed column to its label and count, narrower than an open one", async () => {
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-1")], { width: 416, compact: true });
    const folded = columnNamed(screen.container, "Done");
    const open = columnNamed(screen.container, "To do");
    const header = folded.querySelector("button")!;

    expect(folded.getBoundingClientRect().width).toBeLessThan(open.getBoundingClientRect().width);
    expect(folded.getBoundingClientRect().width).toBe(header.getBoundingClientRect().width);
  });

  it("lets its open columns share a wide board beside an open item, with no maximum", async () => {
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-1"), started("fd-2")], {
      width: 1400,
      compact: true,
      board: markdownColumns,
    });
    const board = screen.getByRole("list").element() as HTMLElement;
    const sections = [...board.querySelectorAll<HTMLElement>("section")];
    const todo = columnNamed(screen.container, "To do");
    const inProgress = columnNamed(screen.container, "In progress");

    expect(todo.getBoundingClientRect().width).toBeGreaterThan(288);
    expect(inProgress.getBoundingClientRect().width).toBeCloseTo(
      todo.getBoundingClientRect().width,
      0,
    );
    expect(getComputedStyle(todo).maxWidth).toBe("none");
    expect(todo.getBoundingClientRect().width).toBeGreaterThan(416);
    expect(board.scrollWidth).toBeLessThanOrEqual(board.clientWidth);
    // No empty band between the last column and the board's edge.
    const edge =
      board.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(board).paddingRight);
    expect(sections.at(-1)!.getBoundingClientRect().right).toBeCloseTo(edge, 0);
  });

  it("shares a wide board with no item open too", async () => {
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-1")], {
      width: 1000,
      board: markdownColumns,
    });
    expect(columnNamed(screen.container, "To do").getBoundingClientRect().width).toBeGreaterThan(
      288,
    );
  });

  it("narrows an empty column to its header and count, leaving the width to the others", async () => {
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-1"), card("fd-2")], { width: 2000 });
    const board = screen.getByRole("list").element() as HTMLElement;
    const empty = columnNamed(screen.container, "Review");
    const header = empty.querySelector("h3")!;

    expect(empty.getBoundingClientRect().width).toBe(160);
    expect(header.textContent).toBe("Review0");
    expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
    expect(columnNamed(screen.container, "To do").getBoundingClientRect().width).toBeGreaterThan(
      1000,
    );
    expect(board.scrollWidth).toBeLessThanOrEqual(board.clientWidth);
  });

  it("puts folded columns after the open ones", async () => {
    using _styles = appStyles();
    const done = {
      ...card("fd-5"),
      item: { ...card("fd-5").item, status: "done" } as unknown as WorkItemSummary,
    };
    await using screen = await render(
      <WorkBoard
        environmentId={EnvironmentId.make("env-a")}
        columns={markdownColumns}
        entries={[card("fd-1"), done]}
        canMove
        openColumns={
          new Set([markdownColumns.find((column) => column.status === "cancelled")!.key])
        }
        onToggleColumn={() => undefined}
        counts={{ openMore: false, closedLoaded: true, closedMore: false }}
        isSelected={() => false}
        onSelect={() => undefined}
        renderSignal={() => null}
        onStale={() => undefined}
        toastAnchor={{ current: null }}
      />,
      { router: false },
    );
    const names = [...screen.container.querySelectorAll("section")].map((section) =>
      section.getAttribute("aria-label"),
    );
    expect(names).toEqual(["To do", "In progress", "Cancelled", "Done"]);
  });

  it("draws a folded column as its header alone, and as a drop zone while a card it takes is held", async () => {
    setStatus.mockReset().mockReturnValue(new Promise(() => undefined));
    using _styles = appStyles();
    await using screen = await renderBoard([card("fd-1")], { board: markdownColumns });
    const board = screen.getByRole("list").element() as HTMLElement;
    const folded = columnNamed(screen.container, "Done");
    const header = folded.querySelector("button")!;
    const floor =
      board.getBoundingClientRect().bottom -
      Number.parseFloat(getComputedStyle(board).paddingBottom);

    expect(folded.getBoundingClientRect().height).toBe(header.getBoundingClientRect().height);
    expect(getComputedStyle(folded).backgroundColor).toBe("rgba(0, 0, 0, 0)");

    const held = screen.container.querySelector<HTMLElement>("[data-work-item$=':fd-1']")!;
    const start = held.getBoundingClientRect();
    held.dispatchEvent(pointer("pointerdown", start.left + 10, start.top + 10));
    held.dispatchEvent(pointer("pointermove", start.left + 30, start.top + 10));
    await vi.waitFor(() => expect(folded.getBoundingClientRect().bottom).toBe(floor));
    expect(getComputedStyle(folded).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    held.dispatchEvent(pointer("pointerup", start.left + 30, start.top + 10));
  });

  it("scrolls an opened item's column into the board's uncovered part", async () => {
    using _styles = appStyles();
    const testing = {
      ...card("fd-9"),
      item: {
        ...card("fd-9").item,
        status: "in_progress",
        nativeStatus: { id: "testing", name: "Testing" },
      } as unknown as WorkItemSummary,
    };
    await using screen = await renderBoard([card("fd-1"), testing], {
      width: 416,
      compact: true,
      selected: "fd-9",
    });
    const board = screen.getByRole("list").element() as HTMLElement;
    const column = columnNamed(screen.container, "Testing");

    await vi.waitFor(() => {
      expect(board.scrollLeft).toBeGreaterThan(0);
      expect(column.getBoundingClientRect().right).toBeLessThanOrEqual(
        board.getBoundingClientRect().right,
      );
    });
  });
});

describe("arrow keys on the board", () => {
  const inStatus = (itemId: string, status: string): WorkBoardEntry => ({
    ...card(itemId),
    item: { ...card(itemId).item, status } as unknown as WorkItemSummary,
  });
  const keyOfColumn = (status: string) =>
    markdownColumns.find((column) => column.status === status)!.key;
  const renderWalk = (
    entries: ReadonlyArray<WorkBoardEntry>,
    {
      compact = false,
      openColumns = new Set<string>(),
      onSelect = () => undefined,
    }: {
      compact?: boolean;
      openColumns?: ReadonlySet<string>;
      onSelect?: (item: WorkItemSummary) => void;
    } = {},
  ) =>
    render(
      <WorkBoard
        environmentId={EnvironmentId.make("env-a")}
        columns={markdownColumns}
        entries={entries}
        canMove
        compact={compact}
        openColumns={openColumns}
        onToggleColumn={() => undefined}
        counts={{ openMore: false, closedLoaded: true, closedMore: false }}
        isSelected={() => false}
        onSelect={onSelect}
        renderSignal={() => null}
        onStale={() => undefined}
        toastAnchor={{ current: null }}
      />,
      { router: false },
    );
  const cardButton = (container: HTMLElement, itemId: string) =>
    container.querySelector<HTMLElement>(`[data-work-item$=':${itemId}'] [data-board-card]`)!;

  it("moves down and up a column, and to its first and last card", async () => {
    await using screen = await renderWalk([card("fd-1"), card("fd-2"), card("fd-3")]);
    cardButton(screen.container, "fd-1").focus();

    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(cardButton(screen.container, "fd-2"));
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(cardButton(screen.container, "fd-3"));
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(cardButton(screen.container, "fd-2"));
    await userEvent.keyboard("{Home}");
    expect(document.activeElement).toBe(cardButton(screen.container, "fd-1"));
  });

  it("moves sideways to the card at the same place in the next column, or its last one", async () => {
    await using screen = await renderWalk([
      card("fd-1"),
      card("fd-2"),
      inStatus("fd-3", "in_progress"),
      inStatus("fd-4", "in_progress"),
      inStatus("fd-5", "in_progress"),
    ]);
    cardButton(screen.container, "fd-2").focus();

    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(cardButton(screen.container, "fd-4"));
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(cardButton(screen.container, "fd-2"));
  });

  it("skips an empty column and a folded one", async () => {
    await using screen = await renderWalk(
      [card("fd-1"), inStatus("fd-6", "done"), inStatus("fd-7", "cancelled")],
      { openColumns: new Set([keyOfColumn("done")]) },
    );
    cardButton(screen.container, "fd-1").focus();

    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(cardButton(screen.container, "fd-6"));
    // Cancelled is folded, after the open columns: its card is not reached.
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(cardButton(screen.container, "fd-6"));
  });

  it("opens the focused card's item while an item is open, and not otherwise", async () => {
    const onSelect = vi.fn<(item: WorkItemSummary) => void>();
    await using screen = await renderWalk([card("fd-1"), card("fd-2")], {
      compact: true,
      onSelect,
    });
    cardButton(screen.container, "fd-1").focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]![0].key).toBe("fd-2");

    const closed = vi.fn<(item: WorkItemSummary) => void>();
    await using other = await renderWalk([card("fd-3"), card("fd-4")], { onSelect: closed });
    cardButton(other.container, "fd-3").focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(cardButton(other.container, "fd-4"));
    expect(closed).not.toHaveBeenCalled();
  });

  it("picks up the focused card with Space and leaves arrows to the keyboard drag", async () => {
    await using screen = await renderWalk([card("fd-1"), card("fd-2")]);
    const held = cardButton(screen.container, "fd-1");
    held.focus();
    await userEvent.keyboard(" ");
    await vi.waitFor(() =>
      expect(held.closest("[data-work-item]")!.className).toContain("opacity-40"),
    );
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(held);
    await userEvent.keyboard("{Escape}");
  });
});
