import { currentDelivery } from "./model.ts";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { FactoryDelivery, FactoryDeliveryStartInput } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef, WorkSourceKind } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";

/** How Work's start dialog and sheet explain handing an item to Factory, the same on each client. */
export const FACTORY_START_TEXT = {
  title: msg("Or hand it to Factory"),
  body: msg(
    "Factory writes, verifies and reviews the change on its own branch, then opens a pull request.",
  ),
  parent: msg("Factory plans child items first."),
};

/** Shown when a start is refused because the project has no verify command. */
export const FACTORY_NOT_CONFIGURED_TEXT =
  "Set a verify command in Project settings → Factory before delivering this item.";

const FALLBACK_ERROR_TEXT = "Factory could not complete the request. Try again.";

const factoryErrorOf = (cause: Cause.Cause<unknown>) =>
  Option.getOrNull(Cause.findErrorOption(cause)) as {
    readonly _tag?: unknown;
    readonly reason?: unknown;
    readonly message?: unknown;
  } | null;

/** What a refused start says, and whether the Start dialog's or sheet's Factory block sets it up. */
export interface FactoryStartFailure {
  readonly message: string;
  /** Refused for a missing verify command or author model, which that block asks for in place. */
  readonly needsSetup: boolean;
}

/** A failed start, classified by its typed error rather than its text. */
export const factoryStartFailure = (cause: Cause.Cause<unknown>): FactoryStartFailure => {
  const error = factoryErrorOf(cause);
  return {
    message: factoryErrorText(cause),
    needsSetup:
      error !== null &&
      typeof error === "object" &&
      error._tag === "FactoryError" &&
      (error.reason === "not_configured" || error.reason === "model_missing"),
  };
};

/**
 * What a Deliver entry point shows once its start returns: nothing after a start, nor after a
 * refusal that setup fixes, which opens the Start dialog or sheet where it can; else the refusal.
 */
export const factoryStartRefusalText = (
  failure: FactoryStartFailure | null,
  openStart: (() => void) | undefined,
): string | null => {
  if (failure === null) return null;
  if (!failure.needsSetup || openStart === undefined) return failure.message;
  openStart();
  return null;
};

/**
 * The text a failed Factory command shows: fixed text naming the settings path for a missing
 * verify command, a Factory error's own fixed message otherwise (a newer server's unknown reasons
 * included, and the refusal to plan a parent outside a Markdown source), and the failure's message
 * for anything else.
 */
export function factoryErrorText(cause: Cause.Cause<unknown>): string {
  const error = factoryErrorOf(cause);
  if (error !== null && typeof error === "object" && error._tag === "FactoryError") {
    if (error.reason === "not_configured") return FACTORY_NOT_CONFIGURED_TEXT;
    return typeof error.message === "string" && error.message.trim().length > 0
      ? error.message
      : FALLBACK_ERROR_TEXT;
  }
  const squashed = Cause.squash(cause);
  return squashed instanceof Error && squashed.message.trim().length > 0
    ? squashed.message
    : FALLBACK_ERROR_TEXT;
}

/** An item to deliver, on the environment and in the project that own it. */
export interface FactoryDeliverTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly itemRef: WorkItemRef;
}

/** A delivery a start in this session returned, with the environment that returned it. */
export interface FactoryStartedDelivery {
  readonly environmentId: EnvironmentId;
  readonly delivery: FactoryDelivery;
}

/** How a Deliver entry point delivers its item: on its own, or as a parent planned first. */
export type FactoryDeliveryKind = "single" | "parent";

/** What the Deliver rule reads of one item's destination. */
export interface FactoryDeliverInput {
  readonly environmentId: EnvironmentId;
  readonly itemRef: WorkItemRef;
  readonly supported: boolean;
  /** Whether the destination advertises planning; absent counts as not. */
  readonly planning?: boolean;
  readonly connected: boolean;
  /** Whether this session holds the start grant on the destination. */
  readonly startPermitted: boolean;
  /** The project's deliveries on the destination; null until they load. */
  readonly deliveries: ReadonlyArray<FactoryDelivery> | null;
  /** Every delivery a start in this session returned, on any environment. */
  readonly started: ReadonlyArray<FactoryStartedDelivery>;
}

const sameItem = (left: WorkItemRef, right: WorkItemRef) =>
  left.sourceId === right.sourceId && left.itemId === right.itemId;

