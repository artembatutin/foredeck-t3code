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
  const priorities = ["high", "medium", "low", "none"] as const;

  it("give each priority its own shape, hidden beside its label", () => {
    const shapes = priorities.map((priority) =>
      renderToStaticMarkup(<WorkPriorityMark priority={priority} />),
    );
    for (const [index, priority] of priorities.entries()) {
      expect(shapes[index]).toContain(`data-priority-mark="${priority}"`);
      expect(shapes[index]).toContain('aria-hidden="true"');
    }
    const paths = shapes.map((shape) =>
      shape.replace(/ class="[^"]*"|data-priority-mark="[^"]*"/g, ""),
    );
    expect(new Set(paths).size).toBe(priorities.length);
    expect(
      Object.fromEntries(
        priorities.map((priority) => [priority, toneOf(PRIORITY_MARKS[priority].className)]),
      ),
    ).toEqual({
      high: "text-warning",
      medium: "text-foreground",
      low: "text-muted-foreground",
      none: "text-muted-foreground",
    });
  });
});
