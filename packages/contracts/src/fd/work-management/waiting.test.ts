import { describe, expect, it } from "vite-plus/test";

import {
  workItemWaiting,
  type WorkLinkThreadState,
  workLinkWaiting,
  type WorkWaitingKind,
} from "./waiting.ts";

type Row = readonly [
  thread: WorkLinkThreadState,
  run: string | null,
  origin?: "factory" | undefined,
];

const waiting = (status: string, rows: ReadonlyArray<Row>) =>
  workItemWaiting(
    { status },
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
    ["an item in progress with no thread", "in_progress", [], "unattended"],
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

  it.each(cases)("reads %s", (_name, status, rows, expected) => {
    expect(waiting(status, rows)).toBe(expected);
  });

  it("reads an item with no link list as one with no links", () => {
    expect(workItemWaiting({ status: "in_progress" }, undefined, () => "idle")).toBe("unattended");
    expect(workItemWaiting({ status: "todo" }, undefined, () => "idle")).toBeNull();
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
