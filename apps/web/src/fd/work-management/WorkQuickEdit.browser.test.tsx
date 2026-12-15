import appCss from "~/index.css?inline";
import { workBoardColumnOf, workBoardColumns } from "@t3tools/client-runtime/fd/work-management";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  WorkItemId,
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const world = vi.hoisted(() => ({
  updateItem: vi.fn<(call: { input: Record<string, unknown> }) => Promise<unknown>>(),
  setStatus: vi.fn<(call: { input: Record<string, unknown> }) => Promise<unknown>>(),
  toasts: [] as Array<{ title?: unknown; description?: unknown }>,
}));

vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) =>
    command === "updateItem" ? world.updateItem : world.setStatus,
}));
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, error: null }),
}));
vi.mock("./state", () => ({
  workCommands: {
    updateItem: "updateItem",
    setStatus: "setStatus",
    restoreResult: "restoreResult",
  },
  workEnvironment: { detail: "detail", people: () => ({}) },
}));
vi.mock("./useWorkToasts", () => ({
  useWorkToasts: () => ({
    add: (toast: (typeof world.toasts)[number]) => {
      world.toasts.push(toast);
      return "toast";
    },
  }),
}));
vi.mock("./WorkUnsentCommentMark", () => ({ WorkUnsentCommentMark: () => null }));

import { act, fakeTimers, render } from "../../../test/render";
import { FdListRowGrid, FdListTable } from "../list-rows";
import { WorkBoard, type WorkBoardEntry } from "./WorkBoard";
import { workMoveTargets } from "./WorkMoveMenu";
import { useWorkQuickEdits, WORK_DOUBLE_CLICK_MS } from "./WorkQuickEdit";
import { WorkItemRow } from "./WorkRouteView";

const environmentId = EnvironmentId.make("env-a");
const tasks = WorkSourceId.make("22222222-2222-4222-8222-222222222222");
const amy = { id: "amy", label: "Amy" };

const sourceOf = (
  fields: ReadonlyArray<string>,
  people: { people: boolean; assignToMe?: boolean } = { people: false },
): WorkSource =>
  ({
    sourceId: tasks,
    kind: "markdown",
    label: "Tasks",
    config: { kind: "markdown", directory: "tasks" },
    capabilities: {
      create: true,
      statuses: ["todo", "in_progress", "done", "cancelled"],
      fields,
      comments: "add",
      transitions: false,
      ...people,
    },
  }) as unknown as WorkSource;
const writable = sourceOf(["title", "priority", "assignee"]);
/** A tracker that names its people and the account it signs in as. */
const tracker = sourceOf(["title", "priority", "assignee"], { people: true, assignToMe: true });
const readOnly = sourceOf([]);

const itemOf = (overrides: Partial<WorkItemSummary> = {}): WorkItemSummary =>
  ({
    ref: { sourceId: tasks, itemId: WorkItemId.make("fd-1") },
    kind: "markdown",
    key: "fd-1",
    title: "Title of fd-1",
    status: "todo",
    nativeStatus: null,
    blocked: false,
    priority: "high",
    labels: [],
    assignee: amy,
    parent: null,
    blockedBy: [],
    url: null,
    updatedAt: null,
    revision: "r1",
    invalid: null,
    ...overrides,
  }) as unknown as WorkItemSummary;

const columns = workBoardColumns([
  {
    sourceId: tasks,
    statuses: [
      { id: "todo", name: "To do", status: "todo" },
      { id: "in_progress", name: "In progress", status: "in_progress" },
      { id: "done", name: "Done", status: "done" },
    ],
  },
]);

const appStyles = () => {
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
};

const toastAnchor = { current: null };

type SurfaceProps = {
  entries: ReadonlyArray<WorkBoardEntry>;
  onSelect: (item: WorkItemSummary) => void;
  /** Opening an item would hide or move its title: a narrow Work area, a board not yet compacted. */
  holds?: boolean;
  /** Its place in the queue or what it waits on, and that place's whole meaning. */
  place?: { text: string; title: string } | undefined;
  /** A list row's status moves, as its status and its menu's Status offer them. */
  onMove?: ((key: string) => void) | undefined;
};

