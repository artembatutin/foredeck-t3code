import type {
  EnvironmentId,
  ModelSelection,
  ThreadId,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import {
  FACTORY_AUTOPILOT_LABEL,
  type FactoryDelivery,
  type FactoryDeliveryId,
  type FactoryPipelineSettings,
  type FactoryProjectSettings,
  type FactoryRoleExecution,
  type FactoryReviewSummary,
  type FactoryVerifyReceiptSummary,
} from "@t3tools/contracts/fd/factory";
import {
  type WorkItemRef,
  type WorkItemSummary,
  workItemHeld,
} from "@t3tools/contracts/fd/work-management";
import { PLAN_GATE_ACTION } from "@t3tools/shared/fd/approvals";
import { formatDuration } from "@t3tools/shared/orchestrationTiming";
import { mFallback, msg, plural, part, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  currentDelivery,
  FACTORY_STAGE_LABELS,
  factoryCapacityNote,
  type FactoryStage,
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
  factoryStatusPresentation,
  type FactoryStatusPresentation,
  factoryTimeline,
  factoryTitleRestatesStatus,
  type FactoryTimeline,
  type FactoryTimelineEntry,
  shortCommit,
} from "./model.ts";

/** Whether this session holds each control's grant where the destination serves Factory. */
export interface FactoryControlPermissions {
  readonly stop: boolean;
  readonly resume: boolean;
  readonly cancel: boolean;
}

const OUTCOME_LABELS: Record<NonNullable<FactoryTimelineEntry["outcome"]>, string | Msg> = {
  passed: msg({ context: "stage attempt outcome" })`Passed`,
  failed: msg({ context: "stage attempt outcome" })`Failed`,
  blocked: msg({ context: "stage attempt outcome" })`Blocked`,
  cancelled: msg({ context: "stage attempt outcome" })`Cancelled`,
  unknown: msg({ context: "stage attempt outcome" })`Unknown`,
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
  /** How long the attempt took; undefined while it is active or its times do not give one. */
  readonly duration: string | undefined;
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
    "It stops now and the item leaves the queue. Its branch stays, pushed to the remote.",
  ),
  parent: msg(
    "It stops now and the item leaves the queue, and so does each of its child deliveries not yet approved. Approved children keep their approval. Its branch stays, pushed to the remote.",
  ),
  child: msg(
    "This delivery is one child of a parent's plan. Cancelling it ends it, its parent and each of the parent's other child deliveries not yet approved: they stop now and their items leave the queue. Approved children keep their approval. The shared branch stays, pushed to the remote.",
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
  resolve: M,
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
              msg`${{ used: count.used }} used, ${{ remaining: count.remaining }} left of ${{ limit: count.limit }}`,
            ),
          },
        ];
  const { verify, review } = allowance.attempts;
  return {
    lines: [
      ...line("fix", resolve(msg("Fix rounds")), allowance.verificationFixes),
      ...line("review", resolve(msg("Review rounds")), allowance.reviewFollowUps),
      ...line("fix-commit", resolve(msg("Fix-commit turns")), allowance.fixCommitTurns),
    ],
    attempts: resolve(
      msg`${plural({ verify }, { one: part`${{ verify }} verify attempt`, other: part`${{ verify }} verify attempts` })} · ${plural({ review }, { one: part`${{ review }} review attempt`, other: part`${{ review }} review attempts` })}`,
    ),
    scope: resolve(COUNTED_SCOPES[allowance.counted]),
  };
};

type FactoryControlName = keyof FactoryControlPermissions;

const controlVerb = (name: FactoryControlName, resolve: M) =>
  name === "stop"
    ? resolve(msg({ context: "verb, stop a delivery" })`stop`)
    : name === "resume"
      ? resolve(msg({ context: "verb, resume a delivery" })`resume`)
      : resolve(msg({ context: "verb, cancel a delivery" })`cancel`);

