import type { AssistantOverview } from "@t3tools/contracts/fd/assistant";
import { mSource, msg, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { FactoryAssignmentRow, AssignmentAction } from "./workNavigation.ts";

type Assignment = AssistantOverview["assignments"][number];

/** What cancelling an assignment that runs outside Factory ends. */
export const ASSIGNMENT_CANCEL_TEXT = msg(
  "Its worker stops and the assignment ends. It cannot be resumed or retried afterwards; its conversation stays.",
);

/** How long a burst of Factory and Work changes settles before the overview is read again. */
export const OVERVIEW_CHANGE_SETTLE_MS = 400;

const ASSIGNMENT_STATE_LABELS: Record<string, string | Msg> = {
  draft: msg({ context: "assignment status" })`Draft`,
  queued: msg({ context: "assignment status" })`Queued`,
  launching: msg({ context: "assignment status" })`Starting`,
  "launch-uncertain": msg({ context: "assignment status" })`Needs review`,
  running: msg({ context: "assignment status" })`Running`,
  "needs-input": msg({ context: "assignment status" })`Needs input`,
  stopping: msg({ context: "assignment status" })`Stopping`,
  stopped: msg({ context: "assignment status" })`Stopped`,
  "awaiting-verification": msg({ context: "assignment status" })`To verify`,
  failed: msg({ context: "assignment status" })`Failed`,
  completed: msg({ context: "assignment status" })`Completed`,
  cancelled: msg({ context: "assignment status" })`Cancelled`,
};

export const ASSIGNMENT_ACTION_LABELS: Record<AssignmentAction, string | Msg> = {
  stop: msg({ context: "verb, stops an assignment" })`Stop`,
  resume: msg({ context: "verb, resumes an assignment" })`Resume`,
  retry: msg({ context: "verb, retries an assignment" })`Retry`,
  cancel: msg({ context: "verb, cancels an assignment" })`Cancel`,
};

/**
 * Who proposed a brief and who authorized it, as one line for an idea or the assignment queued
 * from it. Null when an older server said neither.
 */
export function briefProvenance(
  row: Pick<Assignment, "origin" | "authorizedBy">,
  resolve: M = mSource,
): string | null {
  if (row.origin === undefined) return null;
  const rater = row.origin === "rater";
  switch (row.authorizedBy) {
    case "intake":
      return resolve(msg`Proposed by the rater, authorized by automatic intake.`);
    case "owner":
      return resolve(
        rater
          ? msg`Proposed by the rater, authorized by you.`
          : msg`Proposed and authorized by you.`,
      );
    default:
      return resolve(
        rater ? msg`Proposed by the rater, not authorized yet.` : msg`Proposed by you.`,
      );
  }
}

export type AssignmentTone = "success" | "error" | "warning" | "neutral";

/**
 * What an assignment's row says its state is and how it reads: its delivery's next action where it
 * has one, which stays true whatever the chat said while it ran, else its own state.
 */
export function assignmentStatus(
  item: Pick<Assignment, "state">,
  row: Pick<FactoryAssignmentRow, "nextAction"> | null,
  resolve: M = mSource,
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
