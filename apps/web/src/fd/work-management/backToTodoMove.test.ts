import { describe, expect, it } from "vite-plus/test";
import type { WorkItemDetail } from "@t3tools/contracts/fd/work-management";

import { workBackToTodoMove } from "./backToTodoMove";

const transition = (id: string, to: string, toName: string, requiresFields = false) => ({
  id,
  name: toName,
  to,
  toName,
  requiresFields,
});
const item = (
  transitions: ReadonlyArray<ReturnType<typeof transition>>,
  statuses: ReadonlyArray<string> = ["todo", "in_progress", "done"],
) =>
  ({
    capabilities: { transitions: transitions.length > 0, statuses },
    transitions,
  }) as unknown as Pick<WorkItemDetail, "capabilities" | "transitions">;

describe("workBackToTodoMove", () => {
  it("moves to the native To do on a source without its own statuses", () => {
    expect(workBackToTodoMove(item([]))).toEqual({ _tag: "native" });
  });

  it("offers nothing where the source has no to-do status", () => {
    expect(workBackToTodoMove(item([], ["in_progress", "done"]))).toBeNull();
  });

  it("names the one to-do status the source's transitions reach", () => {
    expect(
      workBackToTodoMove(
        item([transition("41", "todo", "Backlog"), transition("51", "done", "Done")]),
      ),
    ).toEqual({ _tag: "transition", name: "Backlog", transitionId: "41" });
  });

  it("offers nothing when no transition reaches a to-do status, or only one needing fields", () => {
    expect(workBackToTodoMove(item([transition("51", "done", "Done")]))).toBeNull();
    expect(workBackToTodoMove(item([transition("41", "todo", "Backlog", true)]))).toBeNull();
  });

  it("asks which one when transitions reach several to-do statuses", () => {
    expect(
      workBackToTodoMove(
        item([transition("41", "todo", "Backlog"), transition("42", "todo", "On Hold")]),
      ),
    ).toEqual({ _tag: "choose" });
  });
});
