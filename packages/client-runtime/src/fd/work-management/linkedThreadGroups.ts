import type { ThreadId } from "@t3tools/contracts";
import { mFallback, msg, part, plural, type M } from "gt-i18n";

/** How a delivery ended, and when: delivered once its work merged, or cancelled. */
export interface WorkDeliveryEnd {
  readonly outcome: "delivered" | "cancelled";
  readonly at: string;
}

/** Which delivery of an item a linked thread works for, as the route's feature answers it. */
export interface WorkThreadDelivery {
  readonly deliveryId: string;
  /** What the thread does in the delivery, shown before its title. */
  readonly role: string;
  /** Whether the delivery is the item's latest. */
  readonly latest: boolean;
  /** Absent or null while the delivery has not ended. */
  readonly ended?: WorkDeliveryEnd | null | undefined;
}

export type WorkThreadDeliveryOf = (threadId: ThreadId) => WorkThreadDelivery | null;

export interface WorkLinkedThreadRow<Link> {
  readonly link: Link;
  /** Null for a thread of no delivery. */
  readonly role: string | null;
}

/** The latest delivery's threads once every one of them settled, folded under one line. */
export interface WorkSettledThreads<Link> {
  readonly rows: ReadonlyArray<WorkLinkedThreadRow<Link>>;
  /** Each role once, in row order. */
  readonly roles: ReadonlyArray<string>;
  readonly ended: WorkDeliveryEnd | null;
}

/**
 * Orders an item's linked threads: the latest delivery's first, then those of no delivery, both
 * above the fold; earlier deliveries' threads go under it, each delivery's kept together. When
 * every thread of the latest delivery is settled they go to `settled` instead of `shown`.
 */
export const workLinkedThreadGroups = <
  Link extends { readonly threadId: ThreadId; readonly settledAt?: string | undefined },
>(
  links: ReadonlyArray<Link>,
  deliveryOf: WorkThreadDeliveryOf | null,
): {
  readonly settled: WorkSettledThreads<Link> | null;
  readonly shown: ReadonlyArray<WorkLinkedThreadRow<Link>>;
  readonly earlier: ReadonlyArray<WorkLinkedThreadRow<Link>>;
} => {
  if (deliveryOf === null)
    return { settled: null, shown: links.map((link) => ({ link, role: null })), earlier: [] };
  const latest: Array<{ readonly link: Link; readonly role: string }> = [];
  const loose: Array<WorkLinkedThreadRow<Link>> = [];
  const earlier = new Map<string, Array<WorkLinkedThreadRow<Link>>>();
  let ended: WorkDeliveryEnd | null = null;
  for (const link of links) {
    const delivery = deliveryOf(link.threadId);
    if (delivery === null) {
      loose.push({ link, role: null });
    } else if (delivery.latest) {
      latest.push({ link, role: delivery.role });
      ended = delivery.ended ?? null;
    } else {
      const rows = earlier.get(delivery.deliveryId) ?? [];
      rows.push({ link, role: delivery.role });
      earlier.set(delivery.deliveryId, rows);
    }
  }
  const settled =
    latest.length > 0 && latest.every((row) => row.link.settledAt !== undefined)
      ? { rows: latest, roles: [...new Set(latest.map((row) => row.role))], ended }
      : null;
  return {
    settled,
    shown: settled === null ? [...latest, ...loose] : loose,
    earlier: [...earlier.values()].flat(),
  };
};

/**
 * The line a delivery's settled threads fold under. Once the delivery ended, Factory's section
 * says how and when, so the line names only the threads.
 */
export const workSettledThreadsLine = (
  settled: WorkSettledThreads<unknown>,
  resolve: M = mFallback,
): string => {
  const roles = settled.roles.join(", ");
  if (settled.ended === null) {
    return resolve(
      msg({ context: "the settled threads of an item's latest delivery" })`Settled · ${{ roles }}`,
    );
  }
  const count = settled.rows.length;
  return resolve(
    msg({
      context: "the threads of an item's ended delivery, then their roles",
    })`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })} · ${{ roles }}`,
  );
};
