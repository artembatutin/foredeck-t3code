import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryStageName } from "@t3tools/contracts/fd/factory";

import { standardStages } from "./definitions.ts";
import type { FactoryStageDefinition } from "./definitions.ts";
import {
  acceptedPlan,
  acceptedReview,
  answeredReview,
  blocked,
  blockedOnConflict,
  currentReviewPass,
  deliveryPipeline,
  deliveryPullRequests,
  FIX_COMMIT_TURNS,
  FOLLOW_THROUGH_ROUNDS,
  followedThread,
  followUpReviewerThread,
  isTerminal,
  isTurnEffect,
  issue,
  nextChild,
  ownsWake,
  planAtGate,
  receiptFailed,
  reviewPasses,
  runsStages,
  unrecordedAuthorLaunch,
  unrecordedPlannerLaunch,
  workspacePullRequests,
} from "./state.ts";
import type {
  FactoryAcceptedPlan,
  FactoryAcceptedReview,
  FactoryAdvance,
  FactoryBaseRefresh,
  FactoryBlock,
  FactoryDeliveryRepository,
  FactoryDeliverySubmodule,
  FactoryDeliveryState,
  FactoryEffect,
  FactoryEvent,
  FactoryOpenedPullRequest,
  FactoryOwnerAsker,
  FactoryPlanJudgment,
  FactoryPullRequestOutcome,
  FactoryRepairedStage,
  FactoryResumeCheck,
  FactoryReviewedAllowance,
  FactoryReviewJudgment,
  FactorySettleResult,
  FactoryWatchState,
} from "./state.ts";
import { disagreementQuestions } from "./disagreement.ts";
import { launchWorkspace } from "./stages/agent.ts";
import { stageHandler } from "./stages/registry.ts";

/**
 * Invalid plan or review submissions a round answers with a corrected retry before the delivery
 * blocks.
 */
const SUBMISSION_RETRIES = 1;

/** Reviews that may refuse an author's report that the item is already done before it blocks. */
const DONE_REFUSALS = 1;

/** A step that issues no effect; `issue` makes the steps that do. */
const step = (delivery: FactoryDeliveryState): FactoryAdvance => ({ delivery, effects: [] });

/** A stale event's result: the very same state and no effects. */
const unchanged = (delivery: FactoryDeliveryState) => step(delivery);

const begin = (delivery: FactoryDeliveryState, stage: FactoryStageDefinition): FactoryAdvance => {
  const lookup = stageHandler(stage.kind);
  return lookup.type === "supported"
    ? lookup.handler.begin(delivery, stage)
    : blocked(
        { ...delivery, stage: stage.name },
        { reason: "unsupported_stage", stage: stage.name },
      );
};

/**
 * Begins the next stage with `proceed`, unless the owner asked the delivery to stop after its
 * step: a stopping delivery is `stopped` here instead, awaiting nothing, with the stage it would
 * have begun as its checkpoint. A failure found first still blocks it, so call this only once the
 * delivery would go on.
 */
const enter = (
  delivery: FactoryDeliveryState,
  checkpoint: FactoryStageName,
  proceed: (delivery: FactoryDeliveryState) => FactoryAdvance,
): FactoryAdvance =>
  delivery.status === "stopping"
    ? step({ ...delivery, status: "stopped", awaiting: null, checkpoint })
    : proceed(delivery);

/**
 * A new plan round: a fresh retry budget, and no plan accepted for it yet. The first round
 * launches the planner, which creates the delivery's worktree.
 */
const beginPlan = (delivery: FactoryDeliveryState): FactoryAdvance =>
  begin(
    { ...delivery, planRound: delivery.planRound + 1, invalidSubmissions: 0 },
    standardStages.plan,
  );

/**
 * A new review round for one of the task's review passes (see `reviewPasses`): a fresh retry
 * budget, and no review accepted for it yet. A pass launches a fresh reviewer that never sees the
 * author's account, except the pass whose findings the author's fix-review reply answers: its
 * reviewer thread goes on with a follow-up turn that carries the reply.
 */
const beginPass = (delivery: FactoryDeliveryState, index: number): FactoryAdvance => {
  const { reviewPass: _, ...rest } = delivery;
  const next: FactoryDeliveryState = {
    ...rest,
    ...(index === 0 ? {} : { reviewPass: index }),
    reviewRound: delivery.reviewRound + 1,
    invalidSubmissions: 0,
  };
  const pass = reviewPasses(next)[index] ?? null;
  const thread = followUpReviewerThread(next);
  if (
    thread !== undefined &&
    (answeredReview(next)?.summary.reviewer?.id ?? null) === (pass?.id ?? null)
  ) {
    // The thread a submission must come from is the role's latest.
    return issue(
      { ...next, stage: "review", threads: { ...next.threads, reviewer: thread } },
      { type: "send_review_follow_up_turn", threadId: thread, round: next.reviewRound },
    );
  }
  return pass === null
    ? begin(next, standardStages.review)
    : issue(
        { ...next, stage: standardStages.review.name },
        {
          type: "launch_thread",
          role: "reviewer",
          workspace: launchWorkspace(next),
          reviewer: pass.id,
        },
      );
};

/** A task's review from its first pass, on the commit the last receipt verified. */
const beginReview = (delivery: FactoryDeliveryState): FactoryAdvance => beginPass(delivery, 0);

/** The block for a reviewed delivery that spent a count its owner approved. */
const exhaustedAllowance = (
  allowance: FactoryReviewedAllowance,
  used: number,
  approved: number,
  problems: ReadonlyArray<string> = [],
): FactoryBlock => ({ reason: "allowance_exhausted", allowance, used, approved, problems });

/** The mechanical fix-commit turns a delivery may spend: a review's, or the fixed one. */
const fixCommitAllowance = ({ reviewedExecution }: FactoryDeliveryState) =>
  reviewedExecution?.limits.maxFixCommitTurns ?? FIX_COMMIT_TURNS;

/**
 * Answers a failed verify or a blocking review with the next repair round on the author thread.
 * The failure's fingerprint is recorded; one the task already recorded blocks instead, since the
 * round before saw the same failure on the same tree. With the stage's rounds spent, the delivery
 * blocks with `exhausted`, or for a reviewed one saying what it used of what its owner approved.
 */
const repair = (
  delivery: FactoryDeliveryState,
  failure: {
    readonly stage: FactoryRepairedStage;
    readonly fingerprint: string | undefined;
    readonly exhausted: FactoryBlock;
  },
): FactoryAdvance => {
  const { fingerprint } = failure;
  if (fingerprint !== undefined && delivery.fingerprints.includes(fingerprint)) {
    return blocked(delivery, { reason: "repeated_failure", stage: failure.stage });
  }
  const recorded =
    fingerprint === undefined
      ? delivery
      : { ...delivery, fingerprints: [...delivery.fingerprints, fingerprint] };
  const { rounds, limits } = delivery;
  const fixing = failure.stage === "verify";
  const spent = fixing ? rounds.fix : rounds.review;
  // The author thread exists from the author stage on; verify and review come after it.
  const { author } = delivery.threads;
  const approved = fixing ? limits.maxFixRounds : limits.maxReviewRounds;
  if (spent >= approved || author === undefined) {
    return blocked(
      recorded,
      delivery.reviewedExecution !== undefined && author !== undefined
        ? exhaustedAllowance(fixing ? "fix" : "review", spent, approved)
        : failure.exhausted,
    );
  }
  const round = spent + 1;
  // The repair turn is a new answer: a report that the item was already done no longer stands.
  const { doneClaim: _, ...repairing } = recorded;
  return enter(repairing, "repair", (current) =>
    issue(
      {
        ...current,
        stage: "repair",
        rounds: fixing ? { ...rounds, fix: round } : { ...rounds, review: round },
      },
      {
        type: "send_repair_turn",
        kind: fixing ? "fix-verify" : "fix-review",
        threadId: author,
        round,
      },
    ),
  );
};

/**
 * A reviewed delivery with the count of a turn that never started given back. A count is charged
 * when its turn is issued, so a turn lost after it was sent stays charged whatever came of its
 * result, and one refused first must not spend what its owner approved: restoring what it was
 * refused for has to be enough to go on.
 */
const refunded = (delivery: FactoryDeliveryState, effect: FactoryEffect): FactoryDeliveryState => {
  if (delivery.reviewedExecution === undefined) return delivery;
  const { rounds, fixCommitTurns } = delivery;
  switch (effect.type) {
    case "send_fix_commit_turn":
      return { ...delivery, fixCommitTurns: Math.max(0, fixCommitTurns - 1) };
    case "send_repair_turn":
      return {
        ...delivery,
        rounds:
          effect.kind === "fix-verify"
            ? { ...rounds, fix: Math.max(0, rounds.fix - 1) }
            : { ...rounds, review: Math.max(0, rounds.review - 1) },
      };
    default:
      return delivery;
  }
};

/**
 * A resumed delivery's fresh retry allowance (owner decision): repair rounds, fix-commit turns,
 * fingerprints and follow-through rounds start over; limits stay. A reviewed delivery keeps the
 * repair counts its owner approved: more take a new review (`reviewed.amended`).
 */
const resumed = ({
  ownerQuestions: _asked,
  ...delivery
}: FactoryDeliveryState): FactoryDeliveryState => ({
  ...delivery,
  status: "running",
  block: null,
  checkpoint: null,
  ...(delivery.reviewedExecution === undefined
    ? { fixCommitTurns: 0, rounds: { fix: 0, review: 0 } }
    : {}),
  fingerprints: [],
  ...(delivery.doneRefusals === undefined ? {} : { doneRefusals: 0 }),
  // The owner's resume is the decision to watch the pull request again (see `pr.opened`).
  ...(delivery.followThrough === undefined
    ? {}
    : { followThrough: { ...delivery.followThrough, watchEnded: false, rounds: 0 } }),
});

type FactoryResumedWorktree = NonNullable<FactoryResumeCheck["worktree"]>;

/**
 * Judges a resumed delivery's branch as the resume read it: one that cannot be repaired blocks
 * again, a repairable one gets one fix-commit turn on `thread` naming the checkpoint, and a settled
 * one goes on with `settled`.
 */