/** The list's rows, written through the list's own edits. */
function Rows({ entries, onSelect, holds = false, place, onMove }: SurfaceProps) {
  const quick = useWorkQuickEdits({ onStale: () => undefined, toastAnchor });
  return (
    <FdListTable>
      <FdListRowGrid>
        {entries.map(({ source, item }) => (
          <WorkItemRow
            key={item.key}
            environmentId={environmentId}
            projectId={ProjectId.make("project-a")}
            source={source}
            item={quick.shown(item)}
            signal={null}
            rowSignal={undefined}
            group={undefined}
            sourceCount={1}
            ownedLabels={[]}
            place={place?.text}
            placeTitle={place?.title}
            markDone={false}
            mention={null}
            priorityScheme={null}
            statusWorkflow={null}
            onMarkDone={async () => undefined}
            selected={false}
            onSelect={onSelect}
            openHidesList={() => holds}
            canWrite
            canMove
            onEdit={quick.update}
            suggestionsOf={() => [amy]}
            labelCountsOf={() => new Map()}
            statusMenuOf={(_, shown) =>
              onMove === undefined
                ? null
                : {
                    move: workMoveTargets(
                      columns,
                      tasks,
                      workBoardColumnOf(columns, shown),
                      null,
                      (column) => column.name,
                    ),
                    loading: false,
                    onMove,
                  }
            }
          />
        ))}
      </FdListRowGrid>
    </FdListTable>
  );
}

/** The board's cards, written through the same edits. */
function Board({ entries, onSelect, holds = false, place }: SurfaceProps) {
  const quick = useWorkQuickEdits({ onStale: () => undefined, toastAnchor });
  return (
    <div className="flex h-[600px] w-[1000px] flex-col">
      <WorkBoard
        environmentId={environmentId}
        columns={columns}
        entries={entries.map((entry) => ({ ...entry, item: quick.shown(entry.item) }))}
        canMove
        compact={!holds}
        openColumns={new Set()}
        onToggleColumn={() => undefined}
        counts={{ openMore: false, closedLoaded: true, closedMore: false }}
        isSelected={() => false}
        onSelect={onSelect}
        metaOf={({ item }) => [
          ...(item.priority === null
            ? []
            : [{ kind: "priority" as const, priority: item.priority }]),
          ...(item.assignee === null
            ? []
            : [{ kind: "assignee" as const, text: item.assignee.label }]),
          ...(place === undefined ? [] : [{ kind: "place" as const, ...place }]),
        ]}
        renderSignal={() => null}
        onStale={() => undefined}
        toastAnchor={toastAnchor}
        canEdit
        onEdit={quick.update}
        suggestionsOf={() => [amy]}
      />
    </div>
  );
}

const surfaces = [
  { name: "a list row", Surface: Rows },
  { name: "a board card", Surface: Board },
] as const;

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

