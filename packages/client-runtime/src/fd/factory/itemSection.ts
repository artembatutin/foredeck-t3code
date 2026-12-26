import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  type FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import {
  type WorkItemRef,
  workItemHeld,
  type WorkItemSummary,
} from "@t3tools/contracts/fd/work-management";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  deliveriesWithStarted,
  factoryDeliverable,
  type FactoryDeliverInput,
  type FactoryStartedDelivery,
} from "./deliver.ts";
import type { WorkItemHold } from "../work-management/index.ts";
import { factoryPlanGate, type FactoryPlanGateInput } from "./planGate.ts";
import {
  currentDelivery,
  factoryAgoLabel,
  factoryEnded,
  factoryStageStepLabel,
  factoryStepInput,
} from "./model.ts";
import {
  type FactoryControlPermissions,
  factoryDeliveryView,
  type FactoryMergeDecider,
  type FactoryDeliveryView,
  type FactoryPullRequestThread,
  factoryQueueState,
} from "./section.ts";
import { factoryThreadDeliveries } from "./threadDeliveries.ts";

/** Whether this session holds each command's grant where the destination serves Factory. */
export interface FactoryItemPermissions extends FactoryControlPermissions {
  readonly start: boolean;
}

/** The copy of a cancelled delivery whose result holds its item out of the queue. */
export const FACTORY_OUT_OF_QUEUE_TEXT = {
  line: msg("Out of the queue until you queue or deliver it again."),
  queueAgain: msg({ context: "verb, puts the item in Factory's queue" })`Queue`,
  deliverNow: msg("Deliver now"),
};

/** The toast a Queue answers with, beside its Undo. */
export const factoryQueuedAgainText = (key: string, resolve: M = mSource) =>
  resolve(
    msg({
      context: "a Work item key, then that it is back in Factory's queue",
    })`${{ key }} queued again`,
  );

/** A cancelled delivery whose held result keeps its item out of Factory's queue. */
export interface FactoryOutOfQueueView {
  /** When and where it was cancelled, beside its badge: "8m ago, in Author". */
  readonly when: string;
  readonly line: string;
  /**
   * Whether Queue leads, releasing the held result, with Deliver now beside it: the project
   * starts deliveries by itself and the item carries the queue label. Otherwise Deliver again alone.
   */
  readonly queueAgain: boolean;
}

export interface FactoryItemSectionView {
  /**
   * Whether the section offers its one start, Deliver again, beside the delivery that ended; never
   * beside a done one, whose work landed.
   */
  readonly deliverAgain: boolean;
  /** Whether Deliver again leads the panel: only while the item is To do, or no item was given. */
  readonly deliverAgainLeads: boolean;
  readonly delivery: FactoryDeliveryView;
  /** Set while the item's held result is its cancelled delivery; null otherwise. */
  readonly outOfQueue: FactoryOutOfQueueView | null;
}

/**
 * What a Work item's Factory section shows, or null when it shows nothing: on a server without
 * Factory, before the project's deliveries load, and for an item never delivered, whose first
 * delivery the web section offers itself and Work's start dialog or sheet offers. Deliver again is offered once the item's
 * delivery ended, by `factoryDeliverable`, the rule every Deliver entry point shares.
 */
export function factoryItemSection(
  input: {
    readonly environmentId: EnvironmentId;
    readonly itemRef: WorkItemRef;
    readonly supported: boolean;
    readonly connected: boolean;
    /** The project's deliveries; null until they load. */
    readonly deliveries: ReadonlyArray<FactoryDelivery> | null;
    /** Every delivery a start in this session returned, counted until the list holds it. */
    readonly started: ReadonlyArray<FactoryStartedDelivery>;
    readonly permitted: FactoryItemPermissions;
    /** The shell of the thread the current delivery's pull request is linked to, when held. */
    readonly pullRequestThread?: FactoryPullRequestThread | null;
    /** The item as the Work page read it, for what its source says now. */
    readonly item?: Pick<WorkItemSummary, "status" | "nativeStatus" | "assignee"> &
      Partial<Pick<WorkItemSummary, "held" | "labels">>;
    /** Whether the project starts deliveries by itself; undefined until its settings load. */
    readonly startsAutomatically?: boolean | undefined;
    /** Whether this session may release the item's held result, which Queue does. */
    readonly queueAgainPermitted?: boolean;
    /** Now, for how long ago a cancel was; without it the section names only the stage. */
    readonly nowMs?: number;
    /** Who merges the project's pull requests; undefined until its settings load. */
    readonly merge?: FactoryMergeDecider | undefined;
    /** The project's `repositoryMergeOrder`; by path alone until its settings load. */
    readonly repositoryMergeOrder?: ReadonlyArray<string> | undefined;
  },
  resolve: M = mSource,
): FactoryItemSectionView | null {
  const deliveries = deliveriesWithStarted(input);
  if (!input.supported || deliveries === null) return null;
  const delivery = factoryDeliveryView({ ...input, deliveries }, resolve);
  if (delivery === null) return null;
  return {
    deliverAgain:
      currentDelivery(deliveries, input.itemRef)?.status !== "done" &&
      factoryDeliverable({ ...input, startPermitted: input.permitted.start }),
    deliverAgainLeads: input.item === undefined || input.item.status === "todo",
    delivery,
    outOfQueue: outOfQueue(input, deliveries, resolve),
  };
}