const resumeBranch = (
  delivery: FactoryDeliveryState,
  settle: FactorySettleResult,
  thread: ThreadId,
  settled: () => FactoryAdvance,
): FactoryAdvance => {
  if (settle.status === "unrepairable") {
    return blocked(delivery, { reason: "unsettled", problems: settle.problems });
  }
  if (settle.status === "repairable") {
    const reviewed = delivery.reviewedExecution !== undefined;
    const approved = fixCommitAllowance(delivery);
    if (reviewed && delivery.fixCommitTurns >= approved) {
      return blocked(
        delivery,
        exhaustedAllowance("fix_commit", delivery.fixCommitTurns, approved, settle.problems),
      );
    }
    const checkpoint = delivery.checkpoint ?? delivery.stage;
    // The turn counts as the one fix-commit turn: a branch it leaves unsettled blocks. A reviewed
    // delivery counts it against what its owner approved.
    return issue(
      {
        ...resumed(delivery),
        stage: "repair",
        fixCommitTurns: reviewed ? delivery.fixCommitTurns + 1 : FIX_COMMIT_TURNS,
      },
      {
        type: "send_fix_commit_turn",
        threadId: thread,
        problems: settle.problems,
        ...(checkpoint === null ? {} : { checkpoint }),
      },
    );
  }
  return settled();
};

/**
 * Whether the worktree holds the commit the delivery's task was approved for: HEAD and its tree
 * are the last receipt's, which passed, and the round's accepted review passed it.
 */
const holdsApprovedCommit = (
  delivery: FactoryDeliveryState,
  { commit, approvedSha }: FactoryResumedWorktree,
) => {
  const receipt = delivery.receipts.at(-1);
  const review = acceptedReview(delivery);
  return (
    commit !== null &&
    receipt !== undefined &&
    !receiptFailed(receipt) &&
    review !== undefined &&
    !review.summary.blocking &&
    approvedSha === commit.headSha &&
    receipt.headSha === commit.headSha &&
    receipt.tree === commit.tree
  );
};

/**
 * Picks a stopped or blocked delivery up from its checkpoint, like Looper's `--finish`, trusting no
 * earlier receipt. A deleted thread it would turn to, or an unrepairable branch, blocks it again; a
 * repairable branch gets one fix-commit turn. An unrecorded author launch is reissued under its own
 * id (`unrecordedAuthorLaunch`), replaying its thread and checkout.
 */
const resume = (delivery: FactoryDeliveryState, check: FactoryResumeCheck): FactoryAdvance => {
  const lost = unrecordedAuthorLaunch(delivery);
  // Kept as the author launch whatever happens next, so every later resume finds it again.
  const known = lost === undefined ? delivery : { ...delivery, authorLaunch: lost };
  const { author } = known.threads;
  const checkpoint = known.checkpoint ?? known.stage;
  if (author === undefined) {
    // Without an author, what is gone is the thread an unrecorded launch made, which a replay
    // would send to.
    const [deleted] = check.deletedThreads;
    if (deleted !== undefined)
      return blocked(known, { reason: "thread_deleted", threadId: deleted });
    if (lost === undefined) return begin(resumed(known), standardStages.author);
    const launch = check.unrecordedAuthorRunEnded
      ? { ...lost, resumeCheckpoint: checkpoint ?? "author" }
      : lost;
    return {
      delivery: {
        ...resumed(known),
        stage: "author",
        awaiting: { type: "effect", effect: launch },
      },
      effects: [launch],
    };
  }
  // Only a thread the resume goes on to send a turn to holds it: the author, and the reviewer
  // whose findings the author's fix-review reply answers, which gets the follow-up turn. Other
  // reviewers are not needed again: their next passes launch fresh ones.
  if (check.deletedThreads.includes(author)) {
    return blocked(known, { reason: "thread_deleted", threadId: author });
  }
  const { worktree } = check;
  // The worktree is read whenever the author has launched; without it there is nothing to judge.
  if (worktree === null) return unchanged(delivery);
  const opensPr =
    worktree.settle.status === "settled" &&
    checkpoint === "pr" &&
    holdsApprovedCommit(delivery, worktree);
  const reviewer = followUpReviewerThread(delivery);
  if (!opensPr && reviewer !== undefined && check.deletedThreads.includes(reviewer)) {
    return blocked(known, { reason: "thread_deleted", threadId: reviewer });
  }
  return resumeBranch(delivery, worktree.settle, author, () =>
    opensPr
      ? begin({ ...resumed(delivery), status: "approved" }, standardStages.pr)
      : begin(resumed(delivery), standardStages.verify),
  );
};

/**
 * Keeps the owner's answer as `ownerAnswer` and sends it to the thread that asked, or awaits the
 * run the owner's reply there started (`answerRun`). A reviewer gets a new round only while the
 * worktree holds the verified commit it judged; otherwise the caller resumes as usual.
 */
const answerOwner = (
  delivery: FactoryDeliveryState,
  block: {
    readonly role: FactoryOwnerAsker;
    readonly threadId: ThreadId;
    readonly questions: ReadonlyArray<string>;
  },
  check: FactoryResumeCheck,
): { readonly delivery: FactoryDeliveryState; readonly advance?: FactoryAdvance } => {
  const answered: FactoryDeliveryState = {
    ...delivery,
    ownerAnswer: { questions: block.questions, answer: check.ownerAnswer ?? null },
  };
  const deleted = check.deletedThreads.includes(block.threadId);
  const answerRun =
    check.answerRun === undefined
      ? undefined
      : { threadId: block.threadId, runId: check.answerRun };
  if (block.role === "author") {
    if (deleted) {
      return {
        delivery,
        advance: blocked(delivery, { reason: "thread_deleted", threadId: block.threadId }),
      };
    }
    return {
      delivery: answered,
      advance:
        answerRun === undefined
          ? issue(resumed(answered), {
              type: "send_owner_answer_turn",
              threadId: block.threadId,
              role: "author",
              round: 1,
            })
          : step({ ...resumed(answered), awaiting: { type: "run", ...answerRun } }),
    };
  }
  const { worktree } = check;
  const receipt = delivery.receipts.at(-1);
  const judged =
    !deleted &&
    worktree !== null &&
    worktree.settle.status === "settled" &&
    worktree.commit !== null &&
    receipt !== undefined &&
    !receiptFailed(receipt) &&
    receipt.headSha === worktree.commit.headSha &&
    receipt.tree === worktree.commit.tree;
  if (!judged) return { delivery: answered };
  const round = delivery.reviewRound + 1;
  const again: FactoryDeliveryState = {
    ...resumed(answered),
    reviewRound: round,
    invalidSubmissions: 0,
    // The thread a submission must come from is the role's latest.
    threads: { ...delivery.threads, reviewer: block.threadId },
  };
  return {
    delivery: answered,
    advance:
      answerRun === undefined
        ? issue(again, {
            type: "send_owner_answer_turn",
            threadId: block.threadId,
            role: "reviewer",
            round,
          })
        : step({ ...again, awaiting: { type: "run", ...answerRun } }),
  };
};

/**
 * Whether a blocking review finds what the same pass's previous review found on the same commit:
 * the same criteria unmet the same way. Another round could only repeat it, and a resume's fresh
 * allowance would otherwise buy one; reviews from before details were kept never match.
 */
const repeatsPreviousReview = (delivery: FactoryDeliveryState, review: FactoryAcceptedReview) => {
  const by = review.summary.reviewer?.id ?? null;
  const previous = delivery.reviews
    .filter((candidate) => candidate.round < review.round)
    .findLast((candidate) => (candidate.summary.reviewer?.id ?? null) === by);
  if (
    previous === undefined ||
    !previous.summary.blocking ||
    previous.summary.headSha !== review.summary.headSha ||
    previous.details === undefined ||
    review.details === undefined
  ) {
    return false;
  }
  const unmet = ({ criteria, omitted }: NonNullable<FactoryAcceptedReview["details"]>) =>
    [
      ...criteria.map(({ criterion, status }) => `${criterion}:${status}`).toSorted(),
      omitted.criteria,
    ].join(",");
  return unmet(previous.details) === unmet(review.details);
};

/**
 * The owner's questions when a blocking review repeats, on the commit the author's fix-review
 * reply left unchanged, findings of the review that reply answered, by the same reviewer: the
 * author and reviewer disagree, so another round could only repeat it. None after an owner's
 * answer, which already settled it, and for an already-done report, which no repair answered.
 */
const disagreement = (reviewing: FactoryDeliveryState, review: FactoryAcceptedReview) => {
  const answered = answeredReview(reviewing);
  if (
    reviewing.ownerAnswer !== undefined ||
    reviewing.doneClaim !== undefined ||
    review.authorReply === undefined ||
    review.details === undefined ||
    answered === undefined ||
    answered.details === undefined ||
    !answered.summary.blocking ||
    answered.summary.headSha !== review.summary.headSha ||
    (answered.summary.reviewer?.id ?? null) !== (review.summary.reviewer?.id ?? null)
  ) {
    return [];
  }
  return disagreementQuestions(
    answered.details,
    { summary: review.summary, details: review.details },
    review.authorReply,
  );
};

/**
 * Picks a parent that stopped or blocked while planning up again; it never begins the author stage.
 * Stopped before the plan gate, it waits there again on the same plan; otherwise a deleted planner
 * thread blocks it. An unrecorded planner launch is reissued as an author's is (see `resume`); a
 * recorded planner gets one retry turn in a new plan round.
 */
const resumePlanning = (
  delivery: FactoryDeliveryState,
  check: FactoryResumeCheck,
): FactoryAdvance => {
  const { planner } = delivery.threads;
  // Waiting at the gate sends the planner nothing, so its deletion does not hold the plan there.
  const plan = acceptedPlan(delivery);
  if (delivery.checkpoint === "approve_plan" && plan !== undefined && plan.tasks.length > 0) {
    return atPlanGate(resumed(delivery));
  }
  // Planning again sends a turn to the planner, or replays the launch that made its thread.
  const deleted =
    planner === undefined
      ? check.deletedThreads[0]
      : check.deletedThreads.includes(planner)
        ? planner
        : undefined;
  if (deleted !== undefined) {
    return blocked(delivery, { reason: "thread_deleted", threadId: deleted });
  }
  if (planner === undefined) {
    const lost = unrecordedPlannerLaunch(delivery);
    if (lost === undefined) return beginPlan(resumed(delivery));
    const launch =
      check.unrecordedPlannerRunEnded === true
        ? { ...lost, resumeCheckpoint: "plan" as const }
        : lost;
    return {
      delivery: {
        ...resumed(delivery),
        stage: "plan",
        awaiting: { type: "effect", effect: launch },
      },
      effects: [launch],
    };
  }
  const { block } = delivery;
  return issue(
    {
      ...resumed(delivery),
      stage: "plan",
      planRound: delivery.planRound + 1,
      invalidSubmissions: 0,
    },
    {
      type: "send_plan_retry_turn",
      threadId: planner,
      problems: block?.reason === "invalid_submission" ? block.problems : [],
      checkpoint: "plan",
    },
  );
};

