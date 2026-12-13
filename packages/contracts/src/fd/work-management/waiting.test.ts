import { describe, expect, it } from "vite-plus/test";

import {
  type WorkHeldOutcome,
  workItemHeld,
  workItemWaiting,
  type WorkLinkThreadState,
  workLinkWaiting,
  workRunOutcome,
  type WorkWaitingKind,
} from "./waiting.ts";

type Row = readonly [
  thread: WorkLinkThreadState,
  run: string | null,
  origin?: "factory" | undefined,
];

const waiting = (status: string, rows: ReadonlyArray<Row>, held?: WorkHeldOutcome) =>
  workItemWaiting(
    { status, ...(held === undefined ? {} : { held: { outcome: held } }) },
    rows.map(([thread, run, origin]) => ({
      thread,
      run: run === null ? null : { status: run, at: "2026-11-28T10:00:00.000Z" },
      ...(origin === undefined ? {} : { origin }),
    })),
    (link) => link.thread,
  );

describe("workItemWaiting", () => {
  const cases: ReadonlyArray<
    readonly [name: string, status: string, rows: ReadonlyArray<Row>, WorkWaitingKind | null]
  > = [
    ["a todo nobody started", "todo", [], null],
    ["an item in progress no thread or delivery ever worked on", "in_progress", [], null],
    [
      "an item in progress whose thread settled",
      "in_progress",
      [["settled", "completed"]],
      "unattended",
    ],
    ["an item of a status this build cannot read", "unknown", [], null],
    ["a thread that never ran", "in_progress", [["idle", null]], null],
    ["a thread waiting on an answer", "in_progress", [["needs-input", "failed"]], "needs-input"],
    ["a running thread", "in_progress", [["working", "failed"]], null],
    ["a failed run", "in_progress", [["idle", "failed"]], "failed"],
    ["a cancelled run", "todo", [["idle", "cancelled"]], "stopped"],
    ["an interrupted run", "todo", [["idle", "interrupted"]], "stopped"],
    ["a rolled back run", "todo", [["idle", "rolled_back"]], "stopped"],
    ["a run status from a newer server", "todo", [["idle", "someday"]], "stopped"],
    ["a completed run", "todo", [["idle", "completed"]], "finished"],
    ["a finished item", "done", [["needs-input", "failed"]], null],
    ["a cancelled item", "cancelled", [["idle", "completed"]], null],
    [
      "an answer wanted while another thread runs",
      "todo",
      [
        ["working", null],
        ["needs-input", null],
      ],
      "needs-input",
    ],
    [
      "a new run beside an older failure",
      "todo",
      [
        ["idle", "failed"],
        ["working", "completed"],
      ],
      null,
    ],
    [
      "the most pressing of several idle threads",
      "todo",
      [
        ["idle", "completed"],
        ["idle", "cancelled"],
        ["idle", "failed"],
      ],
      "failed",
    ],
    ["a settled thread", "in_progress", [["settled", "failed"]], "unattended"],
    ["an archived thread", "in_progress", [["archived", "completed"]], "unattended"],
    ["a thread that is gone", "in_progress", [["missing", "completed"]], "unattended"],
    ["a settled thread of a todo", "todo", [["settled", "failed"]], null],
    ["Factory waiting on an answer", "in_progress", [["needs-input", null, "factory"]], null],
    ["Factory's failed run", "in_progress", [["idle", "failed", "factory"]], null],
    ["Factory's settled thread", "in_progress", [["settled", "failed", "factory"]], "unattended"],
    [
      "a plain thread beside Factory's",
      "in_progress",
      [
        ["working", null, "factory"],
        ["idle", "completed"],
      ],
      "finished",
    ],
  ];
  const heldCases: ReadonlyArray<
    readonly [
      name: string,
      status: string,
      rows: ReadonlyArray<Row>,
      WorkWaitingKind | null,
      held: WorkHeldOutcome,
    ]
  > = [
    ["a held result with no link left", "todo", [], "finished", "finished"],
    ["a held failure of an item in progress", "in_progress", [], "failed", "failed"],
    [
      "a held result behind a settled thread",
      "todo",
      [["settled", "completed"]],
      "stopped",
      "stopped",
    ],
    [
      "a held result behind Factory's idle thread",
      "todo",
      [["idle", null, "factory"]],
      "finished",
      "finished",
    ],
    ["a held result on a finished item", "done", [], null, "finished"],
    ["a held result on a cancelled item", "cancelled", [], null, "failed"],
    [
      "an open thread's own state beside a held result",
      "todo",
      [["idle", "failed"]],
      "failed",
      "finished",
    ],
    [
      "an answer wanted beside a held result",
      "todo",
      [["needs-input", null]],
      "needs-input",
      "finished",
    ],
    ["a running thread beside a held result", "todo", [["working", null]], null, "finished"],
  ];

  it.each(cases)("reads %s", (_name, status, rows, expected) => {
    expect(waiting(status, rows)).toBe(expected);
  });

  it.each(heldCases)("reads %s", (_name, status, rows, expected, held) => {
    expect(waiting(status, rows, held)).toBe(expected);
  });

  it("reads an item with no link list as one with no links", () => {
    expect(workItemWaiting({ status: "in_progress" }, undefined, () => "idle")).toBeNull();
    expect(workItemWaiting({ status: "todo" }, undefined, () => "idle")).toBeNull();
  });

  it("reads an item a thread worked on, its link since settled and unlisted, as unattended", () => {
    const worked = { status: "in_progress", worked: true };
    expect(workItemWaiting(worked, undefined, () => "idle")).toBe("unattended");
    expect(workItemWaiting(worked, [], () => "idle")).toBe("unattended");
    expect(workItemWaiting({ ...worked, status: "todo" }, undefined, () => "idle")).toBeNull();
    expect(workItemWaiting(worked, [{ run: null }], () => "working")).toBeNull();
  });
});

describe("workItemHeld", () => {
  it.each([
    ["todo", true, true],
    ["in_progress", true, true],
    ["unknown", true, true],
    ["todo", false, false],
    ["done", true, false],
    ["cancelled", true, false],
  ] as const)("reads a %s item with a held result %j as held %j", (status, held, expected) => {
    expect(workItemHeld({ status, ...(held ? { held: { outcome: "finished" } } : {}) })).toBe(
      expected,
    );
  });

  it("reads a run status this build does not know as stopped, never finished", () => {
    expect(["completed", "failed", "cancelled", "someday"].map(workRunOutcome)).toEqual([
      "finished",
      "failed",
      "stopped",
      "stopped",
    ]);
  });
});

describe("workLinkWaiting", () => {
  it("says which thread an item's wait is about", () => {
    expect(workLinkWaiting({ run: { status: "completed" } }, "idle")).toBe("finished");
    expect(workLinkWaiting({ run: { status: "completed" } }, "working")).toBe("working");
    expect(workLinkWaiting({ run: { status: "completed" } }, "settled")).toBeNull();
    expect(workLinkWaiting({ origin: "factory", run: { status: "failed" } }, "idle")).toBeNull();
  });
});
