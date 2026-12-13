import { describe, expect, it } from "vite-plus/test";

import { WorkItemId, type WorkItemSummary, WorkSourceId } from "../work-management/index.ts";
import { factoryLiftedPickOrder, factoryPickLifts } from "./index.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");

type Queued = Pick<WorkItemSummary, "ref" | "key" | "priority" | "blockedBy" | "createdAt">;

const item = (
  key: string,
  priority: WorkItemSummary["priority"],
  blockedBy: ReadonlyArray<string> = [],
  createdAt = "2026-12-01T09:00:00.000Z",
): Queued => ({
  ref: { sourceId, itemId: WorkItemId.make(key) },
  key,
  priority,
  blockedBy: blockedBy.map((id) => WorkItemId.make(id)),
  createdAt,
});

const picked = (queued: ReadonlyArray<Queued>, free: ReadonlyArray<string>) =>
  queued
    .filter(({ key }) => free.includes(key))
    .toSorted(factoryLiftedPickOrder(queued))
    .map(({ key }) => key);

const lifted = (queued: ReadonlyArray<Queued>) =>
  Object.fromEntries(
    [...factoryPickLifts(queued)].map(([ref, { priority, before }]) => [
      ref.slice(ref.lastIndexOf(":") + 1),
      `${priority} before ${before.key}`,
    ]),
  );

describe("factoryLiftedPickOrder", () => {
  it("starts the oldest first and items created at the same time in id order", () => {
    const queued = [
      item("newest", null, [], "2026-12-03T09:00:00.000Z"),
      item("b-same", null, [], "2026-12-02T09:00:00.000Z"),
      item("a-same", null, [], "2026-12-02T09:00:00.000Z"),
      item("oldest", null, [], "2026-12-01T09:00:00.000Z"),
    ];
    expect(picked(queued, ["newest", "b-same", "a-same", "oldest"])).toEqual([
      "oldest",
      "a-same",
      "b-same",
      "newest",
    ]);
  });

  it("starts a low item a high item waits on before a medium item", () => {
    const queued = [
      // The medium item is older, so it would go first at equal priority too.
      item("medium", "medium", [], "2026-11-01T09:00:00.000Z"),
      item("low", "low"),
      item("high", "high", ["low"]),
    ];
    expect(picked(queued, ["medium", "low"])).toEqual(["low", "medium"]);
  });

  it("lifts a low item to high through a medium item waiting on it", () => {
    const queued = [
      item("other", "medium", [], "2026-11-01T09:00:00.000Z"),
      item("low", "low"),
      item("medium", "medium", ["low"]),
      item("high", "high", ["medium"]),
      item("newer-high", "high", [], "2026-12-05T09:00:00.000Z"),
    ];
    expect(lifted(queued)).toEqual({ low: "high before high", medium: "high before high" });
    expect(picked(queued, ["other", "low", "newer-high"])).toEqual(["low", "newer-high", "other"]);
  });

  it("names the nearest of the waiting items with the highest priority", () => {
    const queued = [
      item("low", "low"),
      item("near", "high", ["low"]),
      item("far", "high", ["near"]),
    ];
    expect(lifted(queued)).toEqual({ low: "high before near" });
  });

  it("does not lift an item over waiting items of its own or a lower priority", () => {
    const queued = [
      item("high", "high"),
      item("low", "low", ["high"]),
      item("none", null, ["high"]),
    ];
    expect(lifted(queued)).toEqual({});
  });

  it("ends on a cycle of waits and leaves the priorities in it as they are", () => {
    const queued = [
      item("a", "low", ["b"]),
      item("b", "low", ["c"]),
      item("c", "low", ["a"]),
      item("medium", "medium", [], "2026-11-01T09:00:00.000Z"),
      item("free", "low", [], "2026-10-01T09:00:00.000Z"),
    ];
    expect(lifted(queued)).toEqual({});
    expect(picked(queued, ["a", "b", "c", "medium", "free"])).toEqual([
      "medium",
      "free",
      "a",
      "b",
      "c",
    ]);
  });

  it("ignores a waiting item from another source with the same id", () => {
    const other = WorkSourceId.make("0a1b2c3d-4e5f-4a6b-8c7d-8e9fa0b1c2d3");
    const queued = [
      item("low", "low"),
      {
        ...item("remote", "high", ["low"]),
        ref: { sourceId: other, itemId: WorkItemId.make("remote") },
      },
    ];
    expect(lifted(queued)).toEqual({});
  });
});
