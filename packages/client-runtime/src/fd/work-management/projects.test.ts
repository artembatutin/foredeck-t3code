import { describe, expect, it } from "@effect/vitest";
import {
  WORK_MANAGEMENT_CAPABILITY,
  workManagementSupport,
} from "@t3tools/contracts/fd/work-management";

import { workListGroup, workListGroups, type WorkItemSignal } from "./model.ts";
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

  it("counts in-progress tickets assigned to others under In progress, not Needs you", () => {
    const tickets = Array.from({ length: 5 }, () => ({
      status: "in_progress" as const,
      assignedToOther: true,
    }));
    expect(workProjectCounts(tickets.map((item) => workListGroup(item, null, null)))).toEqual({
      needsYou: 0,
      inProgress: 5,
      toDo: 0,
    });
  });

  it("agrees with the list's groups for the same items, and the counts add up to them", () => {
    const at = "2026-12-05T10:00:00.000Z";
    const entries: ReadonlyArray<{
      readonly item: {
        readonly status: "todo" | "in_progress";
        readonly assignedToOther?: boolean;
        readonly held?: {
          readonly ended: "delivery";
          readonly outcome: "stopped";
          readonly at: string;
        };
      };
      readonly signal: WorkItemSignal | null;
    }> = [
      { item: { status: "in_progress" }, signal: "unattended" },
      { item: { status: "in_progress" }, signal: null },
      { item: { status: "in_progress" }, signal: "needs-input" },
      { item: { status: "in_progress", assignedToOther: true }, signal: "failed" },
      {
        item: { status: "in_progress", held: { ended: "delivery", outcome: "stopped", at } },
        signal: "stopped",
      },
      { item: { status: "todo" }, signal: "working" },
      { item: { status: "todo" }, signal: null },
      { item: { status: "todo", assignedToOther: true }, signal: "finished" },
    ];
    const groupOf = (entry: (typeof entries)[number]) =>
      workListGroup(entry.item, entry.signal, null);
    const listed = Object.fromEntries(
      workListGroups(entries, groupOf).map(({ group, entries: inGroup }) => [
        group,
        inGroup.length,
      ]),
    );
    const counts = workProjectCounts(entries.map(groupOf));
    expect(counts).toEqual({
      needsYou: listed["needs-you"] ?? 0,
      inProgress: listed["in-progress"] ?? 0,
      toDo: (listed["queued"] ?? 0) + (listed["not-started"] ?? 0),
    });
    expect(counts).toEqual({ needsYou: 1, inProgress: 6, toDo: 1 });
    expect(counts.needsYou + counts.inProgress + counts.toDo).toBe(entries.length);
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
