import { cloneElement, type ReactElement, type ReactNode, type RefObject } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  type WorkBoardColumn,
  workBoardColumns,
  type WorkRowMetaPart,
  workRowMeta,
} from "@t3tools/client-runtime/fd/work-management";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  WorkError,
  WorkItemId,
  type WorkItemSummary,
  type WorkSource,
  WorkSourceId,
  type WorkTransition,
} from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";

type Settled =
  | { _tag: "Success"; value: unknown }
  | { _tag: "Failure"; cause: Cause.Cause<unknown> };

const world = vi.hoisted(() => ({
  dnd: null as null | {
    onDragStart: (event: { active: { id: string } }) => void;
    onDragOver: (event: { active: { id: string }; over: { id: string } | null }) => void;
    onDragEnd: (event: {
      active: { id: string };
      over: { id: string } | null;
      activatorEvent: { type: string };
    }) => void;
  },
  /** How far the board is scrolled sideways; it shows 600px, each column takes 300px. */
  boardScroll: 0,
  scrolledTo: [] as Array<string>,
  /** Where the open item panel's left edge stands over the board, if one is open. */
  panelLeft: null as number | null,
  /** How far below its column's 400px of list a card sits, and how far the list scrolled. */
  cardTop: 0,
  listScroll: 0,
  /** What listens for the board's scroll to end. */
  scrollEnd: new Set<() => void>(),
  marked: [] as Array<string>,
  setStatus: vi.fn<(call: { input: Record<string, unknown> }) => Promise<Settled>>(),
  restoreResult: vi.fn(),
  openExternal: vi.fn<(url: string) => Promise<void>>(),
  readDetail: vi.fn<(call: { input: { ref: unknown } }) => Promise<Settled>>(),
  toasts: [] as Array<{
    type: string;
    title: string;
    description?: string;
    undo?: { label: string; undone: string; run: () => Promise<boolean> };
    holdUntil?: Promise<unknown>;
    actionProps?: { children: string; onClick: () => void };
    data?: {
      secondaryActionProps?: { children: string; onClick: () => void };
      additionalActions?: ReadonlyArray<{
        id: string;
        props: { children: string; onClick: () => void };
      }>;
    };
  }>,
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource, T: passthrough };
});
vi.mock("@dnd-kit/core", () => ({
  DndContext: (props: {
    children: ReactNode;
    onDragStart: never;
    onDragOver: never;
    onDragEnd: never;
  }) => {
    world.dnd = props;
    return props.children;
  },
  DragOverlay: () => null,
  KeyboardSensor: {},
  PointerSensor: {},
  pointerWithin: () => [],
  rectIntersection: () => [],
  useDraggable: ({ disabled }: { disabled: boolean }) => ({
    attributes: { "data-drag-disabled": disabled },
    listeners: {},
    setNodeRef: () => undefined,
    setActivatorNodeRef: () => undefined,
  }),
  useDroppable: () => ({ setNodeRef: () => undefined, isOver: false }),
  useSensor: () => ({}),
  useSensors: () => [],
}));
vi.mock("../../components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
  TooltipPopup: () => null,
}));
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/button", () => ({
  Button: (props: object) => <button {...props} />,
}));
vi.mock("../../components/ui/dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div data-chooser>{children}</div> : null,
    DialogDescription: ({ children }: { children?: ReactNode }) => (
      <p data-dialog-description>{children}</p>
    ),
    DialogFooter: Pass,
    DialogHeader: Pass,
    DialogPanel: Pass,
    DialogPopup: Pass,
    DialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  };
});
vi.mock("../../components/ui/textarea", () => ({
  Textarea: (props: object) => <textarea {...props} />,
}));
vi.mock("../../components/ui/menu", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Menu: Pass,
    MenuGroup: Pass,
    MenuGroupLabel: () => null,
    MenuItemDetail: ({ children }: { children?: ReactNode }) => (
      <span data-unreachable>{children}</span>
    ),
    MenuPopup: Pass,
    MenuSeparator: () => null,
    MenuItem: ({
      onClick,
      children,
      "data-current": current,
    }: {
      onClick: () => void;
      children?: ReactNode;
      "data-current"?: boolean;
    }) =>
      // The status the card is in, marked above the statuses it can move to.
      current === true ? (
        <button data-current>{children}</button>
      ) : (
        <button data-move-to onClick={onClick}>
          {children}
        </button>
      ),
    MenuTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
      cloneElement(render, {}, children),
  };
});
vi.mock("../../lib/utils", () => ({
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
  randomUUID: () => "release-1",
}));
vi.mock("../../localApi", () => ({
  readLocalApi: () => ({ shell: { openExternal: world.openExternal } }),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: string) =>
    command === "setStatus" ? world.setStatus : world.restoreResult,
}));
vi.mock("../../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => world.readDetail,
}));
vi.mock("./state", () => ({
  workCommands: { setStatus: "setStatus", restoreResult: "restoreResult" },
  workEnvironment: { detail: "detail" },
}));
vi.mock("./useWorkToasts", () => ({
  useWorkToasts: () => ({
    add: (toast: (typeof world.toasts)[number]) => world.toasts.push(toast),
  }),
}));
vi.mock("./shared", async () => {
  const { WORK_STATUS_LABELS } = await import("@t3tools/client-runtime/fd/work-management");
  return {
    SOURCE_KIND_LABELS: { markdown: "Markdown", jira: "Jira" },
    STATUS_LABELS: WORK_STATUS_LABELS,
    WorkPriorityMark: () => null,
    WorkStatusMark: () => null,
  };
});
vi.mock("./WorkItemFields", () => {
  const labels: Record<string, string> = { high: "High", medium: "Medium", low: "Low" };
  return {
    PRIORITY_LABELS: labels,
    workPriorityLabel: (priority: { level: string | null; name?: string }) =>
      priority.name ?? labels[priority.level ?? ""] ?? "No priority",
  };
});

import { useWorkCommentDrafts } from "./commentDraft";
import { WorkBoard, type WorkBoardEntry, workBoardKeyStep } from "./WorkBoard";
import { WorkRowDetails, WorkRowPlace, WorkRowPriority } from "./WorkRowMeta";

const environmentId = EnvironmentId.make("env-a");
const jira = WorkSourceId.make("11111111-1111-4111-8111-111111111111");
const tasks = WorkSourceId.make("22222222-2222-4222-8222-222222222222");

const source = (sourceId: WorkSourceId, kind: "jira" | "markdown"): WorkSource =>
  ({
    sourceId,
    kind,
    label: kind,
    capabilities: {
      create: true,
      statuses: kind === "jira" ? [] : ["todo", "in_progress", "done", "cancelled"],
      fields: [],
      comments: "add",
      transitions: kind === "jira",
      people: false,
    },
  }) as unknown as WorkSource;

const item = (sourceId: WorkSourceId, itemId: string, patch: Partial<WorkItemSummary> = {}) =>
  ({
    ref: { sourceId, itemId: WorkItemId.make(itemId) },
    kind: sourceId === jira ? "jira" : "markdown",
    key: itemId,
    title: `Title of ${itemId}`,
    status: "todo",
    nativeStatus: sourceId === jira ? { id: "1", name: "To Do" } : null,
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
    ...patch,
  }) as WorkItemSummary;

const columns: ReadonlyArray<WorkBoardColumn> = workBoardColumns([
  {
    sourceId: jira,
    statuses: [
      { id: "1", name: "To Do", status: "todo" },
      { id: "2", name: "Backlog", status: "todo" },
      { id: "3", name: "Refinement", status: "in_progress" },
      { id: "4", name: "In Review", status: "in_progress" },
      { id: "5", name: "Done", status: "done" },
    ],
  },
  {
    sourceId: tasks,
    statuses: [
      { id: "todo", name: "To do", status: "todo" },
      { id: "in_progress", name: "In progress", status: "in_progress" },
      { id: "done", name: "Done", status: "done" },
    ],
  },
]);
const keyOf = (name: string) => columns.find((column) => column.name === name)!.key;

const jiraCard: WorkBoardEntry = { source: source(jira, "jira"), item: item(jira, "PROJ-1") };
const taskCard: WorkBoardEntry = { source: source(tasks, "markdown"), item: item(tasks, "fd-1") };
const refKey = (entry: WorkBoardEntry) => `${entry.item.ref.sourceId}:${entry.item.ref.itemId}`;

