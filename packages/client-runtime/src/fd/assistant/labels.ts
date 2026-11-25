import type { AssistantOverview } from "@t3tools/contracts";

import type { FactoryAssignmentRow, AssignmentAction } from "./workNavigation.ts";

type Assignment = AssistantOverview["assignments"][number];

/** What cancelling an assignment that runs outside Factory ends. */
export const ASSIGNMENT_CANCEL_TEXT =
  "Its worker stops and the assignment ends. It cannot be resumed or retried afterwards; its conversation stays.";

/** How long a burst of Factory and Work changes settles before the overview is read again. */
export const OVERVIEW_CHANGE_SETTLE_MS = 400;

export const ASSIGNMENT_STATE_LABELS: Record<string, string> = {
  draft: "Draft",
  queued: "Queued",
  launching: "Starting",
  "launch-uncertain": "Needs review",
  running: "Running",
  "needs-input": "Needs input",
  stopping: "Stopping",
  stopped: "Stopped",
  "awaiting-verification": "To verify",
  failed: "Failed",
  completed: "Completed",
  cancelled: "Cancelled",
};

export const ASSIGNMENT_ACTION_LABELS: Record<AssignmentAction, string> = {
  stop: "Stop",
  resume: "Resume",
  retry: "Retry",
  cancel: "Cancel",
};

export type AssignmentTone = "success" | "error" | "warning" | "neutral";

/**
 * What an assignment's row says its state is and how it reads: its delivery's next action where it
 * has one, which stays true whatever the chat said while it ran, else its own state.
 */
export function assignmentStatus(
  item: Pick<Assignment, "state">,
  row: Pick<FactoryAssignmentRow, "nextAction"> | null,
): { readonly label: string; readonly tone: AssignmentTone } {
  const next = row?.nextAction ?? null;
  if (next !== null) return { label: next.title, tone: next.forYou ? "warning" : "neutral" };
  return {
    label: ASSIGNMENT_STATE_LABELS[item.state] ?? item.state,
    tone:
      item.state === "completed"
        ? "success"
        : item.state === "failed"
          ? "error"
          : ["needs-input", "launch-uncertain", "awaiting-verification"].includes(item.state)
            ? "warning"
            : "neutral",
  };
}
