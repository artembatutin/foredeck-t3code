import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FACTORY_SNAPSHOT_STAGE_RUNS_MAX,
  type FactoryBranchCleanup,
  FactoryCommand,
  type FactoryDelivery,
  type FactoryDeliveryAllowance,
  type FactoryDeliveryRepository,
  FACTORY_WORKSPACE_REPOSITORIES_MAX,
  type FactoryPlan,
  type FactoryReviewSummary,
  type FactoryStageKind,
  type FactoryStageName,
  type FactoryStageRunSummary,
  type FactoryVerifyReceipt,
  type FactoryVerifyBlockFacts,
  type FactoryVerifyReceiptSummary,
} from "@t3tools/contracts/fd/factory";
import * as Schema from "effect/Schema";

import type { FactoryDeliveryWithRuns } from "./FactoryService.ts";
import type { StoredBranchCleanup } from "./persistence/FactoryBranchStore.ts";
import { repositoryLabel } from "./git/workspaceState.ts";
import type { StoredFactoryStageRun } from "./persistence/FactoryStageRunStore.ts";
import { standardStages } from "./pipeline/definitions.ts";
import {
  acceptedPlan,
  blockedOnConflict,
  FIX_COMMIT_TURNS,
  isAdvancing,
  isTerminal,
  waitsOnLimit,
} from "./pipeline/state.ts";
import { OWNER_QUESTION_MAX_LENGTH } from "./pipeline/disagreement.ts";
import type {
  FactoryAcceptedPlan,
  FactoryAcceptedReview,
  FactoryBlock,
  FactoryDeliveryState,
  FactoryReceiptRefusal,
  FactoryRecordDifference,
} from "./pipeline/state.ts";

/**
 * Repair is a turn on the author thread, so it runs as an agent stage; a refresh runs the verify
 * command on the base merged in.
 */
const stageKind = (stage: FactoryStageName): FactoryStageKind =>
  stage === "repair" ? "agent" : stage === "refresh" ? "command" : standardStages[stage].kind;

// `FactoryEvidence` names a numbered run's files `<prefix>-<n>.<extension>`: a receipt's log and
// JSON share their verify run's number, and an accepted review's JSON has a number of its own.
const RECEIPT_LOG = /(?:^|[\\/])verify-(\d+)\.log$/;
const RECEIPT_JSON = /(?:^|[\\/])verify-(\d+)\.json$/;
const REVIEW_JSON = /(?:^|[\\/])review-(\d+)\.json$/;

/** The run number of an evidence file named as `file` matches; undefined for any other file. */
const evidenceNumber = (path: string | null, file: RegExp): number | undefined => {
  const digits = path === null ? undefined : file.exec(path)?.[1];
  if (digits === undefined) return undefined;
  const number = Number(digits);
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
};

/** A receipt without its command, log path, output hash or settings hash, numbered by its log. */
const receiptSummary = (receipt: FactoryVerifyReceipt): FactoryVerifyReceiptSummary => {
  const number = evidenceNumber(receipt.logPath, RECEIPT_LOG);
  return {
    headSha: receipt.headSha,
    tree: receipt.tree,
    startedAt: receipt.startedAt,
    finishedAt: receipt.finishedAt,
    code: receipt.code,
    timedOut: receipt.timedOut,
    durationMs: receipt.durationMs,
    ...(number === undefined ? {} : { number }),
  };
};

/** An accepted review's summary, numbered by its evidence, with the details kept for it. */
const reviewSummary = (review: FactoryAcceptedReview): FactoryReviewSummary => {
  const number = evidenceNumber(review.evidencePath, REVIEW_JSON);
  return {
    ...review.summary,
    ...(number === undefined ? {} : { number }),
    ...(review.details === undefined ? {} : { details: review.details }),
  };
};

/** A recorded plan's tasks and note, without its round, source or evidence path. */
const planSnapshot = ({ tasks, note }: FactoryAcceptedPlan): FactoryPlan => ({
  tasks,
  ...(note === undefined ? {} : { note }),
});

