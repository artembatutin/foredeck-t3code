import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkItemRef, WorkPerson } from "@t3tools/contracts/fd/work-management";
import { create } from "zustand";

export interface WorkCommentDraft {
  readonly body: string;
  readonly mentions: ReadonlyArray<WorkPerson>;
}

export const EMPTY_DRAFT: WorkCommentDraft = { body: "", mentions: [] };

/** Unsent comments per item, kept for the session so closing an item does not lose one. */
export const useWorkCommentDrafts = create<{
  readonly byKey: Readonly<Record<string, WorkCommentDraft>>;
}>(() => ({ byKey: {} }));

const draftKey = (environmentId: EnvironmentId, ref: WorkItemRef) =>
  `${environmentId}:${ref.sourceId}:${ref.itemId}`;

/** The item's unsent comment; emptying the box forgets it. */
export function useWorkCommentDraft(environmentId: EnvironmentId, ref: WorkItemRef) {
  const key = draftKey(environmentId, ref);
  const draft = useWorkCommentDrafts((state) => state.byKey[key]) ?? EMPTY_DRAFT;
  const update = (change: (current: WorkCommentDraft) => WorkCommentDraft) =>
    useWorkCommentDrafts.setState((state) => {
      const next = change(state.byKey[key] ?? EMPTY_DRAFT);
      const byKey = { ...state.byKey, [key]: next };
      if (next.body.length === 0 && next.mentions.length === 0) delete byKey[key];
      return { byKey };
    });
  return { draft, update };
}

/** Whether the item holds an unsent comment; re-renders only when that answer changes. */
export function useWorkHasCommentDraft(environmentId: EnvironmentId, ref: WorkItemRef) {
  const key = draftKey(environmentId, ref);
  return useWorkCommentDrafts((state) => key in state.byKey);
}
