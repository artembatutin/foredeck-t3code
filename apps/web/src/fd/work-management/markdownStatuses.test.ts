import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { type WorkSource, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import {
  canAddMarkdownStatus,
  markdownStatusesDraft,
  markdownStatusesSave,
  markdownStatusIdOf,
  moveMarkdownStatus,
} from "./markdownStatuses";

const source = (config: WorkSource["config"]) => ({
  sourceId: WorkSourceId.make("33333333-3333-4333-8333-333333333333"),
  projectId: ProjectId.make("project-1"),
  label: "Tasks",
  version: 4,
  config,
});
const plain = source({ kind: "markdown", directory: "work", autoStart: true });

describe("markdownStatuses", () => {
  it("starts from Work's own four and saves nothing until the list changes", () => {
    const drafts = markdownStatusesDraft(plain)!;
    expect(drafts.map((draft) => draft.id)).toEqual(["todo", "in_progress", "done", "cancelled"]);
    expect(markdownStatusesSave(plain, drafts)).toEqual({ save: null, invalid: false });
    expect(
      markdownStatusesDraft(source({ kind: "github", host: "h", owner: "o", name: "n" })),
    ).toBeNull();
  });

  it("saves an added status after the one it was moved below, its id taken from its name", () => {
    const drafts = markdownStatusesDraft(plain)!;
    const added = [
      ...drafts,
      { key: "new", id: "", name: "In review", status: "in_progress" as const },
    ];
    const moved = moveMarkdownStatus(moveMarkdownStatus(added, 4, -1), 3, -1);
    const { save, invalid } = markdownStatusesSave(plain, moved);
    expect(invalid).toBe(false);
    expect(save).toMatchObject({
      sourceId: plain.sourceId,
      expectedVersion: 4,
      config: {
        kind: "markdown",
        directory: "work",
        statuses: [
          { id: "todo", name: "To do", status: "todo" },
          { id: "in_progress", name: "In progress", status: "in_progress" },
          { id: "in_review", name: "In review", status: "in_progress" },
          { id: "done", name: "Done", status: "done" },
          { id: "cancelled", name: "Cancelled", status: "cancelled" },
        ],
      },
    });
  });

  it("refuses a blank name, a reused id or an id that is not a word, and stops at twelve", () => {
    const drafts = markdownStatusesDraft(plain)!;
    const row = (id: string, name: string) => ({
      key: `k-${id}-${name}`,
      id,
      name,
      status: "todo" as const,
    });
    expect(markdownStatusesSave(plain, [...drafts, row("", "")]).invalid).toBe(true);
    expect(markdownStatusesSave(plain, [...drafts, row("todo", "Again")]).invalid).toBe(true);
    expect(markdownStatusesSave(plain, [...drafts, row("In review", "In review")]).invalid).toBe(
      true,
    );
    const twelve = [...drafts, ...Array.from({ length: 12 }, (_, n) => row(`s_${n}`, `S ${n}`))];
    expect(canAddMarkdownStatus(twelve)).toBe(false);
    expect(canAddMarkdownStatus(twelve.slice(0, -1))).toBe(true);
  });

  it("turns a name into an id of lowercase words joined by underscores", () => {
    expect(markdownStatusIdOf("  In Review! ")).toBe("in_review");
    expect(markdownStatusIdOf("Déployé")).toBe("deploye");
  });
});