/** The numbers of the receipts and reviews a snapshot carries. */
interface SnapshotEvidence {
  readonly receipts: ReadonlySet<number>;
  readonly reviews: ReadonlySet<number>;
}

const numbersOf = (summaries: ReadonlyArray<{ readonly number?: number }>) =>
  new Set(summaries.flatMap(({ number }) => (number === undefined ? [] : [number])));

/**
 * An attempt without its run id, evidence path or failure fingerprint, with what its own run used
 * when `getForClient` read that. It names the receipt or review its recorded evidence is, when the
 * snapshot carries that one: a verify attempt records its receipt's JSON and a review attempt the
 * review it accepted, while a refused run's log, an approval or no evidence at all names nothing.
 */
const stageRunSummary = (
  run: StoredFactoryStageRun,
  evidence: SnapshotEvidence,
  stageUsage: FactoryDeliveryWithRuns["stageUsage"],
): FactoryStageRunSummary => {
  const usage = run.runId === null ? undefined : stageUsage?.get(run.runId);
  const receiptNumber = evidenceNumber(run.evidencePath, RECEIPT_JSON);
  const reviewNumber = evidenceNumber(run.evidencePath, REVIEW_JSON);
  return {
    stage: run.stage,
    attempt: run.attempt,
    outcome: run.outcome,
    ...(run.threadId === null ? {} : { threadId: run.threadId }),
    startedAt: run.startedAt,
    ...(run.finishedAt === null ? {} : { finishedAt: run.finishedAt }),
    ...(receiptNumber !== undefined && evidence.receipts.has(receiptNumber)
      ? { receiptNumber }
      : {}),
    ...(reviewNumber !== undefined && evidence.reviews.has(reviewNumber) ? { reviewNumber } : {}),
    ...(usage === undefined ? {} : { usage }),
  };
};

const NEEDS_YOU_MAX_LENGTH = 280;

const capped = (text: string) =>
  text.length > NEEDS_YOU_MAX_LENGTH ? `${text.slice(0, NEEDS_YOU_MAX_LENGTH - 1)}…` : text;

/**
 * A failure's fixed text, which may end in what to do about it: what comes before its last
 * sentence is capped and that sentence kept whole, so a long list of problems never costs the
 * owner the instruction.
 */
const cappedBeforeLastSentence = (detail: string) => {
  const end = detail.lastIndexOf(". ");
  const last = detail.slice(end + 2);
  return end === -1 || last.length > NEEDS_YOU_MAX_LENGTH
    ? capped(detail)
    : `${capped(detail.slice(0, end + 1))} ${last}`;
};

const ALLOWANCES = {
  fix: "fix round",
  review: "review round",
  fix_commit: "fix-commit turn",
} as const;

const RUN_ENDINGS = {
  failed: "failed",
  cancelled: "was cancelled",
  interrupted: "was interrupted",
  rolled_back: "was rolled back",
} as const;

const CHECKOUT_CHANGES: Readonly<Record<FactoryReceiptRefusal, string>> = {
  head_changed: "HEAD moved",
  tree_dirty: "the worktree has uncommitted changes",
};

const RECORD_DIFFERENCES: Readonly<Record<FactoryRecordDifference, string>> = {
  head_changed: "HEAD is not the verified commit",
  tree_changed: "HEAD's tree is not the verified tree",
  not_reviewed: "HEAD is not the reviewed commit",
  tree_dirty: "the worktree has uncommitted changes",
};

/** "a", "a and b", "a, b and c". */
const listed = (parts: ReadonlyArray<string>) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

/** The conflicted files, the first few by name; empty when Factory could not read them. */
const conflictedFiles = (files: ReadonlyArray<string>) => {
  const shown = files.slice(0, 5);
  const more = files.length - shown.length;
  return listed([...shown, ...(more > 0 ? [`${more} more`] : [])]);
};

/** The first problem and how many more; each is a bounded description built from facts. */
const firstProblem = (lead: string, problems: ReadonlyArray<string>) => {
  const [first] = problems;
  if (first === undefined) return `${lead}.`;
  const head = `${lead}: ${first.replace(/\.$/, "")}`;
  return problems.length === 1 ? `${head}.` : `${head}, and ${problems.length - 1} more.`;
};

