import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { type AssistantOverview } from "@t3tools/contracts/fd/assistant";
import { projectAssistantThreadId } from "@t3tools/shared/fd/assistant";
import { describe, expect, it } from "vite-plus/test";

import { assistantThreadRow } from "./threadRow";

const projectA = ProjectId.make("project-a");
const projectB = ProjectId.make("project-b");
const row = <T>(projectId: ProjectId) => ({ projectId }) as T;
const overview: Pick<AssistantOverview, "ideas" | "assignments"> = {
  ideas: [row(projectA), row(projectB), row(projectB)],
  assignments: [row(projectA), row(projectB)],
};

describe("assistantThreadRow", () => {
  it("counts and opens a project assistant's own project", () => {
    expect(assistantThreadRow(overview, projectAssistantThreadId(projectB), projectB)).toEqual({
      projectId: projectB,
      counts: { ideas: 2, assignments: 1 },
    });
    expect(assistantThreadRow(null, projectAssistantThreadId(projectB), projectB)).toEqual({
      projectId: projectB,
      counts: null,
    });
  });

  it("counts every project for the earlier environment-wide thread", () => {
    expect(assistantThreadRow(overview, "fd-assistant-env", projectB)).toEqual({
      projectId: null,
      counts: { ideas: 3, assignments: 2 },
    });
  });
});