const transition = (id: string, toName: string, patch: Partial<WorkTransition> = {}) => ({
  id,
  name: `Move ${id}`,
  to: "in_progress" as const,
  toName,
  requiresFields: false,
  ...patch,
});
const transitionsAre = (transitions: ReadonlyArray<WorkTransition>) =>
  world.readDetail.mockResolvedValue({ _tag: "Success", value: { transitions } });
const written = (entry: WorkBoardEntry, patch: Partial<WorkItemSummary>) =>
  world.setStatus.mockResolvedValue({
    _tag: "Success",
    value: { ...entry.item, revision: "r2", ...patch },
  });

/** Stands in for the board's DOM: 600px wide, its columns 300px apart, and their cards. */
const columnLeft = (index: number) => index * 300 - world.boardScroll;
const columnNode = (columnKey: string) => {
  const left = () => columnLeft(columns.findIndex((column) => column.key === columnKey));
  return { getBoundingClientRect: () => ({ left: left(), right: left() + 288 }) };
};
/** The board's part the panel leaves uncovered, as the reveal should see it. */
const uncovered = () => ({ left: 0, right: world.panelLeft ?? 600 });
const boardNode = {
  onscrollend: null,
  addEventListener: (type: string, listener: () => void) => {
    if (type === "scrollend") world.scrollEnd.add(listener);
  },
  removeEventListener: (type: string, listener: () => void) => {
    if (type === "scrollend") world.scrollEnd.delete(listener);
  },
  getBoundingClientRect: () => ({ left: 0, right: 600 }),
  // Names the column the scroll brought wholly in view on the side it moved towards, so long as
  // the board rests on a column's start; a rest mid-column is named by its distance.
  scrollBy: ({ left }: { left: number }) => {
    world.boardScroll += left;
    const { left: start, right: end } = uncovered();
    const whole = columns.filter((_, at) => columnLeft(at) >= start && columnLeft(at) + 288 <= end);
    const column = left > 0 ? whole.at(-1) : whole[0];
    world.scrolledTo.push(
      world.boardScroll % 300 === 0 && column !== undefined ? column.name : `${left}px`,
    );
  },
  querySelectorAll: (selector: string) =>
    selector === "[data-board-column]" ? columns.map((column) => columnNode(column.key)) : [],
  querySelector: (selector: string) => {
    const [, attribute, key] = /^\[([\w-]+)="(.*)"\]$/.exec(selector)!;
    if (attribute === "data-board-column") return columnNode(key!);
    const top = () => world.cardTop - world.listScroll;
    return {
      animate: () => world.marked.push(key!),
      getBoundingClientRect: () => ({ top: top(), bottom: top() + 80 }),
      parentElement: {
        getBoundingClientRect: () => ({ top: 0, bottom: 400 }),
        scrollBy: ({ top: by }: { top: number }) => (world.listScroll += by),
      },
    };
  },
};
const nodeMock = (element: ReactElement<Record<string, unknown>>) =>
  element.props.role === "list" ? boardNode : null;

let views: Array<ReactTestRenderer> = [];
const panelAnchor = {
  get current() {
    const left = world.panelLeft;
    return left === null ? null : { getBoundingClientRect: () => ({ left, right: 600 }) };
  },
};
const board = (
  canMove: boolean,
  entries: ReadonlyArray<WorkBoardEntry>,
  revealCard?: string,
  metaOf?: (entry: WorkBoardEntry) => ReadonlyArray<WorkRowMetaPart>,
) => (
  <WorkBoard
    environmentId={environmentId}
    columns={columns}
    entries={entries}
    canMove={canMove}
    openColumns={new Set(columns.filter((column) => column.closed).map((c) => c.key))}
    onToggleColumn={() => undefined}
    counts={{ openMore: false, closedLoaded: true, closedMore: false }}
    isSelected={() => false}
    onSelect={() => undefined}
    renderSignal={() => null}
    onStale={() => undefined}
    toastAnchor={panelAnchor as unknown as RefObject<HTMLElement | null>}
    {...(revealCard === undefined ? {} : { revealCard })}
    {...(metaOf === undefined ? {} : { metaOf })}
  />
);
const render = async (
  canMove = true,
  entries: ReadonlyArray<WorkBoardEntry> = [jiraCard, taskCard],
) => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(board(canMove, entries), { createNodeMock: nodeMock });
  });
  views.push(view);
  return view;
};
const flush = () =>
  act(async () => {
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();
  });
const drop = async (entry: WorkBoardEntry, column: string, activator = "pointerdown") => {
  await act(async () =>
    world.dnd!.onDragEnd({
      active: { id: refKey(entry) },
      over: { id: keyOf(column) },
      activatorEvent: { type: activator },
    }),
  );
  await flush();
};
/** A node's text, leaving out a Move to row's "Not reachable from here". */
const textOf = (node: ReactTestInstance): string =>
  node.children
    .map((child) =>
      typeof child === "string" ? child : child.props["data-unreachable"] ? "" : textOf(child),
    )
    .join("");
/** Which column each card sits in, by column name. */
const placement = (view: ReactTestRenderer) =>
  Object.fromEntries(
    view.root
      .findAll((node) => node.type === "div" && typeof node.props["data-work-item"] === "string")
      .map((card) => {
        let parent = card.parent;
        while (parent !== null && parent.props["data-board-column"] === undefined)
          parent = parent.parent;
        return [card.props["data-work-item"], parent?.props["aria-label"]];
      }),
  );
const moveTo = async (view: ReactTestRenderer, entry: WorkBoardEntry, column: string) => {
  const card = view.root.find((node) => node.props["data-work-item"] === refKey(entry));
  const target = card
    .findAll((node) => node.type === "button" && node.props["data-move-to"] === true)
    .find((node) => textOf(node) === column)!;
  await act(async () => target.props.onClick());
  await flush();
};

beforeEach(() => {
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  world.toasts = [];
  world.dnd = null;
  world.boardScroll = 0;
  world.panelLeft = null;
  world.cardTop = 0;
  world.listScroll = 0;
  world.scrolledTo = [];
  world.scrollEnd.clear();
  world.marked = [];
});

afterEach(async () => {
  await act(async () => {
    for (const view of views) view.unmount();
  });
  views = [];
  useWorkCommentDrafts.setState({ byKey: {} });
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("a card", () => {
  it("shows the item's fix versions", async () => {
    const versioned = { ...jiraCard, item: { ...jiraCard.item, fixVersions: ["1.4", "1.5"] } };
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        board(true, [versioned, taskCard], undefined, ({ source, item }) =>
          workRowMeta({ item, sourceLabel: source.label, sourceCount: 1, ownedLabels: [] }),
        ),
        { createNodeMock: nodeMock },
      );
    });
    views.push(view);
    const card = view.root.find((node) => node.props["data-work-item"] === refKey(versioned));
    expect(textOf(card)).toContain("1.4, 1.5");
  });

  it("shows a pencil while its item holds an unsent comment", async () => {
    const unsentMarks = (view: ReactTestRenderer, entry: WorkBoardEntry) =>
      view.root
        .find((node) => node.type === "div" && node.props["data-work-item"] === refKey(entry))
        .findAll((node) => node.type === "svg" && node.props["aria-label"] === "Unsent comment");
    useWorkCommentDrafts.setState({
      byKey: { [`${environmentId}:${refKey(taskCard)}`]: { body: "half", mentions: [] } },
    });
    const view = await render();
    expect(unsentMarks(view, taskCard)).toHaveLength(1);
    expect(unsentMarks(view, jiraCard)).toHaveLength(0);

    await act(async () => useWorkCommentDrafts.setState({ byKey: {} }));
    expect(unsentMarks(view, taskCard)).toHaveLength(0);
  });
});

describe("a card another item holds", () => {
  const held = (key: string): WorkBoardEntry => ({
    source: source(tasks, "markdown"),
    item: item(tasks, key, { blocked: true, blockedBy: [WorkItemId.make("fd-first")] }),
  });
  /** The card's text: its button names it by key and title, its meta line describes it. */
  const cardText = async (entry: WorkBoardEntry, place: string) => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        board(true, [taskCard, entry], undefined, (shown) =>
          shown === entry ? [{ kind: "place", text: place }] : [],
        ),
        { createNodeMock: nodeMock },
      );
    });
    views.push(view);
    const card = view.root.find((node) => node.props["data-work-item"] === refKey(entry));
    const button = card.find((node) => node.type === "button" && node.props["data-board-card"]);
    const description = card.find((node) => node.props.id === button.props["aria-describedby"]);
    return `${textOf(button)} ${textOf(description)}`;
  };

  it("says what it waits on instead of Blocked", async () => {
    const text = await cardText(held("fd-held"), "waits on fd-first");
    expect(text).toContain("waits on fd-first");
    expect(text).not.toContain("Blocked");
  });

  it("names a queued card's blocker once, as its place", async () => {
    const text = await cardText(held("fd-queued"), "after fd-first");
    expect(text.split("after fd-first")).toHaveLength(2);
    expect(text).not.toContain("waits on");
    expect(text).not.toContain("Blocked");
  });
});