function outOfQueue(
  input: Parameters<typeof factoryItemSection>[0],
  deliveries: ReadonlyArray<FactoryDelivery>,
  resolve: M,
): FactoryOutOfQueueView | null {
  const { item } = input;
  const current = currentDelivery(deliveries, input.itemRef);
  if (
    current?.status !== "cancelled" ||
    item?.held === undefined ||
    item.held.ended !== "delivery" ||
    !workItemHeld(item)
  ) {
    return null;
  }
  const ago =
    input.nowMs === undefined
      ? undefined
      : factoryAgoLabel(Math.max(0, input.nowMs - Date.parse(item.held.at)), resolve);
  const name = current.stage?.name;
  const stage =
    name === undefined || name === "unknown"
      ? undefined
      : factoryStageStepLabel(factoryStepInput(current), resolve);
  return {
    when:
      stage === undefined
        ? (ago ?? "")
        : ago === undefined
          ? stage
          : resolve(
              msg({
                context: "when a delivery was cancelled, then the stage it was in",
              })`${{ ago }}, in ${{ stage }}`,
            ),
    line: resolve(FACTORY_OUT_OF_QUEUE_TEXT.line),
    queueAgain:
      input.startsAutomatically === true &&
      input.queueAgainPermitted === true &&
      item.labels?.includes(FACTORY_AUTOPILOT_LABEL) === true,
  };
}

/**
 * The plan gate of an item's current delivery, counting a delivery a start in this session just
 * returned until the list holds it, as the item's section shows it (see `deliveriesWithStarted`).
 */
export const factoryItemPlanGate = (
  input: Omit<FactoryPlanGateInput, "deliveries"> &
    Pick<FactoryDeliverInput, "deliveries" | "started">,
) => factoryPlanGate({ ...input, deliveries: deliveriesWithStarted(input) });

/**
 * What the item's Factory card tells Work of the item, or null until Factory can say: it holds
 * the item while a delivery is neither done nor cancelled, or while the item is queued. It offers
 * its own start where the card shows Deliver again or Queue. `queueLeadsFirst` says whether the
 * client's card leads with Queue for an item never delivered; otherwise Work's Start leads there.
 */
export const factoryItemHold = (
  input: FactoryDeliverInput & {
    readonly item: Pick<WorkItemSummary, "status" | "labels"> &
      Partial<Pick<WorkItemSummary, "held">>;
    /** The project's settings; null or undefined until they load. */
    readonly settings: Pick<FactoryProjectSettings, "pipeline"> | null | undefined;
    readonly queueLeadsFirst: boolean;
  },
): WorkItemHold | null => {
  const deliveries = deliveriesWithStarted(input);
  if (!input.supported || deliveries === null) return null;
  const current = currentDelivery(deliveries, input.itemRef);
  const inProgress = current !== undefined && !factoryEnded(current.status);
  const queue = factoryQueueState({
    item: input.item,
    settings: input.settings,
    deliveryInProgress: inProgress,
  });
  const deliverable = factoryDeliverable(input);
  const offersStart =
    current === undefined
      ? input.queueLeadsFirst && queue === "can_queue"
      : !inProgress && (queue === "can_queue" || (deliverable && current.status !== "done"));
  const launchedBy = factoryThreadDeliveries(deliveries, input.itemRef);
  return {
    held: inProgress || queue === "queued",
    offersStart,
    launched: (threadId) => launchedBy(threadId) !== null,
  };
};

/**
 * The pull request a delivery ready for the owner's review can be merged through, or null: it is
 * the thread link whose number and URL equal the delivery's, which carries the host and repository.
 */
export const factoryMergeReference = (input: {
  readonly projectId: ProjectId;
  readonly readyForReview: boolean;
  readonly pullRequest: FactoryDelivery["pullRequest"];
  readonly thread: {
    readonly pullRequests?: ReadonlyArray<
      Pick<ThreadPullRequestLink, "host" | "repository" | "number" | "url">
    >;
  } | null;
}): PullRequestRef | null => {
  const { pullRequest } = input;
  if (!input.readyForReview || pullRequest === undefined) return null;
  const link = input.thread?.pullRequests?.find(
    (candidate) => candidate.number === pullRequest.number && candidate.url === pullRequest.url,
  );
  return link === undefined
    ? null
    : {
        projectId: input.projectId,
        host: link.host,
        repository: link.repository,
        number: link.number,
      };
};
