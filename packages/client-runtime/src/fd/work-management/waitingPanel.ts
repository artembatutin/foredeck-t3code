import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkHeldResult,
  type WorkProposal,
  workItemHeld,
  type WorkItemSummary,
  type WorkNativeStatus,
  type WorkThreadLink,
  type WorkWaitingKind,
} from "@t3tools/contracts/fd/work-management";
import { mSource } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  linkPrompts,
  WORK_HELD_DELIVERY_LINES,
  WORK_HELD_THREAD_FINISHED_NO_DONE,
  WORK_HELD_THREAD_LINES,
  WORK_WAITING_LINES,
  WORK_WAITING_PLAN_READY,
  WORK_WAITING_PROPOSED,
  WORK_WAITING_UNPROPOSED,
  type WorkItemSignal,
  workLinkPlansOnly,
} from "./model.ts";
import { workProposalAllCreated } from "./proposal.ts";

/**
 * What a finished Break down thread left for its owner: items to review, nothing, or not read yet.
 * Unread keeps the proposed line, so a slow read never flashes a wrong "proposed nothing".
 */
export type WorkBreakdownProposal = "proposed" | "none" | "unknown";

/**
 * The thread's proposal as read (undefined until read). A proposal waits while it is open with an
 * entry not created yet; one whose items were all created still reads as proposed.
 */
export const workBreakdownProposal = (
  proposal: WorkProposal | null | undefined,
): WorkBreakdownProposal => {
  if (proposal === undefined) return "unknown";
  if (proposal === null) return "none";
  if (workProposalAllCreated(proposal)) return "proposed";
  return proposal.state === "open" &&
    proposal.entries.some((entry) => entry.outcome?.type !== "created")
    ? "proposed"
    : "none";
};

/** The finished Break down thread whose proposal decides an item's line, else null. */
export const workBreakdownThread = (
  signal: WorkItemSignal | null,
  link: Pick<WorkThreadLink, "threadId" | "snapshot"> | undefined,
  item: Pick<WorkItemSummary, "held">,
): ThreadId | null => {
  if (signal !== "finished") return null;
  if (link !== undefined) return link.snapshot.mode === "breakdown" ? link.threadId : null;
  return item.held?.ended === "proposal" ? (item.held.threadId ?? null) : null;
};

/** What `workBreakdownThread`'s thread proposed, from a `breakdownProposals` read. */
export const workBreakdownProposalOf = (
  proposals: ReadonlyMap<ThreadId, WorkBreakdownProposal>,
  threadId: ThreadId | null,
): WorkBreakdownProposal =>
  threadId === null ? "unknown" : (proposals.get(threadId) ?? "unknown");

/** A row's signal: a Break down that proposed nothing is no result to review. */
export const workRowSignal = (
  signal: WorkItemSignal | null,
  breakdownProposal: WorkBreakdownProposal,
): WorkItemSignal | null => (signal === "finished" && breakdownProposal === "none" ? null : signal);

/** The line at the top of an item's panel and the actions it offers; null when nothing waits. */
export interface WorkWaitingPanel {
  readonly kind: WorkWaitingKind;
  /** The thread the wait is about, or that holds a proposal; else null. */
  readonly threadId: ThreadId | null;
  readonly markDone: boolean;
  readonly backToTodo: boolean;
  /** Start the work: a Scope or Plan run finished and the item is still to do. */
  readonly start: boolean;
  /** A Break down run finished: its result is the proposal in its thread, never done. */
  readonly proposed: boolean;
  /** A Break down run finished without proposing: Continue or Start another, never done. */
  readonly unproposed: boolean;
  /** Drop the held result. Only where no open thread carries the wait, or it would change nothing. */
  readonly dismiss: boolean;
  /** What ended, when the wait is a held result rather than an open thread's. */
  readonly held: WorkHeldResult["ended"] | null;
}

