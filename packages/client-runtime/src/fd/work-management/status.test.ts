import type { WorkStatus } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { workBoardColumns } from "./board.ts";
import { workColumnStatus, workItemStatus, workStatusMark } from "./status.ts";
import { workStatusMarkShapes } from "./statusMarkShapes.ts";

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
      "progress-1/4",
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
      "progress-1/4",
      "progress-2/4",
      "progress-3/4",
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
    expect(workStatusMark({ status: "in_progress", name: "Doing" })).toBe("progress-1/2");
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
    expect(marks).toEqual(["todo", "progress-1/2", "done", "cancelled", "unknown"]);
  });
});

// The Jira workflow the owner's Move to menu showed, in its order there.
const jira: ReadonlyArray<{ id: string; name: string; status: WorkStatus; family: string }> = [
  { id: "1", name: "On Hold", status: "in_progress", family: "blocked" },
  { id: "2", name: "Backlog", status: "todo", family: "draft" },
  { id: "3", name: "In Draft", status: "todo", family: "draft" },
  { id: "4", name: "Ready for QA", status: "in_progress", family: "testing" },
  { id: "5", name: "Open", status: "todo", family: "todo" },
  { id: "6", name: "Requirements In Draft", status: "todo", family: "draft" },
  { id: "7", name: "Reopened", status: "todo", family: "todo" },
  { id: "8", name: "Initiation", status: "in_progress", family: "progress" },
  { id: "9", name: "Blocked", status: "in_progress", family: "blocked" },
  { id: "10", name: "Pre-Initiation", status: "in_progress", family: "progress" },
  { id: "11", name: "Planned / Committed", status: "in_progress", family: "progress" },
  { id: "12", name: "Planning", status: "in_progress", family: "progress" },
  { id: "13", name: "Draft", status: "todo", family: "draft" },
  { id: "14", name: "Execution", status: "in_progress", family: "progress" },
  { id: "15", name: "Under Review", status: "in_progress", family: "review" },
];

const familyOfMark = (mark: string) => mark.split("-")[0];

describe("a workflow's status marks", () => {
  it("gives every status of a workflow its own mark, each within its family", () => {
    const marks = jira.map(({ name, status }) => workStatusMark({ status, name }, jira));
    expect(new Set(marks).size).toBe(jira.length);
    expect(marks.map(familyOfMark)).toEqual(jira.map((step) => step.family));
  });

  it("draws each of those marks in a shape of its own", () => {
    const drawn = jira.map(({ name, status }) =>
      JSON.stringify(workStatusMarkShapes(workStatusMark({ status, name }, jira))),
    );
    expect(new Set(drawn).size).toBe(jira.length);
  });

  it("fills in-progress statuses by their place, in as many steps as there are", () => {
    const fills = jira
      .filter((step) => step.family === "progress")
      .map(({ name, status }) => workStatusMark({ status, name }, jira));
    expect(fills).toEqual([
      "progress-1/6",
      "progress-2/6",
      "progress-3/6",
      "progress-4/6",
      "progress-5/6",
    ]);
  });

  it("counts a family's later statuses, drawing the fourth's mark past it", () => {
    const drafts = ["A Draft", "B Draft", "C Draft", "D Draft", "E Draft"].map((name, index) => ({
      id: String(index),
      name,
      status: "todo" as const,
    }));
    expect(drafts.map((step) => workStatusMark(step, drafts))).toEqual([
      "draft",
      "draft-1",
      "draft-2",
      "draft-3",
      "draft-3",
    ]);
  });

  it("draws a status alike through an item, a column and a filter", () => {
    // The board's columns are reordered by the source's chosen columns; the mark keeps its place.
    const columns = workBoardColumns([
      {
        sourceId: "jira" as never,
        statuses: jira,
        shown: [...jira].reverse().map((step) => step.id),
      },
    ]);
    for (const { name, status } of jira) {
      const asFilter = workStatusMark({ status, name }, jira);
      const asItem = workStatusMark(
        workItemStatus({ status, nativeStatus: { name: name.toUpperCase() } }),
        jira,
      );
      const column = columns.find((other) => other.name === name)!;
      const asColumn = workStatusMark(workColumnStatus(column), jira);
      expect({ name, asItem, asColumn }).toEqual({ name, asItem: asFilter, asColumn: asFilter });
    }
  });

  it("draws what it drew before with no workflow known", () => {
    expect(jira.map(({ name, status }) => workStatusMark({ status, name }))).toEqual([
      "blocked",
      "draft",
      "draft",
      "testing",
      "todo",
      "draft",
      "todo",
      "progress-1/2",
      "blocked",
      "progress-1/2",
      "progress-1/2",
      "progress-1/2",
      "draft",
      "progress-1/2",
      "review",
    ]);
  });
});