/**
 * Goes on with a parent's children one at a time: starts the first that has not reported approval
 * and waits for it, or once all have, begins integrate with a fresh verify, since a child's receipt
 * covers only commits up to its own. A stopping parent is `stopped` there instead.
 */
const continueChildren = (delivery: FactoryDeliveryState): FactoryAdvance => {
  const child = nextChild(delivery);
  if (child === undefined) {
    return enter(delivery, standardStages.integrate.name, (current) =>
      begin(current, standardStages.verify),
    );
  }
  return enter(delivery, standardStages.author.name, (current) =>
    issue({ ...current, stage: standardStages.author.name }, { type: "start_child", child }),
  );
};

/** Whether the wake carries a comment a person left (see `FactoryFollowThrough.fromPeople`). */
const isFromPerson = (delivery: FactoryDeliveryState, runId: RunId) =>
  delivery.followThrough?.fromPeople?.includes(runId) === true;

/** The delivery with the wake refused by the follow-through limit (see `refused`). */
const refusing = (delivery: FactoryDeliveryState, runId: RunId): FactoryDeliveryState => {
  const { followThrough } = delivery;
  return followThrough === undefined
    ? delivery
    : {
        ...delivery,
        followThrough: { ...followThrough, refused: [...(followThrough.refused ?? []), runId] },
      };
};

/**
 * A follow-through round awaiting the wake's run on the followed thread; its review starts on a
 * fresh reviewer thread, as a wake is no fix-review reply. Past the limit, feedback from checks or
 * bots blocks the delivery instead and its run is stopped; a person's comment always starts one.
 */
const adoptWake = (delivery: FactoryDeliveryState, runId: RunId): FactoryAdvance => {
  const threadId = followedThread(delivery);
  if (threadId === undefined) return unchanged(delivery);
  const rounds = delivery.followThrough?.rounds ?? 0;
  const limit = delivery.limits.maxFollowThroughRounds ?? FOLLOW_THROUGH_ROUNDS;
  if (rounds >= limit && !isFromPerson(delivery, runId)) {
    return blocked(refusing(delivery, runId), {
      reason: "follow_through_exhausted",
      rounds,
      report: delivery.followThrough?.latestReport ?? null,
    });
  }
  return step({
    ...delivery,
    // A stop the owner asked for still stops at the round's next boundary.
    status: delivery.status === "stopping" ? "stopping" : "running",
    block: null,
    stage: standardStages.follow_through.name,
    awaiting: { type: "run", threadId, runId },
    reviewResponse: null,
    ...(delivery.followThrough === undefined
      ? {}
      : { followThrough: { ...delivery.followThrough, rounds: rounds + 1 } }),
  });
};

/**
 * The delivery with its watch marked for release, when a Factory watch command may have started
 * one: once its PR stage watched, or while that stage's result is outstanding or lost. A cancelled
 * delivery leaves no watch to wake its pull request's thread; the worker reads which watch (and
 * thread) is Factory's from the commands' records.
 */
const releasingWatch = (delivery: FactoryDeliveryState): FactoryDeliveryState => {
  const { awaiting, block } = delivery;
  const watched =
    delivery.followThrough !== undefined ||
    (awaiting?.type === "effect" && awaiting.effect.type === "open_pr") ||
    (block?.reason === "effect_failed" && block.effect.type === "open_pr");
  // A child opens no pull request; its parent's watch is the parent's to release.
  return delivery.kind !== "child" && watched ? { ...delivery, releaseWatch: true } : delivery;
};

/**
 * The delivery with the pull request its PR stage published recorded, a parent's with the thread
 * it is linked to, where its feedback wakes, and with `watch`, what that stage found of the watch
 * there, how it follows the pull request (see `FactoryFollowThrough`).
 */
const published = (
  delivery: FactoryDeliveryState,
  result: {
    readonly pullRequest: FactoryOpenedPullRequest;
    readonly pullRequestThread?: ThreadId;
    readonly watch?: FactoryWatchState;
  },
): FactoryDeliveryState => {
  const linked = result.pullRequestThread ?? delivery.pullRequestThread;
  const { watch } = result;
  const previous = delivery.followThrough;
  return {
    ...delivery,
    pullRequest: result.pullRequest,
    ...(delivery.kind === "parent" && linked !== undefined ? { pullRequestThread: linked } : {}),
    ...(watch === undefined
      ? {}
      : {
          followThrough: {
            // Rounds and what the limit judged outlast a republish; the held watch is this stage's.
            ...(previous === undefined
              ? {}
              : {
                  ...(previous.rounds === undefined ? {} : { rounds: previous.rounds }),
                  ...(previous.fromPeople === undefined ? {} : { fromPeople: previous.fromPeople }),
                  ...(previous.latestReport === undefined
                    ? {}
                    : { latestReport: previous.latestReport }),
                  ...(previous.refused === undefined ? {} : { refused: previous.refused }),
                }),
            watchedAfter: previous?.watchedAfter ?? watch.firstAt,
            armedAt: watch.at,
            watchStartedAt: watch.held,
            heldUntil: null,
            runs: previous?.runs ?? [],
            pending: previous?.pending ?? [],
            // Only a watch this stage started clears an end core committed before.
            watchEnded: watch.armed ? false : (previous?.watchEnded ?? false),
          },
        }),
  };
};

/**
 * A conflict round, counted as a follow-through round: a turn on the thread the pull request is
 * linked to that brings its base into the branch and resolves the conflicts, after which the
 * branch is settled, verified, reviewed and recorded, and the PR stage pushes it and merges again.
 * With the rounds spent, or no thread to send it to, the delivery blocks naming the conflicts.
 */
const conflictRound = (
  delivery: FactoryDeliveryState,
  files: ReadonlyArray<string>,
): FactoryAdvance => {
  const threadId = followedThread(delivery);
  const { followThrough } = delivery;
  const rounds = followThrough?.rounds ?? 0;
  const limit = delivery.limits.maxFollowThroughRounds ?? FOLLOW_THROUGH_ROUNDS;
  if (threadId === undefined || followThrough === undefined || rounds >= limit) {
    return blocked(delivery, { reason: "merge_conflict", files });
  }
  return issue(
    {
      ...delivery,
      status: "running",
      block: null,
      checkpoint: null,
      stage: standardStages.follow_through.name,
      reviewResponse: null,
      followThrough: { ...followThrough, rounds: rounds + 1 },
    },
    { type: "send_conflict_turn", threadId },
  );
};

/** The oldest pending wake adopted as a round; undefined when none is pending. */
const adoptPending = (delivery: FactoryDeliveryState): FactoryAdvance | undefined => {
  const { followThrough } = delivery;
  const [next, ...rest] = followThrough?.pending ?? [];
  return followThrough === undefined || next === undefined
    ? undefined
    : adoptWake({ ...delivery, followThrough: { ...followThrough, pending: rest } }, next);
};

/** Whether the delivery blocked closing out its merged pull request. */
const closeOutFailed = ({ block }: FactoryDeliveryState) =>
  block?.reason === "effect_failed" && block.effect.type === "close_out";

/**
 * Picks up a parent whose plan was approved. It resumes no thread, so a deleted one does not hold
 * it. Without children it creates them again, keeping those it recorded; with them it starts the
 * first unapproved child or integrates afresh. A parent with a linked pull request thread resumes
 * through `resumeFollowThrough`.
 */
const resumeApproved = (delivery: FactoryDeliveryState): FactoryAdvance =>
  delivery.children.length === 0
    ? issue(
        { ...resumed(delivery), stage: standardStages.approve_plan.name },
        { type: "create_children" },
      )
    : continueChildren(resumed(delivery));

/**
 * Picks up a parent that recorded its pull request's linked thread, as a single item's resume picks
 * up its author: that thread's deletion blocks it, and the branch is judged first (`resumeBranch`).
 * A settled branch integrates afresh, with a new verify and reviewer, before the PR stage updates
 * the pull request, never on an earlier receipt.
 */
const resumeFollowThrough = (
  delivery: FactoryDeliveryState,
  check: FactoryResumeCheck,
  thread: ThreadId,
): FactoryAdvance => {
  if (check.deletedThreads.includes(thread)) {
    return blocked(delivery, { reason: "thread_deleted", threadId: thread });
  }
  const { worktree } = check;
  // The worktree is read once the thread is recorded; without it there is nothing to judge.
  if (worktree === null) return unchanged(delivery);
  return resumeBranch(delivery, worktree.settle, thread, () => resumeApproved(delivery));
};

/** Approves the plan the parent recorded: it is frozen, and the parent creates its children. */
const approvePlan = (delivery: FactoryDeliveryState): FactoryAdvance =>
  issue(
    {
      ...delivery,
      status: "running",
      stage: standardStages.approve_plan.name,
      planApproved: true,
    },
    { type: "create_children" },
  );

/**
 * Enters the plan gate with a plan that has tasks: the delivery waits there for its owner, or,
 * with a pipeline that approves plans automatically, approves it at once.
 */
const atPlanGate = (delivery: FactoryDeliveryState): FactoryAdvance =>
  deliveryPipeline(delivery).planApproval === "automatic"
    ? approvePlan(delivery)
    : begin(delivery, standardStages.approve_plan);

/**
 * Acts on the round's accepted plan once its run has completed. A plan with tasks enters the plan
 * gate (see `atPlanGate`); an empty one ends planning blocked, with the planner's note.
 */
const concludePlan = (delivery: FactoryDeliveryState, plan: FactoryAcceptedPlan) =>
  plan.tasks.length === 0
    ? blocked(delivery, { reason: "plan_empty", note: plan.note ?? null })
    : enter(delivery, "approve_plan", atPlanGate);

/**
 * Acts on the round's accepted review once its run completed. A passing one begins the next pass,
 * or after the last enters `record`, which approves the commit it judged. A blocking pass gets a
 * repair round, after which every pass runs again from the first; a parent's integrate review has
 * none (owner decision), so one that blocks blocks the parent.
 */
