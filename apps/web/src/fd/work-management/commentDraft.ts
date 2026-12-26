import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkComment, WorkItemRef, WorkPerson } from "@t3tools/contracts/fd/work-management";
import { create } from "zustand";

export interface WorkCommentDraft {
  readonly body: string;
  readonly mentions: ReadonlyArray<WorkPerson>;
  /** The comment the draft answers; its quote goes in front of the body only when it is sent. */
  readonly replyTo?: WorkComment;
}

export const EMPTY_DRAFT: WorkCommentDraft = { body: "", mentions: [] };

/** Unsent comments per item, kept for the session so closing an item does not lose one. */
export const useWorkCommentDrafts = create<{
  readonly byKey: Readonly<Record<string, WorkCommentDraft>>;
}>(() => ({ byKey: {} }));

const draftKey = (environmentId: EnvironmentId, ref: WorkItemRef) =>
  `${environmentId}:${ref.sourceId}:${ref.itemId}`;

/** The item's unsent comment; emptying the box forgets it, unless it still answers a comment. */
export function useWorkCommentDraft(environmentId: EnvironmentId, ref: WorkItemRef) {
  const key = draftKey(environmentId, ref);
  const draft = useWorkCommentDrafts((state) => state.byKey[key]) ?? EMPTY_DRAFT;
  const update = (change: (current: WorkCommentDraft) => WorkCommentDraft) =>
    useWorkCommentDrafts.setState((state) => {
      const next = change(state.byKey[key] ?? EMPTY_DRAFT);
      const byKey = { ...state.byKey, [key]: next };
      if (next.body.length === 0 && next.mentions.length === 0 && next.replyTo === undefined) {
        delete byKey[key];
      }
      return { byKey };
    });
  return { draft, update };
}

/** Whether the item holds unsent text; re-renders only when that answer changes. */
export function useWorkHasCommentDraft(environmentId: EnvironmentId, ref: WorkItemRef) {
  const key = draftKey(environmentId, ref);
  return useWorkCommentDrafts((state) => (state.byKey[key]?.body.length ?? 0) > 0);
}
