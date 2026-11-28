import type { ThreadId } from "@t3tools/contracts";
import type {
  WorkItemSummary,
  WorkNativeStatus,
  WorkThreadLink,
  WorkWaitingKind,
} from "@t3tools/contracts/fd/work-management";

import { linkPrompts, type WorkItemSignal } from "./model.ts";

/** The line at the top of an item's panel and the actions it offers; null when nothing waits. */
export interface WorkWaitingPanel {
  readonly kind: WorkWaitingKind;
  /** The thread the wait is about; null for an item no open thread works on. */
  readonly threadId: ThreadId | null;
  readonly markDone: boolean;
  readonly backToTodo: boolean;
}

/**
 * What the panel's top line offers for an item's signal and the link it is about. The status
 * actions are the link's own reverse prompts, so the line never offers a change the link's card
 * would not; an item nobody works on can go back to todo.
 */
export const workWaitingPanel = (input: {
  readonly signal: WorkItemSignal | null;
  readonly link: Pick<WorkThreadLink, "threadId" | "snapshot" | "run" | "origin"> | undefined;
  readonly item: Pick<WorkItemSummary, "status">;
  readonly writable: boolean;
  readonly statuses: ReadonlyArray<WorkNativeStatus>;
}): WorkWaitingPanel | null => {
  const { signal, link, item, writable, statuses } = input;
  if (signal === null || signal === "working") return null;
  if (link === undefined) {
    return signal === "unattended"
      ? {
          kind: signal,
          threadId: null,
          markDone: false,
          backToTodo: writable && statuses.includes("todo"),
        }
      : null;
  }
  const prompts = linkPrompts(link, item);
  return {
    kind: signal,
    threadId: link.threadId,
    markDone: prompts.markDone && writable && statuses.includes("done"),
    backToTodo: prompts.backToTodo && writable,
  };
};