describe("a card's meta line", () => {
  const labelled: WorkBoardEntry = {
    source: source(tasks, "markdown"),
    item: item(tasks, "fd-held", {
      blocked: true,
      blockedBy: [WorkItemId.make("fd-first")],
      priority: "high",
      labels: ["board", "ui"],
    }),
  };
  const parts = workRowMeta({
    item: labelled.item,
    sourceLabel: labelled.source.label,
    sourceCount: 1,
    ownedLabels: [],
    place: "waits on fd-first",
  });

  it("draws the list row's fields for the same item: priority, a chip per label, then what it waits on", async () => {
    let view!: ReactTestRenderer;
    let row!: ReactTestRenderer;
    await act(async () => {
      view = create(
        board(true, [labelled], undefined, (shown) => (shown === labelled ? parts : [])),
        { createNodeMock: nodeMock },
      );
      row = create(
        <>
          <WorkRowPriority parts={parts} scheme={null} />
          <WorkRowDetails parts={parts} labels={labelled.item.labels} />
          <WorkRowPlace parts={parts} />
        </>,
      );
    });
    views.push(view, row);
    const card = view.root.find((node) => node.props["data-work-item"] === refKey(labelled));
    const fields = (root: ReactTestInstance) =>
      root
        .findAll(
          (node) =>
            typeof node.type === "string" &&
            ["data-row-priority", "data-row-labels", "data-row-place-text"].some(
              (mark) => node.props[mark] !== undefined,
            ),
        )
        .map((node) =>
          node.props["data-row-labels"] === undefined
            ? textOf(node)
            : node.findAll((chip) => chip.type === "span" && chip !== node).map(textOf),
        );
    expect(fields(card)).toEqual(["High", ["board", "ui"], "waits on fd-first"]);
    // A row also says how many labels it folds when the list is narrow.
    const [priority, labels, place] = fields(row.root);
    expect([priority, (labels as Array<string>).filter((label) => label !== "+1"), place]).toEqual(
      fields(card),
    );
    // The fields stand apart; nothing joins them into one line of text.
    expect(textOf(card)).not.toContain("·");
  });
});

describe("a card's actions", () => {
  const actionsOf = (view: ReactTestRenderer, entry: WorkBoardEntry) => {
    const card = view.root.find((node) => node.props["data-work-item"] === refKey(entry));
    const moveTo = card.find(
      (node) => node.type === "button" && node.props["aria-label"] === `Move ${entry.item.key} to`,
    );
    let parent = moveTo.parent;
    while (parent !== null && parent.props["data-card-actions"] !== true) parent = parent.parent;
    return { card, moveTo, actions: parent! };
  };

  it("keeps Move to in the card, shown only while it is hovered or has focus", async () => {
    const view = await render();
    const { actions } = actionsOf(view, taskCard);
    const classes = String(actions.props.className).split(" ");
    expect(classes).toContain("pointer-fine:opacity-0");
    expect(classes).toContain("pointer-fine:group-hover/card:opacity-100");
    expect(classes).toContain("pointer-fine:group-focus-within/card:opacity-100");
  });

  it("has no drag handle: the card itself is what is dragged", async () => {
    const view = await render();
    const { card } = actionsOf(view, taskCard);
    expect(
      card.findAll(
        (node) => node.type === "button" && String(node.props["aria-label"]).startsWith("Drag"),
      ),
    ).toHaveLength(0);
    const face = card.find((node) => node.type === "button" && node.props["data-board-card"]);
    expect(face.props["data-drag-disabled"]).toBe(false);
  });
});

describe("dropping a card", () => {
  it("sends the transition that leads to a tracker's column, with an Undo", async () => {
    transitionsAre([transition("21", "Done", { to: "done" }), transition("31", "In Review")]);
    written(jiraCard, { status: "in_progress", nativeStatus: { id: "4", name: "In Review" } });
    await render();
    await drop(jiraCard, "In Review");
    expect(world.setStatus).toHaveBeenCalledWith({
      environmentId,
      input: {
        ref: jiraCard.item.ref,
        transitionId: "31",
        expectedRevision: "r1",
        releaseId: "release-1",
      },
    });
    expect(world.toasts).toEqual([
      expect.objectContaining({
        type: "success",
        title: "PROJ-1: In Review",
        undo: expect.objectContaining({ label: "Undo" }),
      }),
    ]);
  });

  it("sends the Work status for a Markdown card", async () => {
    written(taskCard, { status: "done" });
    await render();
    await drop(taskCard, "Done");
    expect(world.readDetail).not.toHaveBeenCalled();
    expect(world.setStatus).toHaveBeenCalledWith({
      environmentId,
      input: {
        ref: taskCard.item.ref,
        status: "done",
        expectedRevision: "r1",
        releaseId: "release-1",
      },
    });
  });

  it("puts a card back and says why when no transition leads there", async () => {
    transitionsAre([transition("31", "In Review")]);
    const view = await render();
    await drop(jiraCard, "Done");
    expect(world.setStatus).not.toHaveBeenCalled();
    expect(placement(view)[refKey(jiraCard)]).toBe("To Do");
    expect(world.toasts).toEqual([
      expect.objectContaining({
        type: "error",
        description: "No Jira transition reaches Done from here.",
      }),
    ]);
  });

  it("puts a card back and says why when its transition needs fields", async () => {
    transitionsAre([transition("41", "Done", { to: "done", name: "Close", requiresFields: true })]);
    const view = await render();
    await drop(jiraCard, "Done");
    expect(world.setStatus).not.toHaveBeenCalled();
    expect(placement(view)[refKey(jiraCard)]).toBe("To Do");
    expect(world.toasts).toEqual([
      expect.objectContaining({
        type: "error",
        description: "The Close transition needs fields Work cannot fill; use Jira.",
      }),
    ]);
  });

  it("offers the statuses the card can reach instead, and Open in Jira, when no transition leads there", async () => {
    transitionsAre([
      transition("31", "In Review"),
      transition("21", "Backlog", { to: "todo" }),
      transition("41", "Refinement", { requiresFields: true }),
    ]);
    world.openExternal.mockResolvedValue(undefined);
    const linked = { ...jiraCard, item: { ...jiraCard.item, url: "https://jira.test/PROJ-1" } };
    await render(true, [linked, taskCard]);
    await drop(linked, "Done");
    const [refused] = world.toasts;
    expect(refused?.description).toBe("No Jira transition reaches Done from here.");
    expect(refused?.data?.additionalActions?.map((action) => action.props.children)).toEqual([
      "Backlog",
      "In Review",
    ]);
    expect(refused?.actionProps?.children).toBe("Open in Jira");
    refused?.actionProps?.onClick();
    expect(world.openExternal).toHaveBeenCalledWith("https://jira.test/PROJ-1");

    written(linked, { status: "in_progress", nativeStatus: { id: "4", name: "In Review" } });
    const inReview = refused?.data?.additionalActions?.find(
      (action) => action.props.children === "In Review",
    );
    await act(async () => inReview?.props.onClick());
    await flush();
    expect(world.setStatus).toHaveBeenCalledWith({
      environmentId,
      input: expect.objectContaining({ ref: linked.item.ref, transitionId: "31" }),
    });
  });

  it("offers only Open in Jira when the transition there needs fields", async () => {
    transitionsAre([
      transition("41", "Done", { to: "done", name: "Close", requiresFields: true }),
      transition("31", "In Review"),
    ]);
    const linked = { ...jiraCard, item: { ...jiraCard.item, url: "https://jira.test/PROJ-1" } };
    await render(true, [linked, taskCard]);
    await drop(linked, "Done");
    const [refused] = world.toasts;
    expect(refused?.description).toBe(
      "The Close transition needs fields Work cannot fill; use Jira.",
    );
    expect(refused?.actionProps?.children).toBe("Open in Jira");
    expect(refused?.data?.additionalActions).toBeUndefined();
  });

  it("shows the card where it was dropped while the write runs, and puts it back when it fails", async () => {
    let fail!: (result: Settled) => void;
    world.setStatus.mockReturnValue(new Promise((resolve) => (fail = resolve)));
    const view = await render();
    await drop(taskCard, "Done");
    expect(placement(view)[refKey(taskCard)]).toBe("Done");
    await act(async () =>
      fail({
        _tag: "Failure",
        cause: Cause.fail(new WorkError({ reason: "unavailable", message: "Disk is full." })),
      }),
    );
    await flush();
    expect(placement(view)[refKey(taskCard)]).toBe("To Do");
    expect(world.toasts).toEqual([
      expect.objectContaining({ type: "error", description: "Disk is full." }),
    ]);
  });

  it("offers the panel's chooser when several transitions lead there", async () => {
    transitionsAre([transition("31", "In Review"), transition("32", "In Review")]);
    written(jiraCard, { status: "in_progress" });
    const view = await render();
    await drop(jiraCard, "In Review");
    expect(world.setStatus).not.toHaveBeenCalled();
    const chooser = view.root.find((node) => node.props["data-chooser"] === true);
    const second = chooser.findAllByType("button").find((node) => textOf(node) === "Move 32")!;
    await act(async () => second.props.onClick());
    await flush();
    expect(world.setStatus).toHaveBeenCalledWith({
      environmentId,
      input: expect.objectContaining({ ref: jiraCard.item.ref, transitionId: "32" }),
    });
  });
});