const threadLabel = (state: FactoryDeliveryState, threadId: ThreadId) => {
  const role = (["author", "reviewer", "planner"] as const).find(
    (candidate) => state.threads[candidate] === threadId,
  );
  return role === undefined ? "A delivery thread" : `The ${role} thread`;
};

/** A project reviewer's review by its display name, its whitespace run together; else "The review". */
const theReview = (summary: FactoryReviewSummary | undefined) =>
  summary?.reviewer === undefined
    ? "The review"
    : `The review by ${summary.reviewer.name.replace(/\s+/g, " ")}`;

/** Whether a block is at the verify stage: a failed verify, or one that failed as before. */
export const blockedAtVerify = (block: FactoryBlock | null) =>
  block?.reason === "verify_failed" ||
  (block?.reason === "repeated_failure" && block.stage === "verify");

/** Whether the last two verify receipts ran on one commit, so the repair between changed no code. */
const sameHead = ({ receipts }: FactoryDeliveryState) => {
  const last = receipts.at(-1);
  const before = receipts.at(-2);
  return last !== undefined && before !== undefined && last.headSha === before.headSha;
};

const sameCommand = Schema.toEquivalence(Schema.NullOr(FactoryCommand));

/**
 * What a delivery blocked at verify knows about trying again, from the verify settings
 * `listForClients` or `getForClient` read; undefined elsewhere and for any other state.
 */
const verifyBlockOf = ({
  state,
  savedVerify,
}: FactoryDeliveryWithRuns): FactoryVerifyBlockFacts | undefined => {
  const last = state.receipts.at(-1);
  if (savedVerify === undefined || state.status !== "blocked" || !blockedAtVerify(state.block)) {
    return undefined;
  }
  return {
    sameHead: sameHead(state),
    commandChanged: last !== undefined && !sameCommand(last.command, savedVerify.verifyCommand),
    ...(savedVerify.savedAt === undefined ? {} : { savedAt: savedVerify.savedAt }),
  };
};

/**
 * Why a blocked delivery waits on its owner, as one sentence: fixed text and the block's bounded
 * facts (roles, statuses, counts, settle and validation problems, an empty plan's note), never a
 * log, a log path or a cause; a failed verify's log end rides apart, as `blockLog`. Effect failure
 * details are the worker's fixed text already.
 */
