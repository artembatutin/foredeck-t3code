import { describe, expect, it, vi } from "@effect/vitest";
import {
  WorkError,
  WorkItemId,
  type WorkItemSummary,
  type WorkSetStatusInput,
  type WorkSource,
  WorkSourceId,
  type WorkTransition,
  type WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";

import {
  runWorkBoardMove,
  workBoardColumnOf,
  workBoardColumns,
  workBoardLayout,
  WORK_BOARD_OTHER_KEY,
  workBoardReachable,
  workBoardUnreachable,
  workBoardWorkflow,
  workMoveWantsComment,
} from "./board.ts";
import { readWorkListPreferences, writeWorkListPreferences } from "./model.ts";

const jira = WorkSourceId.make("11111111-1111-4111-8111-111111111111");
const tasks = WorkSourceId.make("22222222-2222-4222-8222-222222222222");

const jiraWorkflow: ReadonlyArray<WorkWorkflowStatus> = [
  { id: "1", name: "To Do", status: "todo" },
  { id: "3", name: "In Progress", status: "in_progress" },
  { id: "4", name: "In Review", status: "in_progress" },
  { id: "5", name: "Done", status: "done" },
];
const markdownWorkflow: ReadonlyArray<WorkWorkflowStatus> = [
  { id: "todo", name: "To do", status: "todo" },
  { id: "in_progress", name: "In progress", status: "in_progress" },
  { id: "done", name: "Done", status: "done" },
  { id: "cancelled", name: "Cancelled", status: "cancelled" },
];

const capabilities = (transitions: boolean): WorkSource["capabilities"] => ({
  create: true,
  statuses: transitions ? [] : ["todo", "in_progress", "done", "cancelled"],
  fields: [],
  comments: "add",
  transitions,
  people: transitions,
});

const item = (
  sourceId: WorkSourceId,
  itemId: string,
  patch: Partial<WorkItemSummary> = {},
): WorkItemSummary => ({
  ref: { sourceId, itemId: WorkItemId.make(itemId) },
  kind: sourceId === jira ? "jira" : "markdown",
  key: itemId,
  title: itemId,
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
  ...patch,
});

const transition = (
  id: string,
  toName: string,
  patch: Partial<WorkTransition> = {},
): WorkTransition => ({
  id,
  name: `Move to ${toName}`,
  to: "in_progress",
  toName,
  requiresFields: false,
  ...patch,
});

const success = <A>(value: A) => ({ _tag: "Success" as const, value });
const columns = workBoardColumns([
  { sourceId: jira, statuses: jiraWorkflow },
  { sourceId: tasks, statuses: markdownWorkflow },
]);
const columnNamed = (name: string) => columns.find((column) => column.name === name)!;

describe("workBoardColumns", () => {
  it("draws a status two sources share once, in workflow order", () => {
    expect(columns.map((column) => column.name)).toEqual([
      "To Do",
      "In Progress",
      "In Review",
      "Done",
      "Cancelled",
    ]);
    expect([...columnNamed("To Do").statuses.keys()]).toEqual([jira, tasks]);
    expect([...columnNamed("In Review").statuses.keys()]).toEqual([jira]);
    expect(columns.map((column) => column.closed)).toEqual([false, false, false, true, true]);
  });

  it("puts a status only a later source has after the one it follows there", () => {
    const later = workBoardColumns([
      { sourceId: tasks, statuses: markdownWorkflow },
      { sourceId: jira, statuses: jiraWorkflow },
    ]);
    expect(later.map((column) => column.name)).toEqual([
      "To do",
      "In progress",
      "In Review",
      "Done",
      "Cancelled",
    ]);
  });

  it("draws a Markdown source's statuses in its editor's order, a status added last last", () => {
    const editorOrder: ReadonlyArray<WorkWorkflowStatus> = [
      ...markdownWorkflow,
      { id: "in_review", name: "In review", status: "in_progress" },
      { id: "triage", name: "Triage", status: "todo" },
    ];
    const layout = workBoardLayout(
      workBoardColumns([{ sourceId: tasks, statuses: editorOrder }]),
      [item(tasks, "fd-1", { nativeStatus: { id: "in_review", name: "In review" } })],
      (entry) => entry,
    );
    expect(layout.map(({ column }) => column.name)).toEqual(editorOrder.map(({ name }) => name));
    expect(layout.find(({ entries }) => entries.length > 0)?.column.name).toBe("In review");
  });

  it("merges a tracker after a Markdown source listed out of Work order by Work status", () => {
    const merged = workBoardColumns([
      {
        sourceId: tasks,
        statuses: [
          ...markdownWorkflow,
          { id: "in_review", name: "In review", status: "in_progress" },
        ],
      },
      {
        sourceId: jira,
        statuses: [
          { id: "1", name: "Backlog", status: "todo" },
          { id: "2", name: "In dev", status: "in_progress" },
          { id: "3", name: "Closed", status: "done" },
        ],
      },
    ]);
    expect(merged.map((column) => column.name)).toEqual([
      "To do",
      "Backlog",
      "In progress",
      "In dev",
      "Done",
      "Closed",
      "Cancelled",
      "In review",
    ]);
  });

  it("gives an item no column has its own column before those of a later Work status", () => {
    const layout = workBoardLayout(
      workBoardColumns([
        {
          sourceId: tasks,
          statuses: [
            markdownWorkflow[0]!,
            markdownWorkflow[2]!,
            markdownWorkflow[3]!,
            { id: "blocked", name: "Blocked", status: "todo" },
          ],
        },
      ]),
      [item(jira, "PROJ-1", { status: "in_progress" })],
      (entry) => entry,
    );
    expect(layout.map(({ column }) => column.name)).toEqual([
      "To do",
      "In progress",
      "Done",
      "Cancelled",
      "Blocked",
    ]);
  });

  it("keeps two statuses of one name apart when they count as different Work statuses", () => {
    const split = workBoardColumns([
      { sourceId: jira, statuses: [{ id: "9", name: "Closed", status: "done" }] },
      { sourceId: tasks, statuses: [{ id: "8", name: "Closed", status: "cancelled" }] },
    ]);
    expect(split.map((column) => column.status)).toEqual(["done", "cancelled"]);
  });

  it("shows four columns, one per Work status, for a server without workflows", () => {
    const github: WorkSource["capabilities"] = {
      ...capabilities(false),
      statuses: ["todo", "done", "cancelled"],
    };
    const fallback = workBoardColumns(
      [{ sourceId: tasks, statuses: workBoardWorkflow({ capabilities: github }, null) }],
      { workStatusColumns: true },
    );
    expect(fallback.map((column) => column.status)).toEqual([
      "todo",
      "in_progress",
      "done",
      "cancelled",
    ]);
    // GitHub has no in-progress status, so its cards cannot go there.
    expect(fallback[1]!.statuses.has(tasks)).toBe(false);
    expect(fallback[0]!.statuses.has(tasks)).toBe(true);
  });
});

describe("workBoardColumnOf", () => {
  it("places a tracker item by its own status and other items by their Work status", () => {
    const review = item(jira, "PROJ-1", {
      status: "in_progress",
      nativeStatus: { id: "4", name: "In Review" },
    });
    expect(workBoardColumnOf(columns, review)?.name).toBe("In Review");
    expect(workBoardColumnOf(columns, item(tasks, "fd-1", { status: "done" }))?.name).toBe("Done");
  });
});

describe("workBoardLayout", () => {
  const card = item(tasks, "fd-1");
  const layout = (pending: Parameters<typeof workBoardLayout>[3], shown = card) =>
    workBoardLayout(columns, [shown], (entry) => entry, pending)
      .filter(({ entries }) => entries.length > 0)
      .map(({ column }) => column.name);

  it("puts To do cards that wait on an open item after those that can start", () => {
    const cards = [
      item(tasks, "waits-1", { blocked: true, blockedBy: [WorkItemId.make("x")] }),
      item(tasks, "ready-1"),
      item(tasks, "busy-waits", { status: "in_progress", blocked: true }),
      item(tasks, "waits-2", { blocked: true }),
      item(tasks, "busy-ready", { status: "in_progress" }),
      item(tasks, "ready-2"),
    ];
    const byColumn = Object.fromEntries(
      workBoardLayout(columns, cards, (entry) => entry).map(({ column, entries }) => [
        column.name,
        entries.map((entry) => entry.key),
      ]),
    );
    expect(byColumn["To Do"]).toEqual(["ready-1", "ready-2", "waits-1", "waits-2"]);
    expect(byColumn["In Progress"]).toEqual(["busy-waits", "busy-ready"]);
  });

  it("shows a card being moved in the column it was dropped on", () => {
    const pending = new Map([
      [
        "22222222-2222-4222-8222-222222222222:fd-1",
        { columnKey: columnNamed("Done").key, revision: "r1" },
      ],
    ]);
    expect(layout(pending)).toEqual(["Done"]);
  });

  it("puts the card back once its move is dropped, and follows a newer read", () => {
    expect(layout(new Map())).toEqual(["To Do"]);
    const pending = new Map([
      [
        "22222222-2222-4222-8222-222222222222:fd-1",
        { columnKey: columnNamed("Done").key, revision: "r1" },
      ],
    ]);
    expect(layout(pending, { ...card, status: "in_progress", revision: "r2" })).toEqual([
      "In Progress",
    ]);
  });

  it("gives an item no column has a column of its own", () => {
    expect(layout(new Map(), { ...card, status: "unknown" })).toEqual(["Unknown"]);
  });
});

describe("the columns a source's settings choose", () => {
  const trackerWorkflow: ReadonlyArray<WorkWorkflowStatus> = [
    { id: "10", name: "Backlog", status: "todo" },
    { id: "11", name: "Selected", status: "todo" },
    { id: "12", name: "In Progress", status: "in_progress" },
    { id: "13", name: "In Review", status: "in_progress" },
    { id: "14", name: "Ready for QA", status: "in_progress" },
    { id: "15", name: "Blocked", status: "in_progress" },
    { id: "16", name: "Done", status: "done" },
    { id: "17", name: "Won't Do", status: "cancelled" },
  ];
  const names = trackerWorkflow.map((status) => status.name);
  const inStatus = (itemId: string, id: string) => {
    const status = trackerWorkflow.find((one) => one.id === id)!;
    return item(jira, itemId, {
      status: status.status,
      nativeStatus: { id: status.id, name: status.name },
    });
  };
  const board = (
    shown: ReadonlyArray<string> | null | undefined,
    entries: ReadonlyArray<WorkItemSummary> = [],
  ) =>
    workBoardLayout(
      workBoardColumns([{ sourceId: jira, statuses: trackerWorkflow, shown }]),
      entries,
      (entry) => entry,
    ).map(({ column, entries: held }) => ({
      name: column.name,
      held: held.map((entry) => entry.key),
    }));

  it("shows every status as a column, empty ones too, while no choice is saved", () => {
    for (const shown of [undefined, null]) {
      const columns = workBoardColumns([{ sourceId: jira, statuses: trackerWorkflow, shown }]);
      expect(columns.every((column) => column.shown)).toBe(true);
      expect(board(shown).map((column) => column.name)).toEqual(names);
    }
  });

  it("shows exactly the statuses chosen, in the order chosen, an empty one included", () => {
    const shown = board(["16", "10", "13"], [inStatus("A-1", "10")]);
    expect(shown).toEqual([
      { name: "Done", held: [] },
      { name: "Backlog", held: ["A-1"] },
      { name: "In Review", held: [] },
    ]);
  });

  it("keeps the chosen order where a status of another kind comes first", () => {
    const shown = board(["13", "11", "12"], [inStatus("A-1", "10"), inStatus("A-2", "14")]);
    expect(shown).toEqual([
      { name: "In Review", held: [] },
      { name: "Selected", held: ["A-1"] },
      { name: "In Progress", held: ["A-2"] },
    ]);
  });

  it("puts an item of an unchecked status in the nearest checked column of its Work status", () => {
    const shown = board(
      ["10", "12", "15", "16"],
      [inStatus("A-1", "13"), inStatus("A-2", "14"), inStatus("A-3", "11")],
    );
    expect(shown).toEqual([
      { name: "Backlog", held: ["A-3"] },
      { name: "In Progress", held: ["A-1"] },
      { name: "Blocked", held: ["A-2"] },
      { name: "Done", held: [] },
    ]);
  });

  it("folds items no checked column of their Work status holds into Other statuses", () => {
    const layout = workBoardLayout(
      workBoardColumns([{ sourceId: jira, statuses: trackerWorkflow, shown: ["12"] }]),
      [inStatus("A-1", "10"), inStatus("A-2", "17"), inStatus("A-3", "13")],
      (entry) => entry,
    );
    expect(layout.map(({ column }) => column.name)).toEqual(["In Progress", "Other statuses"]);
    const other = layout[1]!;
    expect(other.column).toMatchObject({ key: WORK_BOARD_OTHER_KEY, closed: true, other: true });
    expect(other.column.statuses.size).toBe(0);
    expect(other.entries.map((entry) => entry.key)).toEqual(["A-1", "A-2"]);
    expect(layout[0]!.entries.map((entry) => entry.key)).toEqual(["A-3"]);
  });

  it("shows a column two sources share when either checks it", () => {
    const columns = workBoardColumns([
      { sourceId: jira, statuses: jiraWorkflow, shown: ["3"] },
      { sourceId: tasks, statuses: markdownWorkflow, shown: ["todo", "in_progress"] },
    ]);
    expect(columns.filter((column) => column.shown).map((column) => column.name)).toEqual([
      "To Do",
      "In Progress",
    ]);
  });
});

describe("workBoardReachable", () => {
  const names = (reached: ReadonlyArray<{ readonly name: string }>) =>
    reached.map((column) => column.name);

  it("lists, in board order, the source's columns a usable transition leads to", () => {
    const reached = workBoardReachable(
      columns,
      jira,
      [
        transition("51", "Done", { to: "done" }),
        transition("41", "In Review"),
        transition("61", "Elsewhere"),
      ],
      columnNamed("To Do"),
    );
    expect(names(reached)).toEqual(["In Review", "Done"]);
  });

  it("leaves out the column the item is in and those only a transition with fields reaches", () => {
    const reached = workBoardReachable(
      columns,
      jira,
      [
        transition("11", "To Do", { to: "todo" }),
        transition("51", "Done", { to: "done", requiresFields: true }),
        transition("31", "In Progress"),
      ],
      columnNamed("To Do"),
    );
    expect(names(reached)).toEqual(["In Progress"]);
  });
});

describe("workBoardUnreachable", () => {
  const transitions = [
    transition("31", "In Progress"),
    transition("51", "Done", { to: "done", requiresFields: true }),
  ];

  it("holds for a column no transition leads to", () => {
    expect(workBoardUnreachable(columnNamed("In Review"), jira, transitions)).toBe(true);
  });

  it("does not hold for a column a transition leads to, even one that needs fields", () => {
    expect(workBoardUnreachable(columnNamed("In Progress"), jira, transitions)).toBe(false);
    expect(workBoardUnreachable(columnNamed("Done"), jira, transitions)).toBe(false);
  });

  it("does not hold for a column the source has no status in", () => {
    expect(workBoardUnreachable(columnNamed("Cancelled"), jira, transitions)).toBe(false);
  });
});

describe("runWorkBoardMove", () => {
  const jiraCard = item(jira, "PROJ-1", { nativeStatus: { id: "1", name: "To Do" } });
  const move = (input: {
    readonly card: WorkItemSummary;
    readonly to: string;
    readonly transitions?: ReadonlyArray<WorkTransition>;
    readonly write?: () => Promise<
      { _tag: "Success"; value: WorkItemSummary } | { _tag: "Failure"; cause: Cause.Cause<unknown> }
    >;
  }) => {
    const setStatus = vi.fn(
      (_: WorkSetStatusInput) => input.write?.() ?? Promise.resolve(success(input.card)),
    );
    const loadTransitions = vi.fn(() => Promise.resolve(success(input.transitions ?? [])));
    const result = runWorkBoardMove({
      item: input.card,
      source: { capabilities: capabilities(input.card.ref.sourceId === jira) },
      from: workBoardColumnOf(columns, input.card),
      column: columnNamed(input.to),
      releaseId: "release-1",
      loadTransitions,
      setStatus,
    });
    return { result, setStatus, loadTransitions };
  };

  it("sends the transition that leads to a tracker's column", async () => {
    const { result, setStatus } = move({
      card: jiraCard,
      to: "In Review",
      transitions: [transition("21", "In Progress"), transition("31", "In Review")],
    });
    expect((await result)._tag).toBe("written");
    expect(setStatus).toHaveBeenCalledWith({
      ref: jiraCard.ref,
      transitionId: "31",
      expectedRevision: "r1",
      releaseId: "release-1",
    });
  });

  it("sends the Work status for a source without transitions", async () => {
    const card = item(tasks, "fd-1");
    const { result, setStatus, loadTransitions } = move({ card, to: "Done" });
    expect((await result)._tag).toBe("written");
    expect(loadTransitions).not.toHaveBeenCalled();
    expect(setStatus).toHaveBeenCalledWith({
      ref: card.ref,
      status: "done",
      expectedRevision: "r1",
      releaseId: "release-1",
    });
  });

  it("refuses a column no transition leads to, writing nothing, with the transitions read", async () => {
    const transitions = [transition("21", "In Progress")];
    const { result, setStatus } = move({ card: jiraCard, to: "Done", transitions });
    expect(await result).toEqual({ _tag: "refused", reason: "no-transition", transitions });
    expect(setStatus).not.toHaveBeenCalled();
  });

  it("refuses a transition that needs fields, writing nothing", async () => {
    const needsFields = transition("41", "Done", { to: "done", requiresFields: true });
    const { result, setStatus } = move({ card: jiraCard, to: "Done", transitions: [needsFields] });
    expect(await result).toEqual({
      _tag: "refused",
      reason: "needs-fields",
      transition: needsFields,
    });
    expect(setStatus).not.toHaveBeenCalled();
  });

  it("leaves the choice to the owner when several transitions lead there", async () => {
    const both = [transition("31", "In Review"), transition("32", "in review")];
    const { result, setStatus } = move({ card: jiraCard, to: "In Review", transitions: both });
    expect(await result).toEqual({ _tag: "choose", candidates: both });
    expect(setStatus).not.toHaveBeenCalled();
  });

  it("refuses a column the card's source does not have", async () => {
    const { result, setStatus } = move({ card: item(tasks, "fd-1"), to: "In Review" });
    expect(await result).toEqual({ _tag: "refused", reason: "not-in-workflow" });
    expect(setStatus).not.toHaveBeenCalled();
  });

  it("reports a failed write", async () => {
    const { result } = move({
      card: item(tasks, "fd-1"),
      to: "Done",
      write: () =>
        Promise.resolve({
          _tag: "Failure",
          cause: Cause.fail(new WorkError({ reason: "unavailable", message: "Disk is full." })),
        }),
    });
    expect(await result).toMatchObject({
      _tag: "written",
      outcome: { _tag: "failed", message: "Disk is full." },
    });
  });

  describe("on a Markdown source with a status of its own", () => {
    const reviewWorkflow: ReadonlyArray<WorkWorkflowStatus> = [
      markdownWorkflow[0]!,
      markdownWorkflow[1]!,
      { id: "in_review", name: "In review", status: "in_progress" },
      markdownWorkflow[2]!,
      markdownWorkflow[3]!,
    ];
    const reviewColumns = workBoardColumns([{ sourceId: tasks, statuses: reviewWorkflow }]);
    const toTransition = (status: WorkWorkflowStatus): WorkTransition => ({
      id: status.id,
      name: status.name,
      to: status.status as WorkTransition["to"],
      toName: status.name,
      requiresFields: false,
    });
    const drop = (card: WorkItemSummary, to: string) => {
      const setStatus = vi.fn((_: WorkSetStatusInput) => Promise.resolve(success(card)));
      const result = runWorkBoardMove({
        item: card,
        source: { capabilities: capabilities(true) },
        from: workBoardColumnOf(reviewColumns, card),
        column: reviewColumns.find((column) => column.name === to)!,
        releaseId: "release-1",
        loadTransitions: () =>
          Promise.resolve(
            success(
              reviewWorkflow
                .filter((status) => status.id !== (card.nativeStatus?.id ?? card.status))
                .map(toTransition),
            ),
          ),
        setStatus,
      });
      return { result, setStatus };
    };

    it("keeps a built-in card in its own column when a status of the same Work status comes first", async () => {
      const triageFirst: ReadonlyArray<WorkWorkflowStatus> = [
        { id: "triage", name: "Triage", status: "todo" },
        ...reviewWorkflow,
      ];
      const triageColumns = workBoardColumns([{ sourceId: tasks, statuses: triageFirst }]);
      expect(triageColumns.map((column) => column.name)).toEqual([
        "Triage",
        "To do",
        "In progress",
        "In review",
        "Done",
        "Cancelled",
      ]);
      const todo = item(tasks, "fd-1");
      expect(workBoardColumnOf(triageColumns, todo)?.name).toBe("To do");
      const triaged = item(tasks, "fd-2", { nativeStatus: { id: "triage", name: "Triage" } });
      expect(workBoardColumnOf(triageColumns, triaged)?.name).toBe("Triage");

      // A To do card dropped on To do stays; on Triage it moves by the triage transition.
      const setStatus = vi.fn((_: WorkSetStatusInput) => Promise.resolve(success(todo)));
      const run = (to: string) =>
        runWorkBoardMove({
          item: todo,
          source: { capabilities: capabilities(true) },
          from: workBoardColumnOf(triageColumns, todo),
          column: triageColumns.find((column) => column.name === to)!,
          releaseId: "release-1",
          loadTransitions: () =>
            Promise.resolve(
              success(triageFirst.filter((status) => status.id !== "todo").map(toTransition)),
            ),
          setStatus,
        });
      expect(await run("To do")).toEqual({ _tag: "stay" });
      expect(setStatus).not.toHaveBeenCalled();
      expect((await run("Triage"))._tag).toBe("written");
      expect(setStatus).toHaveBeenCalledWith(expect.objectContaining({ transitionId: "triage" }));

      const inReviewFirst = workBoardColumns([
        {
          sourceId: tasks,
          statuses: [
            markdownWorkflow[0]!,
            { id: "in_review", name: "In review", status: "in_progress" },
            markdownWorkflow[1]!,
            markdownWorkflow[2]!,
            markdownWorkflow[3]!,
          ],
        },
      ]);
      const started = item(tasks, "fd-3", { status: "in_progress" });
      expect(workBoardColumnOf(inReviewFirst, started)?.name).toBe("In progress");
    });

    it("sits a card in its own status's column and moves it there and back", async () => {
      const reviewed = item(tasks, "fd-1", {
        status: "in_progress",
        nativeStatus: { id: "in_review", name: "In review" },
      });
      expect(workBoardColumnOf(reviewColumns, reviewed)?.name).toBe("In review");
      const into = drop(item(tasks, "fd-1"), "In review");
      expect((await into.result)._tag).toBe("written");
      expect(into.setStatus).toHaveBeenCalledWith(
        expect.objectContaining({ transitionId: "in_review" }),
      );
      // In progress and In review both count as in progress; the column's own name decides.
      const started = drop(item(tasks, "fd-2"), "In progress");
      expect((await started.result)._tag).toBe("written");
      expect(started.setStatus).toHaveBeenCalledWith(
        expect.objectContaining({ transitionId: "in_progress" }),
      );
      const back = drop(reviewed, "In progress");
      expect((await back.result)._tag).toBe("written");
      expect(back.setStatus).toHaveBeenCalledWith(
        expect.objectContaining({ transitionId: "in_progress" }),
      );
    });
  });

  it("does nothing for a drop on the card's own column", async () => {
    const { result, setStatus } = move({ card: item(tasks, "fd-1"), to: "To Do" });
    expect(await result).toEqual({ _tag: "stay" });
    expect(setStatus).not.toHaveBeenCalled();
  });
});

describe("the layout preference", () => {
  it("round-trips, and reads as unset from preferences stored before it", () => {
    const stored = writeWorkListPreferences({ assignedToMe: false, layout: "board" });
    expect(readWorkListPreferences(stored).layout).toBe("board");
    expect(readWorkListPreferences(JSON.stringify({ assignedToMe: true }))).toEqual({
      assignedToMe: true,
    });
  });
});

describe("workMoveWantsComment", () => {
  const transition = {
    id: "61",
    name: "Hold",
    to: "in_progress" as const,
    toName: "On Hold",
    requiresFields: true,
  };

  it("offers a comment when Jira's refusal asks for one", () => {
    expect(
      workMoveWantsComment({
        _tag: "failed",
        message: "Blocked or On Hold Reason is Required in the Comments.",
      }),
    ).toBe(true);
    expect(workMoveWantsComment({ _tag: "failed", message: "Add a comment first." })).toBe(true);
  });

  it("does not offer one for any other refusal", () => {
    expect(workMoveWantsComment({ _tag: "failed", message: "Fix Version is required." })).toBe(
      false,
    );
    expect(workMoveWantsComment({ _tag: "failed", message: "Commentary is closed." })).toBe(false);
  });

  it("offers one where a comment is the transition's only required field, and not otherwise", () => {
    expect(
      workMoveWantsComment({
        _tag: "needs-fields",
        transition: { ...transition, needsComment: true },
      }),
    ).toBe(true);
    expect(workMoveWantsComment({ _tag: "needs-fields", transition })).toBe(false);
  });
});
