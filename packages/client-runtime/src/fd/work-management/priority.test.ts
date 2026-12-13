import { describe, expect, it } from "@effect/vitest";
import type { WorkPriorityOption } from "@t3tools/contracts/fd/work-management";

import { compareWorkItems } from "./model.ts";
import { WORK_PRIORITY_MARKS, workItemPriority, workPriorityMark } from "./priority.ts";

// The owner's Jira scheme, in the order its own picker lists it.
const scheme: ReadonlyArray<WorkPriorityOption> = [
  { id: "1", name: "Critical", level: "high" },
  { id: "2", name: "Blocker", level: "high" },
  { id: "3", name: "Major", level: "high" },
  { id: "4", name: "Normal", level: "medium" },
  { id: "5", name: "High", level: "high" },
  { id: "6", name: "Minor", level: "low" },
  { id: "7", name: "Trivial", level: "low" },
];

describe("workPriorityMark", () => {
  it("gives Blocker, Critical, Major, Normal, Minor, Trivial and none seven different marks", () => {
    const marks = ["Blocker", "Critical", "Major", "Normal", "Minor", "Trivial"].map((name) =>
      workPriorityMark({ level: "medium", name }, scheme),
    );
    marks.push(workPriorityMark({ level: null }));
    expect(marks).toEqual(["blocker", "critical", "high", "medium", "low", "lowest", "none"]);
    expect(new Set(marks).size).toBe(WORK_PRIORITY_MARKS.length);
  });

  it("reads Jira's default names and Work's own levels into the same set", () => {
    expect(
      ["Highest", "High", "Medium", "Low", "Lowest"].map((name) =>
        workPriorityMark({ level: null, name }),
      ),
    ).toEqual(["critical", "high", "medium", "low", "lowest"]);
    expect(
      (["high", "medium", "low"] as const).map((level) => workPriorityMark({ level })),
    ).toEqual(["high", "medium", "low"]);
  });

  it("marks a name it does not know by its place in the scheme, else by its level", () => {
    const own = [
      { id: "a", name: "P0", level: "high" },
      { id: "b", name: "P1", level: "high" },
      { id: "c", name: "P2", level: "medium" },
      { id: "d", name: "P3", level: "low" },
      { id: "e", name: "P4", level: "low" },
    ] as const;
    expect(own.map((option) => workPriorityMark(option, own))).toEqual([
      "critical",
      "high",
      "medium",
      "low",
      "lowest",
    ]);
    expect(workPriorityMark({ level: "low", name: "P9" }, own)).toBe("low");
  });

  it("shows an item's tracker name beside its level", () => {
    expect(
      workItemPriority({ priority: "medium", nativePriority: { id: "4", name: "Normal" } }),
    ).toEqual({ level: "medium", name: "Normal" });
    expect(workItemPriority({ priority: "high" })).toEqual({ level: "high" });
  });
});

describe("sorting by priority", () => {
  it("follows the item's own scheme, with no priority last", () => {
    const item = (name: string | null, updatedAt: string) => {
      const option = scheme.find((entry) => entry.name === name);
      return {
        name,
        updatedAt,
        priority: option?.level ?? null,
        ...(option === undefined ? {} : { nativePriority: { id: option.id, name: option.name } }),
      };
    };
    const items = [
      item(null, "2026-12-09"),
      item("Trivial", "2026-12-08"),
      item("High", "2026-12-07"),
      item("Normal", "2026-12-06"),
      item("Blocker", "2026-12-05"),
      item("Critical", "2026-12-04"),
    ];
    expect(
      items.toSorted(compareWorkItems("priority", () => scheme)).map((entry) => entry.name),
    ).toEqual(["Critical", "Blocker", "Normal", "High", "Trivial", null]);
  });
});
