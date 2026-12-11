import { describe, expect, it } from "@effect/vitest";
import {
  WORK_MANAGEMENT_CAPABILITY,
  workManagementSupport,
} from "@t3tools/contracts/fd/work-management";

import { workOpenItemsSupported, workProjectCounts } from "./projects.ts";

describe("workProjectCounts", () => {
  it("counts the list's groups, with Queued and Not started under To do and Done left out", () => {
    expect(
      workProjectCounts([
        "needs-you",
        "in-progress",
        "in-progress",
        "queued",
        "not-started",
        "not-started",
        "done",
      ]),
    ).toEqual({ needsYou: 1, inProgress: 2, toDo: 3 });
  });
});

describe("workOpenItemsSupported", () => {
  it("asks only a server that lists the feature", () => {
    expect(
      workOpenItemsSupported(workManagementSupport({ workManagement: WORK_MANAGEMENT_CAPABILITY })),
    ).toBe(true);
    const older = workManagementSupport({
      workManagement: {
        ...WORK_MANAGEMENT_CAPABILITY,
        features: WORK_MANAGEMENT_CAPABILITY.features.filter((feature) => feature !== "items.open"),
      },
    });
    expect(workOpenItemsSupported(older)).toBe(false);
    expect(workOpenItemsSupported(undefined)).toBe(false);
  });
});