describe("a move the workflow wants a comment for", () => {
  const refusedFor = (message: string) =>
    world.setStatus.mockResolvedValueOnce({
      _tag: "Failure",
      cause: Cause.fail(new WorkError({ reason: "invalid_request", message })),
    });
  const commentBox = (view: ReactTestRenderer) =>
    view.root.findAll((node) => node.type === "textarea");
  const type = async (view: ReactTestRenderer, text: string) => {
    await act(async () => commentBox(view)[0]!.props.onChange({ target: { value: text } }));
  };
  const press = async (view: ReactTestRenderer, label: string) => {
    const button = view.root
      .findAll((node) => node.type === "button" && textOf(node) === label)
      .at(-1)!;
    await act(async () => button.props.onClick());
    await flush();
  };
  const ON_HOLD_REFUSAL = "Blocked or On Hold Reason is Required in the Comments.";

  it("offers Move with a comment when Jira's refusal asks for one", async () => {
    transitionsAre([transition("61", "In Review")]);
    refusedFor(ON_HOLD_REFUSAL);
    const view = await render();
    await drop(jiraCard, "In Review");
    expect(placement(view)[refKey(jiraCard)]).toBe("To Do");
    const [refused] = world.toasts;
    expect(refused?.description).toBe(ON_HOLD_REFUSAL);
    expect(refused?.actionProps?.children).toBe("Move with a comment");
    expect(commentBox(view)).toHaveLength(0);
    await act(async () => refused?.actionProps?.onClick());
    expect(commentBox(view)).toHaveLength(1);
  });

  it("names the status it moves to and the tracker's reason", async () => {
    transitionsAre([transition("61", "In Review")]);
    refusedFor(ON_HOLD_REFUSAL);
    const view = await render();
    await drop(jiraCard, "In Review");
    await act(async () => world.toasts[0]?.actionProps?.onClick());
    expect(textOf(view.root.findByType("h2"))).toBe("Move PROJ-1 to In Review");
    expect(textOf(view.root.find((node) => node.props["data-dialog-description"] === true))).toBe(
      ON_HOLD_REFUSAL,
    );
    const buttons = view.root.findAll((node) => node.type === "button").map((node) => textOf(node));
    expect(buttons).toContain("Move to In Review");
    expect(buttons).not.toContain("Move");
  });

  it("is not offered for any other refusal", async () => {
    transitionsAre([transition("61", "In Review")]);
    refusedFor("Fix Version is required.");
    const linked = { ...jiraCard, item: { ...jiraCard.item, url: "https://jira.test/PROJ-1" } };
    await render(true, [linked, taskCard]);
    await drop(linked, "In Review");
    const [refused] = world.toasts;
    expect(refused?.description).toBe("Fix Version is required.");
    expect(refused?.actionProps?.children).toBe("Open in Jira");
    expect(refused?.data?.secondaryActionProps).toBeUndefined();
  });

  it("is offered where a comment is the only field the transition needs", async () => {
    transitionsAre([
      transition("62", "Done", {
        to: "done",
        name: "Hold",
        requiresFields: true,
        needsComment: true,
      }),
    ]);
    const view = await render();
    await drop(jiraCard, "Done");
    expect(world.setStatus).not.toHaveBeenCalled();
    expect(world.toasts[0]?.actionProps?.children).toBe("Move with a comment");
    await act(async () => world.toasts[0]?.actionProps?.onClick());
    expect(textOf(view.root.find((node) => node.props["data-dialog-description"] === true))).toBe(
      world.toasts[0]?.description,
    );
  });

  it("sends the transition and the comment in one write, and the card moves with an Undo", async () => {
    transitionsAre([transition("61", "In Review")]);
    refusedFor(ON_HOLD_REFUSAL);
    const view = await render();
    await drop(jiraCard, "In Review");
    await act(async () => world.toasts[0]?.actionProps?.onClick());
    world.toasts = [];
    written(jiraCard, { status: "in_progress", nativeStatus: { id: "4", name: "In Review" } });
    await type(view, "  Waiting on the vendor.  ");
    await press(view, "Move to In Review");
    expect(world.setStatus).toHaveBeenLastCalledWith({
      environmentId,
      input: {
        ref: jiraCard.item.ref,
        transitionId: "61",
        expectedRevision: "r1",
        releaseId: "release-1",
        comment: "Waiting on the vendor.",
      },
    });
    expect(commentBox(view)).toHaveLength(0);
    expect(world.toasts).toEqual([
      expect.objectContaining({
        type: "success",
        title: "PROJ-1: In Review",
        undo: expect.objectContaining({ label: "Undo" }),
      }),
    ]);
  });

  it("shows a second refusal in the dialog and keeps the typed text", async () => {
    transitionsAre([transition("61", "In Review")]);
    refusedFor(ON_HOLD_REFUSAL);
    const view = await render();
    await drop(jiraCard, "In Review");
    await act(async () => world.toasts[0]?.actionProps?.onClick());
    world.toasts = [];
    refusedFor("Reason must name a ticket.");
    await type(view, "Waiting.");
    await press(view, "Move to In Review");
    expect(world.setStatus).toHaveBeenCalledTimes(2);
    expect(commentBox(view)[0]?.props.value).toBe("Waiting.");
    expect(
      view.root.find((node) => node.type === "p" && node.props.role === "alert").children,
    ).toEqual(["Reason must name a ticket."]);
    expect(placement(view)[refKey(jiraCard)]).toBe("To Do");
    expect(world.toasts).toEqual([]);
  });

  it("does nothing on Cancel", async () => {
    transitionsAre([transition("61", "In Review")]);
    refusedFor(ON_HOLD_REFUSAL);
    const view = await render();
    await drop(jiraCard, "In Review");
    await act(async () => world.toasts[0]?.actionProps?.onClick());
    await type(view, "Waiting.");
    await press(view, "Cancel");
    expect(commentBox(view)).toHaveLength(0);
    expect(world.setStatus).toHaveBeenCalledTimes(1);
  });
});