const concludeReview = (reviewing: FactoryDeliveryState, review: FactoryAcceptedReview) => {
  // The owner's answer reaches every pass of the review it was given for, and no later round.
  const { ownerAnswer: _answered, ...delivery } = reviewing;
  if (!review.summary.blocking) {
    const nextPass = (delivery.reviewPass ?? 0) + 1;
    if (delivery.stage === standardStages.review.name && nextPass < reviewPasses(delivery).length) {
      return enter(reviewing, "review", (current) => beginPass(current, nextPass));
    }
    // The item was already done: nothing to publish, so the delivery closes out as a merge would,
    // with its item set done.
    return delivery.doneClaim === undefined
      ? enter(delivery, "record", (current) => begin(current, standardStages.record))
      : enter(delivery, "record", (current) =>
          issue(
            { ...current, stage: standardStages.record.name, closeItemOnMerge: true },
            { type: "close_out" },
          ),
        );
  }
  // The fingerprint names only the tree, and passes judge one tree: a repeat is one reviewer's.
  const by = review.summary.reviewer?.id;
  const fingerprint =
    review.fingerprint === undefined || by === undefined
      ? review.fingerprint
      : `${review.fingerprint}:${by}`;
  // No change to the branch can meet what is left: the owner decides, once, not another round.
  if (review.ownerDecision !== undefined && review.threadId !== undefined) {
    return blocked(delivery, {
      reason: "owner_decision",
      role: "reviewer",
      threadId: review.threadId,
      questions: review.ownerDecision,
    });
  }
  if (delivery.stage === standardStages.integrate.name) {
    return blocked(delivery, { reason: "review_changes_required", summary: review.summary });
  }
  const disputed = disagreement(reviewing, review);
  if (disputed.length > 0 && review.threadId !== undefined) {
    return blocked(delivery, {
      reason: "owner_decision",
      role: "reviewer",
      threadId: review.threadId,
      questions: disputed,
      disagreement: true,
    });
  }
  // A refused report goes back to the author as a round, once; the same report on the same
  // tree would only be refused again.
  const doneRefusals = (delivery.doneRefusals ?? 0) + 1;
  if (delivery.doneClaim !== undefined && doneRefusals > DONE_REFUSALS) {
    return blocked(
      { ...delivery, doneRefusals },
      { reason: "done_refused", summary: review.summary },
    );
  }
  // Only a round that would run: with none left, repair says the rounds are spent. After the
  // owner's answer the repeat is the reviewer holding to it, which the author's round meets.
  if (
    delivery.doneClaim === undefined &&
    reviewing.ownerAnswer === undefined &&
    delivery.rounds.review < delivery.limits.maxReviewRounds &&
    repeatsPreviousReview(delivery, review)
  ) {
    return blocked(delivery, { reason: "repeated_failure", stage: "review" });
  }
  return repair(delivery.doneClaim === undefined ? delivery : { ...delivery, doneRefusals }, {
    stage: "review",
    fingerprint,
    exhausted: { reason: "review_changes_required", summary: review.summary },
  });
};

/** Whether the delivery is in a review round: a task's review, or a parent's integrate review. */
const reviewing = (delivery: FactoryDeliveryState) =>
  delivery.stage === standardStages.review.name || delivery.stage === standardStages.integrate.name;

/** Counts an invalid submission: the round's first continues with `retry`, a second blocks. */
const invalidSubmission = (
  delivery: FactoryDeliveryState,
  problems: ReadonlyArray<string>,
  retry: (delivery: FactoryDeliveryState, problems: ReadonlyArray<string>) => FactoryAdvance,
): FactoryAdvance => {
  const counted = { ...delivery, invalidSubmissions: delivery.invalidSubmissions + 1 };
  return counted.invalidSubmissions > SUBMISSION_RETRIES
    ? blocked(counted, { reason: "invalid_submission", problems })
    : retry(counted, problems);
};

/**
 * Folds a judged plan into the plan round. `accepted` continues with the recorded plan and
 * `retry` with the counted first invalid submission; a second invalid one blocks.
 */
const judgePlan = (
  delivery: FactoryDeliveryState,
  judgment: FactoryPlanJudgment,
  next: {
    readonly accepted: (
      delivery: FactoryDeliveryState,
      plan: FactoryAcceptedPlan,
    ) => FactoryAdvance;
    readonly retry: (
      delivery: FactoryDeliveryState,
      problems: ReadonlyArray<string>,
    ) => FactoryAdvance;
  },
): FactoryAdvance => {
  if (judgment.type === "invalid") {
    return invalidSubmission(delivery, judgment.problems, next.retry);
  }
  const plan = { ...judgment.plan, round: delivery.planRound };
  return next.accepted({ ...delivery, plan }, plan);
};

/**
 * Folds a judged submission into the round. `accepted` continues with the recorded review and
 * `retry` with the counted first invalid submission; a second invalid one, or changed code,
 * blocks.
 */
const judge = (
  delivery: FactoryDeliveryState,
  judgment: FactoryReviewJudgment,
  threadId: ThreadId,
  next: {
    readonly accepted: (
      delivery: FactoryDeliveryState,
      review: FactoryAcceptedReview,
    ) => FactoryAdvance;
    readonly retry: (
      delivery: FactoryDeliveryState,
      problems: ReadonlyArray<string>,
    ) => FactoryAdvance;
  },
): FactoryAdvance => {
  switch (judgment.type) {
    case "accepted": {
      const pass = currentReviewPass(delivery);
      const { summary } = judgment.review;
      const review: FactoryAcceptedReview = {
        ...judgment.review,
        round: delivery.reviewRound,
        threadId,
        ...(pass === null
          ? {}
          : { summary: { ...summary, reviewer: { id: pass.id, name: pass.name } } }),
      };
      return next.accepted({ ...delivery, reviews: [...delivery.reviews, review] }, review);
    }
    case "invalid":
      return invalidSubmission(delivery, judgment.problems, next.retry);
    case "code_changed":
      return blocked(delivery, { reason: "code_changed", changes: judgment.changes });
  }
};

const isEffectOf = <T extends FactoryEffect["type"]>(
  effect: FactoryEffect,
  type: T,
): effect is Extract<FactoryEffect, { readonly type: T }> => effect.type === type;

/** The awaited effect when a worker result of `type` names it; undefined when the result is stale. */
/**
 * The delivery once its open pull request merged, on to its close-out, or closed without merging,
 * ended with its worktree, branch and commits kept; in a workspace of several repositories, see
 * `leftOpenInWorkspace`. Unchanged without an open pull request.
 */
const leftOpen = (
  delivery: FactoryDeliveryState,
  outcome: FactoryPullRequestOutcome,
): FactoryAdvance => {
  const { pullRequest } = delivery;
  if (isTerminal(delivery) || pullRequest === null || pullRequest.outcome !== undefined) {
    return unchanged(delivery);
  }
  if (workspacePullRequests(delivery).length > 0) {
    return leftOpenInWorkspace(delivery, pullRequest, outcome);
  }
  const following = {
    ...delivery,
    stage: standardStages.follow_through.name,
    pullRequest: { ...pullRequest, outcome },
    block: null,
    checkpoint: null,
  };
  return outcome === "merged"
    ? issue({ ...following, status: "pr_open" }, { type: "close_out" })
    : step({ ...releasingWatch(following), status: "cancelled", awaiting: null });
};

/**
 * One of the pull requests of a workspace of several repositories left `open`. The delivery is
 * done only once every one merged: until then it goes on as it was, its merged ones recorded. One
 * closed without merging ends it as a single item's would while none merged; once one has, the
 * work is part landed, and it blocks naming which merged and which closed.
 */
const leftOpenInWorkspace = (
  delivery: FactoryDeliveryState,
  left: Pick<FactoryOpenedPullRequest, "number" | "url">,
  outcome: FactoryPullRequestOutcome,
): FactoryAdvance => {
  const same = (pullRequest: FactoryOpenedPullRequest | null | undefined) =>
    pullRequest?.number === left.number && pullRequest.url === left.url;
  const each = workspacePullRequests(delivery);
  if (!each.some(({ pullRequest }) => same(pullRequest) && pullRequest.outcome === undefined)) {
    return unchanged(delivery);
  }
  const recorded: FactoryDeliveryState = {
    ...delivery,
    repositories: (delivery.repositories ?? []).map((repository) =>
      repository.pullRequest !== undefined && same(repository.pullRequest)
        ? { ...repository, pullRequest: { ...repository.pullRequest, outcome } }
        : repository,
    ),
    ...(delivery.submodules === undefined
      ? {}
      : {
          submodules: delivery.submodules.map((submodule) =>
            submodule.pullRequest !== undefined && same(submodule.pullRequest)
              ? { ...submodule, pullRequest: { ...submodule.pullRequest, outcome } }
              : submodule,
          ),
        }),
    pullRequest:
      delivery.pullRequest !== null && same(delivery.pullRequest)
        ? { ...delivery.pullRequest, outcome }
        : delivery.pullRequest,
  };
  const now = workspacePullRequests(recorded);
  const named = (wanted: FactoryPullRequestOutcome) =>
    now
      .filter(({ pullRequest }) => pullRequest.outcome === wanted)
      .map(({ repository, pullRequest }) => ({ repository, number: pullRequest.number }));
  const merged = named("merged");
  const closed = named("closed");
  // The delivery's pull request names one still open while any is, so it never reads as finished.
  const stillOpen = now.find(({ pullRequest }) => pullRequest.outcome === undefined)?.pullRequest;
  const following = stillOpen === undefined ? recorded : { ...recorded, pullRequest: stillOpen };
  if (closed.length > 0 && merged.length === 0) {
    return step({
      ...releasingWatch({
        ...recorded,
        stage: standardStages.follow_through.name,
        block: null,
        checkpoint: null,
      }),
      status: "cancelled",
      awaiting: null,
    });
  }
  if (closed.length > 0) {
    return blocked(
      { ...following, stage: standardStages.follow_through.name, checkpoint: null },
      { reason: "pull_request_closed", merged, closed },
    );
  }
  if (merged.length < now.length) return step(following);
  // Every one merged: on to the close-out, with the one the delivery recorded merged too.
  const { pullRequest } = recorded;
  return issue(
    {
      ...recorded,
      stage: standardStages.follow_through.name,
      status: "pr_open",
      block: null,
      checkpoint: null,
      pullRequest: pullRequest === null ? null : { ...pullRequest, outcome: "merged" },
    },
    { type: "close_out" },
  );
};

/**
 * A workspace whose named repositories merged their bases: each one's commits are judged from the
 * base it merged from then on, and the delivery's baseline, its first repository's, with it.
 */
