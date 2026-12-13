import type { WorkStatus } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { workItemStatus, workStatusMark } from "./status.ts";

const workflow: ReadonlyArray<{ id: string; name: string; status: WorkStatus }> = [
  { id: "1", name: "In Draft", status: "todo" },
  { id: "2", name: "Open", status: "todo" },
  { id: "3", name: "In Progress", status: "in_progress" },
  { id: "4", name: "In Development", status: "in_progress" },
  { id: "5", name: "Code Complete", status: "in_progress" },
  { id: "6", name: "In Review", status: "in_progress" },
  { id: "7", name: "Ready for QA", status: "in_progress" },
  { id: "8", name: "Blocked", status: "in_progress" },
  { id: "9", name: "Closed", status: "done" },
  { id: "10", name: "Won't Do", status: "done" },
];

const markOf = (name: string) => {
  const step = workflow.find((status) => status.name === name)!;
  return workStatusMark({ status: step.status, name }, workflow);
};

describe("workStatusMark", () => {
  it("gives eight statuses of one workflow eight different marks", () => {
    const names = [
      "In Draft",
      "Open",
      "In Progress",
      "In Review",
      "Ready for QA",
      "Blocked",
      "Closed",
      "Won't Do",
    ];
    const marks = names.map(markOf);
    expect(marks).toEqual([
      "draft",
      "todo",
      "progress-quarter",
      "review",
      "testing",
      "blocked",
      "done",
      "cancelled",
    ]);
    expect(new Set(marks).size).toBe(names.length);
  });

  it("fills successive in-progress statuses more", () => {
    expect(["In Progress", "In Development", "Code Complete"].map(markOf)).toEqual([
      "progress-quarter",
      "progress-half",
      "progress-three-quarters",
    ]);
  });

  it("marks a blocked item blocked in an unfinished status, never a finished one", () => {
    expect(workStatusMark({ status: "in_progress", name: "In Progress", blocked: true })).toBe(
      "blocked",
    );
    expect(
      workStatusMark(workItemStatus({ status: "todo", nativeStatus: null, blocked: true })),
    ).toBe("blocked");
    expect(workStatusMark({ status: "done", name: "Closed", blocked: true })).toBe("done");
  });

  it("falls back to an unrecognised name's Work status and place", () => {
    expect(workStatusMark({ status: "todo", name: "Selected for Sprint" }, workflow)).toBe("todo");
    expect(workStatusMark({ status: "done", name: "Shipped" }, workflow)).toBe("done");
    expect(workStatusMark({ status: "in_progress", name: "Doing" })).toBe("progress-half");
    expect(workStatusMark({ status: "cancelled", name: "Gone" })).toBe("cancelled");
  });

  it("matches names case-insensitively, with any apostrophe", () => {
    expect(workStatusMark({ status: "done", name: "WON’T FIX" })).toBe("cancelled");
    expect(workStatusMark({ status: "in_progress", name: "on hold" })).toBe("blocked");
    expect(workStatusMark({ status: "todo", name: "BACKLOG" })).toBe("draft");
  });

  it("gives a source without tracker statuses one mark per Work status", () => {
    const kinds = ["todo", "in_progress", "done", "cancelled", "unknown"] as const;
    const marks = kinds.map((status) => workStatusMark(status));
    expect(marks).toEqual(["todo", "progress-half", "done", "cancelled", "unknown"]);
  });
});