describe("Undo of a move", () => {
  const backlogCard: WorkBoardEntry = {
    source: source(jira, "jira"),
    item: item(jira, "PROJ-2", { nativeStatus: { id: "2", name: "Backlog" } }),
  };
  const toTodo = (id: string, toName: string) => transition(id, toName, { to: "todo" });
  const movedToRefinement = async () => {
    transitionsAre([transition("31", "Refinement")]);
    written(backlogCard, { status: "in_progress", nativeStatus: { id: "3", name: "Refinement" } });
    const view = await render(true, [backlogCard]);
    await moveTo(view, backlogCard, "Refinement");
    const undo = world.toasts.at(-1)!.undo!;
    world.setStatus.mockClear();
    world.toasts = [];
    return { view, undo };
  };

  it("goes straight back through the transition to the status the card left", async () => {
    const { view, undo } = await movedToRefinement();
    transitionsAre([
      toTodo("41", "On Hold"),
      toTodo("42", "Backlog"),
      toTodo("43", "Ready for QA"),
    ]);
    expect(undo.undone).toBe("Undone. PROJ-2 is back in Backlog");
    let applied: boolean | undefined;
    await act(async () => {
      applied = await undo.run();
    });
    expect(applied).toBe(true);
    await flush();
    expect(view.root.findAll((node) => node.props["data-chooser"] === true)).toEqual([]);
    expect(world.setStatus).toHaveBeenCalledTimes(1);
    expect(world.setStatus).toHaveBeenCalledWith({
      environmentId,
      input: {
        ref: backlogCard.item.ref,
        transitionId: "42",
        expectedRevision: "r2",
        restoreRelease: "release-1",
      },
    });
    expect(world.toasts).toEqual([]);
  });

  it("names the status it goes back to when several transitions reach it", async () => {
    const { view, undo } = await movedToRefinement();
    transitionsAre([toTodo("41", "On Hold"), toTodo("42", "Backlog"), toTodo("44", "Backlog")]);
    await act(async () => {
      await undo.run();
    });
    await flush();
    expect(world.setStatus).not.toHaveBeenCalled();
    const chooser = view.root.find((node) => node.props["data-chooser"] === true);
    expect(textOf(chooser)).toContain("Several transitions reach Backlog:");
    expect(chooser.findAllByType("button").map(textOf)).toEqual(["Move 42", "Move 44"]);
  });

  it("offers Undo for a Markdown move between two statuses of one kind", async () => {
    const reviewColumns = workBoardColumns([
      {
        sourceId: tasks,
        statuses: [
          { id: "in_progress", name: "In progress", status: "in_progress" },
          { id: "review", name: "Review", status: "in_progress" },
        ],
      },
    ]);
    const working: WorkBoardEntry = {
      source: {
        ...taskCard.source,
        capabilities: { ...taskCard.source.capabilities, transitions: true },
      },
      item: item(tasks, "fd-2", { status: "in_progress" }),
    };
    transitionsAre([transition("review", "Review")]);
    written(working, { nativeStatus: { id: "review", name: "Review" } });
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        cloneElement(board(true, [working]), {
          columns: reviewColumns,
          openColumns: new Set<string>(),
        }),
        { createNodeMock: nodeMock },
      );
    });
    views.push(view);
    await moveTo(view, working, "Review");
    const toast = world.toasts.at(-1)!;
    expect(toast.title).toBe("fd-2: Review");
    expect(toast.undo?.label).toBe("Undo");
    expect(toast.undo?.undone).toBe("Undone. fd-2 is back in In progress");
    world.setStatus.mockClear();
    await act(async () => {
      await toast.undo!.run();
    });
    expect(world.setStatus).toHaveBeenCalledWith({
      environmentId,
      input: {
        ref: working.item.ref,
        status: "in_progress",
        expectedRevision: "r2",
        restoreRelease: "release-1",
      },
    });
  });

  it("says no transition leads back, naming the status", async () => {
    const { undo } = await movedToRefinement();
    transitionsAre([toTodo("41", "On Hold")]);
    let applied: boolean | undefined;
    await act(async () => {
      applied = await undo.run();
    });
    expect(applied).toBe(false);
    await flush();
    expect(world.setStatus).not.toHaveBeenCalled();
    expect(world.toasts).toEqual([
      expect.objectContaining({
        type: "error",
        description: "No transition leads PROJ-2 back to Backlog; change its status by hand.",
      }),
    ]);
  });
});

describe("a board showing only the columns its source checks", () => {
  const checked = workBoardColumns([
    {
      sourceId: jira,
      statuses: columns
        .filter((column) => column.statuses.has(jira))
        .map((column) => column.statuses.get(jira)!),
      shown: ["1", "3", "5"],
    },
  ]);
  const inReview: WorkBoardEntry = {
    source: source(jira, "jira"),
    item: item(jira, "PROJ-2", {
      status: "in_progress",
      nativeStatus: { id: "4", name: "In Review" },
    }),
  };
  const renderChecked = async () => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <WorkBoard
          environmentId={environmentId}
          columns={checked}
          entries={[inReview]}
          canMove
          openColumns={new Set()}
          onToggleColumn={() => undefined}
          counts={{ openMore: false, closedLoaded: true, closedMore: false }}
          isSelected={() => false}
          onSelect={() => undefined}
          renderSignal={() => null}
          onStale={() => undefined}
          toastAnchor={panelAnchor as unknown as RefObject<HTMLElement | null>}
        />,
        { createNodeMock: nodeMock },
      );
    });
    views.push(view);
    return view;
  };

  it("shows a card of an unchecked status in its nearest column, naming its own status", async () => {
    const view = await renderChecked();
    const sections = view.root.findAll(
      (node) => node.type === "section" && node.props["data-board-column"] !== undefined,
    );
    expect(sections.map((section) => section.props["aria-label"])).toEqual([
      "To Do",
      "Refinement",
      "Done",
    ]);
    expect(placement(view)).toEqual({ [refKey(inReview)]: "Refinement" });
    const card = view.root.find((node) => node.props["data-work-item"] === refKey(inReview));
    expect(textOf(card.find((node) => node.props["data-card-status"] === true))).toBe("In Review");
  });

  it("still offers every status in Move to, those with no column included", async () => {
    const view = await renderChecked();
    const card = view.root.find((node) => node.props["data-work-item"] === refKey(inReview));
    expect(textOf(card.find((node) => node.props["data-current"] === true))).toBe("In Review");
    expect(
      card
        .findAll((node) => node.type === "button" && node.props["data-move-to"] === true)
        .map(textOf),
    ).toEqual(["To Do", "Backlog", "Refinement", "Done"]);
  });
});

