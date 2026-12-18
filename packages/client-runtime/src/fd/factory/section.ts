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
  FactoryStageRunUsage,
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

import { factoryBranchCleanupLine } from "./branchCleanup.ts";
import {
  factoryDeliveryRepositories,
  factoryRepositoriesLine,
  type FactoryRepositoryRow,
} from "./repositories.ts";
import {
  currentDelivery,
  factoryAgoLabel,
  FACTORY_STAGE_LABELS,
  FACTORY_STAGE_STEP_KEYS,
  factoryStageStepLabel,
  factoryStepInput,
  factoryCurrentStep,
  type FactoryStageStepKey,
  factoryStepLabel,
  factoryStripStepOf,
  factoryCapacityNote,
  type FactoryControls,
  factoryControls,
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
  factoryThreadWait,
  type FactoryStatusPresentation,
  factoryTimeline,
  factoryTitleRestatesStatus,
  type FactoryTimeline,
  type FactoryTimelineEntry,
  shortCommit,
} from "./model.ts";
import {
  factoryUsageLine,
  factoryUsageTotal,
  factoryTokenCounts,
  type FactoryTokenCounts,
  type FactoryUsageView,
  factoryUsageView,
} from "./usage.ts";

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
  /** What its own run used, "6.0M in · 98% cached · 23k out"; undefined without usage. */
  readonly usage: string | undefined;
  readonly receipts: ReadonlyArray<FactoryEvidenceLine>;
  readonly reviews: ReadonlyArray<FactoryReviewLine>;
  /** The attempt's thread; null when it has none. */
  readonly thread: FactoryThreadTarget | null;
}

/**
 * One line of a delivery's stage history. A `stage` line is one attempt as `FactoryTimelineRow`
 * reads it. A `review` line is one review attempt with its verdict and, under it, its notes. A
 * `verify` line folds consecutive Verify attempts and the Repair attempts between them, and opens
 * to their rows in `attempts`.
 */
export interface FactoryHistoryRow {
  readonly key: string;
  readonly kind: "stage" | "review" | "verify";
  /** "Author", "Review 2", "Verify" or "Merge". */
  readonly title: string;
  /** A `stage` line's attempt number within its stage; null otherwise. */
  readonly round: number | null;
  readonly outcome: string;
  readonly outcomeTone: FactoryOutcomeTone;
  /** A review's "on 0123456 · 1 high, 2 medium", or a verify line's "2 fixes"; else undefined. */
  readonly detail: string | undefined;
  readonly startedAt: string | undefined;
  /** How long it took, all folded attempts together; undefined while it is under way. */
  readonly duration: string | undefined;
  /** What its turns used, all folded attempts together; undefined when none has usage. */
  readonly usage: string | undefined;
  readonly thread: FactoryThreadTarget | null;
  /** A `stage` line's evidence, as its attempt row holds it. */
  readonly receipts: ReadonlyArray<FactoryEvidenceLine>;
  readonly reviews: ReadonlyArray<FactoryReviewLine>;
  /** A `review` line's notes and whether they start open: only the delivery's last review's. */
  readonly notes: ReadonlyArray<FactoryReviewNote>;
  readonly omitted: string | undefined;
  readonly notesOpen: boolean;
  /** A `verify` line's attempt and repair rows; empty otherwise. */
  readonly attempts: ReadonlyArray<FactoryTimelineRow>;
}

/**
 * One attempt as the stage list shows it, under the step of the pipeline it worked for: a review
 * with its verdict and notes, any other attempt as its `stage` line.
 */
export interface FactoryStageRunRow extends FactoryHistoryRow {
  /** Undefined for a stage this client does not know that no known one came before. */
  readonly step: FactoryStageStepKey | undefined;
  readonly elapsedMs: number | undefined;
  readonly spent: FactoryStageRunUsage | undefined;
}

/** A step of the pipeline, the attempts that worked for it and what they add up to. */
export interface FactoryStageGroup extends FactoryStageSum {
  readonly step: FactoryStageStep;
  /** What the step's line says beside its name: its pull request, or who decides it. */
  readonly note: string | undefined;
  readonly runs: ReadonlyArray<FactoryStageRunRow>;
}

export interface FactoryStageSum {
  /** Undefined while an attempt is under way, or when none was timed. */
  readonly duration: string | undefined;
  readonly tokens: FactoryTokenCounts | undefined;
}

/** A review note's words longer than this are cut to three lines with "more" on both surfaces. */
const NOTE_FOLD_LENGTH = 200;

/** Whether a review note's words are long enough to start cut to three lines. */
export const factoryNoteFolds = (detail: string): boolean =>
  detail.length > NOTE_FOLD_LENGTH || detail.split("\n").length > 3;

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
    "It stops now and the item leaves the queue. The project's Factory settings say whether its branch stays; commits that were never pushed always do.",
  ),
  parent: msg(
    "It stops now and the item leaves the queue, and so does each of its child deliveries not yet approved. Approved children keep their approval. The project's Factory settings say whether its branch stays; commits that were never pushed always do.",
  ),
  child: msg(
    "This delivery is one child of a parent's plan. Cancelling it ends it, its parent and each of the parent's other child deliveries not yet approved: they stop now and their items leave the queue. Approved children keep their approval. The project's Factory settings say whether the shared branch stays; commits that were never pushed always do.",
  ),
};