const blockReason = (state: FactoryDeliveryState, block: FactoryBlock): string => {
  switch (block.reason) {
    case "run_ended":
      return `${threadLabel(state, block.threadId)}'s run ${RUN_ENDINGS[block.runStatus]}.`;
    case "thread_deleted":
      return `${threadLabel(state, block.threadId)} was deleted.`;
    case "effect_failed":
      // A merge refused for conflicts before conflict rounds: Resume no longer just retries it.
      return blockedOnConflict(state)
        ? `${block.detail.replace(/\s*Merge it yourself, or Resume to try again\.$/, "")} Merge it yourself, or Resume to have the pull request's thread merge its base and resolve the conflicts first.`
        : block.detail;
    case "merge_conflict": {
      const files = conflictedFiles(block.files);
      return `The pull request's branch conflicts with its base${files === "" ? "" : ` in ${files}`}, and its follow-through rounds are spent.`;
    }
    case "unsettled":
      return firstProblem("The branch does not settle", block.problems);
    case "verify_failed":
      // A parent verifies only in integrate, which has no fix round.
      return state.kind === "parent"
        ? "Verify of the whole branch failed."
        : "Verify failed with no fix round left.";
    case "repeated_failure":
      if (block.stage === "verify") {
        return sameHead(state)
          ? "Verify failed the same way after a repair that changed no code."
          : "Verify failed the same way after a repair, so Factory stopped repairing.";
      }
      return `${theReview(state.reviews.at(-1)?.summary)} blocked on the same findings after a repair, so Factory stopped repairing.`;
    case "receipt_refused":
      return block.refusals.length === 0
        ? "Factory refused the verify result."
        : `Factory refused the verify result: ${listed(block.refusals.map((refusal) => CHECKOUT_CHANGES[refusal]))}.`;
    case "unsupported_stage":
      return `This server cannot run the ${block.stage} stage.`;
    case "review_changes_required": {
      const { high, medium, low } = block.summary.findings;
      const counts = `(${high} high, ${medium} medium, ${low} low)`;
      const review = theReview(block.summary);
      return state.kind === "parent"
        ? `${review} of the whole branch requires changes ${counts}.`
        : `${review} requires changes with no review round left ${counts}.`;
    }
    case "done_refused": {
      const { high, medium, low } = block.summary.findings;
      return `${theReview(block.summary)} refused the author's report that the item is already done, for the second time (${high} high, ${medium} medium, ${low} low).`;
    }
    case "code_changed":
      return block.changes.length === 0
        ? "The code changed during review."
        : `The code changed during review: ${listed(block.changes.map((change) => CHECKOUT_CHANGES[change]))}.`;
    case "invalid_submission":
      return firstProblem(
        state.stage === "plan"
          ? "The planner's plan was invalid again"
          : "The reviewer's submission was invalid again",
        block.problems,
      );
    case "plan_empty":
      // The note's lines run together: needsYou is one sentence.
      return block.note === null
        ? "The planner found nothing to plan."
        : `The planner found nothing to plan: ${block.note.replace(/\s+/g, " ")}`;
    case "record_mismatch":
      return block.repositories === undefined
        ? `The worktree no longer holds the verified, reviewed commit: ${listed(block.differences.map((difference) => RECORD_DIFFERENCES[difference]))}.`
        : `The workspace no longer holds the verified, reviewed commits: ${listed(block.differences.map((difference) => RECORD_DIFFERENCES[difference]))}. Moved: ${listed(block.repositories.map(repositoryLabel))}.`;
    case "pull_request_closed": {
      const each = (pullRequests: ReadonlyArray<{ repository: string; number: number }>) =>
        listed(
          pullRequests.map(({ repository, number }) =>
            repository === ""
              ? `#${number} in the project folder`
              : `#${number} in repository ${repository}`,
          ),
        );
      const plural = block.closed.length === 1 ? "was" : "were";
      return `Pull request ${each(block.closed)} ${plural} closed without merging, but ${each(block.merged)} merged, so the work is only part landed.`;
    }
    case "watch_ended":
      return "The pull request's watch ended, so Factory no longer follows its feedback.";
    case "follow_through_exhausted":
      return `Factory ran ${block.rounds} follow-through round${block.rounds === 1 ? "" : "s"} on the pull request, its limit for checks and bots${block.report === null ? "" : `; the latest feedback: ${block.report}`}.`;
    case "allowance_exhausted":
      return `This delivery used ${block.used} of the ${block.approved} ${ALLOWANCES[block.allowance]}${block.approved === 1 ? "" : "s"} its owner approved. Resuming adds none; more takes a fresh review.`;
    case "reviewed_refused":
      return block.detail;
    case "owner_decision":
      return ownerQuestions(block.role, block.questions);
  }
};

/** The questions an `owner_decision` block shows, at most this many, each cut to this length. */
const OWNER_QUESTIONS_SHOWN = 5;

/**
 * An `owner_decision` block as a short list: who asked, each question on its own line, and how to
 * answer: a reply in the asker's thread resumes it (see `FactoryService.answerInThread`). The
 * questions are the asker's own words, bounded.
 */
const ownerQuestions = (role: "author" | "reviewer", questions: ReadonlyArray<string>) => {
  const shown = questions.slice(0, OWNER_QUESTIONS_SHOWN).map((question) => {
    const line = question.replace(/\s+/g, " ").trim();
    return `- ${line.length > OWNER_QUESTION_MAX_LENGTH ? `${line.slice(0, OWNER_QUESTION_MAX_LENGTH - 1)}…` : line}`;
  });
  const more = questions.length - shown.length;
  return [
    `The ${role} needs your decision to go on:`,
    ...shown,
    ...(more > 0 ? [`- and ${more} more in the delivery's thread.`] : []),
    `Reply in the ${role}'s thread to answer, or comment on the item and Resume.`,
  ].join("\n");
};

