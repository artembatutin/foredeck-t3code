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
  if (link.run === null) return null;
  switch (link.run.status) {
    case "completed":
      return "finished";
    case "failed":
      return "failed";
    default:
      return "stopped";
  }
};

/**
 * What an item waits on its owner for, or null. Derived on every read and stored nowhere, so it
 * clears when the owner closes the item, a new run starts or the link goes. A running thread is not
 * waiting, whatever an earlier run of another thread left behind. `unattended` is an item in
 * progress with no open thread at all, a Factory one included.
 */
export const workItemWaiting = <Link extends WorkWaitingLink>(
  item: { readonly status: string },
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
  return waiting ?? (item.status === "in_progress" && !open ? "unattended" : null);
};