/** Records a start's delivery, replacing an earlier start of the same item on that environment. */
export const recordStarted = (
  started: ReadonlyArray<FactoryStartedDelivery>,
  environmentId: EnvironmentId,
  delivery: FactoryDelivery,
): ReadonlyArray<FactoryStartedDelivery> => [
  ...started.filter(
    (entry) =>
      entry.environmentId !== environmentId || !sameItem(entry.delivery.itemRef, delivery.itemRef),
  ),
  { environmentId, delivery },
];

/**
 * The last start the server refused for a missing verify command or model, so the Start dialog
 * or sheet opened for it reads the settings again and, where they still look complete, shows the
 * server's words instead of a Deliver it would refuse again.
 */
export interface FactorySetupRefusal {
  readonly target: FactoryDeliverTarget;
  readonly message: string;
}

const sameTarget = (left: FactoryDeliverTarget, right: FactoryDeliverTarget) =>
  left.environmentId === right.environmentId &&
  left.projectId === right.projectId &&
  sameItem(left.itemRef, right.itemRef);

/** The refusal kept once a start of `target` returns: set by a setup refusal, else replaced. */
export const recordSetupRefusal = (
  current: FactorySetupRefusal | null,
  target: FactoryDeliverTarget,
  failure: FactoryStartFailure | null,
): FactorySetupRefusal | null => {
  if (failure?.needsSetup === true) return { target, message: failure.message };
  return current !== null && sameTarget(current.target, target) ? null : current;
};

/** The refusal kept once this client saved the project's Factory settings: none of its items'. */
export const clearSetupRefusal = (
  current: FactorySetupRefusal | null,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): FactorySetupRefusal | null =>
  current !== null &&
  current.target.environmentId === environmentId &&
  current.target.projectId === projectId
    ? null
    : current;

/** What the server said when it last refused this target's start for setup; null otherwise. */
export const setupRefusalOf = (
  refusal: FactorySetupRefusal | null,
  target: FactoryDeliverTarget,
): string | null =>
  refusal !== null && sameTarget(refusal.target, target) ? refusal.message : null;

/**
 * The project's deliveries with the item's just-started delivery added until the list holds it,
 * so the item does not look free between a start and the refetch it causes. Starts on other
 * environments never count.
 */
export const deliveriesWithStarted = (
  input: Pick<FactoryDeliverInput, "environmentId" | "itemRef" | "deliveries" | "started">,
): ReadonlyArray<FactoryDelivery> | null => {
  const { deliveries } = input;
  if (deliveries === null) return null;
  const started = input.started.find(
    (entry) =>
      entry.environmentId === input.environmentId &&
      sameItem(entry.delivery.itemRef, input.itemRef),
  )?.delivery;
  return started === undefined ||
    deliveries.some((delivery) => delivery.deliveryId === started.deliveryId)
    ? deliveries
    : [started, ...deliveries];
};

const isTerminal = (delivery: FactoryDelivery) =>
  delivery.status === "done" || delivery.status === "cancelled";

/**
 * Whether Deliver is offered for an item, the one rule of every Deliver entry point: the
 * destination advertises Factory, is connected, the session holds the start grant, the project's
 * deliveries have loaded, and no delivery of the item is open. A status this build does not know
 * counts as open, and so does a delivery a start just returned until the list holds it.
 */
export const factoryDeliverable = (input: FactoryDeliverInput): boolean => {
  if (!input.supported || !input.connected || !input.startPermitted) return false;
  const deliveries = deliveriesWithStarted(input);
  if (deliveries === null) return false;
  const current = currentDelivery(deliveries, input.itemRef);
  return current === undefined || isTerminal(current);
};

/**
 * Whether Deliver as parent is offered for an item: where Deliver is, on a destination that
 * advertises planning, for an item of a Markdown source, the only one the server plans children in.
 */
export const factoryParentDeliverable = (
  input: FactoryDeliverInput,
  kind: WorkSourceKind | undefined,
): boolean => kind === "markdown" && input.planning === true && factoryDeliverable(input);

/**
 * The start command a Deliver entry point sends for its item. A single start names no kind, as
 * servers from before planning take it.
 */
export const factoryStartRequest = (
  target: FactoryDeliverTarget,
  kind: FactoryDeliveryKind = "single",
): { readonly environmentId: EnvironmentId; readonly input: FactoryDeliveryStartInput } => ({
  environmentId: target.environmentId,
  input: kind === "parent" ? { itemRef: target.itemRef, kind } : { itemRef: target.itemRef },
});
