import type { FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { AnyRouter } from "@tanstack/react-router";
import type { AtomRegistry } from "effect/reactivity";

import { threadNotificationTag } from "../../threadNotifications";
import { factoryFleetRowTarget } from "./fleetView";
import { factoryBlockedFleetAtom } from "./blockedFleet";

/** What notifications read of one blocked delivery. */
export type FactoryBlockedDelivery = Pick<
  FactoryFleetRow,
  "environmentId" | "deliveryId" | "projectId" | "itemRef" | "itemKey" | "title" | "needsYou"
>;

/** The fleet as notifications read it. */
export interface FactoryBlockedFleet {
  /** Environments whose deliveries are read now. */
  readonly read: ReadonlyArray<EnvironmentId>;
  /** Environments that serve Factory, read or not connected; any other is forgotten. */
  readonly known: ReadonlyArray<EnvironmentId>;
  readonly blocked: ReadonlyArray<FactoryBlockedDelivery>;
}

/** How the thread notification coordinator presents and withdraws a Factory notification. */
export interface FactoryNotifier {
  readonly show: (notification: {
    readonly tag: string;
    readonly title: string;
    readonly body: string;
    readonly open: () => void;
  }) => void;
  readonly dismiss: (tag: string) => void;
}

const tagOf = (environmentId: EnvironmentId, deliveryId: FactoryDeliveryId) =>
  threadNotificationTag(environmentId, ThreadId.make(`factory:${deliveryId}`));

const firstSentence = (text: string) => text.match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] ?? text;

/**
 * Notifies once when a delivery becomes blocked, and withdraws it once the delivery is no longer
 * blocked. An environment's first read sets what is already blocked without notifying, as threads do.
 * Web and desktop only: mobile's thread alerts are server relay pushes keyed on a thread
 * (`RelayAgentActivityState`), which a delivery is not, so mobile is left alone.
 */
export function startFactoryNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  notifier: FactoryNotifier,
): () => void {
  const blockedBefore = new Map<EnvironmentId, ReadonlySet<FactoryDeliveryId>>();
  const observe = (fleet: FactoryBlockedFleet) => {
    const known = new Set(fleet.known);
    for (const [environmentId, blocked] of blockedBefore) {
      if (known.has(environmentId)) continue;
      for (const deliveryId of blocked) notifier.dismiss(tagOf(environmentId, deliveryId));
      blockedBefore.delete(environmentId);
    }
    for (const environmentId of fleet.read) {
      const before = blockedBefore.get(environmentId);
      const now = new Map(
        fleet.blocked
          .filter((delivery) => delivery.environmentId === environmentId)
          .map((delivery) => [delivery.deliveryId, delivery]),
      );
      blockedBefore.set(environmentId, new Set(now.keys()));
      if (before === undefined) continue;
      for (const deliveryId of before) {
        if (!now.has(deliveryId)) notifier.dismiss(tagOf(environmentId, deliveryId));
      }
      for (const [deliveryId, delivery] of now) {
        if (before.has(deliveryId)) continue;
        notifier.show({
          tag: tagOf(environmentId, deliveryId),
          title: delivery.itemKey ? `${delivery.itemKey} ${delivery.title}` : delivery.title,
          body: firstSentence(delivery.needsYou?.trim() ?? ""),
          open: () => void router.navigate(factoryFleetRowTarget(delivery)),
        });
      }
    }
  };
  return registry.subscribe(factoryBlockedFleetAtom, observe, { immediate: true });
}
