import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";

import { assignmentStatus } from "./labels.ts";
import { findAssistantThread } from "./opening.ts";

describe("assignmentStatus", () => {
  it("reads a delivery's next action over the assignment's own state", () => {
    expect(
      assignmentStatus(
        { state: "running" },
        {
          nextAction: {
            title: "Approve the plan",
            detail: "",
            forYou: true,
            readyForReview: false,
          },
        },
      ),
    ).toEqual({ label: "Approve the plan", tone: "warning" });
  });

  it.each([
    ["completed", "Completed", "success"],
    ["failed", "Failed", "error"],
    ["needs-input", "Needs input", "warning"],
    ["running", "Running", "neutral"],
    ["a-state-from-a-newer-server", "a-state-from-a-newer-server", "neutral"],
  ])("labels %s without a delivery", (state, label, tone) => {
    expect(assignmentStatus({ state }, null)).toEqual({ label, tone });
  });
});

describe("findAssistantThread", () => {
  const local = EnvironmentId.make("local");
  const shell = (id: string, environmentId: EnvironmentId) => ({
    id: ThreadId.make(id),
    environmentId,
  });

  it("picks the project's own assistant in that environment only", () => {
    const shells = [
      shell("ordinary", local),
      shell("fd-assistant-owner", local),
      shell("fd-assistant-project-beta", local),
      shell("fd-assistant-project-alpha", EnvironmentId.make("remote")),
      shell("fd-assistant-project-alpha", local),
    ];
    expect(findAssistantThread(shells, local, ProjectId.make("alpha"))).toBe(shells[4]);
    expect(findAssistantThread(shells, local, ProjectId.make("gamma"))).toBeUndefined();
  });
});
