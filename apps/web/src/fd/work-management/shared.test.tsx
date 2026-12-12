import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { PRIORITY_MARKS, STATUS_MARKS, WorkPriorityMark, WorkStatusMark } from "./shared";

const toneOf = (className: string) => className.split(" ").find((name) => name.startsWith("text-"));

describe("the status marks", () => {
  const kinds = ["todo", "in_progress", "done", "cancelled", "unknown"] as const;

  it("give each status kind its own shape, hidden beside its label", () => {
    const shapes = kinds.map((status) => renderToStaticMarkup(<WorkStatusMark status={status} />));
    for (const [index, status] of kinds.entries()) {
      expect(shapes[index]).toContain(`data-status-mark="${status}"`);
      expect(shapes[index]).toContain('aria-hidden="true"');
    }
    const paths = shapes.map((shape) =>
      shape.replace(/ class="[^"]*"|data-status-mark="[^"]*"/g, ""),
    );
    expect(new Set(paths).size).toBe(kinds.length);
  });

  it("colour each kind with the theme's tone for it", () => {
    expect(
      Object.fromEntries(kinds.map((status) => [status, toneOf(STATUS_MARKS[status].className)])),
    ).toEqual({
      todo: "text-muted-foreground",
      in_progress: "text-info",
      done: "text-success",
      cancelled: "text-muted-foreground",
      unknown: "text-warning",
    });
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