describe.each(surfaces)("$name", ({ Surface }) => {
  const mountAll = async (
    entries: ReadonlyArray<WorkBoardEntry>,
    holds = false,
    place?: SurfaceProps["place"],
  ) => {
    world.updateItem.mockReset().mockReturnValue(new Promise(() => undefined));
    world.setStatus.mockReset();
    world.toasts.length = 0;
    const onSelect = vi.fn();
    const screen = await render(
      <Surface entries={entries} onSelect={onSelect} holds={holds} place={place} />,
      { router: false },
    );
    const card = () => screen.container.querySelector<HTMLElement>("[data-work-item]")!;
    return Object.assign(screen, { onSelect, card });
  };
  const mount = (entry: WorkBoardEntry, holds = false, place?: SurfaceProps["place"]) =>
    mountAll([entry], holds, place);
  /** The button a title opens its item from. */
  const titleButton = (title: string) => page.getByText(title).element().closest("button")!;
  /** One press and click of a pointer as the browser counts it, `clicks` being its `detail`. */
  const press = (target: HTMLElement, clicks: number) =>
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail: clicks }));
  const release = (target: HTMLElement, clicks: number) => {
    target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, detail: clicks }));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: clicks }));
  };
  const sent = () => world.updateItem.mock.calls.map(([call]) => call.input);
  const ref = itemOf().ref;
  const titleShown = (card: HTMLElement) =>
    card.querySelector("[data-board-card], button[aria-current], button")?.textContent ?? "";

  it("changes the priority from its meta, showing it at once", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: writable, item: itemOf() });
    await userEvent.click(page.getByRole("button", { name: "Priority: High" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Low" }));
    expect(sent()).toEqual([{ ref, priority: "low" }]);
    await expect.element(page.getByRole("button", { name: "Priority: Low" })).toBeVisible();
    expect(screen.onSelect).not.toHaveBeenCalled();
  });

  it("assigns the item to Me, and then to no one", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: tracker, item: itemOf() });
    await userEvent.click(page.getByRole("combobox", { name: "Assignee: Amy" }));
    await userEvent.click(page.getByRole("option", { name: "Me" }));
    expect(sent()).toEqual([{ ref, assignToMe: true }]);
    await expect.element(page.getByRole("combobox", { name: "Assignee: Me" })).toBeVisible();

    await userEvent.click(page.getByRole("combobox", { name: "Assignee: Me" }));
    await userEvent.click(page.getByRole("option", { name: "Unassign" }));
    expect(sent()).toEqual([
      { ref, assignToMe: true },
      { ref, assignee: null },
    ]);
    // Unassigned is offered on hover: unseen in a row and taking no room on a card, so no role
    // query finds it.
    await vi.waitFor(() =>
      expect(
        screen
          .card()
          .querySelector("[data-row-unassigned] [data-row-control='assignee']")
          ?.getAttribute("aria-label"),
      ).toBe("Assignee: Unassigned"),
    );
    expect(screen.onSelect).not.toHaveBeenCalled();
  });

  it("shows Unassigned on an unassigned item only while it is hovered or focused", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: writable, item: itemOf({ assignee: null }) });
    const target = screen.card().querySelector<HTMLElement>("[data-row-unassigned]")!;
    // A row keeps the column's room for it, unseen; a card gives it none.
    const offered = () => {
      const style = getComputedStyle(target);
      return style.display !== "none" && style.opacity === "1";
    };
    expect(offered()).toBe(false);
    await userEvent.hover(screen.card(), { force: true });
    await vi.waitFor(() => expect(offered()).toBe(true));
  });

  it("names every blocker when the place of a blocked, editable item is hovered", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: writable, item: itemOf() }, false, {
      text: "waits on fd-2 and 1 more",
      title: "Waits on fd-2 and fd-3",
    });
    await userEvent.hover(page.getByText("waits on fd-2 and 1 more"));
    await expect.element(page.getByText("Waits on fd-2 and fd-3")).toBeVisible();
    expect(screen.onSelect).not.toHaveBeenCalled();
  });

  it("renames the item in place with Enter, showing the new title at once", async () => {
    using _styles = appStyles();
    await using _screen = await mount({ source: writable, item: itemOf() });
    await userEvent.dblClick(page.getByText("Title of fd-1"));
    const field = page.getByRole("textbox", { name: "Title of fd-1" });
    await userEvent.fill(field, "Renamed item");
    await userEvent.keyboard("{Enter}");
    expect(sent()).toEqual([{ ref, title: "Renamed item", expectedRevision: "r1" }]);
    await expect.element(page.getByText("Renamed item")).toBeVisible();
    await expect.element(field).not.toBeInTheDocument();
  });

  const other = itemOf({
    ref: { sourceId: tasks, itemId: WorkItemId.make("fd-2") },
    key: "fd-2",
    title: "Title of fd-2",
  } as Partial<WorkItemSummary>);

  describe("where opening the item would hide or move its title", () => {
    it("renames on a double-click of the title without opening the item", async () => {
      using _styles = appStyles();
      await using screen = await mount({ source: writable, item: itemOf() }, true);
      {
        using _timers = fakeTimers();
        await userEvent.dblClick(page.getByText("Title of fd-1"));
        vi.advanceTimersByTime(WORK_DOUBLE_CLICK_MS);
        expect(screen.onSelect).not.toHaveBeenCalled();
      }
      await expect.element(page.getByRole("textbox", { name: "Title of fd-1" })).toHaveFocus();
    });

    it("renames on a slow double-click, whose second press comes as late as the system allows", async () => {
      using _styles = appStyles();
      await using screen = await mount({ source: writable, item: itemOf() }, true);
      const title = titleButton("Title of fd-1");
      {
        using _timers = fakeTimers();
        press(title, 1);
        release(title, 1);
        // The system's default double-click time is about half a second; this press is inside it,
        // and the button is held down past it before its click.
        vi.advanceTimersByTime(450);
        press(title, 2);
        vi.advanceTimersByTime(100);
        release(title, 2);
        vi.advanceTimersByTime(WORK_DOUBLE_CLICK_MS);
        expect(screen.onSelect).not.toHaveBeenCalled();
      }
      await expect.element(page.getByRole("textbox", { name: "Title of fd-1" })).toHaveFocus();
    });

    it("opens another item clicked quickly after one, which the browser counts as a second click", async () => {
      using _styles = appStyles();
      await using screen = await mountAll(
        [
          { source: writable, item: itemOf() },
          { source: writable, item: other },
        ],
        true,
      );
      {
        using _timers = fakeTimers();
        press(titleButton("Title of fd-1"), 1);
        release(titleButton("Title of fd-1"), 1);
        vi.advanceTimersByTime(100);
        press(titleButton("Title of fd-2"), 2);
        release(titleButton("Title of fd-2"), 2);
        vi.advanceTimersByTime(WORK_DOUBLE_CLICK_MS);
        expect(screen.onSelect.mock.calls.map(([item]) => item.key)).toEqual(["fd-2"]);
      }
      expect(screen.container.querySelector("input[aria-label^='Title of']")).toBeNull();
    });

    it("opens the item on a single click of the title once no second click follows", async () => {
      using _styles = appStyles();
      await using screen = await mount({ source: writable, item: itemOf() }, true);
      {
        using _timers = fakeTimers();
        await userEvent.click(page.getByText("Title of fd-1"));
        expect(screen.onSelect).not.toHaveBeenCalled();
        vi.advanceTimersByTime(WORK_DOUBLE_CLICK_MS);
        expect(screen.onSelect).toHaveBeenCalledTimes(1);
      }
      expect(page.getByRole("textbox", { name: "Title of fd-1" }).query()).toBeNull();
    });
  });

  describe("where its title stays in place once the item opens", () => {
    it("opens the item on a single click without waiting", async () => {
      using _styles = appStyles();
      await using screen = await mount({ source: writable, item: itemOf() });
      {
        using _timers = fakeTimers();
        await userEvent.click(page.getByText("Title of fd-1"));
        expect(screen.onSelect).toHaveBeenCalledTimes(1);
      }
      expect(page.getByRole("textbox", { name: "Title of fd-1" }).query()).toBeNull();
    });

    it("renames on a second click of the same title, leaving the item open", async () => {
      using _styles = appStyles();
      await using screen = await mount({ source: writable, item: itemOf() });
      await userEvent.dblClick(page.getByText("Title of fd-1"));
      await expect.element(page.getByRole("textbox", { name: "Title of fd-1" })).toHaveFocus();
      expect(screen.onSelect).toHaveBeenCalledTimes(1);
    });

    it("opens each of two items clicked quickly one after the other", async () => {
      using _styles = appStyles();
      await using screen = await mountAll([
        { source: writable, item: itemOf() },
        { source: writable, item: other },
      ]);
      press(titleButton("Title of fd-1"), 1);
      release(titleButton("Title of fd-1"), 1);
      press(titleButton("Title of fd-2"), 2);
      release(titleButton("Title of fd-2"), 2);
      expect(screen.onSelect.mock.calls.map(([item]) => item.key)).toEqual(["fd-1", "fd-2"]);
      expect(screen.container.querySelector("input[aria-label^='Title of']")).toBeNull();
    });
  });

  it("starts renaming on F2 from the focused item and keeps the title on Escape", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: writable, item: itemOf() });
    const opener =
      screen.card().querySelector<HTMLElement>("[data-board-card]") ??
      screen.card().querySelector<HTMLElement>("button")!;
    opener.focus();
    await userEvent.keyboard("{F2}");
    const field = page.getByRole("textbox", { name: "Title of fd-1" });
    await expect.element(field).toHaveFocus();
    await userEvent.fill(field, "Not kept");
    await userEvent.keyboard("{Escape}");
    await expect.element(field).not.toBeInTheDocument();
    expect(sent()).toEqual([]);
    expect(titleShown(screen.card())).toContain("Title of fd-1");
    // Focus is back on the control that opens the item.
    expect(document.activeElement).toBe(
      screen.card().querySelector("[data-board-card]") ?? screen.card().querySelector("button"),
    );
    expect(screen.onSelect).not.toHaveBeenCalled();
  });

  it("offers Priority, Assignee, Status and Rename on a right-click, and from Shift+F10", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: writable, item: itemOf() });
    const opener =
      screen.card().querySelector<HTMLElement>("[data-board-card]") ??
      screen.card().querySelector<HTMLElement>("button")!;
    await userEvent.click(opener, { button: "right" });
    const menu = page.getByRole("menu", { name: "Actions for fd-1" });
    await expect.element(menu).toBeVisible();
    const offered = [...menu.element().querySelectorAll('[role="menuitem"]')].map(
      (node) => node.textContent,
    );
    expect(offered).toEqual(expect.arrayContaining(["Priority", "Assignee", "Rename"]));
    await userEvent.click(page.getByRole("menuitem", { name: "Priority" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Low" }));
    expect(sent()).toEqual([{ ref, priority: "low" }]);
    await expect.element(menu).not.toBeInTheDocument();

    opener.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await expect.element(page.getByRole("menu", { name: "Actions for fd-1" })).toBeVisible();
    await userEvent.click(page.getByRole("menuitem", { name: "Rename" }));
    await expect.element(page.getByRole("textbox", { name: "Title of fd-1" })).toHaveFocus();
    expect(screen.onSelect).not.toHaveBeenCalled();
  });

  it("shows no controls where the source cannot write the item", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: readOnly, item: itemOf() });
    // A status is the source's to set apart from its fields, so a row's status control stays.
    expect(
      screen
        .card()
        .querySelectorAll(
          "[data-row-control]:not([data-row-control='status']), [data-row-unassigned], [data-row-unlabelled]",
        ),
    ).toHaveLength(0);
    expect(screen.card().textContent).toContain("High");
    const opener =
      screen.card().querySelector<HTMLElement>("[data-board-card]") ??
      screen.card().querySelector<HTMLElement>("button")!;
    // A card's menu still moves its status, as dragging does; nothing else is offered.
    await userEvent.click(opener, { button: "right" });
    for (const name of ["Priority", "Assignee", "Rename"]) {
      await expect.element(page.getByRole("menuitem", { name })).not.toBeInTheDocument();
    }
    await userEvent.keyboard("{Escape}");
    opener.focus();
    await userEvent.keyboard("{F2}");
    expect(screen.card().querySelector('input[aria-label="Title of fd-1"]')).toBeNull();
  });

  it("neither opens nor drags the item from a field's control", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: writable, item: itemOf() });
    const control = screen.card().querySelector<HTMLElement>("[data-row-control='priority']")!;
    const at = control.getBoundingClientRect();
    control.dispatchEvent(pointer("pointerdown", at.left + 2, at.top + 2));
    control.dispatchEvent(pointer("pointermove", at.left + 40, at.top + 2));
    control.dispatchEvent(pointer("pointermove", at.left + 60, at.top + 2));
    control.dispatchEvent(pointer("pointerup", at.left + 60, at.top + 2));
    await userEvent.click(control);
    await expect.element(page.getByRole("menuitemradio", { name: "Low" })).toBeVisible();
    // A drag the moves had started would have dimmed the card by now, as the board tests show.
    expect(screen.card().className).not.toContain("opacity-40");
    expect(screen.onSelect).not.toHaveBeenCalled();
  });

  it("opens the item from its blank space right of the title, and a field's menu from the field", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: writable, item: itemOf() });
    const card = screen.card();
    const bounds = card.getBoundingClientRect();
    const titleText = document.createRange();
    titleText.selectNodeContents(page.getByText("Title of fd-1").element());
    const title = titleText.getBoundingClientRect();
    const blank = {
      x: title.right + 40 - bounds.left,
      y: title.top + title.height / 2 - bounds.top,
    };
    expect(blank.x).toBeLessThan(bounds.width);
    await userEvent.click(page.elementLocator(card), { position: blank });
    expect(screen.onSelect).toHaveBeenCalledTimes(1);

    screen.onSelect.mockClear();
    const priority = card
      .querySelector<HTMLElement>("[data-row-control='priority']")!
      .getBoundingClientRect();
    await userEvent.click(page.elementLocator(card), {
      position: {
        x: priority.left + priority.width / 2 - bounds.left,
        y: priority.top + priority.height / 2 - bounds.top,
      },
    });
    await expect.element(page.getByRole("menuitemradio", { name: "Low" })).toBeVisible();
    expect(screen.onSelect).not.toHaveBeenCalled();
  });

  it("keeps a later change to a field when an earlier one to it fails", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: writable, item: itemOf() });
    let fail!: () => void;
    world.updateItem.mockReturnValueOnce(
      new Promise((resolve) => {
        fail = () => resolve({ _tag: "Failure", cause: Cause.fail(new Error("Disk is full")) });
      }),
    );
    await userEvent.click(page.getByRole("button", { name: "Priority: High" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Low" }));
    await userEvent.click(page.getByRole("button", { name: "Priority: Low" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Medium" }));
    expect(sent()).toEqual([
      { ref, priority: "low" },
      { ref, priority: "medium" },
    ]);
    await act(async () => {
      fail();
      await vi.waitFor(() => expect(world.toasts).toHaveLength(1));
    });
    // The Medium write is still pending, so the row keeps showing it.
    expect(
      screen.card().querySelector("[data-row-control='priority']")?.getAttribute("aria-label"),
    ).toBe("Priority: Medium");
    expect(screen.onSelect).not.toHaveBeenCalled();
  });

  it("takes a failed change back and says why", async () => {
    using _styles = appStyles();
    await using screen = await mount({ source: writable, item: itemOf() });
    let fail!: () => void;
    world.updateItem.mockReturnValue(
      new Promise((resolve) => {
        fail = () => resolve({ _tag: "Failure", cause: Cause.fail(new Error("Disk is full")) });
      }),
    );
    await userEvent.click(page.getByRole("button", { name: "Priority: High" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Low" }));
    await expect.element(page.getByRole("button", { name: "Priority: Low" })).toBeVisible();
    fail();
    await expect.element(page.getByRole("button", { name: "Priority: High" })).toBeVisible();
    expect(world.toasts).toEqual([
      expect.objectContaining({ title: "Could not change fd-1", description: "Disk is full" }),
    ]);
    expect(screen.onSelect).not.toHaveBeenCalled();
  });
});

it("opens a list row's statuses from its status, and its item from the blank space beside its menu", async () => {
  using _styles = appStyles();
  world.updateItem.mockReset().mockReturnValue(new Promise(() => undefined));
  const onSelect = vi.fn();
  const onMove = vi.fn();
  await using screen = await render(
    <div style={{ width: 640 }}>
      <Rows entries={[{ source: writable, item: itemOf() }]} onSelect={onSelect} onMove={onMove} />
    </div>,
    { router: false },
  );
  const row = screen.container.querySelector<HTMLElement>("[data-work-item]")!;
  const bounds = row.getBoundingClientRect();
  const clickAt = (x: number, y: number) =>
    userEvent.click(page.elementLocator(row), {
      position: { x: x - bounds.left, y: y - bounds.top },
    });

  // The status sits in the row's cells, under the title line, and is the control of its menu.
  const control = row.querySelector<HTMLElement>(
    '[data-fd-row-cell="status"] [data-row-control="status"]',
  )!;
  expect(control.getAttribute("aria-label")).toBe("Status of fd-1");
  expect(control.textContent).toBe("To do");
  const status = control.getBoundingClientRect();
  expect(status.top).toBeGreaterThan(
    page.getByText("Title of fd-1").element().getBoundingClientRect().bottom - 1,
  );
  await clickAt(status.left + status.width / 2, status.top + status.height / 2);
  await userEvent.click(page.getByRole("menuitem", { name: "In progress" }));
  expect(onMove).toHaveBeenCalledWith(columns.find((column) => column.name === "In progress")!.key);
  expect(onSelect).not.toHaveBeenCalled();

  const menu = page.getByRole("button", { name: "More actions for fd-1" });
  const menuButton = menu.element().getBoundingClientRect();
  expect(bounds.bottom - menuButton.bottom).toBeGreaterThan(4);
  await clickAt(menuButton.left + menuButton.width / 2, bounds.bottom - 2);
  expect(onSelect).toHaveBeenCalledTimes(1);

  await userEvent.click(menu);
  await expect.element(page.getByRole("menu")).toBeVisible();
  expect(onSelect).toHaveBeenCalledTimes(1);
});

it("starts an editable row's labels where a read-only row's do, Unassigned holding the assignee's place", async () => {
  using _styles = appStyles();
  world.updateItem.mockReset().mockReturnValue(new Promise(() => undefined));
  const row = (key: string, assignee: WorkItemSummary["assignee"]) =>
    itemOf({
      ref: { sourceId: tasks, itemId: WorkItemId.make(key) },
      key,
      title: `Title of ${key}`,
      labels: ["ui"],
      assignee,
    } as Partial<WorkItemSummary>);
  const labelled = sourceOf(["title", "priority", "assignee", "labels"]);
  const entries = [
    { source: labelled, item: row("fd-1", amy) },
    { source: writable, item: row("fd-2", { id: "max", label: "Maximilian Schwarzenegger" }) },
    { source: writable, item: row("fd-3", null) },
    { source: readOnly, item: row("fd-4", amy) },
  ];
  await using screen = await render(
    // Wide enough for the columns; a narrower list wraps its cells instead.
    <div style={{ width: 900 }}>
      <Rows entries={entries} onSelect={vi.fn()} />
    </div>,
    { router: false },
  );
  const labelsOf = (key: string) => {
    const labels = screen.container.querySelector(
      `[data-work-item$="fd-${key}"] [data-fd-row-cell="labels"] [data-row-labels]`,
    );
    expect(labels?.textContent, `labels of fd-${key}`).toBe("ui");
    return labels!;
  };
  const lefts = ["1", "2", "3", "4"].map((key) => labelsOf(key).getBoundingClientRect().left);
  expect(lefts).toEqual([lefts[0], lefts[0], lefts[0], lefts[0]]);
  // Where the source writes labels they open its label picker; elsewhere they are plain chips.
  expect(labelsOf("1").closest("[data-row-control='labels']")).not.toBeNull();
  expect(labelsOf("2").closest("[data-row-control]")).toBeNull();
  const unassigned = screen.container.querySelector("[data-row-unassigned]");
  expect(
    unassigned?.closest('[data-work-item$="fd-3"] [data-fd-row-cell="assignee"]'),
  ).not.toBeNull();
});

describe("Enter on a focused item", () => {
  const mount = async (Surface: (typeof surfaces)[number]["Surface"]) => {
    world.updateItem.mockReset().mockReturnValue(new Promise(() => undefined));
    const onSelect = vi.fn();
    const screen = await render(
      <Surface entries={[{ source: writable, item: itemOf() }]} onSelect={onSelect} />,
      { router: false },
    );
    return Object.assign(screen, { onSelect });
  };

  it("renames a list row in place, and does not open it", async () => {
    using _styles = appStyles();
    await using screen = await mount(Rows);
    screen.container.querySelector<HTMLElement>("[data-work-item] button")!.focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("textbox", { name: "Title of fd-1" })).toHaveFocus();
    expect(screen.onSelect).not.toHaveBeenCalled();
  });

  it("still opens a board card, which F2 renames", async () => {
    using _styles = appStyles();
    await using screen = await mount(Board);
    screen.container.querySelector<HTMLElement>("[data-board-card]")!.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.onSelect).toHaveBeenCalledTimes(1);
    expect(screen.container.querySelector('input[aria-label="Title of fd-1"]')).toBeNull();
  });
});
