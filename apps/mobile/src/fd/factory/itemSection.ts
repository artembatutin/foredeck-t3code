import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import {
  cancelConfirmationTarget,
  factoryBlockedLine,
  type FactoryControlPermissions,
  type FactoryDeliveryFamily,
  factoryDeliveryView,
  type FactoryDeliveryView,
  factoryItemSection,
  type FactoryItemSectionView,
  type FactoryMergeDecider,
  factoryPendingActionDestination,
  factoryPendingActionTarget,
  type FactoryPullRequestThread,
  factoryResumeMoves,
  type FactoryVerifyBlockCard,
  type FactoryStartedDelivery,
  factoryWithStageUsage,
} from "@t3tools/client-runtime/fd/factory";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDelivery, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { msg, mSource as m } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

/** What the Work item screen's Factory section reads of the item's environment. */
export interface MobileFactoryDestination {
  readonly environmentId: EnvironmentId;
  readonly itemRef: WorkItemRef;
  readonly supported: boolean;
  /** The environment's connection on this device; undefined when the device does not know it. */
  readonly connectionState: EnvironmentConnectionPhase | undefined;
  /** The project's deliveries; null until they load. */
  readonly deliveries: ReadonlyArray<FactoryDelivery> | null;
  /**
   * The current delivery's own read, which carries the stage usage a listing does not; null or
   * absent until it answers.
   */
  readonly record?: FactoryDelivery | null;
  readonly permitted: FactoryControlPermissions;
  /** The shell of the thread the current delivery's pull request is linked to, when held. */
  readonly pullRequestThread?: FactoryPullRequestThread | null;
  /** The item as the Work item screen read it, for what its source says now. */
  readonly item?: Pick<WorkItemSummary, "status" | "nativeStatus" | "assignee"> &
    Partial<Pick<WorkItemSummary, "held" | "labels">>;
}

/**
 * The item's current delivery as the section shows it, or null: the shared section view, with
 * controls only while the environment is connected. Reconnecting, a reconnect's backoff included,
 * offers nothing, though the deliveries read before still show.
 */
export const mobileFactorySection = (
  input: MobileFactoryDestination,
  resolve: MessageResolver = m,
): FactoryDeliveryView | null =>
  factoryDeliveryView(
    {
      ...input,
      deliveries: factoryWithStageUsage(input.deliveries, input.record),
      connected: input.connectionState === "connected",
    },
    resolve,
  );

/**
 * What the section shows for the item, or null: its current delivery, and whether Deliver again
 * is offered once it ended, by the rule every Deliver entry point shares. Deliver again and the
 * controls need a live connection; a start this session made counts as the item's delivery until
 * the list holds it.
 */
export const mobileFactoryItemSection = (
  input: MobileFactoryDestination & {
    readonly startPermitted: boolean;
    readonly started: ReadonlyArray<FactoryStartedDelivery>;
    /** Whether the project starts deliveries by itself; undefined until its settings load. */
    readonly startsAutomatically?: boolean | undefined;
    /** Whether this session may release the item's held result, which Queue does. */
    readonly queueAgainPermitted?: boolean;
    readonly nowMs?: number;
    /** Who merges the project's pull requests; undefined until its settings load. */
    readonly merge?: FactoryMergeDecider | undefined;
    /** The project's `repositoryMergeOrder`; by path alone until its settings load. */
    readonly repositoryMergeOrder?: ReadonlyArray<string> | undefined;
  },
  resolve: MessageResolver = m,
): FactoryItemSectionView | null =>
  factoryItemSection(
    {
      ...input,
      deliveries: factoryWithStageUsage(input.deliveries, input.record),
      connected: input.connectionState === "connected",
      permitted: { ...input.permitted, start: input.startPermitted },
    },
    resolve,
  );

interface MobileNamedEntity {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly title: string;
}

/**
 * The section's pending actions with each one's target by name and where it is decided, since a
 * family's approvals otherwise read alike until they are opened. Names come from this environment.
 */
