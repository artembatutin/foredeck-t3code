import type { AssistantOverview } from "@t3tools/contracts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import type { FactoryAssignmentRow, AssignmentAction } from "./workNavigation.ts";

type Assignment = AssistantOverview["assignments"][number];

/** What cancelling an assignment that runs outside Factory ends. */
export const ASSIGNMENT_CANCEL_TEXT = msg(
  "Its worker stops and the assignment ends. It cannot be resumed or retried afterwards; its conversation stays.",
);

/** How long a burst of Factory and Work changes settles before the overview is read again. */
export const OVERVIEW_CHANGE_SETTLE_MS = 400;

const ASSIGNMENT_STATE_LABELS: Record<string, string> = {
  draft: msg("Draft", { $context: "assignment status" }),
  queued: msg("Queued", { $context: "assignment status" }),
  launching: msg("Starting", { $context: "assignment status" }),
  "launch-uncertain": msg("Needs review", { $context: "assignment status" }),
  running: msg("Running", { $context: "assignment status" }),
  "needs-input": msg("Needs input", { $context: "assignment status" }),
  stopping: msg("Stopping", { $context: "assignment status" }),
  stopped: msg("Stopped", { $context: "assignment status" }),
  "awaiting-verification": msg("To verify", { $context: "assignment status" }),
  failed: msg("Failed", { $context: "assignment status" }),
  completed: msg("Completed", { $context: "assignment status" }),
  cancelled: msg("Cancelled", { $context: "assignment status" }),
};

export const ASSIGNMENT_ACTION_LABELS: Record<AssignmentAction, string> = {
  stop: msg("Stop", { $context: "verb, stops an assignment" }),
  resume: msg("Resume", { $context: "verb, resumes an assignment" }),
  retry: msg("Retry", { $context: "verb, retries an assignment" }),
  cancel: msg("Cancel", { $context: "verb, cancels an assignment" }),
};

export type AssignmentTone = "success" | "error" | "warning" | "neutral";

/**
 * What an assignment's row says its state is and how it reads: its delivery's next action where it
 * has one, which stays true whatever the chat said while it ran, else its own state.
 */
export function assignmentStatus(
  item: Pick<Assignment, "state">,
  row: Pick<FactoryAssignmentRow, "nextAction"> | null,
  resolve: MFunctionType = mFallback,
): { readonly label: string; readonly tone: AssignmentTone } {
  const next = row?.nextAction ?? null;
  const known = ASSIGNMENT_STATE_LABELS[item.state];
  if (next !== null) return { label: next.title, tone: next.forYou ? "warning" : "neutral" };
  return {
    label: known === undefined ? item.state : resolve(known),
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