const rebased = (
  delivery: FactoryDeliveryState,
  baselines: ReadonlyArray<{ readonly name: string; readonly baseline: string }>,
): FactoryDeliveryState => {
  const of = (repository: FactoryDeliveryRepository | undefined) =>
    baselines.find(({ name }) => repository !== undefined && name === repository.name)?.baseline;
  const repositories = delivery.repositories?.map((repository) => {
    const baseline = of(repository);
    return baseline === undefined ? repository : { ...repository, baseline };
  });
  return {
    ...delivery,
    ...(repositories === undefined ? {} : { repositories }),
    baseline: of(delivery.repositories?.[0]) ?? delivery.baseline,
  };
};

/**
 * A merge effect that merged everything it was asked to: each pull request still open is taken
 * as merged, as the watch would report it, so the last issues the close-out.
 */
const mergedEach = (delivery: FactoryDeliveryState): FactoryAdvance => {
  const open = workspacePullRequests(delivery).filter(
    ({ pullRequest }) => pullRequest.outcome === undefined,
  );
  if (open.length === 0) return leftOpen(delivery, "merged");
  return open.reduce<FactoryAdvance>((advanced, { pullRequest }) => {
    const next = leftOpenInWorkspace(advanced.delivery, pullRequest, "merged");
    return { delivery: next.delivery, effects: [...advanced.effects, ...next.effects] };
  }, step(delivery));
};

/**
 * Records as merged the pull request of each submodule a `pins` refresh moves the pin of: it
 * merged before the round, and its branch is no longer published to.
 */
const pinnedMerged = (
  delivery: FactoryDeliveryState,
  refresh: FactoryBaseRefresh,
): FactoryDeliveryState =>
  !("pins" in refresh) || delivery.submodules === undefined
    ? delivery
    : {
        ...delivery,
        submodules: delivery.submodules.map((submodule) =>
          submodule.pullRequest === undefined ||
          !refresh.pins.some((pin) => pin.submodule === submodule.name)
            ? submodule
            : { ...submodule, pullRequest: { ...submodule.pullRequest, outcome: "merged" } },
        ),
      };

const awaitedEffect = <T extends FactoryEffect["type"]>(
  delivery: FactoryDeliveryState,
  effectId: number,
  type: T,
) => {
  const { awaiting } = delivery;
  return awaiting?.type === "effect" &&
    awaiting.effect.id === effectId &&
    isEffectOf(awaiting.effect, type)
    ? awaiting.effect
    : undefined;
};

/** The id of the effect the delivery awaits; undefined while it awaits anything else. */
const awaitedEffectId = ({ awaiting }: FactoryDeliveryState) =>
  awaiting?.type === "effect" ? awaiting.effect.id : undefined;

/**
 * Drops an admission mark that no longer names the effect the delivery awaits. A step that changes
 * nothing keeps the very same state.
 */
const keepAdmissionWait = (next: FactoryAdvance): FactoryAdvance => {
  const { admissionWait, ...rest } = next.delivery;
  return admissionWait === undefined || awaitedEffectId(next.delivery) === admissionWait.effectId
    ? next
    : { ...next, delivery: rest };
};

/**
 * Folds one event into a delivery and returns the effects the worker must carry out. Pure (no
 * services, I/O or clock; input never mutated), so a delivery's events replay to the same state. An
 * event that does not answer what the delivery awaits changes nothing. The stage rules this encodes
 * are in docs/internals/factory.md.
 */
export const advance = (delivery: FactoryDeliveryState, event: FactoryEvent): FactoryAdvance =>
  endBaseTry(delivery, event, keepLimitWait(keepAdmissionWait(fold(delivery, event))));

/**
 * Ends Factory's own try of a merge blocked on an unreadable base once that merge resolves, the
 * owner resumes, or the delivery ends; a block ends it too (see `blocked`).
 */
const endBaseTry = (
  before: FactoryDeliveryState,
  event: FactoryEvent,
  next: FactoryAdvance,
): FactoryAdvance => {
  const { baseRetries, ...rest } = next.delivery;
  if (baseRetries === undefined || next.delivery === before) return next;
  const ends =
    event.type === "pr.merge_requested" ||
    event.type === "pr.merge_conflicted" ||
    event.type === "pr.base_moved" ||
    (event.type === "resume" && event.baseTry === undefined) ||
    isTerminal(next.delivery);
  return ends ? { ...next, delivery: rest } : next;
};

/** Drops a usage-limit wait once the delivery awaits anything but the run that hit the limit. */
const keepLimitWait = (next: FactoryAdvance): FactoryAdvance => {
  const { limitWait, ...rest } = next.delivery;
  const { awaiting } = next.delivery;
  return limitWait === undefined || (awaiting?.type === "run" && awaiting.runId === limitWait.runId)
    ? next
    : { ...next, delivery: rest };
};