export const mobilePendingActionRows = (
  input: {
    readonly environmentId: EnvironmentId;
    readonly view: FactoryDeliveryView;
    readonly shownItem: WorkItemRef;
    readonly projects: ReadonlyArray<MobileNamedEntity>;
    readonly threads: ReadonlyArray<MobileNamedEntity>;
  },
  resolve: MessageResolver = m,
) => {
  const titleIn = (entries: ReadonlyArray<MobileNamedEntity>, id: string) =>
    entries.find((entry) => entry.id === id && entry.environmentId === input.environmentId)?.title;
  return input.view.pendingActions.rows.map((row) => ({
    ...row,
    target: factoryPendingActionTarget(
      row,
      {
        project: (id) => titleIn(input.projects, id),
        thread: (id) => titleIn(input.threads, id),
      },
      resolve,
    ),
    destination: factoryPendingActionDestination(row, input.shownItem),
  }));
};

/**
 * The card's one filled action: the pull request once there is one, else the verify settings while
 * Resume would run the verify that blocked it again, else Resume when it waits on its owner and
 * can move the delivery. Null when none leads.
 */
export const mobileNextActionLead = (input: {
  readonly view: Pick<FactoryDeliveryView, "nextAction" | "controls">;
  readonly verifyCard: FactoryVerifyBlockCard | null;
  readonly delivery: Pick<FactoryDelivery, "blockReason"> | undefined;
}): "pull_request" | "settings" | "resume" | null => {
  const { nextAction, controls } = input.view;
  if (nextAction.pullRequestUrl !== null) return "pull_request";
  if (input.verifyCard?.lead === "settings") return "settings";
  return controls.resume && nextAction.forYou && factoryResumeMoves(input.delivery?.blockReason)
    ? "resume"
    : null;
};

/**
 * What a blocked delivery's card leads with, above its stage strip: the line its Work row shows
 * (see `factoryBlockedLine`), and the card's `detail` under it, without the owner's text when the
 * lead already says all of it. Null unless it is blocked.
 */
export const mobileBlockedLead = (
  delivery: FactoryDelivery | undefined,
  detail: string | undefined,
  resolve: MessageResolver = m,
): { readonly text: string; readonly detail: string | undefined } | null => {
  const line = delivery === undefined ? undefined : factoryBlockedLine(delivery, resolve);
  if (line === undefined) return null;
  const lines = (delivery?.needsYou ?? "")
    .split("\n")
    .map((text) => text.trim())
    .filter((text) => text !== "");
  const only = lines.length === 1 ? lines[0] : undefined;
  if (only === undefined || detail === undefined || !line.text.includes(only)) {
    return { text: line.text, detail };
  }
  return { text: line.text, detail: detail.replace(only, "").trim() || undefined };
};

/** What an open cancel confirmation was opened for: a delivery, and what it said cancelling ends. */
export interface MobileCancelConfirmation {
  readonly deliveryId: FactoryDeliveryId;
  readonly family: FactoryDeliveryFamily;
}

/**
 * The delivery a confirmed cancel ends, or null when it is no longer current, cancellable or of
 * the confirmed family. A native alert cannot close itself when the delivery changes, so the
 * press checks: a parent approved meanwhile now has children the alert did not mention.
 */
export const mobileCancelTarget = (
  view: FactoryDeliveryView | null,
  openedFor: MobileCancelConfirmation,
): FactoryDeliveryId | null =>
  view?.family === openedFor.family ? cancelConfirmationTarget(view, openedFor.deliveryId) : null;

/** A failed command's text: a Factory error's own fixed message, or a fallback. */
export function factoryCommandError(result: AtomCommandResult<unknown, unknown>): string | null {
  if (result._tag !== "Failure") return null;
  const error = squashAtomCommandFailure(result);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : m(msg("Factory could not complete the request. Try again."));
}