/** What a delivery waiting at a gate waits on its owner for. */
const gateReason = (state: FactoryDeliveryState): string => {
  const count = state.plan?.tasks.length ?? 0;
  return count === 0
    ? "A plan awaits your approval."
    : `A plan of ${count} ${count === 1 ? "task" : "tasks"} awaits your approval.`;
};

/**
 * Why a delivery waits on its owner, at the plan gate or blocked; a blocked delivery's Work comment
 * on blocking says the same.
 */
export const needsYou = (state: FactoryDeliveryState): string | undefined => {
  if (state.status !== "blocked" && state.status !== "waiting") return undefined;
  if (state.status === "waiting") return gateReason(state);
  const { block } = state;
  if (block === null) return "Factory blocked this delivery.";
  const reason = blockReason(state, block);
  if (block.reason === "owner_decision") return reason;
  return block.reason === "effect_failed" || block.reason === "reviewed_refused"
    ? cappedBeforeLastSentence(reason)
    : capped(reason);
};

/** The code of a blocked delivery's `needsYou`; undefined unless it is blocked on a recorded block. */
export const blockCode = (state: FactoryDeliveryState) => {
  const { block } = state;
  if (state.status !== "blocked" || block === null) return undefined;
  return block.reason === "effect_failed" && block.credentialScope !== undefined
    ? ("credential_scope" as const)
    : block.reason;
};

/** Whether the effect the delivery awaits is marked as waiting for a project assistant slot. */
const awaitsCapacity = ({ awaiting, admissionWait }: FactoryDeliveryState) =>
  awaiting?.type === "effect" && admissionWait?.effectId === awaiting.effect.id;

const count = (used: number, limit: number) => ({
  used,
  limit,
  remaining: Math.max(0, limit - used),
});

/** What the delivery spent of what it may, from the counts its engine charges and blocks on. */
const allowanceOf = ({
  state,
  stageAttempts,
}: FactoryDeliveryWithRuns): FactoryDeliveryAllowance => {
  const reviewed = state.reviewedExecution?.limits;
  const { maxFixRounds, maxReviewRounds } = reviewed ?? state.limits;
  // A parent has no repair round.
  const parent = state.kind === "parent";
  return {
    counted: reviewed === undefined ? "since_resume" : "whole_delivery",
    verificationFixes: parent ? null : count(state.rounds.fix, maxFixRounds),
    reviewFollowUps: parent ? null : count(state.rounds.review, maxReviewRounds),
    fixCommitTurns: count(state.fixCommitTurns, reviewed?.maxFixCommitTurns ?? FIX_COMMIT_TURNS),
    // From the whole history, however little of it the timeline's window holds. A parent's reviews
    // are its integrate stage's attempts, and a reviewer that never submitted one still counts.
    attempts: {
      verify: stageAttempts.verify ?? 0,
      review: (stageAttempts.review ?? 0) + (stageAttempts.integrate ?? 0),
    },
  };
};

/**
 * The pull request as clients read it, on the thread whose checkout holds its changes. For a
 * workspace of several repositories whose stage has not yet opened them all, the first one open.
 */
const pullRequestOf = ({
  pullRequest: recorded,
  pullRequestThread,
  threads,
  repositories,
}: FactoryDeliveryState) => {
  const pullRequest =
    recorded ?? repositories?.find((repository) => repository.pullRequest)?.pullRequest ?? null;
  if (pullRequest === null) return undefined;
  const threadId = pullRequestThread ?? threads.author;
  return {
    number: pullRequest.number,
    url: pullRequest.url,
    ...(threadId === undefined ? {} : { threadId }),
    ...(pullRequest.outcome === undefined ? {} : { outcome: pullRequest.outcome }),
  };
};

