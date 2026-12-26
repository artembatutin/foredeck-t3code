import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AgentReviewProposal } from "@t3tools/contracts/fd/agent-review";
import { create } from "zustand";

import { rightPanelHostRef, useRightPanelStore } from "../../rightPanelStore";
import { newerProposal } from "./logic";

/**
 * What the card and the concern panel share: the answer of the last write, which can be newer
 * than the query's, and the concerns the owner unticked. Ticks are the owner's own choice and
 * never reach the server.
 */
export const useReviewDrafts = create<{
  readonly written: Readonly<Record<string, AgentReviewProposal>>;
  readonly unticked: Readonly<Record<string, ReadonlySet<string>>>;
}>(() => ({ written: {}, unticked: {} }));

const reviewKey = (environmentId: EnvironmentId, proposalId: string) =>
  `${environmentId}:${proposalId}`;

const NO_IDS: ReadonlySet<string> = new Set();

export function rememberWrittenProposal(
  environmentId: EnvironmentId,
  proposal: AgentReviewProposal,
) {
  const key = reviewKey(environmentId, proposal.id);
  useReviewDrafts.setState((state) => ({ written: { ...state.written, [key]: proposal } }));
}

export function setConcernTicked(
  environmentId: EnvironmentId,
  proposalId: string,
  concernId: string,
  ticked: boolean,
) {
  const key = reviewKey(environmentId, proposalId);
  useReviewDrafts.setState((state) => {
    const next = new Set(state.unticked[key] ?? NO_IDS);
    if (ticked) next.delete(concernId);
    else next.add(concernId);
    return { unticked: { ...state.unticked, [key]: next } };
  });
}

/** The proposal as the latest of the query and this client's writes has it. */
export function useShownProposal(
  environmentId: EnvironmentId,
  read: AgentReviewProposal | null,
): AgentReviewProposal | null {
  const written = useReviewDrafts((state) =>
    read === null ? undefined : state.written[reviewKey(environmentId, read.id)],
  );
  return newerProposal(read, written ?? null);
}

export function useUnticked(environmentId: EnvironmentId, proposalId: string): ReadonlySet<string> {
  return useReviewDrafts((state) => state.unticked[reviewKey(environmentId, proposalId)] ?? NO_IDS);
}

export const REVIEW_CONCERN_SURFACE_ID = "review-concern";

/** The concern of `proposalId` the thread's open panel shows, else null. */
export function useShownConcern(threadRef: ScopedThreadRef, proposalId: string): string | null {
  const threadKey = scopedThreadKey(rightPanelHostRef(threadRef));
  return useRightPanelStore((state) => {
    const panel = state.byThreadKey[threadKey];
    const surface = panel?.surfaces.find((each) => each.id === REVIEW_CONCERN_SURFACE_ID);
    return panel?.isOpen === true &&
      surface?.kind === "review-concern" &&
      surface.proposalId === proposalId &&
      surface.threadId === threadRef.threadId
      ? surface.concernId
      : null;
  });
}
