import type { ThreadId } from "@t3tools/contracts";
import {
  type WorkHeldResult,
  workItemHeld,
  type WorkItemSummary,
  type WorkNativeStatus,
  type WorkThreadLink,
  type WorkWaitingKind,
} from "@t3tools/contracts/fd/work-management";
import { mFallback } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  linkPrompts,
  WORK_HELD_DELIVERY_LINES,
  WORK_HELD_THREAD_FINISHED_NO_DONE,
  WORK_HELD_THREAD_LINES,
  WORK_WAITING_LINES,
  WORK_WAITING_PLAN_READY,
  WORK_WAITING_PROPOSED,
  type WorkItemSignal,
  workLinkPlansOnly,
} from "./model.ts";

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
}): WorkWaitingPanel | null => {
  const { signal, link, item, writable, statuses } = input;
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
        dismiss: false,
        held: null,
      };
    }
    if (item.held === undefined || !workItemHeld(item) || signal !== item.held.outcome) return null;
    // A cancelled delivery's item is out of the queue, which its Factory section says and undoes.
    if (item.held.ended === "delivery" && item.held.outcome === "stopped") return null;
    const proposal = item.held.ended === "proposal";
    return {
      kind: signal,
      threadId: proposal ? (item.held.threadId ?? null) : null,
      markDone: !proposal && signal === "finished" && writable && statuses.includes("done"),
      backToTodo:
        signal !== "finished" &&
        item.status === "in_progress" &&
        writable &&
        statuses.includes("todo"),
      start: false,
      proposed: proposal && signal === "finished",
      dismiss: writable,
      held: item.held.ended,
    };
  }
  const prompts = linkPrompts(link, item);
  return {
    kind: signal,
    threadId: link.threadId,
    markDone: prompts.markDone && writable && statuses.includes("done"),
    backToTodo: prompts.backToTodo && writable,
    start:
      signal === "finished" &&
      workLinkPlansOnly(link) &&
      link.snapshot.mode !== "breakdown" &&
      item.status === "todo" &&
      writable,
    proposed: signal === "finished" && link.snapshot.mode === "breakdown",
    dismiss: false,
    held: null,
  };
};

/**
 * The panel's one line. A held result has no open thread behind it, so its wording names only what
 * the line offers: a delivery's own where a delivery ended, else the run's.
 */
export const workWaitingLine = (
  panel: Pick<WorkWaitingPanel, "kind" | "held" | "markDone" | "start" | "proposed">,
  resolve: M = mFallback,
): string => {
  const { kind, held } = panel;
  if (panel.proposed) return resolve(WORK_WAITING_PROPOSED);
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