describe("Move to", () => {
  it("does what a drop on the same column does", async () => {
    written(taskCard, { status: "done" });
    const view = await render();
    await moveTo(view, taskCard, "Done");
    const fromMenu = world.setStatus.mock.calls[0];
    world.setStatus.mockClear();
    // A fresh board: on the first, the card already sits in Done until a read moves it.
    await render();
    await drop(taskCard, "Done");
    expect(world.setStatus.mock.calls[0]).toEqual(fromMenu);
    expect(fromMenu?.[0].input).toMatchObject({ status: "done" });
  });

  it("offers only the columns the card's source has", async () => {
    const view = await render();
    const card = view.root.find((node) => node.props["data-work-item"] === refKey(taskCard));
    expect(
      card
        .findAll((node) => node.type === "button" && node.props["data-move-to"] === true)
        .map(textOf),
    ).toEqual(["In progress", "Done"]);
  });

  it("lists the statuses a Jira card reaches from here first, once its transitions are read", async () => {
    transitionsAre([transition("51", "Done", { to: "done" }), transition("31", "In Review")]);
    const view = await render();
    const card = view.root.find((node) => node.props["data-work-item"] === refKey(jiraCard));
    const shown = () =>
      card
        .findAll((node) => node.type === "button" && node.props["data-move-to"] === true)
        .map(textOf);
    expect(shown()).toEqual(["Backlog", "Refinement", "In Review", "Done"]);
    const menu = card.find((node) => typeof node.props.onOpenChange === "function");
    await act(async () => menu.props.onOpenChange(true));
    await flush();
    expect(world.readDetail).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual(["In Review", "Done", "Backlog", "Refinement"]);
  });

  describe("opened again for a card whose transitions were read at an older revision", () => {
    const statuses = ["Backlog", "Refinement", "In Review", "Done"];
    const menuOf = (view: ReactTestRenderer) => {
      const card = () =>
        view.root.find((node) => node.props["data-work-item"] === refKey(jiraCard));
      return {
        shown: () =>
          card()
            .findAll((node) => node.type === "button" && node.props["data-move-to"] === true)
            .map(textOf)
            .filter((name) => statuses.includes(name)),
        setOpen: (open: boolean) =>
          act(async () =>
            card()
              .find((node) => typeof node.props.onOpenChange === "function")
              .props.onOpenChange(open),
          ),
      };
    };
    const movedOn = { ...jiraCard, item: { ...jiraCard.item, revision: "r2" } };
    /** A board whose Move to has read PROJ-1's transitions at r1, and the card now at r2. */
    const readAtOlderRevision = async () => {
      transitionsAre([transition("51", "Done", { to: "done" }), transition("31", "In Review")]);
      const view = await render(true, [jiraCard]);
      const menu = menuOf(view);
      await menu.setOpen(true);
      await flush();
      await menu.setOpen(false);
      await act(async () => view.update(board(true, [movedOn])));
      return { view, menu };
    };

    it("draws no row that the read then moves", async () => {
      const { menu } = await readAtOlderRevision();
      let answer!: (settled: Settled) => void;
      world.readDetail.mockReturnValue(new Promise<Settled>((resolve) => (answer = resolve)));
      await menu.setOpen(true);
      await flush();
      const whileReading = menu.shown();
      const transitions = [
        transition("41", "Refinement"),
        transition("52", "Done", { to: "done" }),
      ];
      await act(async () => answer({ _tag: "Success", value: { transitions } }));
      await flush();
      expect(menu.shown()).toEqual(["Refinement", "Done", "Backlog", "In Review"]);
      expect([[], menu.shown()]).toContainEqual(whileReading);
    });

    it("keeps the rows it drew in place when the card changes while it is open", async () => {
      transitionsAre([transition("51", "Done", { to: "done" }), transition("31", "In Review")]);
      const view = await render(true, [jiraCard]);
      const menu = menuOf(view);
      await menu.setOpen(true);
      await flush();
      expect(menu.shown()).toEqual(["In Review", "Done", "Backlog", "Refinement"]);
      await act(async () => view.update(board(true, [movedOn])));
      await flush();
      expect(menu.shown()).toEqual(["In Review", "Done", "Backlog", "Refinement"]);
    });
  });

  describe("once the card's transitions are read", () => {
    const opened = async () => {
      transitionsAre([transition("31", "In Review"), transition("21", "Backlog", { to: "todo" })]);
      const view = await render();
      const card = view.root.find((node) => node.props["data-work-item"] === refKey(jiraCard));
      const menu = card.find((node) => typeof node.props.onOpenChange === "function");
      await act(async () => menu.props.onOpenChange(true));
      await flush();
      expect(world.readDetail).toHaveBeenCalledTimes(1);
      return { view, card };
    };
    const expectRefusedAtOnce = (view: ReactTestRenderer) => {
      expect(world.readDetail).toHaveBeenCalledTimes(1);
      expect(world.setStatus).not.toHaveBeenCalled();
      expect(world.scrolledTo).toEqual([]);
      expect(world.marked).toEqual([]);
      expect(placement(view)[refKey(jiraCard)]).toBe("To Do");
      expect(world.toasts).toHaveLength(1);
      const [refused] = world.toasts;
      expect(refused?.description).toBe("No Jira transition reaches Done from here.");
      expect(refused?.data?.additionalActions?.map((action) => action.props.children)).toEqual([
        "Backlog",
        "In Review",
      ]);
    };

    it("refuses a status it cannot reach without moving, scrolling or asking again", async () => {
      const { view } = await opened();
      await moveTo(view, jiraCard, "Done");
      expectRefusedAtOnce(view);
    });

    it("refuses a drop on a column it cannot reach the same way", async () => {
      const { view } = await opened();
      await drop(jiraCard, "Done", "keydown");
      expectRefusedAtOnce(view);
    });

    it("still moves to a status it reaches at once, before the write answers", async () => {
      world.setStatus.mockReturnValue(new Promise(() => undefined));
      const { view } = await opened();
      await moveTo(view, jiraCard, "In Review");
      expect(placement(view)[refKey(jiraCard)]).toBe("In Review");
      expect(world.scrolledTo).toContain("In Review");
      expect(world.setStatus).toHaveBeenCalledWith({
        environmentId,
        input: expect.objectContaining({ ref: jiraCard.item.ref, transitionId: "31" }),
      });
    });

    it("says which statuses are not reachable from here", async () => {
      const { card } = await opened();
      const rows = card
        .findAll((node) => node.type === "button" && node.props["data-move-to"] === true)
        .map((row) => ({
          name: textOf(row),
          unreachable: row.findAll((node) => node.props["data-unreachable"] === true).length > 0,
        }));
      expect(rows).toEqual([
        { name: "Backlog", unreachable: false },
        { name: "In Review", unreachable: false },
        { name: "Refinement", unreachable: true },
        { name: "Done", unreachable: true },
      ]);
    });
  });

  it("marks no status unreachable before the card's transitions are read", async () => {
    const view = await render();
    expect(view.root.findAll((node) => node.props["data-unreachable"] === true)).toEqual([]);
  });

  it("is not offered, and nothing drags, without Work write access", async () => {
    const view = await render(false);
    expect(view.root.findAll((node) => node.props["data-move-to"] === true)).toEqual([]);
    expect(
      view.root.findAll(
        (node) => node.props["data-drag-disabled"] === false && node.type === "button",
      ),
    ).toEqual([]);
  });
});

