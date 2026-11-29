import type {
  EnvironmentId,
  ModelSelection,
  ThreadId,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import type {
  FactoryDelivery,
  FactoryDeliveryId,
  FactoryRoleExecution,
  FactoryReviewSummary,
  FactoryVerifyReceiptSummary,
} from "@t3tools/contracts/fd/factory";
import type { WorkItemRef, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import {
  currentDelivery,
  FACTORY_STAGE_LABELS,
  FACTORY_STATUS_LABELS,
  factoryCapacityNote,
  type FactoryControls,
  factoryControls,
  factoryDetailsOpenByDefault,
  factoryEnded,
  type FactoryItemFact,
  factoryItemFacts,
  factoryLinkableUrl,
  factoryNeedsYou,
  type FactoryNextAction,
  factoryNextAction,
  factoryPendingActions,
  type FactoryPendingActionsView,
  type FactoryReviewNote,
  factoryReviewNotes,
  factoryTimeline,
  factoryTitleRestatesStatus,
  type FactoryTimelineEntry,
} from "./model.ts";

/** Whether this session holds each control's grant where the destination serves Factory. */
export interface FactoryControlPermissions {
  readonly stop: boolean;
  readonly resume: boolean;
  readonly cancel: boolean;
}

const OUTCOME_LABELS: Record<NonNullable<FactoryTimelineEntry["outcome"]>, string> = {
  passed: msg("Passed", { $context: "stage attempt outcome" }),
  failed: msg("Failed", { $context: "stage attempt outcome" }),
  blocked: msg("Blocked", { $context: "stage attempt outcome" }),
  cancelled: msg("Cancelled", { $context: "stage attempt outcome" }),
  unknown: msg("Unknown", { $context: "stage attempt outcome" }),
};

/** A receipt or review of an attempt, as one line. */
export interface FactoryEvidenceLine {
  readonly key: string;
  readonly text: string;
}

/** A review's line, with what it raised listed under it as plain text. */
export interface FactoryReviewLine extends FactoryEvidenceLine {
  readonly notes: ReadonlyArray<FactoryReviewNote>;
  /** How many entries the server left out; undefined when it left none out. */
  readonly omitted: string | undefined;
}

/** A thread of the delivery, on the environment that owns the delivery. */
export interface FactoryThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** How an attempt's outcome reads at a glance; `active` is one still under way. */
export type FactoryOutcomeTone = "success" | "error" | "warning" | "active" | "neutral";

const OUTCOME_TONES: Record<NonNullable<FactoryTimelineEntry["outcome"]>, FactoryOutcomeTone> = {
  passed: "success",
  failed: "error",
  blocked: "warning",
  cancelled: "neutral",
  unknown: "neutral",
};

export interface FactoryTimelineRow {
  readonly key: string;
  readonly stage: string;
  /** The attempt's number within its stage; null for a server that sends no attempts. */
  readonly round: number | null;
  readonly outcome: string;
  readonly outcomeTone: FactoryOutcomeTone;
  readonly startedAt: string | undefined;
  readonly receipts: ReadonlyArray<FactoryEvidenceLine>;
  readonly reviews: ReadonlyArray<FactoryReviewLine>;
  /** The attempt's thread; null when it has none. */
  readonly thread: FactoryThreadTarget | null;
}

/**
 * A delivery's place in a parent's family, which decides what cancelling it ends: `parent` once
 * its approved plan has child deliveries, `child` for one of those, and `single` otherwise,
 * every delivery from a server from before planning included.
 */
export type FactoryDeliveryFamily = "single" | "parent" | "child";

export const factoryDeliveryFamily = (
  delivery: Pick<FactoryDelivery, "parentId" | "childIds">,
): FactoryDeliveryFamily =>
  delivery.parentId !== undefined ? "child" : delivery.childIds.length > 0 ? "parent" : "single";

/**
 * What cancelling a delivery ends, as every surface's cancel confirmation says it. By owner
 * decision a parent's cancel ends its children that are not approved, and a child's cancel ends
 * its parent and so the parent's other unapproved children; approved children keep their approval.
 */
export const FACTORY_CANCEL_TEXT: Record<FactoryDeliveryFamily, string> = {
  single: msg(
    "Its agents stop what they are working on and the delivery ends. Its branch, worktree and commits stay; delivering the item again starts on a new branch.",
  ),
  parent: msg(
    "Its agents stop what they are working on and the delivery ends, and so does each of its child deliveries not yet approved. Approved children keep their approval. The branch, worktree and commits stay; delivering the item again starts on a new branch.",
  ),
  child: msg(
    "This delivery is one child of a parent's plan. Cancelling it ends it, its parent and each of the parent's other child deliveries not yet approved, and their agents stop what they are working on. Approved children keep their approval. The shared branch, worktree and commits stay.",
  ),
};

/** The next action with what it needs on hand, at the top of the delivery. */
export interface FactoryNextActionView extends FactoryNextAction {
  /** Whether the title only repeats the status badge, so the section shows the badge alone. */
  readonly titleRestatesStatus: boolean;
  /** Null without a pull request, or for a URL a link should not open. */
  readonly pullRequestUrl: string | null;
  /** The thread whose changes the owner reviews; null unless it is ready for review. */
  readonly reviewThread: FactoryThreadTarget | null;
}

/** One count a delivery shows, or from an older server one of its rounds. */
export interface FactoryCounterLine {
  readonly key: string;
  readonly label: string;
  readonly text: string;
}

export interface FactoryCountersView {
  readonly lines: ReadonlyArray<FactoryCounterLine>;
  /** Every verify and review it ran, repairs or not; undefined from an older server. */
  readonly attempts: string | undefined;
  /** What the counts cover; undefined from an older server. */
  readonly scope: string | undefined;
}

const COUNTED_SCOPES: Record<NonNullable<FactoryDelivery["allowance"]>["counted"], string> = {
  whole_delivery: msg("Approved in your review for the whole delivery. A resume adds none."),
  since_resume: msg("Counted since the last resume, which starts them over."),
  unknown: msg("This build does not know what these counts cover."),
};

/**
 * What the delivery's counts say. Repair turns and attempts are different things, and each is named
 * for what it counts: one repair and two review attempts reads the same here and in the timeline.
 */
const factoryCounters = (
  delivery: Pick<FactoryDelivery, "allowance" | "rounds">,
  resolve: MFunctionType,
): FactoryCountersView => {
  const { allowance, rounds } = delivery;
  if (allowance === undefined) {
    return {
      lines: [
        { key: "fix", label: resolve(msg("Fix rounds")), text: `${rounds.fix}` },
        { key: "review", label: resolve(msg("Review rounds")), text: `${rounds.review}` },
      ],
      attempts: undefined,
      scope: undefined,
    };
  }
  const line = (
    key: string,
    label: string,
    count: NonNullable<FactoryDelivery["allowance"]>["fixCommitTurns"] | null,
  ) =>
    count === null
      ? []
      : [
          {
            key,
            label,
            text: resolve(
              msg("{used} used, {remaining} left of {limit}", {
                used: count.used,
                remaining: count.remaining,
                limit: count.limit,
              }),
            ),
          },
        ];
  const { verify, review } = allowance.attempts;
  return {
    lines: [
      ...line("fix", resolve(msg("Verification fixes")), allowance.verificationFixes),
      ...line("review", resolve(msg("Review follow-ups")), allowance.reviewFollowUps),
      ...line("fix-commit", resolve(msg("Fix-commit turns")), allowance.fixCommitTurns),
    ],
    attempts: resolve(
      msg(
        "{verify, plural, one {{verify} verify attempt} other {{verify} verify attempts}} · {review, plural, one {{review} review attempt} other {{review} review attempts}}",
        { verify, review },
      ),
    ),
    scope: resolve(COUNTED_SCOPES[allowance.counted]),
  };
};

type FactoryControlName = keyof FactoryControlPermissions;

const controlVerb = (name: FactoryControlName, resolve: MFunctionType) =>
  name === "stop"
    ? resolve(msg("stop", { $context: "verb, stop a delivery" }))
    : name === "resume"
      ? resolve(msg("resume", { $context: "verb, resume a delivery" }))
      : resolve(msg("cancel", { $context: "verb, cancel a delivery" }));

const listedControls = (names: ReadonlyArray<FactoryControlName>, resolve: MFunctionType) => {
  const verbs = names.map((name) => controlVerb(name, resolve));
  const last = verbs.at(-1);
  return verbs.length < 2 || last === undefined
    ? verbs.join("")
    : resolve(msg("{list} or {last}", { list: verbs.slice(0, -1).join(", "), last }));
};

/**
 * Why a delivery offers no control an owner might look for, or what stands in for it, so no status
 * is a one-way door without saying so. Undefined where its controls say it all.
 */
const factoryControlsNote = (input: {
  readonly delivery: FactoryDelivery;
  readonly connected: boolean;
  readonly permitted: FactoryControlPermissions;
  readonly next: FactoryNextAction;
  readonly resolve: MFunctionType;
}): string | undefined => {
  const { delivery, connected, permitted, next, resolve } = input;
  const { status } = delivery;
  const model = factoryControls(delivery);
  const accepted = (["stop", "resume", "cancel"] as const).filter((name) => model[name]);
  if (accepted.length === 0) {
    switch (status) {
      case "done":
        return resolve(
          msg(
            "A finished delivery does not reopen. Delivering the item again starts a new one on its own branch.",
          ),
        );
      case "cancelled":
        return resolve(
          msg(
            "A cancelled delivery does not reopen. Delivering the item again starts a new one on its own branch.",
          ),
        );
      default:
        return resolve(
          msg(
            "This build cannot read this delivery, so it offers no controls. Update the app to control it.",
          ),
        );
    }
  }
  if (!connected) {
    return resolve(
      msg("Reconnect to {controls} this delivery.", {
        controls: listedControls(accepted, resolve),
      }),
    );
  }
  const refused = accepted.filter((name) => !permitted[name]);
  if (refused.length > 0) {
    return resolve(
      msg("This connection is not allowed to {controls} this delivery.", {
        controls: listedControls(refused, resolve),
      }),
    );
  }
  switch (status) {
    case "queued":
      return resolve(msg("It has not started, so there is nothing to stop yet. Cancel ends it."));
    case "waiting":
      return resolve(msg("There is nothing to stop or resume. Cancel ends it."));
    case "approved":
      return resolve(
        msg("It is past its last stage, so there is nothing to stop or resume. Cancel ends it."),
      );
    case "pr_open":
      return next.readyForReview
        ? resolve(
            msg(
              "Merge or close the pull request on its host, and Factory follows either. Cancel stops Factory following it and leaves it open.",
            ),
          )
        : resolve(
            msg(
              "It is finishing on its own, so there is nothing to stop or resume. Cancel ends it.",
            ),
          );
    default:
      return undefined;
  }
};

const nextActionOf = (
  delivery: FactoryDelivery,
  deliveries: ReadonlyArray<FactoryDelivery>,
  environmentId: EnvironmentId,
  resolve: MFunctionType,
): FactoryNextActionView => {
  const { pullRequest } = delivery;
  // A running parent waits on its child; the server reports a child's block on the child alone.
  const childBlocked =
    delivery.status === "running" &&
    delivery.childIds.some(
      (id) => deliveries.find(({ deliveryId }) => deliveryId === id)?.status === "blocked",
    );
  const next = childBlocked
    ? {
        title: resolve(msg("Waiting on a blocked child")),
        detail: resolve(
          msg(
            "One of its child deliveries is blocked. Resume or cancel it from that child's item; this delivery goes on once the child is approved.",
          ),
        ),
        forYou: true,
        readyForReview: false,
      }
    : factoryNextAction(
        {
          status: delivery.status,
          needsYou: delivery.needsYou,
          blockReason: delivery.blockReason,
          child: delivery.parentId !== undefined,
          pullRequest,
          proceeding: delivery.proceeding,
        },
        resolve,
      );
  return {
    ...next,
    titleRestatesStatus: factoryTitleRestatesStatus(delivery.status, next.title, resolve),
    pullRequestUrl: factoryLinkableUrl(pullRequest?.url),
    reviewThread:
      next.readyForReview && pullRequest?.threadId !== undefined
        ? { environmentId, threadId: pullRequest.threadId }
        : null,
  };
};

export interface FactoryDeliveryView {
  readonly deliveryId: FactoryDeliveryId;
  /** What cancelling it ends; see `FACTORY_CANCEL_TEXT`. */
  readonly family: FactoryDeliveryFamily;
  readonly label: string;
  /**
   * Whether it is over, done or cancelled. An ended delivery reads as its badge and one outcome
   * sentence, `nextAction.detail`; the rest is its record.
   */
  readonly ended: boolean;
  /** Whether its record starts open; see `factoryDetailsOpenByDefault` and `factoryDetailsFold`. */
  readonly detailsOpenByDefault: boolean;
  /** What it comes to now, for the top of the delivery. */
  readonly nextAction: FactoryNextActionView;
  /** What it delivered and how it was checked, once it ended or is ready for review; see `factoryDeliveryChanges`. */
  readonly changes: ReadonlyArray<string>;
  /** A parent's children in one line; see `factoryChildRollup`. */
  readonly childRollup: string | undefined;
  /** What it waits on someone for, each with where that is decided. */
  readonly pendingActions: FactoryPendingActionsView;
  /** The item's status, queue priority, assignee and delivery, each labelled as itself. */
  readonly facts: ReadonlyArray<FactoryItemFact>;
  readonly counters: FactoryCountersView;
  /** Why no control is offered, or what stands in for one; part of an ended delivery's record. */
  readonly controlsNote: string | undefined;
  readonly needsYou: string | undefined;
  /** That it waits for a project assistant slot, which asks nothing of its owner. */
  readonly capacityNote: string | undefined;
  /** The stage it is at; undefined once it ended, when it is at none. */
  readonly stage: string | undefined;
  readonly rounds: FactoryDelivery["rounds"];
  readonly branch: string | undefined;
  readonly controls: FactoryControls;
  readonly timeline: ReadonlyArray<FactoryTimelineRow>;
  /** The receipts and reviews no attempt of the timeline holds. */
  readonly receipts: ReadonlyArray<FactoryEvidenceLine>;
  readonly reviews: ReadonlyArray<FactoryReviewLine>;
}

const short = (sha: string) => sha.slice(0, 7);

const receiptText = (receipt: FactoryVerifyReceiptSummary, resolve: MFunctionType): string => {
  const sha = short(receipt.headSha);
  const duration = formatDuration(receipt.durationMs);
  if (receipt.timedOut) return resolve(msg("Timed out on {sha} in {duration}", { sha, duration }));
  if (receipt.code === 0) return resolve(msg("Passed on {sha} in {duration}", { sha, duration }));
  return receipt.code === null
    ? resolve(msg("Ended without an exit code on {sha} in {duration}", { sha, duration }))
    : resolve(
        msg("Failed with exit code {code} on {sha} in {duration}", {
          code: receipt.code,
          sha,
          duration,
        }),
      );
};

const reviewText = (review: FactoryReviewSummary, resolve: MFunctionType): string => {
  const values = { sha: short(review.headSha), ...review.findings };
  const text =
    review.verdict === "pass"
      ? review.blocking
        ? resolve(msg("Pass, blocking on {sha}: {high} high, {medium} medium, {low} low", values))
        : resolve(msg("Pass on {sha}: {high} high, {medium} medium, {low} low", values))
      : review.blocking
        ? resolve(
            msg(
              "Changes required, blocking on {sha}: {high} high, {medium} medium, {low} low",
              values,
            ),
          )
        : resolve(
            msg("Changes required on {sha}: {high} high, {medium} medium, {low} low", values),
          );
  return review.reviewer === undefined ? text : `${review.reviewer.name}: ${text}`;
};

const receiptLine =
  (resolve: MFunctionType) =>
  (receipt: FactoryVerifyReceiptSummary): FactoryEvidenceLine => ({
    key: `${receipt.finishedAt}:${receipt.headSha}`,
    text: receiptText(receipt, resolve),
  });

const reviewLine =
  (resolve: MFunctionType) =>
  (review: FactoryReviewSummary): FactoryReviewLine => ({
    key: `${review.reviewedAt}:${review.headSha}`,
    text: reviewText(review, resolve),
    ...factoryReviewNotes(review, resolve),
  });

/** The thread a delivery's pull request is linked to, as the client holds its shell. */
export interface FactoryPullRequestThread {
  readonly pullRequests?: ReadonlyArray<Pick<ThreadPullRequestLink, "number" | "url" | "snapshot">>;
}

const passedReceipt = (receipt: FactoryVerifyReceiptSummary) =>
  receipt.code === 0 && !receipt.timedOut;

const findingsText = (
  review: Pick<FactoryReviewSummary, "blocking" | "findings">,
  resolve: MFunctionType,
) => {
  const { high, medium, low } = review.findings;
  const counts = [
    ...(high > 0 ? [resolve(msg("{high} high", { high }))] : []),
    ...(medium > 0 ? [resolve(msg("{medium} medium", { medium }))] : []),
    ...(low > 0 ? [resolve(msg("{low} low", { low }))] : []),
  ];
  if (review.blocking) {
    return counts.length === 0
      ? resolve(msg("blocking", { $context: "a review that blocks the delivery" }))
      : resolve(msg("blocking, with {counts}", { counts: counts.join(", ") }));
  }
  return counts.length === 0
    ? resolve(msg("no findings"))
    : resolve(msg("no blocking findings, {counts}", { counts: counts.join(", ") }));
};

/**
 * What a delivery delivered and how it was checked, in at most two lines, from what Factory
 * stored and the linked thread's pull request snapshot: never a reviewer's or agent's words.
 * Each part drops out when nothing records it, so a delivery that ran nothing has no lines.
 */
const factoryDeliveryChanges = (
  delivery: Pick<FactoryDelivery, "status" | "receipts" | "reviews" | "allowance" | "pullRequest">,
  thread: FactoryPullRequestThread | null | undefined,
  resolve: MFunctionType = mFallback,
): ReadonlyArray<string> => {
  const { receipts, reviews, pullRequest } = delivery;
  const verified = receipts.findLast(passedReceipt);
  const outcome =
    pullRequest?.outcome ??
    (pullRequest === undefined || factoryEnded(delivery.status) ? undefined : "open");
  const snapshot =
    pullRequest === undefined
      ? null
      : (thread?.pullRequests?.find(
          (link) => link.number === pullRequest.number && link.url === pullRequest.url,
        )?.snapshot ?? null);
  const delivered = [
    ...(verified === undefined
      ? []
      : [resolve(msg("Verified commit {sha}", { sha: short(verified.headSha) }))]),
    ...(pullRequest === undefined
      ? []
      : [
          outcome === "open"
            ? resolve(msg("Pull request #{number} open", { number: pullRequest.number }))
            : outcome === "merged"
              ? resolve(msg("Pull request #{number} merged", { number: pullRequest.number }))
              : outcome === "closed"
                ? resolve(msg("Pull request #{number} closed", { number: pullRequest.number }))
                : resolve(msg("Pull request #{number}", { number: pullRequest.number })),
        ]),
    ...(snapshot?.changedFiles === undefined ||
    snapshot.additions === undefined ||
    snapshot.deletions === undefined
      ? []
      : [
          resolve(
            msg(
              "{files, plural, one {{files} file} other {{files} files}}, +{additions} −{deletions}",
              {
                files: snapshot.changedFiles,
                additions: snapshot.additions,
                deletions: snapshot.deletions,
              },
            ),
          ),
        ]),
  ];
  const runs = Math.max(delivery.allowance?.attempts.verify ?? 0, receipts.length);
  const passed = receipts.filter(passedReceipt).length;
  const failed = receipts.length - passed;
  const last = reviews.at(-1);
  // A commit reviewed again without changing stands on each reviewer's newest pass only.
  const final = [
    ...new Map(
      reviews
        .filter((entry) => entry.headSha === last?.headSha)
        .map((entry) => [entry.reviewer?.id, entry] as const),
    ).values(),
  ];
  const checked = [
    ...(runs === 0
      ? []
      : [
          runs > receipts.length
            ? resolve(
                msg(
                  "{runs, plural, one {{runs} verify run} other {{runs} verify runs}}: {passed} passed, {failed} failed, {unrecorded} with no result",
                  { runs, passed, failed, unrecorded: runs - receipts.length },
                ),
              )
            : resolve(
                msg(
                  "{runs, plural, one {{runs} verify run} other {{runs} verify runs}}: {passed} passed, {failed} failed",
                  { runs, passed, failed },
                ),
              ),
        ]),
    ...(last === undefined
      ? []
      : [
          final.length > 1
            ? resolve(
                msg(
                  "{reviews, plural, one {{reviews} review} other {{reviews} reviews}}; the last {count}, on one commit: {findings}",
                  {
                    reviews: reviews.length,
                    count: final.length,
                    findings: findingsText(
                      {
                        blocking: final.some((entry) => entry.blocking),
                        findings: {
                          high: final.reduce((sum, entry) => sum + entry.findings.high, 0),
                          medium: final.reduce((sum, entry) => sum + entry.findings.medium, 0),
                          low: final.reduce((sum, entry) => sum + entry.findings.low, 0),
                        },
                      },
                      resolve,
                    ),
                  },
                ),
              )
            : resolve(
                msg(
                  "{reviews, plural, one {{reviews} review} other {{reviews} reviews}}; last one: {findings}",
                  { reviews: reviews.length, findings: findingsText(last, resolve) },
                ),
              ),
        ]),
  ];
  return [delivered, checked].filter((parts) => parts.length > 0).map((parts) => parts.join(" · "));
};

/**
 * A parent's children in one line, from their own rows in the project's deliveries: approved while
 * the parent is open, merged once it is done, counting children still approved since their work is
 * in its pull request. None after a cancel, which cancels every child, and none unless every child
 * is listed.
 */
const factoryChildRollup = (
  parent: Pick<FactoryDelivery, "status" | "childIds">,
  deliveries: ReadonlyArray<Pick<FactoryDelivery, "deliveryId" | "status">>,
  resolve: MFunctionType,
): string | undefined => {
  const total = parent.childIds.length;
  if (total === 0 || parent.status === "cancelled" || parent.status === "unknown") return;
  const statuses = parent.childIds.map(
    (id) => deliveries.find((delivery) => delivery.deliveryId === id)?.status,
  );
  if (statuses.includes(undefined)) return;
  const count = (status: FactoryDelivery["status"]) =>
    statuses.filter((entry) => entry === status).length;
  if (parent.status === "done") {
    return resolve(
      msg("{done} of {total, plural, one {{total} child} other {{total} children}} merged", {
        done: count("done") + count("approved"),
        total,
      }),
    );
  }
  const values = { approved: count("approved"), total };
  const blocked = count("blocked");
  const waiting = count("waiting");
  const running = count("running");
  if (blocked > 0) {
    return resolve(
      msg(
        "{approved} of {total, plural, one {{total} child} other {{total} children}} approved, {blocked} blocked",
        { ...values, blocked },
      ),
    );
  }
  if (waiting > 0) {
    return resolve(
      msg(
        "{approved} of {total, plural, one {{total} child} other {{total} children}} approved, {waiting} waiting",
        { ...values, waiting },
      ),
    );
  }
  return running > 0
    ? resolve(
        msg(
          "{approved} of {total, plural, one {{total} child} other {{total} children}} approved, {running} running",
          { ...values, running },
        ),
      )
    : resolve(
        msg(
          "{approved} of {total, plural, one {{total} child} other {{total} children}} approved",
          values,
        ),
      );
};

/** The thread the item's current delivery linked its pull request to, whose shell carries its size. */
export const factoryPullRequestThreadId = (
  deliveries: ReadonlyArray<FactoryDelivery> | null,
  itemRef: WorkItemRef,
): ThreadId | null =>
  deliveries === null
    ? null
    : (currentDelivery(deliveries, itemRef)?.pullRequest?.threadId ?? null);

/**
 * A Work item's current delivery for its Factory section on every client; null without Factory,
 * before deliveries load, or with no delivery. Controls need the controls model, the session's
 * grant and a connected environment, so a reconnect's backoff offers none but still shows them.
 */
export function factoryDeliveryView(
  input: {
    readonly environmentId: EnvironmentId;
    readonly itemRef: WorkItemRef;
    readonly supported: boolean;
    readonly connected: boolean;
    /** The project's deliveries; null until they load. */
    readonly deliveries: ReadonlyArray<FactoryDelivery> | null;
    readonly permitted: FactoryControlPermissions;
    /** The shell of the thread the current delivery's pull request is linked to, when held. */
    readonly pullRequestThread?: FactoryPullRequestThread | null;
    /** The item as this surface read it, fresher than the listing's; the listing's otherwise. */
    readonly item?: {
      readonly status: WorkItemSummary["status"];
      readonly nativeStatus: WorkItemSummary["nativeStatus"];
      readonly assignee: WorkItemSummary["assignee"];
    };
  },
  resolve: MFunctionType = mFallback,
): FactoryDeliveryView | null {
  if (!input.supported || input.deliveries === null) return null;
  const current = currentDelivery(input.deliveries, input.itemRef);
  if (current === undefined) return null;
  const { connected, permitted } = input;
  const controls = factoryControls(current);
  const timeline = factoryTimeline(current);
  const nextAction = nextActionOf(current, input.deliveries, input.environmentId, resolve);
  const { item } = input;
  const ended = factoryEnded(current.status);
  return {
    deliveryId: current.deliveryId,
    family: factoryDeliveryFamily(current),
    label: FACTORY_STATUS_LABELS[current.status],
    ended,
    detailsOpenByDefault: factoryDetailsOpenByDefault({
      status: current.status,
      readyForReview: nextAction.readyForReview,
    }),
    nextAction,
    changes:
      ended || nextAction.readyForReview
        ? factoryDeliveryChanges(current, input.pullRequestThread, resolve)
        : [],
    childRollup: factoryChildRollup(current, input.deliveries, resolve),
    pendingActions: factoryPendingActions(current.pendingActions, resolve),
    facts: factoryItemFacts(
      {
        source:
          item === undefined
            ? current.source
            : {
                status: item.status,
                statusName: item.nativeStatus?.name ?? null,
                assignee: item.assignee?.label ?? null,
              },
        queuePriority: current.queuePriority,
        delivery: { status: current.status, stage: current.stage?.name },
      },
      resolve,
    ),
    counters: factoryCounters(current, resolve),
    controlsNote: factoryControlsNote({
      delivery: current,
      connected,
      permitted,
      next: nextAction,
      resolve,
    }),
    needsYou: factoryNeedsYou(current),
    capacityNote: factoryCapacityNote(current),
    stage:
      ended || current.stage === undefined ? undefined : FACTORY_STAGE_LABELS[current.stage.name],
    rounds: current.rounds,
    branch: current.branch,
    controls: {
      stop: connected && controls.stop && permitted.stop,
      resume: connected && controls.resume && permitted.resume,
      cancel: connected && controls.cancel && permitted.cancel,
    },
    timeline: timeline.entries.map((entry, index) => ({
      key: `${entry.stage}:${entry.round ?? "-"}:${entry.startedAt ?? "-"}:${index}`,
      stage: FACTORY_STAGE_LABELS[entry.stage],
      round: entry.round,
      outcome:
        entry.outcome === null
          ? entry.round === null
            ? resolve(msg("Current stage"))
            : resolve(msg("In progress", { $context: "stage attempt outcome" }))
          : resolve(OUTCOME_LABELS[entry.outcome]),
      outcomeTone: entry.outcome === null ? "active" : OUTCOME_TONES[entry.outcome],
      startedAt: entry.startedAt,
      receipts: entry.receipts.map(receiptLine(resolve)),
      reviews: entry.reviews.map(reviewLine(resolve)),
      thread:
        entry.threadId === undefined
          ? null
          : { environmentId: input.environmentId, threadId: entry.threadId },
    })),
    receipts: timeline.receipts.map(receiptLine(resolve)),
    reviews: timeline.reviews.map(reviewLine(resolve)),
  };
}

/** What one role of a delivery runs on, each part said for what it is. */
export interface FactoryRoleExecutionLine {
  readonly key: string;
  readonly label: string;
  /** What it actually asks for: its latest turn's request, or its launch's before it has one. */
  readonly requested: string;
  /** Where that comes from: `Reviewed`, or `Read now` for a delivery without a review. */
  readonly binding: string;
  /** What the review bound, which a request can differ from; undefined without a review. */
  readonly reviewed: string | undefined;
  /** What the provider itself reported, or `Not reported`, never the request read back. */
  readonly acknowledged: string;
}

export interface FactoryExecutionView {
  readonly roles: ReadonlyArray<FactoryRoleExecutionLine>;
  /** What the labels promise, and what they do not. */
  readonly note: string;
}

const NOT_REPORTED = msg("Not reported");

const ROLE_LABELS: Record<FactoryRoleExecution["role"], string> = {
  planner: msg("Planner", { $context: "Factory agent role" }),
  author: msg("Author", { $context: "Factory agent role" }),
  reviewer: msg("Reviewer", { $context: "Factory agent role" }),
  unknown: msg("Role", { $context: "Factory agent role" }),
};

const BINDING_LABELS: Record<FactoryRoleExecution["binding"], string> = {
  reviewed: msg("Reviewed", { $context: "where a role's settings come from" }),
  read_now: msg("Read now", { $context: "where a role's settings come from" }),
  unknown: msg("Unknown", { $context: "where a role's settings come from" }),
};

const selectionText = (
  { instanceId, model, options }: ModelSelection,
  resolve: MFunctionType,
): string => {
  const values = (options ?? []).map(
    ({ id, value }) =>
      `${id}: ${
        typeof value === "string"
          ? value
          : value
            ? resolve(msg("on", { $context: "option value" }))
            : resolve(msg("off", { $context: "option value" }))
      }`,
  );
  return [
    instanceId,
    model,
    ...(values.length === 0 ? [resolve(msg("provider defaults"))] : values),
  ].join(" · ");
};

/**
 * What a delivery's section shows of its roles, on every client: null until one read of the delivery
 * brought them, which a server from before them never does. A provider decides what it runs and bills,
 * so a requested option is only that. An acknowledgement is what a provider said for itself, so it
 * reads `Not reported` where none did, even with the request right beside it.
 */
export const factoryExecutionView = (
  delivery: Pick<FactoryDelivery, "execution">,
  resolve: MFunctionType = mFallback,
): FactoryExecutionView | null => {
  const { execution } = delivery;
  if (execution === undefined || execution.roles.length === 0) return null;
  const bindings = new Set(execution.roles.map(({ binding }) => binding));
  const note = bindings.has("reviewed")
    ? msg(
        "Reviewed values stay what you reviewed, whatever the project's settings say later. A high-risk task or a later round can ask for the high-risk effort you reviewed, and a fix-commit turn asks for medium for that turn alone, so a request can differ from them. These are requests: the provider decides what it runs and how it bills.",
      )
    : msg(
        "It was started without a review, so these are what its latest turn asked for or what its launch would read now, and a settings change can change its next step. These are requests: the provider decides what it runs and how it bills.",
      );
  return {
    roles: execution.roles.map((entry) => ({
      key: entry.role,
      label: resolve(ROLE_LABELS[entry.role]),
      requested: selectionText(entry.selection, resolve),
      binding: resolve(BINDING_LABELS[entry.binding]),
      reviewed: entry.reviewed === undefined ? undefined : selectionText(entry.reviewed, resolve),
      acknowledged:
        entry.acknowledged === undefined
          ? resolve(NOT_REPORTED)
          : selectionText(entry.acknowledged, resolve),
    })),
    note: resolve(note),
  };
};

/** Whether a delivery's record is open on a surface, and whether the person set it so. */
export interface FactoryDetailsFold {
  readonly deliveryId: FactoryDeliveryId;
  readonly open: boolean;
  readonly byPerson: boolean;
}

/**
 * A delivery's fold as a surface holds it, the same object while nothing changes. The person's own
 * open or close stands until the delivery is replaced. Left alone it opens when the delivery comes
 * to need its owner and stays open as it moves on, so it never shuts on a reader, until it ends.
 */
export const factoryDetailsFold = (
  delivery: Pick<FactoryDeliveryView, "deliveryId" | "ended" | "detailsOpenByDefault">,
  fold: FactoryDetailsFold | null,
): FactoryDetailsFold => {
  const held = fold !== null && fold.deliveryId === delivery.deliveryId ? fold : null;
  if (held?.byPerson === true) return held;
  const open = !delivery.ended && (delivery.detailsOpenByDefault || held?.open === true);
  return held?.open === open ? held : { deliveryId: delivery.deliveryId, open, byPerson: false };
};

/**
 * The delivery an open cancel confirmation cancels: the one it was opened for, while that is
 * still the item's current delivery and still offers cancel. Otherwise null, and the
 * confirmation closes, so confirming never cancels a delivery that replaced it, or one this
 * session can no longer cancel.
 */
export const cancelConfirmationTarget = (
  delivery: FactoryDeliveryView | null,
  openedFor: FactoryDeliveryId | null,
): FactoryDeliveryId | null =>
  openedFor !== null && delivery?.deliveryId === openedFor && delivery.controls.cancel
    ? openedFor
    : null;
