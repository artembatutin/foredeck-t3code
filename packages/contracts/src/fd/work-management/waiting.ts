import * as Schema from "effect/Schema";

/** What a linked thread is doing now, as the server and every client read its shell. */
export type WorkLinkThreadState =
  | "working"
  | "needs-input"
  | "idle"
  | "settled"
  | "archived"
  | "missing";

/** What an item waits on its owner for, most pressing first. */
const WORK_WAITING_KINDS = ["needs-input", "failed", "stopped", "finished", "unattended"] as const;
export const WorkWaitingKind = Schema.Literals(WORK_WAITING_KINDS);
export type WorkWaitingKind = typeof WorkWaitingKind.Type;

/** How an ended run or delivery reads once nothing else is open on the item. */
export const WORK_HELD_OUTCOMES = ["finished", "failed", "stopped"] as const;
export type WorkHeldOutcome = (typeof WORK_HELD_OUTCOMES)[number];

/** A terminal run status as an outcome. One this build does not know is stopped, never finished. */
export const workRunOutcome = (runStatus: string): WorkHeldOutcome => {
  switch (runStatus) {
    case "completed":
      return "finished";
    case "failed":
      return "failed";
    default:
      return "stopped";
  }
};

/** The item fields the rule reads; a `WorkItemSummary` satisfies it. */
export interface WorkWaitingItem {
  readonly status: string;
  readonly held?: { readonly outcome: WorkHeldOutcome } | undefined;
  /** A thread or delivery was linked to it once, its link since settled or not. */
  readonly worked?: boolean | undefined;
}

/**
 * Whether a result of the item waits on the person, which keeps it out of Ready and out of every
 * scheduled or automatic delivery until they act. A closed item holds nothing.
 */
export const workItemHeld = (item: WorkWaitingItem): boolean =>
  item.held !== undefined && item.status !== "done" && item.status !== "cancelled";

/** The link fields the rule reads; a `WorkThreadLink` satisfies it. */
export interface WorkWaitingLink {
  readonly origin?: string | undefined;
  readonly run: { readonly status: string } | null;
}

const isOpen = (thread: WorkLinkThreadState) =>
  thread === "working" || thread === "needs-input" || thread === "idle";

const RANK: Record<WorkWaitingKind, number> = {
  "needs-input": 0,
  failed: 1,
  stopped: 2,
  finished: 3,
  unattended: 4,
};

/**
 * What one linked thread asks of the owner. A Factory link asks nothing here, since Factory states
 * what its deliveries wait on, and a settled, archived or missing thread holds no claim. A run
 * status this build does not know reads as stopped, never as finished.
 */
export const workLinkWaiting = (
  link: WorkWaitingLink,
  thread: WorkLinkThreadState,
): Exclude<WorkWaitingKind, "unattended"> | "working" | null => {
  if (link.origin === "factory" || !isOpen(thread)) return null;
  if (thread !== "idle") return thread;
  return link.run === null ? null : workRunOutcome(link.run.status);
};

/**
 * What an item waits on its owner for, or null. An open thread's state comes first, then the held
 * result, so the wait outlives a settled thread's link; a running thread waits on nothing.
 * `unattended` is an in-progress item some thread or delivery worked on with none open and nothing held.
 */
export const workItemWaiting = <Link extends WorkWaitingLink>(
  item: WorkWaitingItem,
  links: ReadonlyArray<Link> | undefined,
  threadOf: (link: Link) => WorkLinkThreadState,
): WorkWaitingKind | null => {
  if (item.status === "done" || item.status === "cancelled") return null;
  let open = false;
  let working = false;
  let waiting: WorkWaitingKind | null = null;
  if (links !== undefined) {
    for (const link of links) {
      const thread = threadOf(link);
      open ||= isOpen(thread);
      const kind = workLinkWaiting(link, thread);
      if (kind === "needs-input") return kind;
      if (kind === "working") working = true;
      else if (kind !== null && (waiting === null || RANK[kind] < RANK[waiting])) waiting = kind;
    }
  }
  if (working) return null;
  return (
    waiting ??
    item.held?.outcome ??
    (item.status === "in_progress" &&
    !open &&
    (item.worked === true || (links !== undefined && links.length > 0))
      ? "unattended"
      : null)
  );
};
