import type { ThreadId } from "@t3tools/contracts";

/** Which delivery of an item a linked thread works for, as the route's feature answers it. */
export interface WorkThreadDelivery {
  readonly deliveryId: string;
  /** What the thread does in the delivery, shown before its title. */
  readonly role: string;
  /** Whether the delivery is the item's latest. */
  readonly latest: boolean;
}

export type WorkThreadDeliveryOf = (threadId: ThreadId) => WorkThreadDelivery | null;

export interface WorkLinkedThreadRow<Link> {
  readonly link: Link;
  /** Null for a thread of no delivery. */
  readonly role: string | null;
}

/**
 * Orders an item's linked threads: the latest delivery's first, then those of no delivery, both
 * above the fold; earlier deliveries' threads go under it, each delivery's kept together.
 */
export const workLinkedThreadGroups = <Link extends { readonly threadId: ThreadId }>(
  links: ReadonlyArray<Link>,
  deliveryOf: WorkThreadDeliveryOf | null,
): {
  readonly shown: ReadonlyArray<WorkLinkedThreadRow<Link>>;
  readonly earlier: ReadonlyArray<WorkLinkedThreadRow<Link>>;
} => {
  if (deliveryOf === null)
    return { shown: links.map((link) => ({ link, role: null })), earlier: [] };
  const latest: Array<WorkLinkedThreadRow<Link>> = [];
  const loose: Array<WorkLinkedThreadRow<Link>> = [];
  const earlier = new Map<string, Array<WorkLinkedThreadRow<Link>>>();
  for (const link of links) {
    const delivery = deliveryOf(link.threadId);
    if (delivery === null) {
      loose.push({ link, role: null });
    } else if (delivery.latest) {
      latest.push({ link, role: delivery.role });
    } else {
      const rows = earlier.get(delivery.deliveryId) ?? [];
      rows.push({ link, role: delivery.role });
      earlier.set(delivery.deliveryId, rows);
    }
  }
  return { shown: [...latest, ...loose], earlier: [...earlier.values()].flat() };
};
