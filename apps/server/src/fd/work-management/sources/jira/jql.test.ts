import { describe, expect, it } from "@effect/vitest";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";

import { childrenJql, jqlString, keysJql, listJql, normalizeIssueKey } from "./jql.ts";

const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");

describe("JQL", () => {
  it("escapes string literals", () => {
    expect(jqlString('say "hi" \\ now\nplease')).toBe('"say \\"hi\\" \\\\ now please"');
  });

  it("builds a filtered, stably ordered project search", () => {
    expect(
      listJql("PROJ", {
        sourceId,
        limit: 50,
        statuses: ["todo", "in_progress", "cancelled", "done"],
        assignee: "me",
        labels: ["a b", "urgent"],
        search: 'crash "x"',
      }),
    ).toBe(
      'project = "PROJ" AND statusCategory in (2, 4, 3) AND assignee = currentUser() AND labels = "a b" AND labels = "urgent" AND text ~ "crash \\"x\\"" ORDER BY updated DESC, key DESC',
    );
    expect(listJql("PROJ", { sourceId, limit: 50 })).toBe(
      'project = "PROJ" ORDER BY updated DESC, key DESC',
    );
  });

  it("names an unknown status category by leaving out the known ones nobody asked for", () => {
    expect(
      listJql("PROJ", { sourceId, limit: 50, statuses: ["todo", "in_progress", "unknown"] }),
    ).toBe('project = "PROJ" AND statusCategory not in (3) ORDER BY updated DESC, key DESC');
    expect(
      listJql("PROJ", {
        sourceId,
        limit: 50,
        statuses: ["todo", "in_progress", "done", "unknown"],
      }),
    ).toBe('project = "PROJ" ORDER BY updated DESC, key DESC');
  });

  it("narrows a search to one parent", () => {
    expect(listJql("PROJ", { sourceId, limit: 50, parent: WorkItemId.make("proj-10") })).toBe(
      'project = "PROJ" AND parent = "PROJ-10" ORDER BY updated DESC, key DESC',
    );
  });

  it("narrows lists and children to the source's label, escaped", () => {
    expect(listJql("PROJ", { sourceId, limit: 50, search: "x" }, 'repo "a"')).toBe(
      'project = "PROJ" AND labels = "repo \\"a\\"" AND text ~ "x" ORDER BY updated DESC, key DESC',
    );
    expect(childrenJql("PROJ", "proj-10", "repo-a")).toBe(
      'project = "PROJ" AND labels = "repo-a" AND parent = "PROJ-10" ORDER BY created ASC, key ASC',
    );
    expect(childrenJql("PROJ", "proj-10")).toBe(
      'project = "PROJ" AND parent = "PROJ-10" ORDER BY created ASC, key ASC',
    );
    expect(listJql("PROJ", { sourceId, limit: 50 }, undefined)).toBe(
      'project = "PROJ" ORDER BY updated DESC, key DESC',
    );
  });

  it("upper-cases issue keys", () => {
    expect(normalizeIssueKey(" proj-12 ")).toBe("PROJ-12");
    expect(keysJql(["proj-1", "PROJ-2"])).toBe('key in ("PROJ-1", "PROJ-2")');
  });
});
