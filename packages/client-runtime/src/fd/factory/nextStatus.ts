import {
  type FactoryDelivery,
  type FactoryNextStatus,
  type FactoryNotStarted,
  type FactoryQueueHolding,
  factoryCountsAgainstLimit,
} from "@t3tools/contracts/fd/factory";
import { type WorkItemRef, workItemRefString } from "@t3tools/contracts/fd/work-management";
import { mFallback, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import { FACTORY_STAGE_LABELS, factoryLocalTime, factoryNextAction, shortCommit } from "./model.ts";

/**
 * What Factory's last automatic start in a project is waiting for, as one sentence; null when it
 * started an item, or when no attempt has run since the server started. `ownersMove` says one of
 * the deliveries counted against the project's limit waits on the owner, so a wait names them.
 */
export const factoryNextStatusText = (
  status: FactoryNextStatus | null | undefined,
  resolve: M = mFallback,
  ownersMove = false,
  formatTime: (iso: string) => string = factoryLocalTime,
): string | null => {
  if (status === null || status === undefined) return null;
  const { attempt } = status;
  switch (attempt.type) {
    case "started":
      return null;
    case "nothing_ready":
      if (!attempt.incomplete) return resolve(msg("No Ready item is labeled autopilot."));
      return attempt.holding === undefined
        ? resolve(
            msg(
              "A Work source could not be read completely, so nothing starts. Check the source in Work.",
            ),
          )
        : holdingText(attempt.holding, resolve);
    case "at_limit":
      if (ownersMove) return resolve(msg("Waiting for a delivery that needs you."));
      // Deliveries started by hand are not held to the limit, so more can be in progress.
      if (attempt.active > attempt.limit) {
        return resolve(
          msg`Waiting for deliveries to finish (${{ active: attempt.active }} in progress, ${{ limit: attempt.limit }} at once).`,
        );
      }
      return resolve(
        msg`Waiting for a delivery to finish (${{ active: attempt.active }} of ${{ limit: attempt.limit }} in progress).`,
      );
    case "paused": {
      const stage = FACTORY_STAGE_LABELS[attempt.stage ?? "unknown"];
      return resolve(
        msg`On hold: deliveries are blocked for the same reason at ${{ stage }}. Resume or cancel one of them.`,
      );
    }
    case "main_failing":
      return resolve(
        msg("Automatic and scheduled starts are on hold because the last main check failed."),
      );
    case "main_checking": {
      if (attempt.commit === null) return resolve(msg("Waiting for the main check to finish."));
      const commit = shortCommit(attempt.commit);
      return resolve(msg`Waiting for the main check on ${{ commit }} to finish.`);
    }
    case "usage_limited": {
      const time = formatTime(attempt.resetAt);
      return resolve(
        msg`Waiting for the model's usage limit: nothing starts on it until it resets at ${{ time }}.`,
      );
    }
    case "failed": {
      const time = formatTime(attempt.retryAt);
      return resolve(msg`The last automatic start failed. Factory tries again at ${{ time }}.`);
    }
  }
};

/** What a task file's diagnostic code says is wrong with it, as a noun phrase; null when unknown. */
const fileProblemText = (problem: string, resolve: M): string | null => {
  switch (problem) {
    case "conflict_markers":
      return resolve(msg("unresolved merge conflict markers"));
    case "yaml_syntax":
    case "missing_frontmatter":
    case "unterminated_frontmatter":
    case "not_mapping":
    case "duplicate_key":
      return resolve(msg("frontmatter Work cannot read"));
    case "missing_field":
    case "invalid_field":
      return resolve(msg("a missing or unusable field"));
    case "unknown_status":
      return resolve(msg("a status Work does not know"));
    case "too_large":
      return resolve(msg("larger than 1 MiB"));
    case "symlink":
      return resolve(msg("a symbolic link"));
    case "duplicate_id":
      return resolve(msg("another file has the same id"));
    default:
      return null;
  }
};

/**
 * The source, and the task file in it, that kept Factory from reading the queue whole, as one
 * sentence beginning "Nothing starts". Two files sharing an id are both named.
 */
const holdingText = (holding: FactoryQueueHolding, resolve: M): string => {
  const { source, item } = holding;
  if (item === undefined) {
    return resolve(
      msg`Nothing starts: the Work source ${{ source }} could not be read completely. Check it in Work.`,
    );
  }
  const [file = item.key, other] = item.files;
  if (item.problem === "duplicate_id" && other !== undefined) {
    return resolve(
      msg`Nothing starts: ${{ file }} and ${{ other }} in ${{ source }} have the same id. Give one of them a new id.`,
    );
  }
  const problem = fileProblemText(item.problem, resolve);
  return problem === null
    ? resolve(msg`Nothing starts: Work cannot read ${{ file }} in ${{ source }}. Fix it in Work.`)
    : resolve(
        msg`Nothing starts: Work cannot read ${{ file }} in ${{ source }} (${{ problem }}). Fix it in Work.`,
      );
};

/**
 * The item to open for what holds the queue: the task file Factory could not read; null when the
 * last attempt names none.
 */
export const factoryQueueHoldingItem = (
  status: FactoryNextStatus | null | undefined,
): { readonly ref: WorkItemRef; readonly key: string } | null => {
  const attempt = status?.attempt;
  if (attempt?.type !== "nothing_ready" || !attempt.incomplete) return null;
  return attempt.holding?.item ?? null;
};

/** Why a queued item did not start, as one sentence on the item. */
const notStartedText = (reason: FactoryNotStarted["reason"], resolve: M): string => {
  switch (reason) {
    case "branch":
      return resolve(
        msg(
          "Did not start: no branch name is free for it. Factory tries again later, or when the item changes.",
        ),
      );
    case "task_folder":
      return resolve(
        msg(
          "Did not start: its task folder could not be made. Factory tries again later, or when the item changes.",
        ),
      );
    case "item_unreadable":
      return resolve(
        msg(
          "Did not start: Work could not read it. Factory tries again later, or when the item changes.",
        ),
      );
    case "parent_branch":
      return resolve(
        msg(
          "Did not start: its parent's branch could not be worked out. Factory tries again later, or when the item changes.",
        ),
      );
  }
};

/** Why the one item passed over did not start, as the second half of the Up next heading. */
const notStartedReason = ({ key, reason }: FactoryNotStarted, resolve: M): string => {
  switch (reason) {
    case "branch":
      return resolve(msg`${{ key }} did not start: no branch name is free for it`);
    case "task_folder":
      return resolve(msg`${{ key }} did not start: its task folder could not be made`);
    case "item_unreadable":
      return resolve(msg`${{ key }} did not start: Work could not read it`);
    case "parent_branch":
      return resolve(msg`${{ key }} did not start: its parent's branch could not be worked out`);
  }
};

/** Whether the last attempt's sentence comes from the project's main check, failed or running. */
export const factoryNextStatusFromMainCheck = (
  status: FactoryNextStatus | null | undefined,
): boolean => status?.attempt.type === "main_failing" || status?.attempt.type === "main_checking";

const countedAgainstLimit = (delivery: Pick<FactoryDelivery, "status" | "parentId">) =>
  factoryCountsAgainstLimit({ status: delivery.status, child: delivery.parentId !== undefined });

/** The project's deliveries counted against its limit, as the server counts them; null loading. */
export const factoryDeliveriesInProgress = (
  deliveries: ReadonlyArray<Pick<FactoryDelivery, "status" | "parentId">> | null,
): number | null => (deliveries === null ? null : deliveries.filter(countedAgainstLimit).length);

/**
 * The last start attempt's sentence on a queued item, null once it can no longer be true of it: a
 * whole listing that found nothing Ready, an attempt made before the item last changed (the change
 * starts the next one), or a wait for the limit after a delivery finished. An item the attempt
 * passed over after its own start failed says why instead.
 */
export const factoryQueuedItemStatusText = (
  status: FactoryNextStatus | null | undefined,
  item: {
    readonly ref?: WorkItemRef | undefined;
    readonly updatedAt?: string | null | undefined;
  },
  inProgress: number | null,
  resolve: M = mFallback,
  ownersMove = false,
): string | null => {
  if (status === null || status === undefined) return null;
  const { attempt } = status;
  if (
    item.updatedAt !== null &&
    item.updatedAt !== undefined &&
    Date.parse(status.finishedAt) < Date.parse(item.updatedAt)
  ) {
    return null;
  }
  const { ref } = item;
  const skipped =
    ref === undefined
      ? undefined
      : status.notStarted?.find(
          ({ itemRef }) => workItemRefString(itemRef) === workItemRefString(ref),
        );
  if (skipped !== undefined) return notStartedText(skipped.reason, resolve);
  if (attempt.type === "nothing_ready" && !attempt.incomplete) return null;
  if (attempt.type === "at_limit" && inProgress !== null && inProgress < attempt.limit) return null;
  return factoryNextStatusText(status, resolve, ownersMove);
};

type OwnersMoveFields = Pick<
  FactoryDelivery,
  "status" | "needsYou" | "blockReason" | "parentId" | "pullRequest" | "proceeding"
>;

const waitsOnOwner = (delivery: OwnersMoveFields): boolean =>
  factoryNextAction({
    status: delivery.status,
    needsYou: delivery.needsYou,
    blockReason: delivery.blockReason,
    child: delivery.parentId !== undefined,
    pullRequest: delivery.pullRequest,
    proceeding: delivery.proceeding,
  }).forYou;

/**
 * Whether a delivery counted against the project's limit waits on its owner. A blocked one needs
 * them too, but holds no place, so it is never what the limit waits for.
 */
export const factoryOwnersMoveInProgress = (
  deliveries: ReadonlyArray<OwnersMoveFields> | null,
): boolean =>
  (deliveries ?? []).some((delivery) => countedAgainstLimit(delivery) && waitsOnOwner(delivery));

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * What a project's queue waits for, as the second half of its Up next heading ("Up next · …"); null
 * when there is nothing to say. With no hold to name, it names the items passed over because their
 * own start failed.
 */
export const factoryUpNextReason = (
  status: FactoryNextStatus | null | undefined,
  deliveries: Parameters<typeof attemptReason>[1],
  resolve: M = mFallback,
): string | null => {
  const reason = attemptReason(status, deliveries, resolve);
  const notStarted = status?.notStarted ?? [];
  if (reason !== null || notStarted.length === 0) return reason;
  const [only] = notStarted;
  if (notStarted.length === 1 && only !== undefined) return notStartedReason(only, resolve);
  return resolve(
    msg`${{ n: notStarted.length }} items did not start; Factory tries them again later`,
  );
};

/**
 * What the last start attempt holds the queue for, from it and the project's deliveries (null while
 * they load). A wait for the limit names the one delivery that holds the place, by the rule
 * `factoryOwnersMoveInProgress` uses: a blocked delivery holds none.
 */
const attemptReason = (
  status: FactoryNextStatus | null | undefined,
  deliveries: ReadonlyArray<
    OwnersMoveFields & Pick<FactoryDelivery, "itemRef" | "source" | "stage">
  > | null,
  resolve: M = mFallback,
  formatTime: (iso: string) => string = factoryLocalTime,
): string | null => {
  if (status === null || status === undefined) return null;
  const { attempt } = status;
  switch (attempt.type) {
    case "started":
      return null;
    case "nothing_ready": {
      const text = factoryNextStatusText(status, resolve);
      return attempt.incomplete && text !== null ? lowerFirst(text) : null;
    }
    case "at_limit": {
      if (deliveries === null) return null;
      const counted = deliveries.filter(countedAgainstLimit);
      // A delivery finished since the attempt, so the next one starts on its own.
      if (counted.length === 0 || counted.length < attempt.limit) return null;
      const [only] = counted;
      if (counted.length > 1 || only === undefined) {
        return resolve(msg`starts when one of ${{ n: counted.length }} deliveries finishes`);
      }
      const key = only.source?.key ?? only.itemRef.itemId;
      return waitsOnOwner(only) &&
        only.pullRequest !== undefined &&
        only.pullRequest.outcome === undefined
        ? resolve(msg`starts after you merge ${{ key }}`)
        : resolve(msg`starts when ${{ key }} finishes`);
    }
    case "paused": {
      const stage = FACTORY_STAGE_LABELS[attempt.stage ?? "unknown"];
      const n = (deliveries ?? []).filter(
        (delivery) =>
          delivery.status === "blocked" &&
          delivery.blockReason === attempt.reason &&
          (delivery.stage?.name ?? null) === attempt.stage,
      ).length;
      return n >= 2
        ? resolve(msg`on hold: ${{ n }} deliveries are blocked the same way at ${{ stage }}`)
        : resolve(msg`on hold: deliveries are blocked the same way at ${{ stage }}`);
    }
    case "main_failing":
      return resolve(msg("on hold because the last main check failed"));
    case "main_checking": {
      if (attempt.commit === null) return resolve(msg("starts when the main check passes"));
      const commit = shortCommit(attempt.commit);
      return resolve(msg`starts when the main check on ${{ commit }} passes`);
    }
    case "usage_limited": {
      const time = formatTime(attempt.resetAt);
      return resolve(msg`starts when the model's usage limit resets at ${{ time }}`);
    }
    case "failed": {
      const time = formatTime(attempt.retryAt);
      return resolve(msg`the last start failed; Factory tries again at ${{ time }}`);
    }
  }
};

/**
 * Why a project's queued items do not start by themselves, as one sentence naming the project;
 * null when they do. Its start is set to You, its limit is reached, or deliveries blocked the same
 * way hold the queue. A failed main check has its own notice, so it is left to that one.
 */
export const factoryQueueHeldText = (
  project: {
    readonly title: string;
    readonly start: "owner" | "automatic";
    readonly status: FactoryNextStatus | null | undefined;
    /** The project's deliveries; null while they load. */
    readonly deliveries: ReadonlyArray<Pick<FactoryDelivery, "status" | "parentId">> | null;
  },
  resolve: M = mFallback,
  formatTime: (iso: string) => string = factoryLocalTime,
): string | null => {
  const { title } = project;
  if (project.start === "owner") {
    return resolve(msg`${{ title }}: Start queued items waits for you to start each item.`);
  }
  const attempt = project.status?.attempt;
  if (attempt?.type === "at_limit") {
    const counted = factoryDeliveriesInProgress(project.deliveries);
    if (counted === null || counted === 0 || counted < attempt.limit) return null;
    const { limit } = attempt;
    return resolve(
      msg`${plural(
        { count: limit },
        {
          one: part`${{ title }}: the queue waits because its limit of ${{ limit }} delivery at once is reached.`,
          other: part`${{ title }}: the queue waits because its limit of ${{ limit }} deliveries at once is reached.`,
        },
      )}`,
    );
  }
  if (attempt?.type === "paused") {
    const stage = FACTORY_STAGE_LABELS[attempt.stage ?? "unknown"];
    return resolve(
      msg`${{ title }}: the queue is on hold because deliveries are blocked the same way at ${{ stage }}.`,
    );
  }
  if (attempt?.type === "usage_limited") {
    const time = formatTime(attempt.resetAt);
    return resolve(
      msg`${{ title }}: the queue waits for its model's usage limit, which resets at ${{ time }}.`,
    );
  }
  return null;
};