/** `advance`'s step, before `keepAdmissionWait`. */
const fold = (delivery: FactoryDeliveryState, event: FactoryEvent): FactoryAdvance => {
  switch (event.type) {
    // Bookkeeping of the effect the delivery awaits, whatever its status: only that effect's
    // admission mark changes, and an event naming any other effect changes nothing.
    case "admission.deferred":
      return awaitedEffectId(delivery) !== event.effectId ||
        delivery.admissionWait?.effectId === event.effectId
        ? unchanged(delivery)
        : step({ ...delivery, admissionWait: { effectId: event.effectId } });
    case "admission.granted": {
      if (
        awaitedEffectId(delivery) !== event.effectId ||
        delivery.admissionWait?.effectId !== event.effectId
      ) {
        return unchanged(delivery);
      }
      const { admissionWait: _, ...granted } = delivery;
      return step(granted);
    }
    case "reviewed.amended": {
      const { reviewedExecution, supersededReceipts = [] } = delivery;
      if (
        reviewedExecution === undefined ||
        reviewedExecution.receiptId === event.receiptId ||
        supersededReceipts.includes(event.receiptId)
      ) {
        return unchanged(delivery);
      }
      const { maxFixRounds, maxReviewRounds, maxFixCommitTurns } = event.allowances;
      return step({
        ...delivery,
        supersededReceipts: [...supersededReceipts, reviewedExecution.receiptId],
        limits: { ...delivery.limits, maxFixRounds, maxReviewRounds },
        reviewedExecution: {
          ...reviewedExecution,
          receiptId: event.receiptId,
          reviewVersion: event.reviewVersion,
          limits: { ...reviewedExecution.limits, maxFixRounds, maxReviewRounds, maxFixCommitTurns },
        },
      });
    }
    case "reviewed.rebound": {
      const { reviewedExecution, supersededReceipts = [] } = delivery;
      if (
        reviewedExecution === undefined ||
        reviewedExecution.receiptId === event.execution.receiptId ||
        supersededReceipts.includes(event.execution.receiptId)
      ) {
        return unchanged(delivery);
      }
      const { maxFixRounds, maxReviewRounds } = event.execution.limits;
      return step({
        ...delivery,
        supersededReceipts: [...supersededReceipts, reviewedExecution.receiptId],
        limits: { ...delivery.limits, maxFixRounds, maxReviewRounds },
        runtimeModeCeiling: event.execution.runtimeCeiling,
        reviewedExecution: event.execution,
        ...(event.owesResume ? { reviewResumeOwed: event.execution.receiptId } : {}),
      });
    }
    case "run.limited": {
      const limitWait = { ...event.limit, runId: event.runId };
      const { block, awaiting } = delivery;
      // Blocked on this very failure before Factory knew it for a limit: it waits for the reset.
      if (
        delivery.status === "blocked" &&
        block?.reason === "run_ended" &&
        block.runStatus === "failed" &&
        block.threadId === event.threadId &&
        block.runId === event.runId
      ) {
        return step({
          ...delivery,
          status: "running",
          block: null,
          awaiting: { type: "run", threadId: event.threadId, runId: event.runId },
          limitWait,
        });
      }
      if (
        !runsStages(delivery) ||
        awaiting?.type !== "run" ||
        awaiting.threadId !== event.threadId ||
        awaiting.runId !== event.runId ||
        (delivery.limitWait?.runId === event.runId &&
          delivery.limitWait.resetAt === event.limit.resetAt)
      ) {
        return unchanged(delivery);
      }
      return step({ ...delivery, limitWait });
    }
    case "reviewed.refused":
      return delivery.status === "pr_open" && delivery.awaiting === null
        ? blocked(delivery, { reason: "reviewed_refused", detail: event.detail })
        : unchanged(delivery);
    case "start": {
      if (delivery.status !== "queued") return unchanged(delivery);
      const started = {
        ...delivery,
        status: "running" as const,
        baseline: event.baseline ?? delivery.baseline,
        // Nobody is asked to merge, so nobody is left to mark the merged item done.
        ...(delivery.kind !== "child" && deliveryPipeline(delivery).merge === "automatic"
          ? { closeItemOnMerge: true as const }
          : {}),
      };
      return delivery.kind === "parent"
        ? beginPlan(started)
        : begin(started, standardStages.author);
    }
    case "stop":
      // Stopping already, the stop changes nothing; only a running delivery stops after its step.
      return delivery.status === "running"
        ? step({ ...delivery, status: "stopping" })
        : unchanged(delivery);
    case "resume": {
      if (event.baseTry !== undefined) {
        const { block } = delivery;
        if (
          delivery.status !== "blocked" ||
          block?.reason !== "effect_failed" ||
          block.effect.id !== event.baseTry.effectId ||
          block.baseUnreadable === undefined ||
          event.check === null
        ) {
          return unchanged(delivery);
        }
        const tried = fold(delivery, { type: "resume", check: event.check });
        return tried.delivery.status === "blocked"
          ? tried
          : {
              ...tried,
              delivery: { ...tried.delivery, baseRetries: block.baseUnreadable.tries + 1 },
            };
      }
      // Stopping, the delivery runs on: what it awaits is still coming, so nothing is issued.
      if (delivery.status === "stopping") return step({ ...delivery, status: "running" });
      if (
        (delivery.status !== "stopped" && delivery.status !== "blocked") ||
        event.check === null
      ) {
        return unchanged(delivery);
      }
      // Pushing again would meet the same refusal: it stays blocked with the same reason.
      if (
        delivery.block?.reason === "effect_failed" &&
        delivery.block.credentialScope !== undefined &&
        event.check.credentialScopeMissing === true
      ) {
        return unchanged(delivery);
      }
      // Whatever this one finds, it is the resume a fresh review owed.
      const { reviewResumeOwed: _taken, ...owed } = delivery;
      let resuming: FactoryDeliveryState = owed;
      // A disagreement resumed with no answer resumes as a `repeated_failure` block does.
      if (
        owed.block?.reason === "owner_decision" &&
        (owed.block.disagreement !== true ||
          event.check.ownerAnswer !== undefined ||
          event.check.answerRun !== undefined)
      ) {
        const answered = answerOwner(owed, owed.block, event.check);
        if (answered.advance !== undefined) return answered.advance;
        resuming = answered.delivery;
      }
      // The pull request merged and nothing else is left to judge: the close-out runs again.
      if (closeOutFailed(resuming)) {
        return issue({ ...resumed(resuming), status: "pr_open" }, { type: "close_out" });
      }
      // Merging again would meet the same refusal: the round resolves the conflicts first.
      if (blockedOnConflict(resuming)) {
        const thread = followedThread(resuming);
        if (thread !== undefined && event.check.deletedThreads.includes(thread)) {
          return blocked(resuming, { reason: "thread_deleted", threadId: thread });
        }
        const files = resuming.block?.reason === "merge_conflict" ? resuming.block.files : [];
        return conflictRound(resumed(resuming), files);
      }
      if (resuming.kind !== "parent") return resume(resuming, event.check);
      if (resuming.pullRequestThread !== undefined) {
        return resumeFollowThrough(resuming, event.check, resuming.pullRequestThread);
      }
      return resuming.planApproved
        ? resumeApproved(resuming)
        : resumePlanning(resuming, event.check);
    }
    case "cancel":
      return isTerminal(delivery)
        ? unchanged(delivery)
        : step({
            ...releasingWatch(delivery),
            status: "cancelled",
            awaiting: null,
            block: null,
            checkpoint: null,
          });
    case "merge.requested":
      // Only an open pull request the delivery waits on, with nothing under way.
      return delivery.status === "pr_open" &&
        delivery.awaiting === null &&
        deliveryPullRequests(delivery).some(({ outcome }) => outcome === undefined)
        ? issue(delivery, { type: "merge_pr" })
        : unchanged(delivery);
    case "item.close_on_merge":
      return isTerminal(delivery) || delivery.closeItemOnMerge === true
        ? unchanged(delivery)
        : step({ ...delivery, closeItemOnMerge: true });
    case "watch.ended": {
      // Bookkeeping of the watch Factory started, in any status: where it ended and on which
      // pull request, and for a delivery whose PR stage result was lost, where its first watch
      // command was, and for a parent the thread that command watched, where its wakes arrive.
      const { followThrough } = delivery;
      const linked =
        delivery.kind === "parent" && delivery.pullRequestThread === undefined
          ? event.threadId
          : undefined;
      if (
        followThrough?.watchStartedAt === event.startedAt &&
        followThrough.heldUntil === event.at &&
        followThrough.heldPullRequest?.number === event.number &&
        followThrough.heldPullRequest.url === event.url &&
        linked === undefined
      ) {
        return unchanged(delivery);
      }
      return step({
        ...delivery,
        ...(linked === undefined ? {} : { pullRequestThread: linked }),
        followThrough: {
          ...followThrough,
          watchedAfter: followThrough?.watchedAfter ?? event.firstAt,
          armedAt: followThrough?.armedAt ?? event.firstAt,
          runs: followThrough?.runs ?? [],
          pending: followThrough?.pending ?? [],
          watchEnded: followThrough?.watchEnded ?? false,
          watchStartedAt: event.startedAt,
          heldUntil: event.at,
          heldPullRequest: { number: event.number, url: event.url },
        },
      });
    }
    case "pr.repositories": {
      // Only while the PR stage that reports it runs; it moves nothing on.
      const { awaiting } = delivery;
      if (
        delivery.repositories === undefined ||
        awaiting?.type !== "effect" ||
        awaiting.effect.type !== "open_pr" ||
        awaiting.effect.id !== event.effectId
      ) {
        return unchanged(delivery);
      }
      // A submodule is recorded once the stage publishes it, by its name in the workspace.
      const submodules: Array<FactoryDeliverySubmodule> = [...(delivery.submodules ?? [])];
      for (const { name, submoduleOf, pullRequest, baseBranch } of event.repositories) {
        if (submoduleOf === undefined) continue;
        const at = submodules.findIndex((each) => each.name === name);
        const known = submodules[at];
        const opened = pullRequest ?? known?.pullRequest;
        const base = baseBranch ?? known?.baseBranch;
        const entry = {
          name,
          submoduleOf,
          ...(opened === undefined ? {} : { pullRequest: opened }),
          ...(base === undefined ? {} : { baseBranch: base }),
        };
        if (at === -1) submodules.push(entry);
        else submodules[at] = entry;
      }
      return {
        delivery: {
          ...delivery,
          ...(submodules.length === 0 ? {} : { submodules }),
          repositories: delivery.repositories.map((repository) => {
            const reported = event.repositories.find(
              ({ path, submoduleOf }) => submoduleOf === undefined && path === repository.path,
            );
            if (reported === undefined) return repository;
            const pullRequest = reported.pullRequest ?? repository.pullRequest;
            return {
              ...repository,
              name: reported.name,
              ...(reported.baseRef === undefined ? {} : { baseRef: reported.baseRef }),
              ...(pullRequest === undefined ? {} : { pullRequest }),
            };
          }),
        },
        effects: [],
      };
    }
    case "pr.recovered": {
      // Only the PR stage a restart cut short, blocked on that very effect, whose result was
      // never stored: what its watch command proves is recorded as the result would have been,
      // so a resume publishes to that pull request, its merge or close is taken, and a cancel
      // releases the watch whatever stage the delivery is in by then. It stays blocked.
      const { block } = delivery;
      return delivery.status !== "blocked" ||
        block?.reason !== "effect_failed" ||
        block.effect.type !== "open_pr" ||
        block.effect.id !== event.effectId ||
        delivery.pullRequest !== null
        ? unchanged(delivery)
        : step(published(delivery, event));
    }
    case "watch.released": {
      if (delivery.releaseWatch !== true) return unchanged(delivery);
      const { releaseWatch: _, ...released } = delivery;
      return step(released);
    }
    case "pr.merged":
    case "pr.closed": {
      // Only the pull request the delivery opened, and only once: with its outcome recorded, a
      // later report of either changes nothing. Taken in a follow-through round too, whatever it
      // awaits: what the round would publish no longer matters to a pull request that left open.
      const outcome = event.type === "pr.merged" ? "merged" : "closed";
      if (workspacePullRequests(delivery).length > 0) {
        if (isTerminal(delivery)) return unchanged(delivery);
        const left = leftOpenInWorkspace(delivery, event, outcome);
        // A submodule whose merge the host only took in leaves its repository waiting on it: once
        // it merged, a pipeline that merges by itself asks again, to move that repository's pin.
        const submodule = delivery.submodules?.find(
          ({ pullRequest }) =>
            pullRequest?.number === event.number &&
            pullRequest.url === event.url &&
            pullRequest.outcome === undefined,
        );
        const next = left.delivery;
        return outcome === "merged" &&
          submodule !== undefined &&
          left.effects.length === 0 &&
          next.status === "pr_open" &&
          next.awaiting === null &&
          deliveryPipeline(next).merge === "automatic" &&
          deliveryPullRequests(next).some((open) => open.outcome === undefined)
          ? issue(next, { type: "merge_pr" })
          : left;
      }
      const { pullRequest } = delivery;
      return pullRequest?.number !== event.number || pullRequest.url !== event.url
        ? unchanged(delivery)
        : leftOpen(delivery, outcome);
    }
    case "pr.merge_requested": {
      // A merge the watch reported first already took the delivery on to its close-out.
      if (awaitedEffect(delivery, event.effectId, "merge_pr") === undefined) {
        return unchanged(delivery);
      }
      // The merge effect has resolved, whatever is left open.
      if (event.merged) return mergedEach({ ...delivery, awaiting: null });
      const queued = { ...delivery, awaiting: null };
      return adoptPending(queued) ?? step(queued);
    }
    case "pr.merge_conflicted":
      return awaitedEffect(delivery, event.effectId, "merge_pr") === undefined
        ? unchanged(delivery)
        : conflictRound({ ...delivery, awaiting: null }, event.files);
    case "pr.base_moved": {
      if (awaitedEffect(delivery, event.effectId, "merge_pr") === undefined) {
        return unchanged(delivery);
      }
      // Verified alone, the change could still break the base together with what landed on it
      // since: a refresh round brings the base in and verifies it before the host is asked.
      const { type: _, effectId: __, ...refresh } = event;
      return issue(
        { ...pinnedMerged(delivery, refresh), status: "running", stage: "refresh", refresh },
        { type: "refresh_base", ...refresh },
      );
    }
    case "pr.feedback": {
      // Only a wake of its own (see `ownsWake`), each run once: on the thread its pull request is
      // linked to, after its first watch command, and of its open pull request, or once cancelled
      // only what the watch Factory started set off.
      const { followThrough } = delivery;
      if (
        followThrough === undefined ||
        !ownsWake(delivery, event) ||
        followThrough.runs.includes(event.runId)
      ) {
        return unchanged(delivery);
      }
      // Every wake of its pull request is the delivery's own, whatever it reports: a cancel
      // stops its run as Factory's turn.
      const owned = { ...followThrough, runs: [...followThrough.runs, event.runId] };
      // Cancelled, it takes such a wake only to stop its run; nothing revives the delivery.
      if (delivery.status === "cancelled") return step({ ...delivery, followThrough: owned });
      // Waiting on its pull request, the delivery takes feedback as a round at once; while it
      // runs a stage or waits on its owner, the wake waits for it.
      const idle = delivery.status === "pr_open" && delivery.awaiting === null;
      switch (event.kind) {
        // Every check passed, or none was reported: nothing to repair.
        case "notice":
          return step({ ...delivery, followThrough: owned });
        // Core stopped watching: the delivery no longer hears of its pull request's feedback.
        // The watch Factory started, when on, is the one that ended.
        case "ended": {
          const holding = owned.watchStartedAt !== null && owned.heldUntil === null;
          const ended = {
            ...delivery,
            followThrough: {
              ...owned,
              watchEnded: true,
              ...(holding ? { heldUntil: event.linkSequence } : {}),
            },
          };
          return idle ? blocked(ended, { reason: "watch_ended" }) : step(ended);
        }
        case "feedback": {
          const taken = {
            ...delivery,
            followThrough: {
              ...owned,
              ...(event.report === undefined ? {} : { latestReport: event.report }),
              ...(event.fromPerson === true
                ? { fromPeople: [...(owned.fromPeople ?? []), event.runId] }
                : {}),
            },
          };
          // Blocked at its limit, a person's comment starts a round, and other feedback none.
          if (
            delivery.status === "blocked" &&
            delivery.block?.reason === "follow_through_exhausted"
          ) {
            return event.fromPerson === true
              ? adoptWake(taken, event.runId)
              : step(refusing(taken, event.runId));
          }
          return idle
            ? adoptWake(taken, event.runId)
            : step({
                ...taken,
                followThrough: { ...taken.followThrough, pending: [...owned.pending, event.runId] },
              });
        }
      }
    }
    case "branch.settled":
      // Not an owner resume: rounds, fix-commit turns and fingerprints stay as they were.
      return delivery.status === "blocked" &&
        delivery.block?.reason === "unsettled" &&
        delivery.threads.author === event.threadId
        ? begin({ ...delivery, status: "running", block: null }, standardStages.verify)
        : unchanged(delivery);
    case "parent.done":
      // Its parent's pull request carried its work, and is merged and closed out.
      return delivery.kind === "child" && delivery.status === "approved"
        ? step({ ...delivery, status: "done" })
        : unchanged(delivery);
    // The owner's plan actions are taken only at the plan gate, where the delivery awaits nothing.
    case "plan.updated": {
      const plan = planAtGate(delivery);
      // The gate waits only on a plan with tasks.
      return plan === undefined || event.tasks.length === 0
        ? unchanged(delivery)
        : step({ ...delivery, plan: { ...plan, tasks: event.tasks } });
    }
    case "plan.approved":
      // The plan is frozen: no plan action is taken again, and the parent creates its children.
      return planAtGate(delivery) === undefined ? unchanged(delivery) : approvePlan(delivery);
    case "plan.rejected":
      return planAtGate(delivery) === undefined
        ? unchanged(delivery)
        : step({ ...delivery, status: "cancelled" });
    case "plan.replanned": {
      // A plan waits at the gate only with its planner recorded.
      const { planner } = delivery.threads;
      if (planAtGate(delivery) === undefined || planner === undefined) return unchanged(delivery);
      // A new plan round, with a fresh retry allowance and no plan accepted for it yet.
      return issue(
        {
          ...delivery,
          status: "running",
          stage: "plan",
          planRound: delivery.planRound + 1,
          invalidSubmissions: 0,
        },
        { type: "send_replan_turn", threadId: planner, note: event.note },
      );
    }
  }
  // Approved, the delivery only opens its pull request, and with it open only closes out its
  // merge: its threads' runs and deletions no longer change it.
  const answersPullRequest =
    (delivery.status === "approved" &&
      (event.type === "pr.opened" || event.type === "effect.failed")) ||
    (delivery.status === "pr_open" &&
      (event.type === "closed_out" || event.type === "effect.failed"));
  if (!runsStages(delivery) && !answersPullRequest) return unchanged(delivery);
  const { awaiting } = delivery;

  switch (event.type) {
    case "thread.launched": {
      const launch = awaitedEffect(delivery, event.effectId, "launch_thread");
      if (launch === undefined) return unchanged(delivery);
      const { note: _previous, ...noteless } = delivery;
      const recorded = {
        ...(launch.role === "author" ? noteless : delivery),
        ...(launch.role === "author" && event.note !== undefined ? { note: event.note } : {}),
        worktreePath: delivery.worktreePath ?? event.worktreePath,
        // The task baseline is set once, by the first author or planner launch (a parent's is
        // where its branch started) unless a child's parent assigned it; a reviewer starts at the
        // commit it reviews.
        baseline:
          delivery.baseline ??
          (launch.role === "reviewer" || delivery.repositories !== undefined
            ? null
            : event.baseline),
        ...(delivery.repositories === undefined
          ? {}
          : {
              repositories: delivery.repositories.map((repository) => {
                const began = event.repositoryBaselines?.find(
                  ({ path }) => path === repository.path,
                )?.baseline;
                return repository.baseline !== undefined ||
                  began === undefined ||
                  launch.role === "reviewer"
                  ? repository
                  : { ...repository, baseline: began };
              }),
            }),
        threads: { ...delivery.threads, [launch.role]: event.threadId },
      };
      const run = { threadId: event.threadId, runId: event.runId };
      if (launch.resumeCheckpoint === undefined) {
        return step({ ...recorded, awaiting: { type: "run", ...run } });
      }
      // A resume replayed this launch after its run had ended: no end is coming to await. The
      // branch an author left is settled now, however the run ended; a planner submits again.
      return launch.role === "planner"
        ? issue(recorded, {
            type: "send_plan_retry_turn",
            threadId: event.threadId,
            problems: [],
            checkpoint: launch.resumeCheckpoint,
          })
        : issue(recorded, { type: "check_settle", ...run, checkpoint: launch.resumeCheckpoint });
    }

    case "turn.started": {
      const turn =
        awaiting?.type === "effect" && awaiting.effect.id === event.effectId
          ? awaiting.effect
          : undefined;
      if (turn === undefined || !isTurnEffect(turn)) return unchanged(delivery);
      const run = { threadId: turn.threadId, runId: event.runId };
      // A fix-review turn answers the blocking review that issued it, the last.
      const answers = delivery.reviews.at(-1)?.round;
      return step({
        ...delivery,
        // Its commits are judged from the base it merged, which holds others' commits.
        ...(turn.type === "send_conflict_turn" && event.baseline !== undefined
          ? { baseline: event.baseline }
          : {}),
        ...(turn.type === "send_conflict_turn" && event.repositoryBaselines !== undefined
          ? rebased(delivery, event.repositoryBaselines)
          : {}),
        // The reply to the findings is what the next review round checks.
        reviewResponse:
          turn.type === "send_repair_turn" && turn.kind === "fix-review"
            ? { ...run, ...(answers === undefined ? {} : { answers }) }
            : delivery.reviewResponse,
        awaiting: { type: "run", ...run },
      });
    }

    case "run.finished": {
      if (
        awaiting?.type !== "run" ||
        awaiting.threadId !== event.threadId ||
        awaiting.runId !== event.runId
      ) {
        return unchanged(delivery);
      }
      if (event.status !== "completed") {
        // A reviewer writes no code, so a review run that ended without a review runs once more
        // on a fresh thread for the same commit; it spends no follow-up and is no new round.
        if (
          (event.status === "failed" || event.status === "interrupted") &&
          delivery.status === "running" &&
          delivery.stage === standardStages.review.name &&
          acceptedReview(delivery) === undefined &&
          delivery.reviewRelaunched !== delivery.reviewRound
        ) {
          const pass = currentReviewPass(delivery);
          return issue(
            { ...delivery, reviewRelaunched: delivery.reviewRound },
            {
              type: "launch_thread",
              role: "reviewer",
              workspace: launchWorkspace(delivery),
              ...(pass === null ? {} : { reviewer: pass.id }),
            },
          );
        }
        return blocked(delivery, {
          reason: "run_ended",
          threadId: event.threadId,
          runId: event.runId,
          runStatus: event.status,
        });
      }
      if (delivery.stage === "plan") {
        // A plan is acted on only once its run completed, like a review.
        const accepted = acceptedPlan(delivery);
        return accepted === undefined
          ? issue(delivery, {
              type: "read_fallback_plan",
              threadId: event.threadId,
              runId: event.runId,
            })
          : concludePlan(delivery, accepted);
      }
      if (reviewing(delivery)) {
        // A review is acted on only once its run completed; without one, the run's last
        // message may hold it in a fenced block.
        const accepted = acceptedReview(delivery);
        return accepted === undefined
          ? issue(delivery, {
              type: "read_fallback_review",
              threadId: event.threadId,
              runId: event.runId,
            })
          : concludeReview(delivery, accepted);
      }
      // The author cannot go on without its owner: the questions go to the owner as they are,
      // and no fix round is sent for what the run left undone.
      const { ownerQuestions, ...unasked } = delivery;
      if (ownerQuestions?.threadId === event.threadId && ownerQuestions.runId === event.runId) {
        return blocked(unasked, {
          reason: "owner_decision",
          role: "author",
          threadId: event.threadId,
          questions: ownerQuestions.questions,
        });
      }
      // A wake queued for the author while it worked runs next: the branch is judged once the
      // author is done with it.
      return (
        adoptPending(delivery) ??
        issue(delivery, {
          type: "check_settle",
          threadId: event.threadId,
          runId: event.runId,
        })
      );
    }

    case "run.continued": {
      if (
        !runsStages(delivery) ||
        awaiting?.type !== "run" ||
        awaiting.threadId !== event.threadId ||
        awaiting.runId !== event.continues
      ) {
        return unchanged(delivery);
      }
      const run = { threadId: event.threadId, runId: event.runId };
      const { reviewResponse, ownerQuestions } = delivery;
      return step({
        ...delivery,
        // The follow-up review reads the author's reply by its run.
        reviewResponse:
          reviewResponse?.threadId === event.threadId && reviewResponse.runId === event.continues
            ? { ...reviewResponse, runId: event.runId }
            : reviewResponse,
        // The continuation's finish blocks with the questions its run asked.
        ...(ownerQuestions?.threadId === event.threadId && ownerQuestions.runId === event.continues
          ? { ownerQuestions: { ...ownerQuestions, runId: event.runId } }
          : {}),
        awaiting: { type: "run", ...run },
      });
    }

    case "thread.deleted":
      // A parent's follow-through rounds run on the thread its pull request is linked to.
      return Object.values(delivery.threads).includes(event.threadId) ||
        followedThread(delivery) === event.threadId ||
        followUpReviewerThread(delivery) === event.threadId
        ? blocked(delivery, { reason: "thread_deleted", threadId: event.threadId })
        : unchanged(delivery);

    case "settle.checked": {
      const check = awaitedEffect(delivery, event.effectId, "check_settle");
      if (check === undefined) return unchanged(delivery);
      const { result } = event;
      if (result.status === "settled") {
        return enter(delivery, "verify", (current) => begin(current, standardStages.verify));
      }
      const approved = fixCommitAllowance(delivery);
      if (result.status === "repairable" && delivery.fixCommitTurns < approved) {
        return issue(
          { ...delivery, fixCommitTurns: delivery.fixCommitTurns + 1 },
          {
            type: "send_fix_commit_turn",
            threadId: check.threadId,
            problems: result.problems,
            ...(check.checkpoint === undefined ? {} : { checkpoint: check.checkpoint }),
          },
        );
      }
      return blocked(
        delivery,
        result.status === "repairable" && delivery.reviewedExecution !== undefined
          ? exhaustedAllowance("fix_commit", delivery.fixCommitTurns, approved, result.problems)
          : { reason: "unsettled", problems: result.problems },
      );
    }

    case "base.refreshed": {
      const refreshed = awaitedEffect(delivery, event.effectId, "refresh_base");
      if (refreshed === undefined) return unchanged(delivery);
      // Its own commits are judged from the base it merged, which holds others' commits. A new
      // pin is a commit of its own.
      return issue(
        "pins" in refreshed
          ? delivery
          : "repositories" in refreshed
            ? rebased(
                delivery,
                refreshed.repositories.map(({ name, base }) => ({ name, baseline: base })),
              )
            : { ...delivery, baseline: refreshed.base },
        { type: "run_command", stage: "refresh" },
      );
    }

    case "command.finished": {
      if (awaitedEffect(delivery, event.effectId, "run_command") === undefined) {
        return unchanged(delivery);
      }
      const { outcome } = event;
      if (outcome.type === "refused") {
        return blocked(delivery, { reason: "receipt_refused", refusals: outcome.refusals });
      }
      const recorded = { ...delivery, receipts: [...delivery.receipts, outcome.receipt] };
      // The base merged into the approved commit: passing, it needs no new review, since the
      // review passed the delivery's own change and the merge only brings the base in. Failing,
      // it is a failed verify like any other, which a fix round answers before a review.
      if (delivery.stage === "refresh") {
        const { refresh, ...failed } = recorded;
        if (!receiptFailed(outcome.receipt)) {
          // A submodule whose merged commit holds other files than those reviewed, as when its
          // base moved, takes the workspace back through review.
          return refresh !== undefined &&
            "pins" in refresh &&
            refresh.pins.some(({ reviewed }) => !reviewed)
            ? enter(failed, "review", beginReview)
            : enter(recorded, "record", (current) => begin(current, standardStages.record));
        }
        return delivery.kind === "parent"
          ? blocked(failed, { reason: "verify_failed" })
          : repair(failed, {
              stage: "verify",
              fingerprint: outcome.fingerprint,
              exhausted: { reason: "verify_failed" },
            });
      }
      // A parent verifies only in integrate, its whole branch, which has no repair round (owner
      // decision): a failure blocks it, and a pass begins the integrate review.
      if (delivery.kind === "parent") {
        return receiptFailed(outcome.receipt)
          ? blocked(recorded, { reason: "verify_failed" })
          : enter(recorded, standardStages.integrate.name, (current) =>
              begin(current, standardStages.integrate),
            );
      }
      if (receiptFailed(outcome.receipt)) {
        return repair(recorded, {
          stage: "verify",
          fingerprint: outcome.fingerprint,
          exhausted: { reason: "verify_failed" },
        });
      }
      return enter(recorded, "review", beginReview);
    }

    case "plan.submitted": {
      // Only the round's planner run, while it runs, and only until one plan is accepted.
      if (
        delivery.stage !== "plan" ||
        event.round !== delivery.planRound ||
        awaiting?.type !== "run" ||
        awaiting.threadId !== event.threadId ||
        awaiting.runId !== event.runId ||
        acceptedPlan(delivery) !== undefined
      ) {
        return unchanged(delivery);
      }
      // The planner is still in its turn: an accepted plan waits for the run to complete, and an
      // invalid one is corrected in the same turn from the tool's answer.
      return judgePlan(delivery, event.judgment, { accepted: step, retry: step });
    }

    case "plan.read": {
      const read = awaitedEffect(delivery, event.effectId, "read_fallback_plan");
      if (read === undefined) return unchanged(delivery);
      // The run has completed: act on an accepted plan now, or ask for a corrected one.
      return judgePlan(delivery, event.judgment, {
        accepted: concludePlan,
        retry: (counted, problems) =>
          issue(counted, { type: "send_plan_retry_turn", threadId: read.threadId, problems }),
      });
    }

    case "done.reported":
      // Only a single item's author run, before any pull request: a child's work is its parent's
      // plan, and an open pull request already carries work.
      return delivery.kind !== "single" ||
        delivery.pullRequest !== null ||
        (delivery.stage !== "author" && delivery.stage !== "repair") ||
        delivery.threads.author !== event.threadId ||
        awaiting?.type !== "run" ||
        awaiting.threadId !== event.threadId ||
        awaiting.runId !== event.runId
        ? unchanged(delivery)
        : step({
            ...delivery,
            doneClaim: { threadId: event.threadId, runId: event.runId, report: event.report },
          });

    case "owner.asked":
      // Only an author run of a task, while it runs.
      return delivery.kind === "parent" ||
        (delivery.stage !== "author" && delivery.stage !== "repair") ||
        delivery.threads.author !== event.threadId ||
        awaiting?.type !== "run" ||
        awaiting.threadId !== event.threadId ||
        awaiting.runId !== event.runId
        ? unchanged(delivery)
        : step({
            ...delivery,
            ownerQuestions: {
              threadId: event.threadId,
              runId: event.runId,
              questions: event.questions,
            },
          });

    case "review.submitted": {
      // Only the round's reviewer run, while it runs, and only until one review is accepted.
      if (
        !reviewing(delivery) ||
        event.round !== delivery.reviewRound ||
        awaiting?.type !== "run" ||
        awaiting.threadId !== event.threadId ||
        awaiting.runId !== event.runId ||
        acceptedReview(delivery) !== undefined
      ) {
        return unchanged(delivery);
      }
      // The reviewer is still in its turn: an accepted review waits for the run to complete, and
      // an invalid one is corrected in the same turn from the tool's answer.
      return judge(delivery, event.judgment, event.threadId, { accepted: step, retry: step });
    }

    case "review.read": {
      const read = awaitedEffect(delivery, event.effectId, "read_fallback_review");
      if (read === undefined) return unchanged(delivery);
      // The run has completed: act on an accepted review now, or ask for a corrected one.
      return judge(delivery, event.judgment, read.threadId, {
        accepted: concludeReview,
        retry: (counted, problems) =>
          issue(counted, { type: "send_review_retry_turn", threadId: read.threadId, problems }),
      });
    }

    case "approval.recorded": {
      if (awaitedEffect(delivery, event.effectId, "record_approval") === undefined) {
        return unchanged(delivery);
      }
      const { outcome } = event;
      if (outcome.type === "approved") {
        // A refresh round ends with its merge commit approved.
        const { refresh: _, ...approved } = delivery;
        // A child ends here, stopping or not: no stage of its own is left, and its parent goes
        // on once it hears of the approval.
        return approved.kind === "child"
          ? step({ ...approved, status: "approved", awaiting: null })
          : enter(approved, "pr", (current) =>
              begin({ ...current, status: "approved" }, standardStages.pr),
            );
      }
      const { type: _, ...mismatch } = outcome;
      return blocked(delivery, { reason: "record_mismatch", ...mismatch });
    }

    case "pr.opened": {
      const open = awaitedEffect(delivery, event.effectId, "open_pr");
      if (open === undefined) return unchanged(delivery);
      // Published either way: the pull request is the delivery's, so a resume publishes to it
      // again rather than open another, and its merge or close is taken.
      const recorded = published(delivery, event);
      const failure = event.publicationFailure ?? event.watchFailure;
      if (failure !== undefined) {
        return blocked(recorded, { reason: "effect_failed", effect: open, detail: failure });
      }
      const next: FactoryDeliveryState = { ...recorded, status: "pr_open", awaiting: null };
      // A watch core ended is not started again on its own.
      if (next.followThrough?.watchEnded === true) {
        return blocked(next, { reason: "watch_ended" });
      }
      // Its reviews passed to get here, so a pipeline that merges by itself merges it now.
      if (deliveryPipeline(next).merge === "automatic") return issue(next, { type: "merge_pr" });
      return adoptPending(next) ?? step(next);
    }

    case "closed_out":
      return awaitedEffect(delivery, event.effectId, "close_out") === undefined
        ? unchanged(delivery)
        : step({ ...delivery, status: "done", awaiting: null });

    case "children.created":
      return awaitedEffect(delivery, event.effectId, "create_children") === undefined
        ? unchanged(delivery)
        : continueChildren({ ...delivery, children: event.children });

    case "child.started": {
      const start = awaitedEffect(delivery, event.effectId, "start_child");
      return start === undefined
        ? unchanged(delivery)
        : step({
            ...delivery,
            // A parent stored before planner launches recorded where its branch started keeps
            // its first child's baseline, which is that commit.
            baseline: delivery.baseline ?? event.baseline ?? null,
            awaiting: { type: "child", deliveryId: start.child },
          });
    }

    case "child.approved":
      // Only the child the parent waits on: one it took before, or one it has not started, is
      // not.
      if (awaiting?.type !== "child" || awaiting.deliveryId !== event.deliveryId) {
        return unchanged(delivery);
      }
      // A parent stored before planner launches recorded where its branch started takes no
      // child's approval without it: it takes that child's start again, which establishes it
      // and holds the child to it, or blocks.
      if (delivery.baseline === null) {
        return issue(delivery, { type: "start_child", child: event.deliveryId });
      }
      return continueChildren({
        ...delivery,
        awaiting: null,
        approvedChildren: [...delivery.approvedChildren, event.deliveryId],
      });

    case "effect.failed":
      return awaiting?.type === "effect" && awaiting.effect.id === event.effectId
        ? blocked(event.unsent === true ? refunded(delivery, awaiting.effect) : delivery, {
            reason: "effect_failed",
            effect: awaiting.effect,
            detail: event.detail,
            ...(event.hostRefused === undefined ? {} : { hostRefused: event.hostRefused }),
            ...(event.credentialScope === undefined
              ? {}
              : { credentialScope: event.credentialScope }),
            ...(event.baseUnreadableAt === undefined || awaiting.effect.type !== "merge_pr"
              ? {}
              : {
                  baseUnreadable: {
                    at: event.baseUnreadableAt,
                    tries: delivery.baseRetries ?? 0,
                  },
                }),
          })
        : unchanged(delivery);
  }
};
