import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  followWorkProposal,
  settleWorkProposalWrite,
  workProposalDraft,
  type WorkProposalDraft,
  type WorkProposalRow,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  WorkProposal,
  WorkProposalId,
  WorkProposalWriteResult,
} from "@t3tools/contracts/fd/work-management";
import { create } from "zustand";

import { rightPanelHostRef, useRightPanelStore } from "../../rightPanelStore";

export type EditWorkProposalDraft = (
  change: (draft: WorkProposalDraft) => WorkProposalDraft,
) => void;

/**
 * The owner's edits to each proposal, shared by the card and the item panel so the card's Save,
 * its unsaved state and the changed-underneath choice cover edits made in either.
 */
const useProposalDrafts = create<{
  readonly byKey: Readonly<Record<string, WorkProposalDraft>>;
}>(() => ({ byKey: {} }));

const draftKey = (environmentId: EnvironmentId, proposalId: WorkProposalId) =>
  `${environmentId}:${proposalId}`;

const followed = (held: WorkProposalDraft | undefined, proposal: WorkProposal) =>
  followWorkProposal(held ?? null, proposal) ?? workProposalDraft(proposal);

/** The draft over `proposal`, followed in render; only an edit or a settled write stores it. */
export function useWorkProposalDraft(environmentId: EnvironmentId, proposal: WorkProposal) {
  const key = draftKey(environmentId, proposal.id);
  const draft = followed(
    useProposalDrafts((state) => state.byKey[key]),
    proposal,
  );
  const store = (next: (current: WorkProposalDraft) => WorkProposalDraft) =>
    useProposalDrafts.setState((state) => ({
      byKey: { ...state.byKey, [key]: next(followed(state.byKey[key], proposal)) },
    }));
  const edit: EditWorkProposalDraft = (change) => store(change);
  const settle = (result: WorkProposalWriteResult) =>
    store((current) => settleWorkProposalWrite(current, result) ?? current);
  return { draft, edit, settle };
}

export function dropWorkProposalDraft(environmentId: EnvironmentId, proposalId: WorkProposalId) {
  const key = draftKey(environmentId, proposalId);
  useProposalDrafts.setState((state) => {
    if (!(key in state.byKey)) return state;
    const { [key]: _dropped, ...byKey } = state.byKey;
    return { byKey };
  });
}

export const PROPOSAL_ITEM_SURFACE_ID = "proposal-item";

/** Shows a proposed item in the thread's right panel, in the one tab proposals reuse. */
export function openWorkProposalItem(
  panelRef: ScopedThreadRef,
  threadId: ThreadId,
  proposalId: WorkProposalId,
  row: Pick<WorkProposalRow, "entry" | "position">,
) {
  useRightPanelStore.getState().openProposalItem(panelRef, {
    id: PROPOSAL_ITEM_SURFACE_ID,
    kind: "proposal-item",
    threadId,
    proposalId,
    entryId: row.entry.id,
    position: row.position,
  });
}

/** The entry of `proposalId` the thread's open panel shows, else null. */
export function useShownWorkProposalEntry(
  threadRef: ScopedThreadRef,
  proposalId: WorkProposalId,
): string | null {
  const threadKey = scopedThreadKey(rightPanelHostRef(threadRef));
  return useRightPanelStore((state) => {
    const panel = state.byThreadKey[threadKey];
    const surface = panel?.surfaces.find((each) => each.id === PROPOSAL_ITEM_SURFACE_ID);
    return panel?.isOpen === true &&
      surface?.kind === "proposal-item" &&
      surface.proposalId === proposalId &&
      surface.threadId === threadRef.threadId
      ? surface.entryId
      : null;
  });
}