/**
 * What the panel's top line offers for an item's signal and the link it is about. The status
 * actions are the link's own reverse prompts, so the line never offers a change the link's card
 * would not; an item nobody works on can go back to todo. A held result with no open thread
 * behind it offers Dismiss, and Mark done only where the source takes done and a run finished.
 */
export const workWaitingPanel = (input: {
  readonly signal: WorkItemSignal | null;
  readonly link: Pick<WorkThreadLink, "threadId" | "snapshot" | "run" | "origin"> | undefined;
  readonly item: Pick<WorkItemSummary, "status" | "held">;
  readonly writable: boolean;
  readonly statuses: ReadonlyArray<WorkNativeStatus>;
  /** The proposal of the thread `workBreakdownThread` names; unknown when there is none. */
  readonly breakdownProposal?: WorkBreakdownProposal;
}): WorkWaitingPanel | null => {
  const { signal, link, item, writable, statuses } = input;
  const nothingProposed = input.breakdownProposal === "none";
  if (signal === null || signal === "working") return null;
  if (link === undefined) {
    if (signal === "unattended") {
      return {
        kind: signal,
        threadId: null,
        markDone: false,
        backToTodo: writable && statuses.includes("todo"),
        start: false,
        proposed: false,
        unproposed: false,
        dismiss: false,
        held: null,
      };
    }
    if (item.held === undefined || !workItemHeld(item) || signal !== item.held.outcome) return null;
    // A cancelled delivery's item is out of the queue, which its Factory section says and undoes.
    if (item.held.ended === "delivery" && item.held.outcome === "stopped") return null;
    const proposal = item.held.ended === "proposal";
    const unproposed = proposal && signal === "finished" && nothingProposed;
    return {
      kind: signal,
      threadId: proposal ? (item.held.threadId ?? null) : null,
      markDone: !proposal && signal === "finished" && writable && statuses.includes("done"),
      backToTodo:
        signal !== "finished" &&
        item.status === "in_progress" &&
        writable &&
        statuses.includes("todo"),
      start: unproposed && writable,
      proposed: proposal && signal === "finished" && !nothingProposed,
      unproposed,
      dismiss: writable,
      held: item.held.ended,
    };
  }
  const prompts = linkPrompts(link, item);
  const breakdown = signal === "finished" && link.snapshot.mode === "breakdown";
  const unproposed = breakdown && nothingProposed;
  return {
    kind: signal,
    threadId: link.threadId,
    markDone: prompts.markDone && writable && statuses.includes("done"),
    backToTodo: prompts.backToTodo && writable,
    start:
      (unproposed ||
        (signal === "finished" &&
          workLinkPlansOnly(link) &&
          link.snapshot.mode !== "breakdown" &&
          item.status === "todo")) &&
      writable,
    proposed: breakdown && !nothingProposed,
    unproposed,
    dismiss: false,
    held: null,
  };
};

/**
 * The panel's one line. A held result has no open thread behind it, so its wording names only what
 * the line offers: a delivery's own where a delivery ended, else the run's.
 */
export const workWaitingLine = (
  panel: Pick<WorkWaitingPanel, "kind" | "held" | "markDone" | "start" | "proposed" | "unproposed">,
  resolve: M = mSource,
): string => {
  const { kind, held } = panel;
  if (panel.proposed) return resolve(WORK_WAITING_PROPOSED);
  if (panel.unproposed) return resolve(WORK_WAITING_UNPROPOSED);
  if (panel.start) return resolve(WORK_WAITING_PLAN_READY);
  if (held === null || (kind !== "finished" && kind !== "failed" && kind !== "stopped")) {
    return resolve(WORK_WAITING_LINES[kind]);
  }
  if (held === "delivery" && kind !== "stopped") return resolve(WORK_HELD_DELIVERY_LINES[kind]);
  return resolve(
    kind === "finished" && !panel.markDone
      ? WORK_HELD_THREAD_FINISHED_NO_DONE
      : WORK_HELD_THREAD_LINES[kind],
  );
};
