import { WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { workLabelChoices, workLabelCounts } from "./labelChoices";

const tasks = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
const other = WorkSourceId.make("7a0c2d3f-4e5b-4c6d-9e7f-8091a2b3c4d5");
const item = (sourceId: WorkSourceId, labels: ReadonlyArray<string>) => ({
  ref: { sourceId, itemId: "x" },
  labels,
});

describe("workLabelCounts", () => {
  it("counts the items carrying each label, of one source where given", () => {
    const items = [
      item(tasks, ["ui", "android"]),
      item(tasks, ["ui"]),
      item(other, ["ui", "server"]),
    ] as never;
    expect(workLabelCounts(items, tasks)).toEqual(
      new Map([
        ["ui", 2],
        ["android", 1],
      ]),
    );
    expect(workLabelCounts(items).get("ui")).toBe(3);
  });
});

describe("workLabelChoices", () => {
  const counts = new Map([
    ["ui", 3],
    ["android", 2],
    ["store", 1],
  ]);
  const choices = (query: string, applied: ReadonlyArray<string> = [], create = true) =>
    workLabelChoices({ carried: [...counts.keys()], counts, applied, query, create });

  it("lists applied labels first, then carried ones by name, with their counts", () => {
    expect(choices("", ["store"])).toEqual([
      { kind: "label", label: "store", applied: true, count: 1 },
      { kind: "label", label: "android", applied: false, count: 2 },
      { kind: "label", label: "ui", applied: false, count: 3 },
    ]);
  });

  it("finds labels by the typed text and offers to create one no label is", () => {
    expect(choices("AND")).toEqual([
      { kind: "label", label: "android", applied: false, count: 2 },
      { kind: "create", labels: ["AND"] },
    ]);
    expect(choices("android")).toEqual([
      { kind: "label", label: "android", applied: false, count: 2 },
    ]);
  });

  it("offers no create row where creating is not allowed", () => {
    expect(choices("andriod", [], false)).toEqual([]);
  });

  it("adds each label of a comma-separated list, skipping applied ones", () => {
    expect(choices("a, b, ui", ["ui"])).toEqual([{ kind: "create", labels: ["a", "b"] }]);
  });
});