describe("a move away from the pointer", () => {
  const inReview = () => {
    transitionsAre([transition("31", "In Review")]);
    written(jiraCard, { status: "in_progress", nativeStatus: { id: "4", name: "In Review" } });
  };

  it("scrolls to a column outside the board's view and marks the card once", async () => {
    expect(columns.findIndex((column) => column.name === "In Review")).toBeGreaterThan(1);
    inReview();
    const view = await render();
    await moveTo(view, jiraCard, "In Review");
    expect(world.scrolledTo).toContain("In Review");
    expect(new Set(world.scrolledTo)).toEqual(new Set(["In Review"]));
    expect(world.marked).toEqual([refKey(jiraCard)]);
  });

  it("scrolls a column the open panel covers into the part of the board it leaves", async () => {
    world.panelLeft = 400;
    transitionsAre([transition("21", "Backlog", { to: "todo" })]);
    written(jiraCard, { nativeStatus: { id: "2", name: "Backlog" } });
    const view = await render();
    await moveTo(view, jiraCard, "Backlog");
    expect(world.scrolledTo).toEqual(["Backlog"]);
    const backlog = columnNode(keyOf("Backlog")).getBoundingClientRect();
    expect(backlog.left).toBeGreaterThanOrEqual(0);
    expect(backlog.right).toBeLessThanOrEqual(400);
  });

  it("scrolls a column past the board's left edge back whole, header and all", async () => {
    world.boardScroll = 450;
    transitionsAre([transition("21", "Backlog", { to: "todo" })]);
    written(jiraCard, { nativeStatus: { id: "2", name: "Backlog" } });
    const view = await render();
    await moveTo(view, jiraCard, "Backlog");
    expect(world.scrolledTo).toEqual(["Backlog"]);
    expect(columnNode(keyOf("Backlog")).getBoundingClientRect().left).toBe(0);
  });

  it("scrolls its column down to a card below the fold", async () => {
    world.cardTop = 700;
    inReview();
    const view = await render();
    await moveTo(view, jiraCard, "In Review");
    expect(world.listScroll).toBe(380);
    expect(world.marked).toEqual([refKey(jiraCard)]);
  });

  it("does not scroll to a column already in view", async () => {
    expect(columns.findIndex((column) => column.name === "Backlog")).toBe(1);
    transitionsAre([transition("21", "Backlog", { to: "todo" })]);
    written(jiraCard, { nativeStatus: { id: "2", name: "Backlog" } });
    const view = await render();
    await moveTo(view, jiraCard, "Backlog");
    expect(world.setStatus).toHaveBeenCalled();
    expect(world.scrolledTo).toEqual([]);
    expect(world.marked).toEqual([refKey(jiraCard)]);
  });

  it("starts its Undo toast's time only once the board has stopped scrolling", async () => {
    inReview();
    const view = await render();
    await moveTo(view, jiraCard, "In Review");
    const toast = world.toasts.at(-1)!;
    expect(toast.undo?.label).toBe("Undo");
    let started = false;
    void toast.holdUntil?.then(() => {
      started = true;
    });
    await flush();
    expect(started).toBe(false);

    await act(async () => {
      for (const listener of world.scrollEnd) listener();
    });
    await flush();
    expect(started).toBe(true);
    expect(world.scrollEnd.size).toBe(0);
  });

  it("does not hold a toast when the board did not scroll", async () => {
    transitionsAre([transition("21", "Backlog", { to: "todo" })]);
    written(jiraCard, { nativeStatus: { id: "2", name: "Backlog" } });
    const view = await render();
    await moveTo(view, jiraCard, "Backlog");
    expect(world.toasts.at(-1)?.undo).toBeDefined();
    expect(world.toasts.at(-1)?.holdUntil).toBeUndefined();
  });

  it("scrolls for a keyboard drop, but not for a pointer drop", async () => {
    inReview();
    await render();
    await drop(jiraCard, "In Review");
    expect(world.scrolledTo).toEqual([]);
    expect(world.marked).toEqual([]);
    await render();
    await drop(jiraCard, "In Review", "keydown");
    expect(world.scrolledTo).toContain("In Review");
  });

  it("offers Show beside Undo, and Show scrolls to the card's column", async () => {
    inReview();
    await render();
    await drop(jiraCard, "In Review");
    const toast = world.toasts.at(-1)!;
    expect(toast.title).toBe("PROJ-1: In Review");
    expect(toast.undo?.label).toBe("Undo");
    expect(toast.data?.secondaryActionProps?.children).toBe("Show");
    await act(async () => toast.data!.secondaryActionProps!.onClick());
    expect(world.scrolledTo).toEqual(["In Review"]);
    expect(world.marked).toEqual([refKey(jiraCard)]);
  });

  const refusedOnceScrolled = async (refused: Settled) => {
    let answer!: (result: Settled) => void;
    world.setStatus.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const view = await render();
    await moveTo(view, jiraCard, "In Review");
    expect(world.scrolledTo).toEqual(["In Review"]);
    world.scrolledTo = [];
    world.marked = [];
    world.boardScroll = 900;
    await act(async () => answer(refused));
    await flush();
    return view;
  };

  it("returns to the card's own column and marks it once when the write is refused", async () => {
    transitionsAre([transition("31", "In Review")]);
    const view = await refusedOnceScrolled({
      _tag: "Failure",
      cause: Cause.fail(
        new WorkError({ reason: "invalid_request", message: "A comment is required for On Hold." }),
      ),
    });
    expect(placement(view)[refKey(jiraCard)]).toBe("To Do");
    expect(world.toasts.at(-1)).toEqual(
      expect.objectContaining({ type: "error", description: "A comment is required for On Hold." }),
    );
    expect(world.scrolledTo).toEqual(["To Do"]);
    expect(world.marked).toEqual([refKey(jiraCard)]);
  });

  it("returns to the card's own column when no transition reaches the target after it scrolled", async () => {
    let read!: (result: Settled) => void;
    world.readDetail.mockReturnValue(new Promise((resolve) => (read = resolve)));
    const view = await render();
    await moveTo(view, jiraCard, "In Review");
    expect(world.scrolledTo).toEqual(["In Review"]);
    world.scrolledTo = [];
    world.boardScroll = 900;
    await act(async () =>
      read({
        _tag: "Success",
        value: { transitions: [transition("21", "Backlog", { to: "todo" })] },
      }),
    );
    await flush();
    expect(world.setStatus).not.toHaveBeenCalled();
    expect(placement(view)[refKey(jiraCard)]).toBe("To Do");
    expect(world.toasts.at(-1)?.description).toBe(
      "No Jira transition reaches In Review from here.",
    );
    expect(world.scrolledTo).toEqual(["To Do"]);
    expect(world.marked).toEqual([refKey(jiraCard)]);
  });

  it("does not scroll or mark when a dragged card's write fails", async () => {
    transitionsAre([transition("31", "In Review")]);
    world.setStatus.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new WorkError({ reason: "invalid_request", message: "No." })),
    });
    await render();
    await drop(jiraCard, "In Review");
    expect(world.scrolledTo).toEqual([]);
    expect(world.marked).toEqual([]);
  });

  it("scrolls back to the column an Undo returns the card to", async () => {
    inReview();
    const view = await render();
    await moveTo(view, jiraCard, "In Review");
    const undo = world.toasts.at(-1)!.undo!;
    world.scrolledTo = [];
    world.marked = [];
    world.boardScroll = 900;
    transitionsAre([transition("11", "To Do", { to: "todo" })]);
    await act(async () => {
      await undo.run();
    });
    await flush();
    expect(world.setStatus).toHaveBeenLastCalledWith({
      environmentId,
      input: expect.objectContaining({ transitionId: "11" }),
    });
    expect(world.scrolledTo).toEqual(["To Do"]);
    expect(world.marked).toEqual([refKey(jiraCard)]);
  });
});

describe("an item just created", () => {
  const last = columns.at(-1)!;
  const createdCard: WorkBoardEntry = {
    source: source(tasks, "markdown"),
    item: item(tasks, "fd-9", { status: last.status }),
  };

  it("is revealed clear of its open panel once its card is on the board, and only once", async () => {
    world.panelLeft = 400;
    const view = await render(true, [jiraCard]);
    await act(async () => view.update(board(true, [jiraCard], refKey(createdCard))));
    expect(world.scrolledTo).toEqual([]);

    await act(async () => view.update(board(true, [jiraCard, createdCard], refKey(createdCard))));
    expect(placement(view)[refKey(createdCard)]).toBe(last.name);
    expect(world.scrolledTo).toEqual([last.name]);
    const shown = columnNode(last.key).getBoundingClientRect();
    expect(shown.left).toBeGreaterThanOrEqual(0);
    expect(shown.right).toBeLessThanOrEqual(400);
    expect(world.marked).toEqual([refKey(createdCard)]);

    await act(async () => view.update(board(true, [createdCard, jiraCard], refKey(createdCard))));
    expect(world.scrolledTo).toEqual([last.name]);
    expect(world.marked).toEqual([refKey(createdCard)]);
  });
});

describe("a search on the board", () => {
  const doneCard: WorkBoardEntry = {
    source: source(tasks, "markdown"),
    item: item(tasks, "fd-done", { status: "done", nativeStatus: { id: "done", name: "Done" } }),
  };
  const doneKey = columns.find((column) => column.closed)!.key;
  const searched = (
    entries: ReadonlyArray<WorkBoardEntry>,
    matchKey: string | undefined,
    openColumns: ReadonlySet<string> = new Set(),
    onToggleColumn: (column: WorkBoardColumn) => void = () => undefined,
  ) =>
    cloneElement(board(true, entries), {
      openColumns,
      onToggleColumn,
      ...(matchKey === undefined ? {} : { matchKey }),
    });
  const header = (view: ReactTestRenderer, key: string) =>
    view.root
      .find((node) => node.type === "section" && node.props["data-board-column"] === key)
      .find((node) => node.type === "button" && "aria-expanded" in node.props);

  it("shows the card of a done item it finds, in its unfolded column", async () => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(searched([doneCard], "fd-done"), { createNodeMock: nodeMock });
    });
    views.push(view);
    expect(placement(view)).toEqual({ [refKey(doneCard)]: "Done" });
    expect(header(view, doneKey).props["aria-expanded"]).toBe(true);
  });

  it("folds the column again once the search clears, unless the owner had opened it", async () => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(searched([doneCard], "fd-done"), { createNodeMock: nodeMock });
    });
    views.push(view);
    await act(async () => view.update(searched([doneCard], undefined)));
    expect(placement(view)).toEqual({});
    await act(async () => view.update(searched([doneCard], undefined, new Set([doneKey]))));
    expect(placement(view)).toEqual({ [refKey(doneCard)]: "Done" });
  });

  it("folds a column it unfolded when the owner asks, and opens it again", async () => {
    const toggled = vi.fn();
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(searched([doneCard], "fd-done", new Set(), toggled), {
        createNodeMock: nodeMock,
      });
    });
    views.push(view);
    await act(async () => header(view, doneKey).props.onClick());
    expect(placement(view)).toEqual({});
    await act(async () => header(view, doneKey).props.onClick());
    expect(placement(view)).toEqual({ [refKey(doneCard)]: "Done" });
    expect(toggled).not.toHaveBeenCalled();
  });
});