const listedControls = (names: ReadonlyArray<FactoryControlName>, resolve: M) => {
  const verbs = names.map((name) => controlVerb(name, resolve));
  const last = verbs.at(-1);
  return verbs.length < 2 || last === undefined
    ? verbs.join("")
    : resolve(msg`${{ list: verbs.slice(0, -1).join(", ") }} or ${{ last }}`);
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
  readonly resolve: M;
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
      msg`Reconnect to ${{ controls: listedControls(accepted, resolve) }} this delivery.`,
    );
  }
  const refused = accepted.filter((name) => !permitted[name]);
  if (refused.length > 0) {
    return resolve(
      msg`This connection is not allowed to ${{ controls: listedControls(refused, resolve) }} this delivery.`,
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
  resolve: M,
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
  /** Its status word, the same as `presentation.word`. */
  readonly label: string;
  /** Its status word, tone and whether its next move is the owner's; see `factoryStatusPresentation`. */
  readonly presentation: FactoryStatusPresentation;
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
  /** `changes` as each line's parts, naming the commit or pull request a part mentions. */
  readonly changeLines: ReadonlyArray<ReadonlyArray<FactoryChangePart>>;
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

/** One part of a delivery's summary line; a commit or pull request it names is a substring of `text`. */
export interface FactoryChangePart {
  readonly text: string;
  readonly commit?: string;
  /** Its URL is null when it should not be linked; see `factoryLinkableUrl`. */
  readonly pullRequest?: { readonly text: string; readonly url: string | null };
}

const findingCounts = (findings: FactoryReviewSummary["findings"], resolve: M) => {
  const { high, medium, low } = findings;
  return [
    ...(high > 0 ? [resolve(msg`${{ high }} high`)] : []),
    ...(medium > 0 ? [resolve(msg`${{ medium }} medium`)] : []),
    ...(low > 0 ? [resolve(msg`${{ low }} low`)] : []),
  ];
};

const receiptText = (receipt: FactoryVerifyReceiptSummary, resolve: M): string => {
  const sha = shortCommit(receipt.headSha);
  const duration = formatDuration(receipt.durationMs);
  if (receipt.timedOut) return resolve(msg`Timed out on ${{ sha }} in ${{ duration }}`);
  if (receipt.code === 0) return resolve(msg`Passed on ${{ sha }} in ${{ duration }}`);
  return receipt.code === null
    ? resolve(msg`Ended without an exit code on ${{ sha }} in ${{ duration }}`)
    : resolve(
        msg`Failed with exit code ${{ code: receipt.code }} on ${{ sha }} in ${{ duration }}`,
      );
};

const reviewText = (review: FactoryReviewSummary, resolve: M): string => {
  const sha = shortCommit(review.headSha);
  const counts = findingCounts(review.findings, resolve);
  const findings = counts.length === 0 ? resolve(msg("no findings")) : counts.join(", ");
  const text =
    review.verdict === "pass"
      ? review.blocking
        ? resolve(msg`Pass, blocking on ${{ sha }}: ${{ findings }}`)
        : resolve(msg`Pass on ${{ sha }}: ${{ findings }}`)
      : review.blocking
        ? resolve(msg`Changes required, blocking on ${{ sha }}: ${{ findings }}`)
        : resolve(msg`Changes required on ${{ sha }}: ${{ findings }}`);
  return review.reviewer === undefined ? text : `${review.reviewer.name}: ${text}`;
};

const receiptLine =
  (resolve: M) =>
  (receipt: FactoryVerifyReceiptSummary): FactoryEvidenceLine => ({
    key: `${receipt.finishedAt}:${receipt.headSha}`,
    text: receiptText(receipt, resolve),
  });

const reviewLine =
  (resolve: M) =>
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

const findingsText = (review: Pick<FactoryReviewSummary, "blocking" | "findings">, resolve: M) => {
  const counts = findingCounts(review.findings, resolve);
  if (review.blocking) {
    return counts.length === 0
      ? resolve(msg({ context: "a review that blocks the delivery" })`blocking`)
      : resolve(msg`blocking, with ${{ counts: counts.join(", ") }}`);
  }
  return counts.length === 0
    ? resolve(msg("no findings"))
    : resolve(msg`no blocking findings, ${{ counts: counts.join(", ") }}`);
};

/**
 * What a delivery delivered and how it was checked, in at most two lines, from what Factory
 * stored and the linked thread's pull request snapshot: never a reviewer's or agent's words.
 * Each part drops out when nothing records it, so a delivery that ran nothing has no lines.
 */
const factoryDeliveryChanges = (
  delivery: Pick<FactoryDelivery, "status" | "receipts" | "reviews" | "allowance" | "pullRequest">,
  thread: FactoryPullRequestThread | null | undefined,
  resolve: M = mFallback,
): ReadonlyArray<ReadonlyArray<FactoryChangePart>> => {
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
  const pullRequestText =
    pullRequest === undefined ? undefined : resolve(msg`PR #${{ number: pullRequest.number }}`);
  const delivered: ReadonlyArray<FactoryChangePart> = [
    ...(verified === undefined
      ? []
      : [
          {
            text: resolve(msg`Verified commit ${{ sha: shortCommit(verified.headSha) }}`),
            commit: shortCommit(verified.headSha),
          },
        ]),
    ...(pullRequest === undefined || pullRequestText === undefined
      ? []
      : [
          {
            text:
              outcome === "open"
                ? resolve(msg`${{ pullRequest: pullRequestText }} open`)
                : outcome === "merged"
                  ? resolve(msg`${{ pullRequest: pullRequestText }} merged`)
                  : outcome === "closed"
                    ? resolve(msg`${{ pullRequest: pullRequestText }} closed`)
                    : pullRequestText,
            pullRequest: { text: pullRequestText, url: factoryLinkableUrl(pullRequest.url) },
          },
        ]),
    ...(snapshot?.changedFiles === undefined ||
    snapshot.additions === undefined ||
    snapshot.deletions === undefined
      ? []
      : [
          {
            text: resolve(
              msg`${plural({ files: snapshot.changedFiles }, { one: part`${{ files: snapshot.changedFiles }} file`, other: part`${{ files: snapshot.changedFiles }} files` })}, +${{ additions: snapshot.additions }} −${{ deletions: snapshot.deletions }}`,
            ),
          },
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
  const unrecorded = runs - receipts.length;
  const results = [
    ...(passed > 0 ? [resolve(msg`${{ passed }} passed`)] : []),
    ...(failed > 0 ? [resolve(msg`${{ failed }} failed`)] : []),
    ...(unrecorded > 0 ? [resolve(msg`${{ unrecorded }} with no result`)] : []),
  ];
  const checked = [
    ...(runs === 0
      ? []
      : [
          resolve(
            msg`${plural({ runs }, { one: part`${{ runs }} verify run`, other: part`${{ runs }} verify runs` })}: ${{ results: results.join(", ") }}`,
          ),
        ]),
    ...(last === undefined
      ? []
      : [
          final.length > 1
            ? resolve(
                msg`${plural({ reviews: reviews.length }, { one: part`${{ reviews: reviews.length }} review`, other: part`${{ reviews: reviews.length }} reviews` })}; the last ${{ count: final.length }}, on one commit: ${{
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
                }}`,
              )
            : resolve(
                msg`${plural({ reviews: reviews.length }, { one: part`${{ reviews: reviews.length }} review`, other: part`${{ reviews: reviews.length }} reviews` })}; last one: ${{ findings: findingsText(last, resolve) }}`,
              ),
        ]),
  ];
  return [delivered, checked.map((text): FactoryChangePart => ({ text }))].filter(
    (parts) => parts.length > 0,
  );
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
  resolve: M,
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
      msg`${{ done: count("done") + count("approved") }} of ${plural({ total }, { one: part`${{ total }} child`, other: part`${{ total }} children` })} merged`,
    );
  }
  const values = { approved: count("approved"), total };
  const blocked = count("blocked");
  const waiting = count("waiting");
  const running = count("running");
  if (blocked > 0) {
    return resolve(
      msg`${{ approved: values.approved }} of ${plural({ total: values.total }, { one: part`${{ total: values.total }} child`, other: part`${{ total: values.total }} children` })} approved, ${{ blocked }} blocked`,
    );
  }
  if (waiting > 0) {
    return resolve(
      msg`${{ approved: values.approved }} of ${plural({ total: values.total }, { one: part`${{ total: values.total }} child`, other: part`${{ total: values.total }} children` })} approved, ${{ waiting }} waiting`,
    );
  }
  return running > 0
    ? resolve(
        msg`${{ approved: values.approved }} of ${plural({ total: values.total }, { one: part`${{ total: values.total }} child`, other: part`${{ total: values.total }} children` })} approved, ${{ running }} running`,
      )
    : resolve(
        msg`${{ approved: values.approved }} of ${plural({ total: values.total }, { one: part`${{ total: values.total }} child`, other: part`${{ total: values.total }} children` })} approved`,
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

/** The item's own plan gate is decided by the gate on screen, so it is not listed again. */
const withoutOwnPlanGate = (
  delivery: FactoryDelivery,
  itemRef: WorkItemRef,
): FactoryDelivery["pendingActions"] => {
  const pending = delivery.pendingActions;
  if (pending === undefined) return undefined;
  const items = pending.items.filter(
    (action) =>
      action.kind !== PLAN_GATE_ACTION ||
      action.threadId !== null ||
      action.item?.sourceId !== itemRef.sourceId ||
      action.item?.itemId !== itemRef.itemId,
  );
  return items.length === pending.items.length ? pending : { ...pending, items };
};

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
  resolve: M = mFallback,
): FactoryDeliveryView | null {
  if (!input.supported || input.deliveries === null) return null;
  const current = currentDelivery(input.deliveries, input.itemRef);
  if (current === undefined) return null;
  const { connected, permitted } = input;
  const controls = factoryControls(current);
  const timeline = shownTimeline(current);
  const nextAction = nextActionOf(current, input.deliveries, input.environmentId, resolve);
  const presentation = factoryStatusPresentation(
    {
      status: current.status,
      needsYou: current.needsYou,
      blockReason: current.blockReason,
      child: current.parentId !== undefined,
      pullRequest: current.pullRequest,
      proceeding: current.proceeding,
    },
    resolve,
  );
  const { item } = input;
  const ended = factoryEnded(current.status);
  const changeLines =
    ended || nextAction.readyForReview
      ? factoryDeliveryChanges(current, input.pullRequestThread, resolve)
      : [];
  return {
    deliveryId: current.deliveryId,
    family: factoryDeliveryFamily(current),
    label: presentation.word,
    presentation,
    ended,
    detailsOpenByDefault: factoryDetailsOpenByDefault({
      status: current.status,
      readyForReview: nextAction.readyForReview,
    }),
    nextAction,
    changes: changeLines.map((parts) => parts.map((entry) => entry.text).join(" · ")),
    changeLines,
    childRollup: factoryChildRollup(current, input.deliveries, resolve),
    pendingActions: factoryPendingActions(withoutOwnPlanGate(current, input.itemRef), resolve),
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
            : resolve(msg({ context: "stage attempt outcome" })`In progress`)
          : resolve(OUTCOME_LABELS[entry.outcome]),
      outcomeTone: entry.outcome === null ? "active" : OUTCOME_TONES[entry.outcome],
      startedAt: entry.startedAt,
      duration: attemptDuration(entry),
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

/**
 * The timeline as an item shows it: a Record attempt that passed asks nothing of the owner, so it
 * is left out, and its receipts and reviews join those no attempt holds. One that did not pass
 * stays, so a block at that step is still visible.
 */
const shownTimeline = (
  delivery: Pick<FactoryDelivery, "stage" | "stageRuns" | "receipts" | "reviews">,
): FactoryTimeline => {
  const timeline = factoryTimeline(delivery);
  const entries = timeline.entries.filter(
    (entry) => entry.stage !== "record" || entry.outcome !== "passed",
  );
  if (entries.length === timeline.entries.length) return timeline;
  const heldReceipts = new Set(entries.flatMap((entry) => entry.receipts));
  const heldReviews = new Set(entries.flatMap((entry) => entry.reviews));
  return {
    entries,
    receipts: delivery.receipts.filter((receipt) => !heldReceipts.has(receipt)),
    reviews: delivery.reviews.filter((review) => !heldReviews.has(review)),
  };
};

const attemptMs = (
  entry: Pick<FactoryTimelineEntry, "outcome" | "startedAt" | "finishedAt">,
): number | undefined => {
  if (entry.outcome === null || entry.startedAt === undefined || entry.finishedAt === undefined) {
    return undefined;
  }
  const elapsed = Date.parse(entry.finishedAt) - Date.parse(entry.startedAt);
  return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined;
};

const attemptDuration = (
  entry: Pick<FactoryTimelineEntry, "outcome" | "startedAt" | "finishedAt">,
): string | undefined => {
  const elapsed = attemptMs(entry);
  return elapsed === undefined ? undefined : formatDuration(elapsed);
};

/** A step of a delivery's stage strip; see `factoryStageStrip`. */
export type FactoryStageStepKey =
  | "plan"
  | "approve_plan"
  | "author"
  | "verify"
  | "review"
  | "pr"
  | "merge";

export type FactoryStageStepState = "done" | "current" | "pending" | "failed";

export interface FactoryStageStep {
  readonly key: FactoryStageStepKey;
  readonly label: string;
  readonly state: FactoryStageStepState;
  /** A done step's duration, Verify's repairs, the pull request's number, or who merges. */
  readonly note: string | undefined;
}

/** The delivery's own pipeline, which the wire does not carry yet; without it no step says who decides. */
export type FactoryStageStripDelivery = Pick<
  FactoryDelivery,
  "status" | "stage" | "stageRuns" | "parentId" | "childIds" | "plan" | "pullRequest"
> & {
  readonly pipeline?: Pick<
    FactoryPipelineSettings,
    "codeReview" | "reviewers" | "planApproval" | "merge"
  >;
};

const MERGE_LABEL = msg({ context: "a delivery's last stage" })`Merge`;

const DECIDER_LABELS: Record<FactoryPipelineSettings["merge"], string | Msg> = {
  owner: msg({ context: "who decides a delivery's stage: its owner" })`you`,
  automatic: msg({
    context: "who decides a delivery's stage: nobody, it passes by itself",
  })`automatic`,
};

/**
 * The strip step a stage belongs to. A repair is an author turn answering the verify or review
 * before it, record and integrate settle what review admitted, and follow-through waits on the merge.
 */
const stripStepOf = (
  stage: FactoryStage,
  previous: FactoryStageStepKey | undefined,
): FactoryStageStepKey | undefined => {
  switch (stage) {
    case "plan":
    case "approve_plan":
    case "author":
    case "verify":
    case "review":
    case "pr":
      return stage;
    case "repair":
      return previous === "review" ? "review" : "verify";
    case "record":
      return previous === "verify" ? "verify" : "review";
    case "integrate":
      return "review";
    case "follow_through":
      return "merge";
    case "unknown":
      return previous;
  }
};

/**
 * A delivery's stages in the order its own pipeline runs them, each done, current, failed (where it
 * is blocked) or still to come: Plan and Plan approval for a parent, then Author, Verify, Review
 * when it reviews, and for all but a child, which its parent publishes, Pull request and Merge.
 */
export const factoryStageStrip = (
  delivery: FactoryStageStripDelivery,
  resolve: M = mFallback,
): ReadonlyArray<FactoryStageStep> => {
  const { entries } = factoryTimeline({ ...delivery, receipts: [], reviews: [] });
  const ran = new Map<FactoryStageStepKey, { ms: number; timed: boolean; fixes: number }>();
  let previous: FactoryStageStepKey | undefined;
  for (const entry of entries) {
    const key = stripStepOf(entry.stage, previous);
    if (key === undefined) continue;
    const step = ran.get(key) ?? { ms: 0, timed: false, fixes: 0 };
    const ms = attemptMs(entry);
    ran.set(key, {
      ms: step.ms + (ms ?? 0),
      timed: step.timed || ms !== undefined,
      fixes: step.fixes + (entry.stage === "repair" && key === "verify" ? 1 : 0),
    });
    previous = key;
  }
  const { pipeline, pullRequest } = delivery;
  const parent =
    delivery.childIds.length > 0 ||
    delivery.plan !== undefined ||
    ran.has("plan") ||
    ran.has("approve_plan") ||
    delivery.stage?.name === "plan" ||
    delivery.stage?.name === "approve_plan";
  const reviews =
    pipeline === undefined ||
    pipeline.codeReview ||
    pipeline.reviewers.length > 0 ||
    ran.has("review");
  const keys: ReadonlyArray<FactoryStageStepKey> = [
    ...(parent ? (["plan", "approve_plan"] as const) : []),
    "author",
    "verify",
    ...(reviews ? (["review"] as const) : []),
    ...(delivery.parentId === undefined ? (["pr", "merge"] as const) : []),
  ];
  const stage = delivery.stage?.name;
  const current =
    stage === undefined
      ? pullRequest === undefined
        ? undefined
        : "merge"
      : stripStepOf(stage, previous);
  const finished =
    delivery.status === "done" ||
    delivery.status === "approved" ||
    pullRequest?.outcome === "merged";
  const currentIndex = finished ? keys.length : current === undefined ? -1 : keys.indexOf(current);
  return keys.map((key, index): FactoryStageStep => {
    const state: FactoryStageStepState =
      index < currentIndex
        ? "done"
        : index > currentIndex || currentIndex === -1
          ? "pending"
          : delivery.status === "blocked"
            ? "failed"
            : "current";
    const step = ran.get(key);
    const duration = state === "done" && step?.timed === true ? formatDuration(step.ms) : undefined;
    const fixes = step?.fixes ?? 0;
    const repaired =
      key === "verify" && state === "done" && fixes > 0
        ? resolve(
            msg`${plural({ fixes }, { one: part`after ${{ fixes }} fix`, other: part`after ${{ fixes }} fixes` })}`,
          )
        : undefined;
    const decider =
      key === "merge"
        ? pipeline?.merge
        : key === "approve_plan"
          ? pipeline?.planApproval
          : undefined;
    const note =
      key === "merge" || key === "approve_plan"
        ? decider === undefined
          ? undefined
          : resolve(DECIDER_LABELS[decider])
        : key === "pr" && pullRequest !== undefined
          ? `#${pullRequest.number}`
          : repaired === undefined
            ? duration
            : duration === undefined
              ? repaired
              : `${duration} · ${repaired}`;
    return {
      key,
      label: key === "merge" ? resolve(MERGE_LABEL) : FACTORY_STAGE_LABELS[key],
      state,
      note,
    };
  });
};

/**
 * How long a delivery took from its start to opening its pull request, as `took 4m 10s`; undefined
 * before it opened one or when the attempt that opened it is not in the snapshot.
 */
export const factoryDeliveryTook = (
  delivery: Pick<FactoryDelivery, "createdAt" | "stageRuns" | "pullRequest">,
  resolve: M = mFallback,
): string | undefined => {
  if (delivery.pullRequest === undefined) return undefined;
  const opened = delivery.stageRuns.findLast(
    (run) => run.stage === "pr" && run.outcome === "passed",
  )?.finishedAt;
  if (opened === undefined) return undefined;
  const elapsed = Date.parse(opened) - Date.parse(delivery.createdAt);
  return Number.isFinite(elapsed) && elapsed >= 0
    ? resolve(
        msg({
          context: "how long a delivery took to open its pull request",
        })`took ${{ duration: formatDuration(elapsed) }}`,
      )
    : undefined;
};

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

const ROLE_LABELS: Record<FactoryRoleExecution["role"], string | Msg> = {
  planner: msg({ context: "Factory agent role" })`Planner`,
  author: msg({ context: "Factory agent role" })`Author`,
  reviewer: msg({ context: "Factory agent role" })`Reviewer`,
  unknown: msg({ context: "Factory agent role" })`Role`,
};

const BINDING_LABELS: Record<FactoryRoleExecution["binding"], string | Msg> = {
  reviewed: msg({ context: "where a role's settings come from" })`Reviewed`,
  read_now: msg({ context: "where a role's settings come from" })`Read now`,
  unknown: msg({ context: "where a role's settings come from" })`Unknown`,
};

const selectionText = ({ instanceId, model, options }: ModelSelection, resolve: M): string => {
  const values = (options ?? []).map(
    ({ id, value }) =>
      `${id}: ${
        typeof value === "string"
          ? value
          : value
            ? resolve(msg({ context: "option value" })`on`)
            : resolve(msg({ context: "option value" })`off`)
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
  resolve: M = mFallback,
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

/**
 * Whether an item can wait for Factory's automatic start: `none` before the settings load, or
 * unless the item is `todo` with no delivery in progress and no result waiting on its owner;
 * `off` when the project's pipeline does not start automatically; otherwise `queued` when it
 * carries `FACTORY_AUTOPILOT_LABEL`, `can_queue` when not.
 */
export type FactoryQueueState = "none" | "off" | "can_queue" | "queued";

export const factoryQueueState = (input: {
  readonly item: Pick<WorkItemSummary, "status" | "labels"> &
    Partial<Pick<WorkItemSummary, "held">>;
  /** The project's settings; null or undefined until they load. */
  readonly settings: Pick<FactoryProjectSettings, "pipeline"> | null | undefined;
  readonly deliveryInProgress: boolean;
}): FactoryQueueState => {
  const { item, settings } = input;
  if (settings === null || settings === undefined) return "none";
  if (item.status !== "todo" || input.deliveryInProgress || workItemHeld(item)) return "none";
  if (settings.pipeline.start !== "automatic") return "off";
  return item.labels.includes(FACTORY_AUTOPILOT_LABEL) ? "queued" : "can_queue";
};

/** Whether the item's current delivery is neither done nor cancelled; unknown until they load. */
export const factoryDeliveryInProgress = (
  deliveries: ReadonlyArray<FactoryDelivery> | null,
  itemRef: WorkItemRef,
): boolean | null => {
  if (deliveries === null) return null;
  const current = currentDelivery(deliveries, itemRef);
  return current !== undefined && !factoryEnded(current.status);
};

/** The copy of an item's place in Factory's queue, shared by every client. */
export const FACTORY_QUEUE_TEXT = {
  queue: msg("Queue for Factory"),
  queueNote: msg("Factory starts it when a delivery slot is free, highest priority first."),
  queued: msg("Queued for Factory."),
  queuedOpenThread: msg("Queued. It starts once its open thread is settled."),
  queuing: msg("Queuing…"),
  remove: msg("Remove from queue"),
  removing: msg("Removing…"),
  blocked: msg("It starts after the items it is blocked by are done."),
  labelsUnsupported: msg("This source does not let Foredeck change labels."),
  off: msg("Items can be queued once automatic start is on."),
  queuedOff: msg("Queued for Factory, but automatic start is off, so it does not start."),
};

/**
 * The queue block's line for a queued item. One with an open linked thread does not wait for a
 * place: Factory starts no item while a thread of it is open, so the line says that instead.
 */
export const factoryQueuedItemLine = (
  input: {
    readonly openThread: boolean;
    /** What else it waits for, its blockers or the next start's status; null when nothing. */
    readonly waiting: string | null;
  },
  resolve: M = mFallback,
): string =>
  input.openThread
    ? resolve(FACTORY_QUEUE_TEXT.queuedOpenThread)
    : [resolve(FACTORY_QUEUE_TEXT.queued), input.waiting].filter((line) => line !== null).join(" ");
