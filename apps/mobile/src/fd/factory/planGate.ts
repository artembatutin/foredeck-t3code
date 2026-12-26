import { mSource as m } from "gt-react-native";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  type FactoryPlanConfirmed,
  type FactoryPlanDecision,
  factoryPlanDecision,
  type FactoryPlanDraft,
  type FactoryPlanGate,
  factoryPlanGate,
  type FactoryPlanGateActions,
  factoryPlanGateActions,
  type FactoryPlanGatePermissions,
  factoryReplanRequest,
  type FactoryReplanRequest,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryDelivery,
  FactoryDeliveryId,
  FactoryDeliveryRefInput,
} from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";

import type { MessageResolver } from "../../i18n/messages";

/** What the Work item screen's plan gate reads of the item's environment. */
export interface MobilePlanGateInput {
  readonly environmentId: EnvironmentId;
  readonly itemRef: WorkItemRef;
  /** Whether this client's view of the server's config advertises Factory planning. */
  readonly planning: boolean;
  /** The environment's connection on this device; undefined when the device does not know it. */
  readonly connectionState: EnvironmentConnectionPhase | undefined;
  /** The project's deliveries; null until they load. */
  readonly deliveries: ReadonlyArray<FactoryDelivery> | null;
  readonly permitted: FactoryPlanGatePermissions;
}

/**
 * The plan gate of the item's current delivery, or null; see the shared `factoryPlanGate`. Its
 * actions, edits included, are offered only while the environment is connected.
 */
export const mobilePlanGate = (input: MobilePlanGateInput): FactoryPlanGate | null =>
  factoryPlanGate({ ...input, connected: input.connectionState === "connected" });

/**
 * Which of approve, reject and replan the gate offers now; approve only while `draft` shows the
 * server's plan unedited, so the owner approves what they see.
 */
export const mobilePlanActions = (
  gate: FactoryPlanGate,
  draft: FactoryPlanDraft,
): FactoryPlanGateActions => factoryPlanGateActions(gate, draft);

/**
 * The decision a confirmed approve or reject alert sends, read at press time: only while the gate
 * is still the alert's delivery, holds the plan it showed and offers the decision (approve only
 * for an unedited draft). Otherwise null. A native alert cannot close itself, so the press checks.
 */
export const mobilePlanDecisionTarget = (
  gate: FactoryPlanGate | null,
  draft: FactoryPlanDraft,
  decision: FactoryPlanDecision,
  openedFor: FactoryPlanConfirmed,
): { readonly environmentId: EnvironmentId; readonly input: FactoryDeliveryRefInput } | null => {
  if (gate === null) return null;
  const outcome = factoryPlanDecision(gate, draft, decision, openedFor);
  return outcome._tag === "Send" ? outcome.request : null;
};

/**
 * What sending a replan note written for `writtenFor` sends: the shared request for the gate's own
 * delivery, refused while the note is blank or past its bound, and unavailable once the gate is
 * gone, belongs to another delivery or no longer offers replan.
 */
export const mobileReplanRequest = (
  gate: FactoryPlanGate | null,
  writtenFor: FactoryDeliveryId,
  note: string,
  resolve: MessageResolver = m,
): FactoryReplanRequest =>
  gate === null || gate.destination.deliveryId !== writtenFor
    ? { _tag: "Unavailable" }
    : factoryReplanRequest(gate, note, resolve);
