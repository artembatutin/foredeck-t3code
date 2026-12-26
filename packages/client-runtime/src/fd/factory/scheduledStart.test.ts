import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { factoryScheduledStartNotice, factoryStartingScheduledTasks } from "./scheduledStart.ts";

const project = ProjectId.make("project-a");
const task = (
  title: string,
  change: { enabled?: boolean; projectId?: ProjectId; prompt?: string } = {},
) => ({
  title,
  enabled: true,
  projectId: project,
  prompt: "Call factory_deliver with next.",
  ...change,
});

describe("factoryStartingScheduledTasks", () => {
  it("keeps only this project's enabled tasks whose prompt calls factory_deliver", () => {
    const starting = task("Factory autopilot");
    expect(
      factoryStartingScheduledTasks(
        [
          starting,
          task("Turned off", { enabled: false }),
          task("Other project", { projectId: ProjectId.make("project-b") }),
          task("Standup", { prompt: "Summarize yesterday's commits." }),
        ],
        project,
      ),
    ).toStrictEqual([starting]);
  });

  it("finds none when no task starts items", () => {
    expect(factoryStartingScheduledTasks([task("Off", { enabled: false })], project)).toStrictEqual(
      [],
    );
  });
});

describe("factoryScheduledStartNotice", () => {
  it("says nothing without a task", () => {
    expect(factoryScheduledStartNotice([], "en")).toBeNull();
  });

  it("names one task and its schedule", () => {
    expect(
      factoryScheduledStartNotice([{ title: "Factory autopilot", schedule: "Every 10 min" }], "en"),
    ).toBe(
      "The scheduled task Factory autopilot also starts items, every 10 min. It is no longer needed.",
    );
  });

  it("names one task without a schedule label", () => {
    expect(factoryScheduledStartNotice([{ title: "Factory autopilot" }], "en")).toBe(
      "The scheduled task Factory autopilot also starts items. It is no longer needed.",
    );
  });

  it("names several tasks together", () => {
    expect(
      factoryScheduledStartNotice(
        [
          { title: "Factory autopilot", schedule: "Every 10 min" },
          { title: "Nightly start", schedule: "Daily at 2:00 AM" },
        ],
        "en",
      ),
    ).toBe(
      "The scheduled tasks Factory autopilot and Nightly start also start items. They are no longer needed.",
    );
  });
});
