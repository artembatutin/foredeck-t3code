import type { ThreadId } from "@t3tools/contracts";
import { msg } from "gt-i18n";

/** How Work's start dialog and sheet explain the thread path, the same on each client. */
export const WORK_START_THREAD_TEXT = {
  title: msg("Work on it in a thread"),
  body: msg("An agent works on the item in a thread you can follow and steer."),
};

/** How an item leads to work on it: Start, which opens the dialog or sheet, and its open thread. */
export interface WorkStartEntry {
  /** Whether Start is offered. An open thread never hides it: a second attempt starts there too. */
  readonly start: boolean;
  /** The open thread Continue goes to; null when the item has none. */
  readonly continueThreadId: ThreadId | null;
  /** Which of the two the item leads with; null when it offers neither. */
  readonly primary: "continue" | "start" | null;
}

export const workStartEntry = (input: {
  /** Whether this session may start threads on the item's environment. */
  readonly canStart: boolean;
  readonly openThreadId: ThreadId | null;
}): WorkStartEntry => ({
  start: input.canStart,
  continueThreadId: input.openThreadId,
  primary: input.openThreadId !== null ? "continue" : input.canStart ? "start" : null,
});
