import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  WORK_STATUS_FAMILIES,
  type WorkStatusMark as WorkStatusMarkKind,
} from "@t3tools/client-runtime/fd/work-management";
import type { WorkStatus } from "@t3tools/contracts/fd/work-management";

import {
  PRIORITY_MARKS,
  STATUS_MARKS,
  WorkPriorityMark,
  WorkStatusBadge,
  WorkStatusMark,
  workItemSignalTone,
} from "./shared";

// The badge names a tracker status by its own name, so no catalog is read.
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  useMessages: () => (message: unknown) => String(message),
}));

const toneOf = (className: string) => className.split(" ").find((name) => name.startsWith("text-"));

describe("the status marks", () => {
  // Each family's first mark, and later ones of it, as a workflow chooses them.
  const MARKS = [
    ...WORK_STATUS_FAMILIES.map((family) => (family === "progress" ? "progress-1/2" : family)),
    "progress-1/4",
    "progress-3/4",
    "draft-1",
    "draft-2",
    "draft-3",
    "todo-1",
    "review-1",
    "testing-1",
    "blocked-1",
    "done-1",
    "cancelled-1",
  ] as const satisfies ReadonlyArray<WorkStatusMarkKind>;

  it("give each mark its own shape, hidden beside its label", () => {
    const shapes = MARKS.map((mark) => renderToStaticMarkup(<WorkStatusMark mark={mark} />));
    for (const [index, mark] of MARKS.entries()) {
      expect(shapes[index]).toContain(`data-status-mark="${mark}"`);
      expect(shapes[index]).toContain('aria-hidden="true"');
      // Sized like lucide's marks, so a surface without a size class still draws a glyph.
      expect(shapes[index]).toContain('width="24" height="24"');
    }
    const paths = shapes.map((shape) =>
      shape.replace(/ class="[^"]*"|data-status-mark="[^"]*"/g, ""),
    );
    expect(new Set(paths).size).toBe(MARKS.length);
  });

  it("colour each family from the theme's mark tokens, the same for each of its marks", () => {
    expect(
      Object.fromEntries(
        WORK_STATUS_FAMILIES.map((family) => [family, toneOf(STATUS_MARKS[family].className)]),
      ),
    ).toEqual({
      draft: "text-muted-foreground",
      todo: "text-work-mark-slate",
      progress: "text-work-mark-amber",
      review: "text-work-mark-violet",
      testing: "text-work-mark-violet",
      blocked: "text-work-mark-red",
      done: "text-work-mark-green",
      cancelled: "text-muted-foreground",
      unknown: "text-muted-foreground",
    });
    const classOf = (mark: WorkStatusMarkKind) =>
      /class="([^"]*)"/.exec(renderToStaticMarkup(<WorkStatusMark mark={mark} />))?.[1];
    expect(classOf("draft-3")).toBe(classOf("draft"));
    expect(classOf("progress-1/4")).toBe(classOf("progress-1/2"));
  });

  it("draw a tracker's status by its name and place in its workflow", () => {
    const workflow = [
      { name: "In Progress", status: "in_progress" },
      { name: "In Development", status: "in_progress" },
      { name: "Code Complete", status: "in_progress" },
      { name: "Backlog", status: "todo" },
      { name: "In Draft", status: "todo" },
    ] as const;
    const markOf = (status: WorkStatus, name: string) =>
      /data-status-mark="([^"]*)"/.exec(
        renderToStaticMarkup(<WorkStatusMark status={{ status, name }} workflow={workflow} />),
      )?.[1];
    expect([
      markOf("todo", "Backlog"),
      markOf("todo", "In Draft"),
      markOf("in_progress", "Code Complete"),
      markOf("in_progress", "Ready for QA"),
      markOf("done", "Won't Do"),
    ]).toEqual(["draft", "draft-1", "progress-3/4", "testing", "cancelled"]);
  });

  it("name the status where it shows alone", () => {
    const mark = renderToStaticMarkup(<WorkStatusMark mark="todo" label="Open" />);
    expect(mark).toContain('role="img"');
    expect(mark).toContain('aria-label="Open"');
  });

  it("tint a status badge with its mark's colour and name it as its tracker does", () => {
    const badge = renderToStaticMarkup(
      <WorkStatusBadge status={{ status: "in_progress", name: "In Review" }} />,
    );
    expect(badge).toContain("--label:var(--work-mark-violet)");
    expect(badge).toContain('data-status-mark="review"');
    expect(badge).toContain("In Review");
  });
});

describe("the priority marks", () => {
  const marks = ["blocker", "critical", "high", "medium", "low", "lowest", "none"] as const;

  it("give each priority its own shape, hidden beside its label", () => {
    const shapes = marks.map((priority) =>
      renderToStaticMarkup(<WorkPriorityMark priority={priority} />),
    );
    for (const [index, priority] of marks.entries()) {
      expect(shapes[index]).toContain(`data-priority-mark="${priority}"`);
      expect(shapes[index]).toContain('aria-hidden="true"');
    }
    const paths = shapes.map((shape) =>
      shape.replace(/ class="[^"]*"|data-priority-mark="[^"]*"/g, ""),
    );
    expect(new Set(paths).size).toBe(marks.length);
  });

  it("colour each one from the theme's mark tokens, a hue per shape", () => {
    expect(
      Object.fromEntries(marks.map((mark) => [mark, toneOf(PRIORITY_MARKS[mark].className)])),
    ).toEqual({
      blocker: "text-work-mark-red",
      critical: "text-work-mark-red-orange",
      high: "text-work-mark-orange",
      medium: "text-work-mark-amber",
      low: "text-work-mark-blue",
      lowest: "text-work-mark-slate",
      none: "text-muted-foreground",
    });
  });

  it("draw a tracker's own priority by its name", () => {
    const markOf = (name: string) =>
      /data-priority-mark="([^"]*)"/.exec(
        renderToStaticMarkup(<WorkPriorityMark priority={{ level: "medium", name }} />),
      )?.[1];
    expect(["Blocker", "Critical", "Major", "Normal", "Minor", "Trivial"].map(markOf)).toEqual([
      "blocker",
      "critical",
      "high",
      "medium",
      "low",
      "lowest",
    ]);
  });
});

describe("a row's signal tone", () => {
  it("is active while working, neutral for a cancelled delivery and asks for attention otherwise", () => {
    expect(workItemSignalTone("working", {})).toBe("active");
    expect(workItemSignalTone("stopped", { held: { ended: "delivery" } as never })).toBe("neutral");
    expect(workItemSignalTone("stopped", {})).toBe("attention");
  });
});
