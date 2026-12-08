import type { WorkSource } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { jiraStatusMoveDraft, jiraStatusMovesSave } from "./jiraStatusMoves";

const source = {
  sourceId: "source-1",
  projectId: "project-1",
  label: "Board",
  version: 3,
  config: {
    kind: "jira",
    siteUrl: "https://acme.atlassian.net",
    projectKey: "PROJ",
    email: "me@acme.test",
    closeOnMerge: true,
    startStatus: "In Progress",
  },
} as unknown as WorkSource;

const STATUSES = ["Backlog", "Committed", "In Progress", "Under Review", "Ready for QA"];

describe("Jira status moves in settings", () => {
  it("refuses a name the project does not have", () => {
    const result = jiraStatusMovesSave(
      source,
      { startStatus: "In Progress", pullRequestStatus: "In Review", mergeStatus: "" },
      STATUSES,
    );
    expect(result).toEqual({ missing: ["In Review"] });
  });

  it("saves the names as the project spells them and clears blank ones", () => {
    const draft = { ...jiraStatusMoveDraft(source), pullRequestStatus: " under review " };
    expect(draft.startStatus).toBe("In Progress");
    expect(jiraStatusMovesSave(source, { ...draft, startStatus: "" }, STATUSES)).toEqual({
      input: {
        sourceId: "source-1",
        projectId: "project-1",
        label: "Board",
        expectedVersion: 3,
        config: {
          ...source.config,
          startStatus: null,
          pullRequestStatus: "Under Review",
          mergeStatus: null,
        },
      },
    });
  });
});
