import type { WorkSource, WorkWorkflowStatus } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { moveBoardColumn, workBoardColumnsDraft, workBoardColumnsSave } from "./boardColumns";

const workflow: ReadonlyArray<WorkWorkflowStatus> = [
  { id: "10", name: "Backlog", status: "todo" },
  { id: "12", name: "In Progress", status: "in_progress" },
  { id: "16", name: "Done", status: "done" },
];

const source = (boardColumns?: ReadonlyArray<string> | null) =>
  ({
    sourceId: "s",
    projectId: "p",
    label: "Jira",
    version: 1,
    config: {
      kind: "jira",
      siteUrl: "https://a.atlassian.net",
      projectKey: "PROJ",
      email: "me@a.dev",
      closeOnMerge: false,
      ...(boardColumns === undefined ? {} : { boardColumns }),
    },
  }) as unknown as WorkSource;

describe("board columns", () => {
  it("drafts the stored order, dropping statuses the workflow no longer has", () => {
    expect(workBoardColumnsDraft(source(), workflow)).toEqual(["10", "12", "16"]);
    expect(workBoardColumnsDraft(source(["16", "99", "10"]), workflow)).toEqual(["16", "10"]);
  });

  it("saves a reordered choice in its order", () => {
    expect(workBoardColumnsSave(source(), workflow, ["16", "10", "12"])?.config).toMatchObject({
      boardColumns: ["16", "10", "12"],
    });
  });

  it("saves the whole workflow in its own order as showing them all", () => {
    expect(
      workBoardColumnsSave(source(["12", "10", "16"]), workflow, ["10", "12", "16"])?.config,
    ).toMatchObject({ boardColumns: null });
  });

  it("saves nothing when the order is unchanged or nothing is chosen", () => {
    expect(workBoardColumnsSave(source(["16", "10"]), workflow, ["16", "10"])).toBeNull();
    expect(workBoardColumnsSave(source(), workflow, [])).toBeNull();
  });

  it("moves a column by steps, clamped to the ends", () => {
    expect(moveBoardColumn(["a", "b", "c"], 2, -2)).toEqual(["c", "a", "b"]);
    expect(moveBoardColumn(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(moveBoardColumn(["a", "b", "c"], 0, 5)).toEqual(["b", "c", "a"]);
  });
});