/**
 * The next action with what it needs on hand, at the top of the delivery. The card says nothing
 * its badge, buttons and stage strip already do, so a title or detail is undefined where they say it.
 */
export interface FactoryNextActionView extends Omit<FactoryNextAction, "title" | "detail"> {
  readonly title: string | undefined;
  readonly detail: string | undefined;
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

/** Whether a stop or block of the delivery was taken back, as the stage attempts it holds show. */
const resumed = (delivery: Pick<FactoryDelivery, "stageRuns">) =>
  delivery.stageRuns.some(
    (run, index) =>
      index < delivery.stageRuns.length - 1 &&
      (run.outcome === "blocked" || run.outcome === "cancelled"),
  );

/**
 * What the delivery's counts say, listing only the counts it used; null when it used none.
 * Repair turns and attempts are different things, and each is named for what it counts: one repair
 * and two review attempts reads the same here and in the timeline.
 */
const factoryCounters = (
  delivery: Pick<FactoryDelivery, "allowance" | "rounds" | "stageRuns">,
  resolve: M,
): FactoryCountersView | null => {
  const { allowance, rounds } = delivery;
  if (allowance === undefined) {
    const lines = [
      { key: "fix", label: resolve(msg("Fix rounds")), count: rounds.fix },
      { key: "review", label: resolve(msg("Review rounds")), count: rounds.review },
    ]
      .filter(({ count }) => count > 0)
      .map(({ key, label, count }) => ({ key, label, text: `${count}` }));
    return lines.length === 0 ? null : { lines, attempts: undefined, scope: undefined };
  }
  const line = (
    key: string,
    label: string,
    count: NonNullable<FactoryDelivery["allowance"]>["fixCommitTurns"] | null,
  ) =>
    count === null || count.used === 0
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
  const lines = [
    ...line("fix", resolve(msg("Fix rounds")), allowance.verificationFixes),
    ...line("review", resolve(msg("Review rounds")), allowance.reviewFollowUps),
    ...line("fix-commit", resolve(msg("Fix-commit turns")), allowance.fixCommitTurns),
  ];
  if (lines.length === 0) return null;
  return {
    lines,
    attempts: resolve(
      msg`${plural({ verify }, { one: part`${{ verify }} verify attempt`, other: part`${{ verify }} verify attempts` })} · ${plural({ review }, { one: part`${{ review }} review attempt`, other: part`${{ review }} review attempts` })}`,
    ),
    scope:
      allowance.counted === "since_resume" && !resumed(delivery)
        ? undefined
        : resolve(COUNTED_SCOPES[allowance.counted]),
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
  readonly next: Pick<FactoryNextAction, "readyForReview">;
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

/** Who merges a delivery's pull request, as its project's pipeline says. */
export type FactoryMergeDecider = FactoryPipelineSettings["merge"];

/**
 * Whether a delivery's open pull request merges by itself under its project's pipeline; in a
 * workspace of several repositories, every one of them, one after another.
 */
const mergesAutomatically = (
  delivery: Pick<FactoryDelivery, "status" | "pullRequest">,
  merge: FactoryMergeDecider | undefined,
) =>
  merge === "automatic" &&
  delivery.status === "pr_open" &&
  delivery.pullRequest !== undefined &&
  delivery.pullRequest.outcome === undefined;

/**
 * Whether the card says nothing under the badge and strip: a delivery under way or waiting its
 * turn, and one approved that goes on by itself, which the strip's current step shows.
 */
const quietCard = (status: FactoryDelivery["status"], next: FactoryNextAction) =>
  !next.forYou &&
  (status === "queued" || status === "running" || status === "stopping" || status === "approved");

const nextActionOf = (
  delivery: FactoryDelivery,
  deliveries: ReadonlyArray<FactoryDelivery>,
  environmentId: EnvironmentId,
  merge: FactoryMergeDecider | undefined,
  resolve: M,
): { readonly view: FactoryNextActionView; readonly said: string } => {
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
  const automatic = mergesAutomatically(delivery, merge);
  const { status } = delivery;
  // The pull request line, the merge strip step or the header carries what these said.
  const untitled =
    quietCard(status, next) || automatic || next.readyForReview || factoryEnded(status);
  const undetailed = untitled || status === "stopped";
  const view: FactoryNextActionView = {
    ...next,
    title: untitled ? undefined : next.title,
    detail: automatic
      ? resolve(msg("Merges by itself once the host allows it."))
      : undetailed
        ? undefined
        : next.detail,
    titleRestatesStatus: factoryTitleRestatesStatus(delivery.status, next.title, resolve),
    pullRequestUrl: factoryLinkableUrl(pullRequest?.url),
    reviewThread:
      next.readyForReview && pullRequest?.threadId !== undefined
        ? { environmentId, threadId: pullRequest.threadId }
        : null,
  };
  return { view, said: next.detail };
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
   * Whether it is over, done or cancelled. An ended delivery reads as its badge, a done one's
   * `summary` and a cancelled one's `endedWhen`; the rest is its record.
   */
  readonly ended: boolean;
  /** What it comes to now, for the top of the delivery. */
  readonly nextAction: FactoryNextActionView;
  /** Whether its open pull requests merge by themselves, as the project's pipeline says. */
  readonly mergesAutomatically: boolean;
  /**
   * Its one line of facts while its pull request waits for its owner, or once done; undefined
   * otherwise. See `factoryDeliveryLine`.
   */
  readonly summary: string | undefined;
  /** `summary` as its parts, naming the pull request a part mentions. */
  readonly summaryParts: ReadonlyArray<FactoryChangePart>;
  /** When and where a cancelled delivery stopped, beside its badge: "8m ago, in Author". */
  readonly endedWhen: string | undefined;
  /** What stopping, resuming and cancelling it come to, first in its record, one line each. */
  readonly detailsNotes: ReadonlyArray<string>;
  /** A parent's children in one line; see `factoryChildRollup`. */
  readonly childRollup: string | undefined;
  /** What it waits on someone for, each with where that is decided. */
  readonly pendingActions: FactoryPendingActionsView;
  /** The item's status, queue priority, assignee and delivery, each labelled as itself. */
  readonly facts: ReadonlyArray<FactoryItemFact>;
  /** Null when it used none of its counts. */
  readonly counters: FactoryCountersView | null;
  /** What all its stages' turns used, for its Details; null when none reported usage. */
  readonly usage: FactoryUsageView | null;
  /** Why no control is offered, or what stands in for one; one of `detailsNotes`. */
  readonly controlsNote: string | undefined;
  readonly needsYou: string | undefined;
  /** That it waits for a project assistant slot, which asks nothing of its owner. */
  readonly capacityNote: string | undefined;
  /** The stage it is at; undefined once it ended, when it is at none. */
  readonly stage: string | undefined;
  readonly rounds: FactoryDelivery["rounds"];
  readonly branch: string | undefined;
  /** What became of its branch once it ended; undefined until then. */
  readonly branchCleanup: string | undefined;
  /**
   * Each repository it changed, in merge order, with its pull request and branch; one entry for a
   * project of one repository. See `factoryDeliveryRepositories`.
   */
  readonly repositories: ReadonlyArray<FactoryRepositoryRow>;
  /** Those repositories in one line, when there are several; see `factoryRepositoriesLine`. */
  readonly repositoriesLine: string | undefined;
  readonly controls: FactoryControls;
  readonly timeline: ReadonlyArray<FactoryTimelineRow>;
  /** The timeline as its Stage history lists it; see `FactoryHistoryRow`. */
  readonly history: ReadonlyArray<FactoryHistoryRow>;
  /** Every attempt but Record's, oldest first, for `factoryStageGroups`. */
  readonly runs: ReadonlyArray<FactoryStageRunRow>;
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

/**
 * A delivery's one line of facts, from what Factory stored and the linked thread's pull request
 * snapshot, never a reviewer's or agent's words. While its pull request waits for its owner:
 * `PR #9 · 3 files, +40 −2 · verify passed · review: no findings`; once done: `PR #9 merged 8m ago
 * · 3 files, +40 −2`. Each part drops out when nothing records it; none without a pull request.
 */
const factoryDeliveryLine = (
  delivery: Pick<
    FactoryDelivery,
    "status" | "receipts" | "reviews" | "pullRequest" | "stage" | "stageRuns" | "updatedAt"
  >,
  thread: FactoryPullRequestThread | null | undefined,
  nowMs: number | undefined,
  resolve: M,
): ReadonlyArray<FactoryChangePart> => {
  const { receipts, reviews, pullRequest } = delivery;
  if (pullRequest === undefined) return [];
  const pullRequestText = resolve(msg`PR #${{ number: pullRequest.number }}`);
  const link = { text: pullRequestText, url: factoryLinkableUrl(pullRequest.url) };
  const snapshot =
    thread?.pullRequests?.find(
      (entry) => entry.number === pullRequest.number && entry.url === pullRequest.url,
    )?.snapshot ?? null;
  const size: ReadonlyArray<FactoryChangePart> =
    snapshot?.changedFiles === undefined ||
    snapshot.additions === undefined ||
    snapshot.deletions === undefined
      ? []
      : [
          {
            text: resolve(
              msg`${plural({ files: snapshot.changedFiles }, { one: part`${{ files: snapshot.changedFiles }} file`, other: part`${{ files: snapshot.changedFiles }} files` })}, +${{ additions: snapshot.additions }} −${{ deletions: snapshot.deletions }}`,
            ),
          },
        ];
  if (delivery.status === "done") {
    const ago =
      nowMs === undefined
        ? undefined
        : factoryAgoLabel(Math.max(0, nowMs - Date.parse(delivery.updatedAt)), resolve);
    return [
      {
        text:
          ago === undefined
            ? resolve(msg`${{ pullRequest: pullRequestText }} merged`)
            : resolve(msg`${{ pullRequest: pullRequestText }} merged ${{ ago }}`),
        pullRequest: link,
      },
      ...size,
    ];
  }
  const fixes = verifyFixes(delivery);
  const last = reviews.at(-1);
  // A commit reviewed again without changing stands on each reviewer's newest pass only.
  const final = [
    ...new Map(
      reviews
        .filter((entry) => entry.headSha === last?.headSha)
        .map((entry) => [entry.reviewer?.id, entry] as const),
    ).values(),
  ];
  const counts = findingCounts(
    {
      high: final.reduce((sum, entry) => sum + entry.findings.high, 0),
      medium: final.reduce((sum, entry) => sum + entry.findings.medium, 0),
      low: final.reduce((sum, entry) => sum + entry.findings.low, 0),
    },
    resolve,
  );
  return [
    { text: pullRequestText, pullRequest: link },
    ...size,
    ...(receipts.some(passedReceipt)
      ? [
          {
            text:
              fixes === 0
                ? resolve(msg("verify passed"))
                : resolve(
                    msg`${plural({ fixes }, { one: part`verify passed after ${{ fixes }} fix`, other: part`verify passed after ${{ fixes }} fixes` })}`,
                  ),
          },
        ]
      : []),
    ...(last === undefined
      ? []
      : [
          {
            text:
              counts.length === 0
                ? resolve(msg("review: no findings"))
                : resolve(msg`review: ${{ counts: counts.join(", ") }}`),
          },
        ]),
  ];
};

/**
 * The one line of a delivery whose pull request waits for its owner, for a surface that holds no
 * thread snapshot, so it says no size; undefined for any other delivery.
 */
export const factoryPullRequestLine = (
  delivery: FactoryDelivery,
  resolve: M = mFallback,
): string | undefined => {
  const next = factoryNextAction(
    {
      status: delivery.status,
      pullRequest: delivery.pullRequest,
      proceeding: delivery.proceeding,
    },
    resolve,
  );
  if (!next.readyForReview) return undefined;
  const parts = factoryDeliveryLine(delivery, null, undefined, resolve);
  return parts.length === 0 ? undefined : parts.map(({ text }) => text).join(" · ");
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
    /** Who merges the project's pull requests; undefined until its settings load. */
    readonly merge?: FactoryMergeDecider | undefined;
    /** The project's `repositoryMergeOrder`; by path alone until its settings load. */
    readonly repositoryMergeOrder?: ReadonlyArray<string> | undefined;
    /** Now, for how long ago it ended; without it the section leaves that out. */
    readonly nowMs?: number;
  },
  resolve: M = mFallback,
): FactoryDeliveryView | null {
  if (!input.supported || input.deliveries === null) return null;
  const current = currentDelivery(input.deliveries, input.itemRef);
  if (current === undefined) return null;
  const { connected, permitted } = input;
  const controls = factoryControls(current);
  const timeline = shownTimeline(current);
  const attempts = timeline.entries.map((entry, index) => ({
    entry,
    row: timelineRow(entry, index, input.environmentId, resolve),
  }));
  const { view: nextAction, said } = nextActionOf(
    current,
    input.deliveries,
    input.environmentId,
    input.merge,
    resolve,
  );
  const automatic = mergesAutomatically(current, input.merge);
  const presentation = factoryStatusPresentation(
    {
      status: current.status,
      needsYou: current.needsYou,
      blockReason: current.blockReason,
      child: current.parentId !== undefined,
      pullRequest: current.pullRequest,
      proceeding: current.proceeding,
      capacityWait: current.capacityWait,
      limitWait: current.limitWait,
      waitsOn: factoryThreadWait(current),
    },
    resolve,
  );
  const { item } = input;
  const ended = factoryEnded(current.status);
  const summaryParts =
    current.status === "done" || (nextAction.readyForReview && !automatic)
      ? factoryDeliveryLine(current, input.pullRequestThread, input.nowMs, resolve)
      : [];
  const repositories = factoryDeliveryRepositories(current, input.repositoryMergeOrder, resolve);
  const controlsNote = factoryControlsNote({
    delivery: current,
    connected,
    permitted,
    next: nextAction,
    resolve,
  });
  return {
    deliveryId: current.deliveryId,
    family: factoryDeliveryFamily(current),
    label: presentation.word,
    presentation,
    ended,
    nextAction,
    mergesAutomatically: automatic,
    summary:
      summaryParts.length === 0 ? undefined : summaryParts.map(({ text }) => text).join(" · "),
    summaryParts,
    endedWhen:
      current.status === "cancelled" ? cancelledWhen(current, input.nowMs, resolve) : undefined,
    detailsNotes: [
      ...(current.status === "stopping" ||
      current.status === "stopped" ||
      current.status === "cancelled"
        ? [said]
        : []),
      ...(controlsNote === undefined ? [] : [controlsNote]),
    ],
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
        delivery: {
          status: current.status,
          stage: current.stage?.name,
          stageRuns: current.stageRuns,
          hasPullRequest: current.pullRequest !== undefined,
          capacityWait: current.capacityWait,
          limitWait: current.limitWait,
        },
      },
      resolve,
    ),
    counters: factoryCounters(current, resolve),
    usage: factoryUsageView(current.stageRuns, resolve),
    controlsNote,
    needsYou: factoryNeedsYou(current),
    capacityNote: factoryCapacityNote(current, resolve),
    stage: ended ? undefined : factoryStageStepLabel(factoryStepInput(current), resolve),
    rounds: current.rounds,
    branch: current.branch,
    branchCleanup: factoryBranchCleanupLine(current.branchCleanup, resolve),
    repositories,
    repositoriesLine: factoryRepositoriesLine(repositories, resolve),
    controls: {
      stop: connected && controls.stop && permitted.stop,
      resume: connected && controls.resume && permitted.resume,
      cancel: connected && controls.cancel && permitted.cancel,
    },
    timeline: attempts.map(({ row }) => row),
    history: stageHistory(attempts, resolve),
    runs: stageRunRows(attempts, resolve),
    receipts: timeline.receipts.map(receiptLine(resolve)),
    reviews: timeline.reviews.map(reviewLine(resolve)),
  };
}

/** When a cancelled delivery stopped and the stage it was in: "8m ago, in Author". */
const cancelledWhen = (
  delivery: Pick<FactoryDelivery, "status" | "stage" | "stageRuns" | "pullRequest" | "updatedAt">,
  nowMs: number | undefined,
  resolve: M,
): string | undefined => {
  const ago =
    nowMs === undefined
      ? undefined
      : factoryAgoLabel(Math.max(0, nowMs - Date.parse(delivery.updatedAt)), resolve);
  const name = delivery.stage?.name;
  const stage =
    name === undefined || name === "unknown"
      ? undefined
      : factoryStageStepLabel(factoryStepInput(delivery), resolve);
  if (stage === undefined) return ago;
  return ago === undefined
    ? stage
    : resolve(
        msg({
          context: "when a delivery was cancelled, then the stage it was in",
        })`${{ ago }}, in ${{ stage }}`,
      );
};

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

const timelineRow = (
  entry: FactoryTimelineEntry,
  index: number,
  environmentId: EnvironmentId,
  resolve: M,
): FactoryTimelineRow => ({
  key: `${entry.stage}:${entry.round ?? "-"}:${entry.startedAt ?? "-"}:${index}`,
  stage: FACTORY_STAGE_LABELS[entry.stage],
  round: entry.round,
  outcome:
    entry.outcome === null
      ? entry.round === null
        ? resolve(msg("Current stage"))
        : resolve(IN_PROGRESS)
      : resolve(OUTCOME_LABELS[entry.outcome]),
  outcomeTone: entry.outcome === null ? "active" : OUTCOME_TONES[entry.outcome],
  startedAt: entry.startedAt,
  duration: attemptDuration(entry),
  usage: entry.usage === undefined ? undefined : factoryUsageLine(entry.usage, resolve),
  receipts: entry.receipts.map(receiptLine(resolve)),
  reviews: entry.reviews.map(reviewLine(resolve)),
  thread: entry.threadId === undefined ? null : { environmentId, threadId: entry.threadId },
});

const IN_PROGRESS = msg({ context: "stage attempt outcome" })`In progress`;

interface TimelineAttempt {
  readonly entry: FactoryTimelineEntry;
  readonly row: FactoryTimelineRow;
}

const plainLine = (row: FactoryTimelineRow) => ({
  round: null,
  detail: undefined,
  startedAt: row.startedAt,
  duration: row.duration,
  usage: row.usage,
  thread: row.thread,
  receipts: [],
  reviews: [],
  notes: [],
  omitted: undefined,
  notesOpen: false,
  attempts: [],
});

const REFRESHED = msg({
  context: "a delivery's base branch moved before its merge, and Factory merged it in",
})`Brought in the base branch's latest changes and verified again`;

/** What a refresh attempt did, in the owner's words; undefined for any other attempt. */
const refreshDetail = (entry: FactoryTimelineEntry, resolve: M): string | undefined => {
  if (entry.stage !== "refresh") return undefined;
  if (entry.outcome === "passed") return resolve(REFRESHED);
  return entry.outcome === "failed"
    ? resolve(
        msg({
          context: "a delivery's base branch moved before its merge, and verify failed on it",
        })`Brought in the base branch's latest changes, and verify failed on them`,
      )
    : undefined;
};

const stageLine = ({ entry, row }: TimelineAttempt, resolve: M): FactoryHistoryRow => ({
  ...plainLine(row),
  key: row.key,
  kind: "stage",
  detail: refreshDetail(entry, resolve),
  title:
    entry.stage === "follow_through"
      ? resolve(msg({ context: "the Follow-through stage in a delivery's stage history" })`Merge`)
      : row.stage,
  round: row.round,
  outcome: row.outcome,
  outcomeTone: row.outcomeTone,
  receipts: row.receipts,
  reviews: row.reviews,
});

const reviewVerdict = (
  { entry }: TimelineAttempt,
  replaced: boolean,
  resolve: M,
): { readonly outcome: string; readonly outcomeTone: FactoryOutcomeTone } => {
  const [summary] = entry.reviews;
  if (entry.outcome === null) return { outcome: resolve(IN_PROGRESS), outcomeTone: "active" };
  if (summary?.verdict === "changes-required") {
    return {
      outcome: resolve(msg({ context: "review verdict" })`Changes requested`),
      outcomeTone: "warning",
    };
  }
  if (replaced) {
    return {
      outcome: resolve(msg({ context: "review verdict" })`Replaced`),
      outcomeTone: "neutral",
    };
  }
  if (summary?.verdict === "pass") {
    return {
      outcome: resolve(msg({ context: "review verdict" })`Approved`),
      outcomeTone: "success",
    };
  }
  return {
    outcome: resolve(OUTCOME_LABELS[entry.outcome]),
    outcomeTone: OUTCOME_TONES[entry.outcome],
  };
};

const reviewDetail = (summary: FactoryReviewSummary, resolve: M): string => {
  const sha = shortCommit(summary.headSha);
  const counts = findingCounts(summary.findings, resolve);
  const findings = counts.length === 0 ? resolve(msg("no findings")) : counts.join(", ");
  const text = resolve(
    msg({ context: "a review in a delivery's stage history" })`on ${{ sha }} · ${{ findings }}`,
  );
  return summary.reviewer === undefined ? text : `${summary.reviewer.name} · ${text}`;
};

const reviewHistoryLine = (
  attempt: TimelineAttempt,
  ordinal: number,
  last: boolean,
  resolve: M,
): FactoryHistoryRow => {
  const { entry, row } = attempt;
  const [summary] = entry.reviews;
  const [line] = row.reviews;
  const notes = line?.notes ?? [];
  return {
    ...plainLine(row),
    key: row.key,
    kind: "review",
    title: resolve(msg`Review ${{ number: entry.round ?? ordinal }}`),
    ...reviewVerdict(attempt, !last, resolve),
    detail: summary === undefined ? undefined : reviewDetail(summary, resolve),
    receipts: row.receipts,
    notes,
    omitted: line?.omitted,
    notesOpen: last && notes.length > 0,
  };
};

const failedThenPassed = (count: number, resolve: M): string => {
  if (count === 1) {
    return resolve(
      msg({ context: "how a delivery's verify attempts went" })`Failed once, then passed`,
    );
  }
  if (count === 2) {
    return resolve(
      msg({ context: "how a delivery's verify attempts went" })`Failed twice, then passed`,
    );
  }
  return resolve(
    msg({
      context: "how a delivery's verify attempts went",
    })`Failed ${{ count }} times, then passed`,
  );
};

type AttemptGroup = [TimelineAttempt, ...Array<TimelineAttempt>];

const verifyHistoryLine = (group: AttemptGroup, resolve: M): FactoryHistoryRow => {
  const [first] = group;
  const last = group[group.length - 1] ?? first;
  const fixes = group.filter(({ entry }) => entry.stage === "repair").length;
  const active = group.some(({ entry }) => entry.outcome === null);
  const failed = group.filter(
    ({ entry }) => entry.stage === "verify" && entry.outcome === "failed",
  ).length;
  const outcome =
    last.entry.outcome === null
      ? { outcome: resolve(IN_PROGRESS), outcomeTone: "active" as const }
      : last.entry.stage === "verify" && last.entry.outcome === "passed"
        ? {
            outcome:
              failed === 0 ? resolve(OUTCOME_LABELS.passed) : failedThenPassed(failed, resolve),
            outcomeTone: "success" as const,
          }
        : {
            outcome: resolve(OUTCOME_LABELS[last.entry.outcome]),
            outcomeTone: OUTCOME_TONES[last.entry.outcome],
          };
  const usage = factoryUsageTotal(group.map(({ entry }) => entry));
  const spans = group.flatMap(({ entry }) => {
    const elapsed = attemptMs(entry);
    return elapsed === undefined ? [] : [elapsed];
  });
  return {
    ...plainLine(first.row),
    key: `verify:${first.row.key}`,
    kind: "verify",
    title: FACTORY_STAGE_LABELS.verify,
    ...outcome,
    detail:
      fixes === 0
        ? undefined
        : resolve(
            msg`${plural({ fixes }, { one: part`${{ fixes }} fix`, other: part`${{ fixes }} fixes` })}`,
          ),
    duration:
      active || spans.length === 0
        ? undefined
        : formatDuration(spans.reduce((total, elapsed) => total + elapsed, 0)),
    usage: usage === undefined ? undefined : factoryUsageLine(usage, resolve),
    thread: null,
    attempts: group.map(({ row }) => row),
  };
};

/**
 * A delivery's attempts as its Stage history lists them: one line per stage, with Record left out,
 * each review its own line, and a verify with the repairs and verifies that follow it one line.
 */
const stageHistory = (
  attempts: ReadonlyArray<TimelineAttempt>,
  resolve: M,
): ReadonlyArray<FactoryHistoryRow> => {
  const shown = attempts.filter(({ entry }) => entry.stage !== "record");
  const groups: Array<AttemptGroup> = [];
  for (const attempt of shown) {
    const open = groups[groups.length - 1];
    // Only a verify opens a fold, so a repair that answers a review stays a line of its own.
    const folds = attempt.entry.stage === "verify" || attempt.entry.stage === "repair";
    if (folds && open !== undefined && open[0].entry.stage === "verify") {
      open.push(attempt);
    } else {
      groups.push([attempt]);
    }
  }
  const reviewCount = shown.filter(({ entry }) => entry.stage === "review").length;
  let reviews = 0;
  return groups.map((group) => {
    const [attempt] = group;
    // A server that sends no attempts gives one stage holding all its evidence: list it whole.
    if (attempt.entry.round === null) return stageLine(attempt, resolve);
    if (attempt.entry.stage === "verify") return verifyHistoryLine(group, resolve);
    if (attempt.entry.stage !== "review") return stageLine(attempt, resolve);
    reviews += 1;
    return reviewHistoryLine(attempt, reviews, reviews === reviewCount, resolve);
  });
};

/** Each attempt on its own, with the pipeline step it worked for. */
const stageRunRows = (
  attempts: ReadonlyArray<TimelineAttempt>,
  resolve: M,
): ReadonlyArray<FactoryStageRunRow> => {
  const reviewCount = attempts.filter(({ entry }) => entry.stage === "review").length;
  let reviews = 0;
  let previous: FactoryStageStepKey | undefined;
  return attempts.flatMap((attempt): ReadonlyArray<FactoryStageRunRow> => {
    const { entry } = attempt;
    const step = factoryStripStepOf(entry.stage, previous);
    previous = step ?? previous;
    if (entry.stage === "record") return [];
    if (entry.stage === "review") reviews += 1;
    const row =
      entry.stage === "review" && entry.round !== null
        ? reviewHistoryLine(attempt, reviews, reviews === reviewCount, resolve)
        : stageLine(attempt, resolve);
    return [{ ...row, step, elapsedMs: attemptMs(entry), spent: entry.usage }];
  });
};

export const factoryStageSum = (
  runs: ReadonlyArray<Pick<FactoryStageRunRow, "elapsedMs" | "spent" | "outcomeTone">>,
): FactoryStageSum => {
  const spans = runs.flatMap(({ elapsedMs }) => (elapsedMs === undefined ? [] : [elapsedMs]));
  const active = runs.some(({ outcomeTone }) => outcomeTone === "active");
  const usage = factoryUsageTotal(runs.map(({ spent }) => ({ usage: spent })));
  return {
    duration:
      active || spans.length === 0
        ? undefined
        : formatDuration(spans.reduce((total, elapsed) => total + elapsed, 0)),
    tokens: usage === undefined ? undefined : factoryTokenCounts(usage),
  };
};

/**
 * A delivery's pipeline with its attempts under the step each worked for. One that ended lists only
 * the steps it reached; the rest will not come.
 */
export const factoryStageGroups = (
  steps: ReadonlyArray<FactoryStageStep>,
  runs: ReadonlyArray<FactoryStageRunRow>,
  ended: boolean,
): ReadonlyArray<FactoryStageGroup> => {
  const keys = new Set(steps.map(({ key }) => key));
  return steps.flatMap((step, index) => {
    // An attempt of a step the pipeline does not list still shows, under the first.
    const own = runs.filter((run) =>
      run.step !== undefined && keys.has(run.step) ? run.step === step.key : index === 0,
    );
    if (ended && step.state === "pending" && own.length === 0) return [];
    const decided = step.key === "merge" || step.key === "approve_plan";
    return [
      {
        step,
        note: step.key === "pr" || (decided && step.state !== "done") ? step.note : undefined,
        runs: own,
        ...factoryStageSum(own),
      },
    ];
  });
};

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

const DECIDER_LABELS: Record<FactoryPipelineSettings["merge"], string | Msg> = {
  owner: msg({ context: "who decides a delivery's stage: its owner" })`you`,
  automatic: msg({
    context: "who decides a delivery's stage: nobody, it passes by itself",
  })`automatic`,
};

/**
 * What each strip step's attempts add up to: how long they took and, for Verify, how many repairs
 * answered it.
 */
const stripRuns = (delivery: Pick<FactoryDelivery, "stage" | "stageRuns">) => {
  const { entries } = factoryTimeline({ ...delivery, receipts: [], reviews: [] });
  const ran = new Map<FactoryStageStepKey, { ms: number; timed: boolean; fixes: number }>();
  let previous: FactoryStageStepKey | undefined;
  for (const entry of entries) {
    const key = factoryStripStepOf(entry.stage, previous);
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
  return { ran };
};

/** How many repairs answered a failed verify, as the strip's Verify step counts them. */
const verifyFixes = (delivery: Pick<FactoryDelivery, "stage" | "stageRuns">) =>
  stripRuns(delivery).ran.get("verify")?.fixes ?? 0;

/**
 * A delivery's stages in the order its own pipeline runs them, each done, current, failed (where it
 * is blocked) or still to come: Plan and Plan approval for a parent, then Author, Verify, Review
 * when it reviews, and for all but a child, which its parent publishes, Pull request and Merge.
 */
export const factoryStageStrip = (
  delivery: FactoryStageStripDelivery,
  resolve: M = mFallback,
): ReadonlyArray<FactoryStageStep> => {
  const { ran } = stripRuns(delivery);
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
  const keys = FACTORY_STAGE_STEP_KEYS.filter((key) =>
    key === "plan" || key === "approve_plan"
      ? parent
      : key === "review"
        ? reviews
        : key === "pr" || key === "merge"
          ? delivery.parentId === undefined
          : true,
  );
  const current = factoryCurrentStep(factoryStepInput(delivery));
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
    const decided = decider === undefined ? undefined : resolve(DECIDER_LABELS[decider]);
    const refreshed =
      key === "merge" &&
      delivery.stageRuns.some((run) => run.stage === "refresh" && run.outcome === "passed")
        ? resolve(
            msg({
              context: "the Merge step's note once Factory merged the moved base in",
            })`brought in the latest base and verified again`,
          )
        : undefined;
    const note =
      key === "merge" || key === "approve_plan"
        ? refreshed === undefined
          ? decided
          : decided === undefined
            ? refreshed
            : `${decided} · ${refreshed}`
        : key === "pr" && pullRequest !== undefined
          ? `#${pullRequest.number}`
          : repaired === undefined
            ? duration
            : duration === undefined
              ? repaired
              : `${duration} · ${repaired}`;
    return {
      key,
      label: factoryStepLabel(key, resolve),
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
 * A delivery's fold as a surface holds it, the same object while nothing changes. It starts folded
 * in every state, and the person's own open or close stands until the delivery is replaced.
 */
export const factoryDetailsFold = (
  delivery: Pick<FactoryDeliveryView, "deliveryId">,
  fold: FactoryDetailsFold | null,
): FactoryDetailsFold =>
  fold !== null && fold.deliveryId === delivery.deliveryId
    ? fold
    : { deliveryId: delivery.deliveryId, open: false, byPerson: false };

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
 * `none` before settings load, or unless the item is a `todo` in its pickup status with no
 * delivery in progress or result waiting; else `queued` with `FACTORY_AUTOPILOT_LABEL`, else
 * `can_queue`. While the pipeline does not start automatically, queued reads `off`.
 */
export type FactoryQueueState = "none" | "off" | "can_queue" | "queued";

export const factoryQueueState = (input: {
  readonly item: Pick<WorkItemSummary, "status" | "labels"> &
    Partial<Pick<WorkItemSummary, "held" | "outsidePickup">>;
  /** The project's settings; null or undefined until they load. */
  readonly settings: Pick<FactoryProjectSettings, "pipeline"> | null | undefined;
  readonly deliveryInProgress: boolean;
}): FactoryQueueState => {
  const { item, settings } = input;
  if (settings === null || settings === undefined) return "none";
  if (item.status !== "todo" || input.deliveryInProgress || workItemHeld(item)) return "none";
  if (item.outsidePickup === true) return "none";
  const queued = item.labels.includes(FACTORY_AUTOPILOT_LABEL);
  if (settings.pipeline.start !== "automatic") return queued ? "off" : "none";
  return queued ? "queued" : "can_queue";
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
  queue: msg({ context: "verb, puts the item in Factory's queue" })`Queue`,
  queueNote: msg("Factory starts it when a delivery slot is free, highest priority first."),
  queued: msg("Queued."),
  queuedOpenThread: msg("Queued. It starts once its open thread is settled."),
  queuedNeedsOwner: msg(
    "Queued, but it waits on you. Factory starts it once you remove needs-owner.",
  ),
  queuing: msg("Queuing…"),
  remove: msg("Remove from queue"),
  removing: msg("Removing…"),
  blocked: msg("It starts after the items it is blocked by are done."),
  labelsUnsupported: msg("This source does not let Foredeck change labels."),
  queuedOff: msg("Queued, but automatic start is off, so it does not start."),
  deliverNow: msg("Deliver now"),
  delivering: msg({ context: "a Factory delivery is starting" })`Delivering…`,
  turnOnAutomatic: msg("Turn on automatic start"),
  turningOnAutomatic: msg("Turning on…"),
};

/**
 * What turning on a project's automatic start reaches, said beside its button: every queued item
 * of the project, counted once its Up next list is read (`queued` null until then).
 */
export const factoryAutomaticStartScope = (
  input: { readonly project: string; readonly queued: number | null; readonly more: boolean },
  resolve: M = mFallback,
): string => {
  const { project, queued } = input;
  if (queued === null) {
    return resolve(msg`Factory then starts every queued item of ${{ project }} by itself.`);
  }
  if (input.more) {
    return resolve(
      msg`Factory then starts every queued item of ${{ project }} by itself, over ${{ queued }} of them.`,
    );
  }
  return resolve(
    msg`Factory then starts ${plural({ queued }, { one: part`the ${{ queued }} queued item`, other: part`all ${{ queued }} queued items` })} of ${{ project }} by itself.`,
  );
};

/** The project's settings with automatic start on, from the server's current copy. */
export const factoryAutomaticStartSettings = (
  fresh: FactoryProjectSettings,
): FactoryProjectSettings => ({ ...fresh, pipeline: { ...fresh.pipeline, start: "automatic" } });

/**
 * The queue block's line for a queued item. One waiting on its owner, or with an open linked
 * thread, does not wait for a place: Factory starts neither, so the line says why instead.
 */
export const factoryQueuedItemLine = (
  input: {
    /** Labeled `FACTORY_NEEDS_OWNER_LABEL`. */
    readonly needsOwner?: boolean;
    readonly openThread: boolean;
    /** What else it waits for, its blockers or the next start's status; null when nothing. */
    readonly waiting: string | null;
  },
  resolve: M = mFallback,
): string =>
  input.needsOwner === true
    ? resolve(FACTORY_QUEUE_TEXT.queuedNeedsOwner)
    : input.openThread
      ? resolve(FACTORY_QUEUE_TEXT.queuedOpenThread)
      : [resolve(FACTORY_QUEUE_TEXT.queued), input.waiting]
          .filter((line) => line !== null)
          .join(" ");
