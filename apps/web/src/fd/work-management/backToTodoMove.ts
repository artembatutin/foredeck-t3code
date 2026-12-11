import type { WorkItemDetail } from "@t3tools/contracts/fd/work-management";

/**
 * Where "Move back" takes an item: one named status of the source's own, the native To do,
 * a choice among several named to-do statuses, or nowhere when the source offers none.
 */
export type WorkBackToTodoMove =
  | { readonly _tag: "transition"; readonly name: string; readonly transitionId: string }
  | { readonly _tag: "native" }
  | { readonly _tag: "choose" }
  | null;

export const workBackToTodoMove = (
  item: Pick<WorkItemDetail, "capabilities" | "transitions">,
): WorkBackToTodoMove => {
  if (!item.capabilities.transitions) {
    return item.capabilities.statuses.includes("todo") ? { _tag: "native" } : null;
  }
  const toTodo = item.transitions.filter(
    (transition) => transition.to === "todo" && !transition.requiresFields,
  );
  const first = toTodo[0];
  if (first === undefined) return null;
  if (toTodo.some((transition) => transition.toName !== first.toName)) return { _tag: "choose" };
  return { _tag: "transition", name: first.toName, transitionId: first.id };
};