describe("an empty column", () => {
  const section = (view: ReactTestRenderer, name: string) =>
    view.root.find((node) => node.type === "section" && node.props["aria-label"] === name);
  const narrow = (view: ReactTestRenderer, name: string) =>
    section(view, name).props["data-narrow"] === true;

  it("narrows to its header and count, while a column holding cards shares the width", async () => {
    const view = await render(true, [jiraCard, taskCard]);
    const empty = section(view, "In Review");
    expect(narrow(view, "In Review")).toBe(true);
    expect(String(empty.props.className)).toContain("w-40");
    expect(String(empty.props.className)).not.toContain("flex-1");
    expect(textOf(empty)).toContain("0");

    const full = section(view, placement(view)[refKey(jiraCard)]);
    expect(full.props["data-narrow"]).toBeUndefined();
    expect(String(full.props.className)).toContain("flex-1");
    expect(String(full.props.className)).not.toContain("max-w-");
  });

  it("widens once a held card is over it, and narrows again once the card is let go", async () => {
    const view = await render(true, [jiraCard, taskCard]);
    const over = async (column: string | null) =>
      act(async () =>
        world.dnd!.onDragOver({
          active: { id: refKey(jiraCard) },
          over: column === null ? null : { id: keyOf(column) },
        }),
      );
    await act(async () => world.dnd!.onDragStart({ active: { id: refKey(jiraCard) } }));
    expect(narrow(view, "In Review")).toBe(true);

    await over("In Review");
    expect(narrow(view, "In Review")).toBe(false);
    expect(String(section(view, "In Review").props.className)).toContain("flex-1");
    // Another empty column the card was not over stays narrow.
    expect(narrow(view, "Refinement")).toBe(true);
    // It stays wide as the card leaves, so it never narrows out from under the pointer.
    await over(null);
    expect(narrow(view, "In Review")).toBe(false);

    await act(async () =>
      world.dnd!.onDragEnd({
        active: { id: refKey(jiraCard) },
        over: null,
        activatorEvent: { type: "pointerdown" },
      }),
    );
    expect(narrow(view, "In Review")).toBe(true);
  });
});

describe("a board with no open cards", () => {
  const closedCard = (key: string, status: "done" | "cancelled" = "done"): WorkBoardEntry => ({
    source: source(tasks, "markdown"),
    item: item(tasks, key, { status, nativeStatus: { id: status, name: "Done" } }),
  });
  const doneKey = columns.find((column) => column.status === "done")!.key;
  const folded = (entries: ReadonlyArray<WorkBoardEntry>, patch: Record<string, unknown> = {}) =>
    cloneElement(board(true, entries), { openColumns: new Set(), ...patch });
  const show = async (element: ReactElement) => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(element, { createNodeMock: nodeMock });
    });
    views.push(view);
    return view;
  };
  const column = (view: ReactTestRenderer, key: string) =>
    view.root.find((node) => node.type === "section" && node.props["data-board-column"] === key);
  const nothingOpen = (view: ReactTestRenderer) =>
    view.root.findAll((node) => node.type === "div" && node.props["data-nothing-open"] === true);

  it("counts a folded Done column's items beside its name, with + while more remain", async () => {
    const view = await show(folded([closedCard("fd-a"), closedCard("fd-b")]));
    const done = column(view, doneKey);
    expect(done.findByType("button").props["aria-expanded"]).toBe(false);
    expect(textOf(done)).toBe("Done2");

    await act(async () =>
      view.update(
        folded([closedCard("fd-a"), closedCard("fd-b")], {
          counts: { openMore: false, closedLoaded: true, closedMore: true },
        }),
      ),
    );
    expect(textOf(column(view, doneKey))).toBe("Done2+");
  });

  it("says Nothing open once, with New item, and keeps its open columns to drop on", async () => {
    const onNewItem = vi.fn();
    const view = await show(folded([closedCard("fd-a")], { onNewItem }));
    const [line] = nothingOpen(view);
    expect(nothingOpen(view)).toHaveLength(1);
    expect(textOf(line!)).toContain("Nothing open");
    await act(async () => line!.findByType("button").props.onClick());
    expect(onNewItem).toHaveBeenCalledOnce();
    const open = columns.filter((shown) => !shown.closed);
    for (const shown of open) expect(column(view, shown.key).props["data-narrow"]).toBe(true);
  });

  it("offers no New item where this connection cannot create", async () => {
    const view = await show(folded([closedCard("fd-a")]));
    expect(nothingOpen(view)[0]!.findAllByType("button")).toEqual([]);
  });

  it("says nothing while a card is open, a search is on, or more open items are unread", async () => {
    expect(nothingOpen(await show(folded([closedCard("fd-a"), taskCard])))).toEqual([]);
    expect(nothingOpen(await show(folded([closedCard("fd-a")], { matchKey: "q" })))).toEqual([]);
    expect(
      nothingOpen(
        await show(
          folded([], { counts: { openMore: true, closedLoaded: true, closedMore: false } }),
        ),
      ),
    ).toEqual([]);
  });

  it("says nothing while a source's open read has failed, as its open items were never read", async () => {
    const failed = { openMore: false, openFailed: true, closedLoaded: true, closedMore: false };
    const view = await show(folded([closedCard("fd-a")], { counts: failed }));
    expect(nothingOpen(view)).toEqual([]);
    const open = columns.filter((shown) => !shown.closed);
    for (const shown of open) expect(column(view, shown.key).props["data-narrow"]).toBe(true);
  });
});

describe("Load more on the board", () => {
  const doneCard: WorkBoardEntry = {
    source: source(tasks, "markdown"),
    item: item(tasks, "fd-done", { status: "done", nativeStatus: { id: "done", name: "Done" } }),
  };
  const withLoadMore = (entries: ReadonlyArray<WorkBoardEntry>) =>
    cloneElement(board(true, entries), {
      loadMore: {
        open: <button data-load-more="open">Load more open items</button>,
        closed: <button data-load-more="closed">Load more done items</button>,
      },
    });
  const columnOf = (view: ReactTestRenderer, which: string) => {
    let node: ReactTestInstance | null = view.root.find(
      (candidate) => candidate.props["data-load-more"] === which,
    );
    while (node !== null && node.props["data-board-column"] === undefined) node = node.parent;
    return node?.props["aria-label"];
  };

  it("shows at the foot of the column it fills: open items' first column with cards, done items' Done", async () => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(withLoadMore([taskCard, doneCard]), { createNodeMock: nodeMock });
    });
    views.push(view);
    expect(columnOf(view, "open")).toBe(placement(view)[refKey(taskCard)]);
    expect(columnOf(view, "closed")).toBe("Done");
    // Last in its column, under the cards.
    const list = view.root.find((node) => node.props["data-load-more"] === "closed").parent!;
    expect((list.children.at(-1) as ReactTestInstance).props["data-load-more"]).toBe("closed");
  });

  it("shows done items' under the open columns while a search keeps every closed column folded", async () => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(cloneElement(withLoadMore([taskCard]), { openColumns: new Set() }), {
        createNodeMock: nodeMock,
      });
    });
    views.push(view);
    const open = placement(view)[refKey(taskCard)];
    expect(columnOf(view, "open")).toBe(open);
    expect(columnOf(view, "closed")).toBeDefined();
    expect(columns.find((column) => column.name === columnOf(view, "closed"))?.closed).toBe(false);
  });

  it("keeps the column it sits in wide, though it holds no card", async () => {
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(withLoadMore([]), { createNodeMock: nodeMock });
    });
    views.push(view);
    const column = view.root.find(
      (node) => node.type === "section" && node.props["aria-label"] === columnOf(view, "open"),
    );
    expect(column.props["data-narrow"]).toBeUndefined();
  });
});

describe("workBoardKeyStep", () => {
  it("walks a column with Up, Down, Home and End, and stops at its ends", () => {
    expect(workBoardKeyStep("ArrowDown", [3], 0, 0)).toEqual({ column: 0, index: 1 });
    expect(workBoardKeyStep("ArrowUp", [3], 0, 1)).toEqual({ column: 0, index: 0 });
    expect(workBoardKeyStep("End", [3], 0, 0)).toEqual({ column: 0, index: 2 });
    expect(workBoardKeyStep("Home", [3], 0, 2)).toEqual({ column: 0, index: 0 });
    expect(workBoardKeyStep("ArrowDown", [3], 0, 2)).toBeNull();
    expect(workBoardKeyStep("ArrowUp", [3], 0, 0)).toBeNull();
  });

  it("goes sideways to the same place, or the last card, of the next column holding any", () => {
    expect(workBoardKeyStep("ArrowRight", [4, 0, 2], 0, 1)).toEqual({ column: 2, index: 1 });
    expect(workBoardKeyStep("ArrowRight", [4, 0, 2], 0, 3)).toEqual({ column: 2, index: 1 });
    expect(workBoardKeyStep("ArrowLeft", [4, 0, 2], 2, 0)).toEqual({ column: 0, index: 0 });
    expect(workBoardKeyStep("ArrowRight", [4, 0, 2], 2, 0)).toBeNull();
    expect(workBoardKeyStep("ArrowLeft", [4, 0, 2], 0, 0)).toBeNull();
  });

  it("ignores other keys", () => {
    expect(workBoardKeyStep("Enter", [3], 0, 0)).toBeNull();
  });
});
