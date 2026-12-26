import {
  type WorkDraft,
  type WorkDraftField,
  workDraftChanged,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkItemRef, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { create } from "zustand";

/** Unsaved title and description edits per item, kept for the session so closing an item does not lose one. */
export const useWorkTextDrafts = create<{
  readonly byKey: Readonly<Record<string, WorkDraft>>;
}>(() => ({ byKey: {} }));

const draftKey = (environmentId: EnvironmentId, ref: WorkItemRef, field: WorkDraftField) =>
  `${environmentId}:${ref.sourceId}:${ref.itemId}:${field}`;

type DraftChange = WorkDraft | null | ((current: WorkDraft | null) => WorkDraft | null);

/** The item's open edit of one field, with the revision it started from; null forgets it. */
export function useWorkTextDraft(
  environmentId: EnvironmentId,
  ref: WorkItemRef,
  field: WorkDraftField,
) {
  const key = draftKey(environmentId, ref, field);
  const draft = useWorkTextDrafts((state) => state.byKey[key]) ?? null;
  const setDraft = (change: DraftChange) =>
    useWorkTextDrafts.setState((state) => {
      const next = typeof change === "function" ? change(state.byKey[key] ?? null) : change;
      const byKey = { ...state.byKey };
      if (next === null) delete byKey[key];
      else byKey[key] = next;
      return { byKey };
    });
  return [draft, setDraft] as const;
}

/** Leaving an item forgets its drafts that would change nothing; only real edits are kept. */
export function forgetUnchangedWorkTextDrafts(
  environmentId: EnvironmentId,
  item: Pick<WorkItemSummary, "ref" | "title"> & { readonly body?: string },
) {
  useWorkTextDrafts.setState((state) => {
    const byKey = { ...state.byKey };
    for (const field of ["title", "body"] as const) {
      const key = draftKey(environmentId, item.ref, field);
      const draft = byKey[key];
      if (draft !== undefined && !workDraftChanged(draft, item)) delete byKey[key];
    }
    return { byKey };
  });
}
