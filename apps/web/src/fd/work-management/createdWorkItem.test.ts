import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";
import {
  WorkItemId,
  type WorkItemSummary,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { workCreatedCard, workFiltersHide, type WorkShownFilters } from "./createdWorkItem";

const created: WorkItemSummary = {
  ref: {
    sourceId: WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4"),
    itemId: WorkItemId.make("PROJ-7"),
  },
  kind: "jira",
  key: "PROJ-7",
  title: "Ship the release notes",
  status: "todo",
  nativeStatus: { id: "1", name: "To Do" },
  nativeType: { id: "10", name: "Task" },
  blocked: false,
  priority: null,
  labels: ["Docs"],
  fixVersions: ["1.4"],
  assignee: null,
  parent: null,
  blockedBy: [],
  url: null,
  updatedAt: null,
  revision: "1",
  invalid: null,
};
const none: WorkShownFilters = {
  view: "all",
  term: undefined,
  labels: [],
  assignee: null,
  types: [],
  statusNames: [],
  fixVersions: [],
};

describe("workFiltersHide", () => {
  it("keeps an item every applied filter matches", () => {
    expect(workFiltersHide(created, none)).toBe(false);
    expect(
      workFiltersHide(created, {
        view: "ready",
        term: "release",
        labels: ["docs"],
        assignee: { kind: "unassigned" },
        types: ["Task"],
        statusNames: ["To Do"],
        fixVersions: ["1.4"],
      }),
    ).toBe(false);
  });

  it("hides it from a view, search or filter it does not match", () => {
    expect(workFiltersHide(created, { ...none, view: "done" })).toBe(true);
    expect(workFiltersHide(created, { ...none, term: "billing" })).toBe(true);
    expect(workFiltersHide(created, { ...none, labels: ["urgent"] })).toBe(true);
    expect(workFiltersHide(created, { ...none, assignee: { kind: "me" } })).toBe(true);
    expect(
      workFiltersHide(created, { ...none, assignee: { kind: "person", id: "a", label: "Ada" } }),
    ).toBe(true);
    expect(workFiltersHide(created, { ...none, types: ["Bug"] })).toBe(true);
    expect(workFiltersHide(created, { ...none, statusNames: ["Done"] })).toBe(true);
    expect(workFiltersHide(created, { ...none, fixVersions: ["1.5"] })).toBe(true);
  });

  it("does not claim an item assigned to someone is hidden from Me", () => {
    const assigned = { ...created, assignee: { id: "a", label: "Ada" } };
    expect(workFiltersHide(assigned, { ...none, assignee: { kind: "me" } })).toBe(false);
    expect(workFiltersHide(assigned, { ...none, assignee: { kind: "unassigned" } })).toBe(true);
  });
});

describe("the card the board reveals for a created item", () => {
  const here = EnvironmentId.make("env-a");
  const key = `${created.ref.sourceId}:${created.ref.itemId}`;

  it("is the created item's while its panel is the open one", () => {
    expect(workCreatedCard({ environmentId: here, item: created }, here, key)).toBe(key);
  });

  it("is none once another item is open, in another environment, or with nothing created", () => {
    expect(
      workCreatedCard({ environmentId: here, item: created }, here, "other:1"),
    ).toBeUndefined();
    expect(
      workCreatedCard({ environmentId: here, item: created }, here, undefined),
    ).toBeUndefined();
    expect(
      workCreatedCard({ environmentId: here, item: created }, EnvironmentId.make("env-b"), key),
    ).toBeUndefined();
    expect(workCreatedCard(null, here, key)).toBeUndefined();
  });
});