const branchOf = (ref: string) => ref.replace(/^refs\/(remotes\/[^/]+|heads)\//, "");

/**
 * Each repository of a delivery across several as clients read it, once its PR stage named them:
 * whether its commits changed it, its verified head, and the pull request opened in it, linked on
 * the author's thread. Absent for a delivery of one repository and before any is named.
 */
const repositoriesOf = (
  state: FactoryDeliveryState,
  cleanups: ReadonlyArray<StoredBranchCleanup> = [],
): ReadonlyArray<FactoryDeliveryRepository> | undefined => {
  const verified = state.receipts.at(-1)?.repositories;
  const threadId = state.threads.author;
  const listed = (state.repositories ?? [])
    .slice(0, FACTORY_WORKSPACE_REPOSITORIES_MAX)
    .flatMap(({ path, baseRef, baseline, name, pullRequest }): Array<FactoryDeliveryRepository> => {
      if (name === undefined) return [];
      const headSha = verified?.find((repository) => repository.path === name)?.headSha;
      const branchCleanup = cleanupSnapshot(cleanups.find(({ repository }) => repository === path));
      return [
        {
          path: name,
          name: path.split(/[\\/]/).findLast((segment) => segment.length > 0) ?? (name || path),
          submodule: false,
          baseBranch: branchOf(baseRef),
          changed: pullRequest !== undefined || (headSha !== undefined && headSha !== baseline),
          ...(headSha === undefined ? {} : { headSha }),
          ...(pullRequest === undefined
            ? {}
            : {
                pullRequest: {
                  number: pullRequest.number,
                  url: pullRequest.url,
                  ...(threadId === undefined ? {} : { threadId }),
                  ...(pullRequest.outcome === undefined ? {} : { outcome: pullRequest.outcome }),
                },
              }),
          ...(branchCleanup === undefined ? {} : { branchCleanup }),
        },
      ];
    });
  // Each submodule its PR stage published, after the repositories, as a submodule.
  const submodules = (state.submodules ?? []).map(
    ({ name, submoduleOf, pullRequest, baseBranch }): FactoryDeliveryRepository => {
      const owner = state.repositories?.find((repository) => repository.name === submoduleOf);
      const headSha = verified?.find((repository) => repository.path === name)?.headSha;
      return {
        path: name,
        name: name.split("/").at(-1) ?? name,
        submodule: true,
        baseBranch: baseBranch ?? branchOf(owner?.baseRef ?? "HEAD"),
        changed: true,
        ...(headSha === undefined ? {} : { headSha }),
        ...(pullRequest === undefined
          ? {}
          : {
              pullRequest: {
                number: pullRequest.number,
                url: pullRequest.url,
                ...(threadId === undefined ? {} : { threadId }),
                ...(pullRequest.outcome === undefined ? {} : { outcome: pullRequest.outcome }),
              },
            }),
      };
    },
  );
  const all = [...listed, ...submodules].slice(0, FACTORY_WORKSPACE_REPOSITORIES_MAX);
  return all.length === 0 ? undefined : all;
};

/**
 * What a start tells its caller: the branch the work is on and the branch it started from, which
 * its pull request targets. An item with a parent starts from its parent's branch.
 */
export const startedMessage = ({
  branch,
  baseRef,
}: Pick<FactoryDeliveryState, "branch" | "baseRef">) => {
  const base = branchOf(baseRef);
  return base === "HEAD"
    ? `Delivering on branch ${branch}, started from the project checkout's HEAD.`
    : `Delivering on branch ${branch}, started from ${base}; its pull request targets ${base}.`;
};

/** A delivery's cleanup as its snapshot shows it; undefined until its branch was looked at. */
const cleanupSnapshot = (
  cleanup: StoredBranchCleanup | undefined,
): FactoryBranchCleanup | undefined =>
  cleanup === undefined || cleanup.local === "waiting" || cleanup.remote === "waiting"
    ? undefined
    : {
        local: cleanup.local,
        remote: cleanup.remote,
        ...(cleanup.sha === null ? {} : { sha: cleanup.sha }),
        ...(cleanup.reason === null ? {} : { reason: cleanup.reason }),
      };

/**
 * A delivery as clients see it: summaries of receipts, reviews and newest stage attempts, never
 * evidence paths, and no log but the bounded end of a blocking verify's when `getForClient` read
 * one. The current plan round's plan rides along for the plan gate. `needsYou` is set only at the
 * plan gate or when blocked, `capacityWait` only while an awaited effect is marked.
 */
export const toFactoryDelivery = (delivery: FactoryDeliveryWithRuns): FactoryDelivery => {
  const { state } = delivery;
  const reason = needsYou(state);
  const code = blockCode(state);
  const plan = acceptedPlan(state);
  const pullRequest = pullRequestOf(state);
  const repositories = repositoriesOf(state, delivery.repositoryCleanups);
  const receipts = state.receipts.map(receiptSummary);
  const reviews = state.reviews.map(reviewSummary);
  const evidence = { receipts: numbersOf(receipts), reviews: numbersOf(reviews) };
  const verifyBlock = verifyBlockOf(delivery);
  const limitWait = waitsOnLimit(state);
  const branchCleanup = cleanupSnapshot(delivery.branchCleanup);
  return {
    deliveryId: delivery.deliveryId,
    projectId: delivery.projectId,
    itemRef: delivery.itemRef,
    ...(delivery.parentId === null ? {} : { parentId: delivery.parentId }),
    // A parent's children once its approved plan created them; a single item has none.
    childIds: state.children,
    status: state.status,
    ...(state.stage === null ? {} : { stage: { name: state.stage, kind: stageKind(state.stage) } }),
    rounds: state.rounds,
    branch: state.branch,
    ...(state.worktreePath === null ? {} : { worktreePath: state.worktreePath }),
    threads: state.threads,
    receipts,
    reviews,
    // Attempts are appended in start order, so the newest are the last.
    stageRuns: delivery.stageRuns
      .slice(-FACTORY_SNAPSHOT_STAGE_RUNS_MAX)
      .map((run) => stageRunSummary(run, evidence, delivery.stageUsage)),
    ...(plan === undefined ? {} : { plan: planSnapshot(plan) }),
    ...(reason === undefined ? {} : { needsYou: reason }),
    ...(code === undefined ? {} : { blockReason: code }),
    ...(state.status === "blocked" && state.block?.reason === "owner_decision"
      ? { askingThreadId: state.block.threadId }
      : {}),
    ...(code === "credential_scope" &&
    state.block?.reason === "effect_failed" &&
    state.block.credentialScope !== undefined
      ? { blockCommand: state.block.credentialScope.command }
      : {}),
    ...(awaitsCapacity(state) ? { capacityWait: true } : {}),
    // Only until its pull request opens: then the push it warns of has passed.
    ...(state.note === undefined || isTerminal(state) || state.pullRequest !== null
      ? {}
      : { note: state.note }),
    ...(limitWait === undefined
      ? {}
      : {
          limitWait: {
            resetAt: limitWait.resetAt,
            instanceId: limitWait.instanceId,
            model: limitWait.model,
          },
        }),
    allowance: allowanceOf(delivery),
    ...(pullRequest === undefined ? {} : { pullRequest }),
    ...(repositories === undefined ? {} : { repositories }),
    proceeding: isAdvancing(state),
    ...(delivery.source === undefined ? {} : { source: delivery.source }),
    ...(delivery.item === undefined ? {} : { item: delivery.item }),
    ...(delivery.queuePriority === undefined ? {} : { queuePriority: delivery.queuePriority }),
    ...(delivery.pendingActions === undefined ? {} : { pendingActions: delivery.pendingActions }),
    ...(delivery.execution === undefined ? {} : { execution: delivery.execution }),
    ...(delivery.blockLog === undefined ? {} : { blockLog: delivery.blockLog }),
    ...(verifyBlock === undefined ? {} : { verifyBlock }),
    ...(branchCleanup === undefined ? {} : { branchCleanup }),
    createdAt: delivery.createdAt,
    updatedAt: delivery.updatedAt,
  };
};
