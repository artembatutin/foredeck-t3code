import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type {
  FactoryDeliveryId,
  FactoryDeliveryStatus,
  FactoryPipelineSettings,
  FactoryPlan,
  FactoryPlanTask,
  FactoryReviewDetails,
  FactoryReviewedExecution,
  FactoryReviewerSpec,
  FactoryReviewSummary,
  FactoryRole,
  FactoryStageName,
  FactoryTaskRisk,
  FactoryVerifyReceipt,
} from "@t3tools/contracts/fd/factory";

/**
 * The engine's vocabulary: a delivery's pipeline progress, the events the reactor and worker
 * feed it and the effects it asks the worker to carry out. Identity (project, item, timestamps)
 * lives beside this state in the delivery's row, not in it.
 */

export type FactoryTerminalRunStatus = Extract<
  OrchestrationV2RunStatus,
  "completed" | "failed" | "cancelled" | "interrupted" | "rolled_back"
>;

const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set<FactoryTerminalRunStatus>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);

/**
 * Whether a run has ended. Not imported from `ThreadManagementService`: that module sits on an
 * import cycle and throws while initializing when it is the first of the cycle to load, which a
 * Factory module loaded first makes it. `entry.test.ts` loads each Factory module in a fresh Node
 * process, because Vitest's module runner does not raise that error.
 */
export const isTerminalRunStatus = (
  status: string | undefined,
): status is FactoryTerminalRunStatus => status !== undefined && TERMINAL_RUN_STATUSES.has(status);

/** Where a launched thread works. */
export type FactoryWorkspace =
  /** A new worktree that creates the delivery branch from `baseRef`. */
  | { readonly type: "worktree"; readonly branch: string; readonly baseRef: string }
  | { readonly type: "existing_worktree"; readonly worktreePath: string };

/**
 * Work the worker carries out after the new state is stored. Effects that need the worktree,
 * branch or baseline read them from the delivery they came with.
 */
export type FactoryEffectRequest =
  /**
   * Launch a new thread for the role, starting its first turn with the role's prompt. Set when a
   * resume replays an author launch whose run had already ended: `resumeCheckpoint`, the
   * checkpoint the delivery resumes from, whose branch is settled once the launch is recorded.
   * `reviewer` names the project reviewer (see `reviewPasses`) a reviewer launch runs as.
   */
  | {
      readonly type: "launch_thread";
      readonly role: FactoryRole;
      readonly workspace: FactoryWorkspace;
      readonly resumeCheckpoint?: FactoryStageName;
      readonly reviewer?: string;
    }
  /**
   * One mechanical `fix-commit` follow-up turn asking the thread to repair these problems. A
   * resume's turn names the checkpoint the delivery resumes from.
   */
  | {
      readonly type: "send_fix_commit_turn";
      readonly threadId: ThreadId;
      readonly problems: ReadonlyArray<string>;
      readonly checkpoint?: FactoryStageName;
    }
  /**
   * Read the branch after this run and evaluate the settle rules. A resume's check names the
   * checkpoint, and so does the fix-commit turn it may lead to.
   */
  | {
      readonly type: "check_settle";
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly checkpoint?: FactoryStageName;
    }
  /** Run the stage's project command in the worktree. */
  | { readonly type: "run_command"; readonly stage: FactoryStageName }
  /**
   * Judge the plan in the last assistant message of this planner run, for a run that ended
   * without an accepted submission (providers without t3 MCP tools answer in a fenced block).
   */
  | { readonly type: "read_fallback_plan"; readonly threadId: ThreadId; readonly runId: RunId }
  /**
   * A follow-up turn asking the planner to submit its whole plan again: the one turn a round's
   * invalid fallback plan gets, listing its problems, or a resume's turn, which names the
   * checkpoint and the problems of the submission it blocked on, if any.
   */
  | {
      readonly type: "send_plan_retry_turn";
      readonly threadId: ThreadId;
      readonly problems: ReadonlyArray<string>;
      readonly checkpoint?: FactoryStageName;
    }
  /**
   * The owner's replan: a follow-up turn giving the planner the owner's note on the plan it waited
   * on at the gate, and asking for its whole plan again.
   */
  | { readonly type: "send_replan_turn"; readonly threadId: ThreadId; readonly note: string }
  /**
   * Judge the review in the last assistant message of this reviewer run, for a run that ended
   * without an accepted submission (providers without t3 MCP tools answer in a fenced block).
   */
  | { readonly type: "read_fallback_review"; readonly threadId: ThreadId; readonly runId: RunId }
  /** The one follow-up turn asking the reviewer to correct these problems and submit again. */
  | {
      readonly type: "send_review_retry_turn";
      readonly threadId: ThreadId;
      readonly problems: ReadonlyArray<string>;
    }
  /**
   * A repair turn on the author thread: `fix-verify` for the delivery's last receipt, which
   * failed, or `fix-review` for its last accepted review, which blocks. `round` counts that kind
   * of repair for the task, from 1.
   */
  | {
      readonly type: "send_repair_turn";
      readonly kind: FactoryRepairKind;
      readonly threadId: ThreadId;
      readonly round: number;
    }
  /**
   * A later review round as a turn on the thread of the review the author's fix-review reply
   * answers (see `answeredReview`): the delivery's last receipt against that review, with the
   * reply as claims to check.
   */
  | {
      readonly type: "send_review_follow_up_turn";
      readonly threadId: ThreadId;
      readonly round: number;
    }
  /**
   * A conflict round on the thread the pull request is linked to: bring the base branch, as
   * fetched when the turn is sent, into the delivery branch and resolve its conflicts.
   */
  | { readonly type: "send_conflict_turn"; readonly threadId: ThreadId }
  /**
   * The owner's answer to a delivery blocked `owner_decision`, as a turn on the thread that asked:
   * the author goes on with its task, a reviewer judges the commit again in review round `round`.
   * The questions and the answer are the delivery's `ownerAnswer`.
   */
  | {
      readonly type: "send_owner_answer_turn";
      readonly threadId: ThreadId;
      readonly role: FactoryOwnerAsker;
      readonly round: number;
    }
  /**
   * The record gate: approve the delivery's task for the worktree's commit, which must be the one
   * its last receipt verified and its last accepted review judged, on a clean tree.
   */
  | { readonly type: "record_approval" }
  /**
   * The PR stage: push the delivery branch and open its pull request, linked to the author
   * thread, for the commit its task was approved for.
   */
  | { readonly type: "open_pr" }
  /**
   * A pipeline that merges by itself, or the owner's ask: merge the delivery's open pull request
   * at the commit its task was approved for. In a workspace of several repositories, every open
   * one, in `workspaceMergeOrder`, and only once each can merge at its approved commit.
   */
  | { readonly type: "merge_pr" }
  /**
   * The base moved since the delivery's approved commit was verified: merge its tip `base`, as
   * fetched from `branch`, into the delivery branch in its worktree with a merge commit, never
   * rewriting it, and report the new HEAD. In a workspace, each moved base into its repository,
   * or none when one cannot merge.
   */
  | ({ readonly type: "refresh_base" } & FactoryBaseRefresh)
  /**
   * Follow-through after the delivery's pull request merged: set its Work item done, after every
   * child item for a parent, and remove its worktree when it is clean, keeping the branch.
   */
  | { readonly type: "close_out" }
  /**
   * A parent's approved plan: create the child Work item of each of its tasks that has none yet,
   * in plan order, then store the children's queued deliveries.
   */
  | { readonly type: "create_children" }
  /**
   * Start the parent's child delivery, which is queued, with its task baseline, or leave it as it
   * is when it has started before, as when a resume starts again the child a parent waited on.
   * Answered by `child.started`, after which the parent waits for that child's approval.
   */
  | { readonly type: "start_child"; readonly child: FactoryDeliveryId };

export type FactoryRepairKind = "fix-verify" | "fix-review";

/** A base tip `base`, as fetched from `branch`, that a refresh round merges in. */
export interface FactoryMovedBase {
  readonly base: string;
  readonly branch: string;
}

/** A moved base of one repository of a workspace, by its name there. */
export interface FactoryMovedRepositoryBase extends FactoryMovedBase {
  readonly name: string;
}

/**
 * A submodule of a workspace whose pull request merged as another commit than the one pinned:
 * the repository `name` pins `submodule`, both by their names in the workspace, to `commit`, which
 * is on the submodule's base branch and holds its merged work.
 */
export interface FactoryMovedPin {
  readonly name: string;
  readonly submodule: string;
  readonly commit: string;
  /** Whether `commit` holds the very files the review passed; else the workspace is reviewed again. */
  readonly reviewed: boolean;
}

/**
 * What a refresh round brings in: the delivery's one base, or in a workspace of several
 * repositories each base that moved, by repository, or each merged submodule's new pin.
 */
export type FactoryBaseRefresh =
  | FactoryMovedBase
  | { readonly repositories: ReadonlyArray<FactoryMovedRepositoryBase> }
  | { readonly pins: ReadonlyArray<FactoryMovedPin> };

/** The stages whose failures repair rounds answer, and whose fingerprints stop a loop. */
export type FactoryRepairedStage = Extract<FactoryStageName, "verify" | "review">;

/**
 * An issued effect. Its id is unique within the delivery, and the worker's result names it, so
 * a late or repeated result of an earlier effect of the same type is never taken for this one.
 */
export type FactoryEffect = FactoryEffectRequest & { readonly id: number };

export type FactoryLaunchEffect = Extract<FactoryEffect, { readonly type: "launch_thread" }>;

/** The effects that send a turn on an existing thread; each is answered by `turn.started`. */
export type FactoryTurnEffect = Extract<
  FactoryEffect,
  {
    readonly type:
      | "send_fix_commit_turn"
      | "send_plan_retry_turn"
      | "send_replan_turn"
      | "send_review_retry_turn"
      | "send_repair_turn"
      | "send_review_follow_up_turn"
      | "send_conflict_turn"
      | "send_owner_answer_turn";
  }
>;

export const isTurnEffect = (effect: FactoryEffect): effect is FactoryTurnEffect =>
  effect.type === "send_fix_commit_turn" ||
  effect.type === "send_plan_retry_turn" ||
  effect.type === "send_replan_turn" ||
  effect.type === "send_review_retry_turn" ||
  effect.type === "send_repair_turn" ||
  effect.type === "send_review_follow_up_turn" ||
  effect.type === "send_conflict_turn" ||
  effect.type === "send_owner_answer_turn";

/**
 * Whether an effect may simply run again when a restart lost its job: it changes nothing outside
 * Factory, or, as a merge, reads each pull request first and asks only at the approved head. Every
 * other effect launches, sends, records or publishes something a second run could duplicate, so a
 * lost one blocks for the owner.
 */
const REPEATABLE: Readonly<Record<FactoryEffect["type"], boolean>> = {
  check_settle: true,
  run_command: true,
  read_fallback_plan: true,
  read_fallback_review: true,
  launch_thread: false,
  send_fix_commit_turn: false,
  send_plan_retry_turn: false,
  send_replan_turn: false,
  send_review_retry_turn: false,
  send_repair_turn: false,
  send_review_follow_up_turn: false,
  send_conflict_turn: false,
  send_owner_answer_turn: false,
  record_approval: false,
  open_pr: false,
  merge_pr: true,
  refresh_base: false,
  close_out: false,
  create_children: false,
  start_child: false,
};

export const isRepeatableEffect = (effect: FactoryEffect) => REPEATABLE[effect.type];

/**
 * What the delivery waits for: the worker's result for one issued effect, the end of one run, or,
 * for a parent, the approval of one child. Only an event that answers it advances the delivery.
 */
export type FactoryAwaiting =
  | { readonly type: "effect"; readonly effect: FactoryEffect }
  | { readonly type: "run"; readonly threadId: ThreadId; readonly runId: RunId }
  | { readonly type: "child"; readonly deliveryId: FactoryDeliveryId };

/**
 * A settle evaluation. Repairable problems get one fix-commit turn; unrepairable ones (an AI
 * identity on a commit, a worktree that cannot be read) block at once.
 */
export type FactorySettleResult =
  | { readonly status: "settled" }
  | { readonly status: "repairable"; readonly problems: ReadonlyArray<string> }
  | { readonly status: "unrepairable"; readonly problems: ReadonlyArray<string> };

/** Whether a receipt records a run that failed or timed out. */
export const receiptFailed = (receipt: FactoryVerifyReceipt) =>
  receipt.timedOut || receipt.code !== 0;

/** Why the server refused to accept a command run as a receipt. */
export type FactoryReceiptRefusal = "head_changed" | "tree_dirty";

/**
 * A command run's result. `evidencePath` is the receipt's JSON, or the log a refused run left
 * (none when it was refused before running); the worker records it on the stage attempt and the
 * engine ignores it. A failed or timed-out receipt carries its failure fingerprint.
 */
export type FactoryCommandOutcome =
  | {
      readonly type: "receipt";
      readonly receipt: FactoryVerifyReceipt;
      readonly evidencePath?: string;
      readonly fingerprint?: string;
    }
  | {
      readonly type: "refused";
      readonly refusals: ReadonlyArray<FactoryReceiptRefusal>;
      readonly evidencePath?: string;
    };

/** Which path a review came by: the `factory_submit_review` tool, or the fenced-JSON fallback. */
export type FactoryReviewSource = "mcp" | "fallback";

/** A valid review the delivery recorded; `evidencePath` is its `review-<n>.json`. */
export interface FactoryAcceptedReview {
  /** The review round it answers. */
  readonly round: number;
  readonly source: FactoryReviewSource;
  readonly summary: FactoryReviewSummary;
  readonly evidencePath: string;
  /** Set on a blocking review: its failure fingerprint. */
  readonly fingerprint?: string;
  /**
   * What clients see of its findings, criteria and missing evidence, which snapshots add to its
   * summary. Absent on reviews accepted before servers kept them.
   */
  readonly details?: FactoryReviewDetails;
  /** The reviewer thread that submitted it; absent on reviews accepted before passes. */
  readonly threadId?: ThreadId;
  /**
   * Set on a blocking review whose only unmet criteria are ones the reviewer marked as the owner's
   * (see `owner_decision`): each such criterion and what the owner must decide or supply.
   */
  readonly ownerDecision?: ReadonlyArray<string>;
  /**
   * Set on a blocking review of the commit the author's fix-review reply left unchanged: that
   * reply, bounded. When the review repeats findings, the owner settles them with it.
   */
  readonly authorReply?: string;
}

/**
 * The server's judgment of one review submission. A valid review, blocking or not, is accepted;
 * an invalid one goes back to the reviewer with its problems; a worktree that no longer holds the
 * verified commit, clean, refuses any review.
 */
export type FactoryReviewJudgment =
  | { readonly type: "accepted"; readonly review: Omit<FactoryAcceptedReview, "round"> }
  | { readonly type: "invalid"; readonly problems: ReadonlyArray<string> }
  | { readonly type: "code_changed"; readonly changes: ReadonlyArray<FactoryReceiptRefusal> };

/** Which path a plan came by: the `factory_submit_plan` tool, or the fenced-JSON fallback. */
export type FactoryPlanSource = "mcp" | "fallback";

/**
 * A valid plan the delivery recorded, with tasks or without: the planner's tasks and note, and
 * `evidencePath`, the plan's evidence file.
 */
export interface FactoryAcceptedPlan extends FactoryPlan {
  /** The plan round it answers. */
  readonly round: number;
  readonly source: FactoryPlanSource;
  readonly evidencePath: string;
}

/**
 * The server's judgment of one plan submission. A valid plan is accepted, whether it has tasks or
 * not; an invalid one goes back to the planner with its problems.
 */
export type FactoryPlanJudgment =
  | { readonly type: "accepted"; readonly plan: Omit<FactoryAcceptedPlan, "round"> }
  | { readonly type: "invalid"; readonly problems: ReadonlyArray<string> };

/**
 * An author's report that its item is already done on the base branch, with no change of its own:
 * where the work is and the tests that show it. Verify and review judge it on the untouched branch.
 */
export interface FactoryDoneReport {
  /** Commits on the base branch that do the work. */
  readonly commits: ReadonlyArray<string>;
  /** Repository-relative files that hold the work. */
  readonly files: ReadonlyArray<string>;
  /** Repository-relative test files that show it. */
  readonly tests: ReadonlyArray<string>;
  /** Where the work is, in a sentence or two. */
  readonly summary: string;
}

/** The report the author's run made; only that run's end acts on it. */
export interface FactoryDoneClaim {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly report: FactoryDoneReport;
}

/** The roles that can stop a delivery for its owner's decision. */
export type FactoryOwnerAsker = Extract<FactoryRole, "author" | "reviewer">;

/** The author run's questions for the owner (`factory_ask_owner`); only that run's end acts on them. */
export interface FactoryOwnerQuestions {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly questions: ReadonlyArray<string>;
}

/**
 * What the owner was asked and what they answered, in comments on the item, before the resume
 * that took it: the turns after it, the author's and reviewers', read it until a review is
 * accepted. `answer` is null when the owner resumed without commenting.
 */
export interface FactoryOwnerAnswer {
  readonly questions: ReadonlyArray<string>;
  readonly answer: string | null;
}

/** A commit and its tree. */
export interface FactoryCommit {
  readonly headSha: string;
  readonly tree: string;
}

/** How the worktree at record differs from the verified, reviewed commit on a clean tree. */
export type FactoryRecordDifference =
  /** HEAD is not the commit the receipt verified. */
  | "head_changed"
  /** HEAD's tree is not the tree the receipt verified. */
  | "tree_changed"
  /** HEAD is not the commit the accepted review judged. */
  | "not_reviewed"
  /** The worktree has staged, unstaged or untracked changes. */
  | "tree_dirty";

/**
 * A `record_approval` result. `approved` wrote the task's `approval-<taskId>.json`
 * (`evidencePath`, which the worker records on the stage attempt) and set its `lastReviewedSha`;
 * `mismatch` wrote nothing.
 */
export type FactoryRecordOutcome =
  | { readonly type: "approved"; readonly evidencePath: string }
  | {
      readonly type: "mismatch";
      /** The commit the receipt verified. */
      readonly expected: FactoryCommit;
      readonly actual: FactoryCommit & { readonly clean: boolean };
      readonly differences: ReadonlyArray<FactoryRecordDifference>;
      /** In a workspace of several repositories, each one no longer as the receipt says. */
      readonly repositories?: ReadonlyArray<string>;
    };

/** The delivery's pull request: the one the PR stage opened, or found already open. */
export interface FactoryOpenedPullRequest {
  readonly number: number;
  readonly url: string;
  /** The branch the pull request merges from, the delivery branch as the host names it. */
  readonly headBranch: string;
  /** How it left `open`, once the delivery took its merge or close; absent while it is open. */
  readonly outcome?: FactoryPullRequestOutcome;
}

/** A workspace repository's pull request, by the repository's name there. */
export interface FactoryNamedPullRequest {
  readonly repository: string;
  readonly number: number;
}

/**
 * Each pull request of a delivery across several repositories, with its repository's name, in
 * the workspace's order; empty for a delivery of one repository, whose one is `pullRequest`.
 */
export const workspacePullRequests = (
  delivery: Pick<FactoryDeliveryState, "repositories" | "submodules">,
): ReadonlyArray<{ readonly repository: string; readonly pullRequest: FactoryOpenedPullRequest }> =>
  otherPullRequests(delivery).map(({ repository, pullRequest }) => ({ repository, pullRequest }));

/**
 * Each pull request a workspace's repositories and then its submodules opened, with its place
 * among them: a repository's in `repositories`, a submodule's after every repository.
 */
export const otherPullRequests = (
  delivery: Pick<FactoryDeliveryState, "repositories" | "submodules">,
): ReadonlyArray<{
  readonly repository: string;
  readonly position: number;
  readonly pullRequest: FactoryOpenedPullRequest;
}> => {
  const repositories = delivery.repositories ?? [];
  return [
    ...repositories.map(({ name, path, pullRequest }, position) => ({
      repository: name ?? path,
      position,
      pullRequest,
    })),
    ...(delivery.submodules ?? []).map(({ name, pullRequest }, index) => ({
      repository: name,
      position: repositories.length + index,
      pullRequest,
    })),
  ].flatMap(({ pullRequest, ...each }) =>
    pullRequest === undefined ? [] : [{ ...each, pullRequest }],
  );
};

/**
 * A workspace's repositories in the order their pull requests merge: those its `mergeOrder` names,
 * in that order, then the rest by name. Each keeps its place in `repositories` as `position`.
 */
export const workspaceMergeOrder = (
  delivery: Pick<FactoryDeliveryState, "repositories" | "mergeOrder">,
): ReadonlyArray<FactoryDeliveryRepository & { readonly position: number }> => {
  const order = delivery.mergeOrder ?? [];
  const rank = (name: string) => {
    const at = order.indexOf(name);
    return at === -1 ? order.length : at;
  };
  return (delivery.repositories ?? [])
    .map((repository, position) => ({ ...repository, position }))
    .toSorted((a, b) => {
      const left = a.name ?? a.path;
      const right = b.name ?? b.path;
      return rank(left) - rank(right) || (left < right ? -1 : left > right ? 1 : 0);
    });
};

/**
 * The pull requests the delivery follows: every one a workspace of several repositories opened,
 * else its one, merged or closed ones included.
 */
export const deliveryPullRequests = (
  delivery: Pick<FactoryDeliveryState, "repositories" | "submodules" | "pullRequest">,
): ReadonlyArray<FactoryOpenedPullRequest> => {
  const each = workspacePullRequests(delivery).map(({ pullRequest }) => pullRequest);
  if (each.length > 0) return each;
  return delivery.pullRequest === null ? [] : [delivery.pullRequest];
};

/** A pull request that is no longer open: merged, or closed without merging. */
export type FactoryPullRequestOutcome = "merged" | "closed";

/**
 * How a delivery follows the feedback on its open pull request, through core's watch on the thread
 * the pull request is linked to (see `followedThread`).
 */
export interface FactoryFollowThrough {
  /**
   * The event-log position of the delivery's first watch command: every wake core queues for its
   * pull request on the followed thread after it is the delivery's, taken once by its run. It never
   * moves, so a wake committed while a later PR stage reads or starts the watch is not passed over.
   */
  readonly watchedAfter: number;
  /** The event-log position up to which the latest PR stage read the thread, or its command's. */
  readonly armedAt: number;
  /**
   * The watch Factory holds, one its own watch command started, by when it started; null when the
   * watch on the pull request is someone else's or there is none. Only Factory's watch is ever
   * ended, and its wakes are what a cancelled delivery still takes, to stop their runs.
   */
  readonly watchStartedAt: string | null;
  /** Where that watch ended, once Factory knows; null while it is on. */
  readonly heldUntil: number | null;
  /**
   * The pull request that watch is on, as its release found it; until then, the one the delivery
   * recorded. A watch on another pull request of the thread can start at the same moment.
   */
  readonly heldPullRequest?: { readonly number: number; readonly url: string };
  /**
   * Every wake of the pull request the delivery took, oldest first: those it adopted as rounds,
   * those pending, notices and ends. Each is taken once, and they are Factory's turns when a
   * cancel stops what its threads run.
   */
  readonly runs: ReadonlyArray<RunId>;
  /**
   * Of `runs`, the feedback that came while the delivery ran a stage or waited on its owner,
   * oldest first: each is adopted once the delivery can take it, before its branch is judged or
   * once its pull request is open again.
   */
  readonly pending: ReadonlyArray<RunId>;
  /**
   * Set when core's watch ended with a wake (it could not read the pull request, it closed, or
   * core stopped after too many comment-only updates): no feedback reaches the delivery any more,
   * so it blocks where it would wait on its pull request, and only a resume starts a watch again.
   */
  readonly watchEnded: boolean;
  /** The rounds it adopted since it started or was last resumed; absent counts none. */
  readonly rounds?: number;
  /** Of `runs`, the feedback carrying a comment a person left, which the limit never refuses. */
  readonly fromPeople?: ReadonlyArray<RunId>;
  /** What the latest feedback reported, as core summarized it (`checks failed`). */
  readonly latestReport?: string | null;
  /**
   * Of `runs`, the feedback the follow-through limit refused: no round answers it, and the worker
   * stops what it runs on the followed thread.
   */
  readonly refused?: ReadonlyArray<RunId>;
}

/**
 * What a pull request watch's wake reports, as core committed it: feedback to act on (failed
 * checks, new comments, a conflict), a notice that asks nothing (every check passed, or none was
 * reported), or the end of the watch (core stopped watching it).
 */
export type FactoryWakeKind = "feedback" | "notice" | "ended";

/** What a PR stage found and did about the watch on a single item's pull request. */
export interface FactoryWatchState {
  /** The position of the delivery's first watch command, or this stage's when it is the first. */
  readonly firstAt: number;
  /** The position of this stage's watch command, or of the end of what it read without one. */
  readonly at: number;
  /**
   * Whether this stage started a watch. It starts none while a watch is on, and none over an end
   * core committed that the delivery has not taken.
   */
  readonly armed: boolean;
  /**
   * The watch now on the pull request when it is Factory's: a Factory watch command started it,
   * or the delivery already holds it. Null otherwise.
   */
  readonly held: string | null;
}

/**
 * The thread a delivery's pull request is linked to, where core's watch wakes it with feedback and
 * a follow-through round's turns go: a single item's author thread, or a parent's last child's
 * author thread, as its PR stage reported it. None for a child, whose parent's pull request
 * carries its work, nor for a parent before its PR stage reported one.
 */
export const followedThread = (delivery: FactoryDeliveryState): ThreadId | undefined => {
  switch (delivery.kind) {
    case "single":
      return delivery.threads.author;
    case "parent":
      return delivery.pullRequestThread;
    case "child":
      return undefined;
  }
};

/**
 * A pull request watch's wake as its delivery is judged against it: the thread it wakes, the pull
 * request its sync names and the watch that sent it. The engine judges the wake's run once
 * committed; the automatic turn gate judges a wake before its sync is dispatched, which comes
 * after every event committed so far.
 */
export interface FactoryPullRequestWake {
  readonly threadId: ThreadId;
  readonly number: number;
  readonly url: string;
  /** Where the wake's run was created in the event log; none before its sync committed. */
  readonly sequence?: number;
  /** When the watch that sent it started; null once its committed sync shows the watch ended. */
  readonly watchStartedAt: string | null;
  /** Where its sync updated the link; none before it committed. */
  readonly linkSequence?: number;
}

/**
 * Whether the wake is the delivery's own: on its linked thread (`followedThread`), after its first
 * watch command, of an open pull request it recorded. A cancelled delivery owns only the wakes of
 * Factory's watch (by pull request and start: another can start the same moment) or its end. The
 * engine judges whether it already took the wake.
 */
export const ownsWake = (delivery: FactoryDeliveryState, wake: FactoryPullRequestWake) => {
  const { pullRequest, followThrough } = delivery;
  if (
    followedThread(delivery) !== wake.threadId ||
    followThrough === undefined ||
    (wake.sequence !== undefined && wake.sequence <= followThrough.watchedAfter)
  ) {
    return false;
  }
  if (delivery.status === "cancelled") {
    const started = followThrough.watchStartedAt;
    // The release names the watch's pull request when the PR stage's result was lost.
    const watched = followThrough.heldPullRequest ?? pullRequest;
    return (
      started !== null &&
      watched?.number === wake.number &&
      watched.url === wake.url &&
      (wake.watchStartedAt === started ||
        (wake.watchStartedAt === null &&
          wake.linkSequence !== undefined &&
          followThrough.heldUntil === wake.linkSequence))
    );
  }
  // In a workspace of several repositories, a wake of any of its pull requests still open.
  return (
    !isTerminal(delivery) &&
    deliveryPullRequests(delivery).some(
      (open) => open.outcome === undefined && open.number === wake.number && open.url === wake.url,
    )
  );
};

/** The wake runs the delivery took as its own; see `FactoryFollowThrough.runs`. */
export const adoptedRuns = (delivery: FactoryDeliveryState): ReadonlyArray<RunId> =>
  delivery.followThrough?.runs ?? [];

/**
 * What a resume of a stopped or blocked delivery found, read under the delivery's lock right
 * before the engine decides where it picks up.
 */
export interface FactoryResumeCheck {
  /**
   * Threads the delivery recorded that have been deleted since, a parent's `pullRequestThread`
   * included, and the thread of an author or planner launch it never recorded (see
   * `unrecordedAuthorLaunch`) when that was deleted.
   */
  readonly deletedThreads: ReadonlyArray<ThreadId>;
  /** Whether the run of an author launch the delivery never recorded has already ended. */
  readonly unrecordedAuthorRunEnded: boolean;
  /**
   * Whether the run of a parent's planner launch it never recorded (see
   * `unrecordedPlannerLaunch`) has already ended; absent when it has none.
   */
  readonly unrecordedPlannerRunEnded?: boolean;
  /** Set when the forge still reports the token scope a blocked push was refused for missing. */
  readonly credentialScopeMissing?: true;
  /**
   * For a delivery blocked `owner_decision`: the owner's messages in the thread that asked and the
   * comments people left on its item since it blocked, oldest first, as one text; absent when
   * there are none or they could not be read.
   */
  readonly ownerAnswer?: string;
  /**
   * The run the owner's reply in the thread that asked started: it is the answer's turn, which the
   * delivery awaits instead of sending one of its own. Absent for a Resume.
   */
  readonly answerRun?: RunId;
  /**
   * The worktree once the author has launched, or once a parent recorded the thread its pull
   * request is linked to; null before.
   */
  readonly worktree: {
    readonly settle: FactorySettleResult;
    /** HEAD and its tree; null when they could not be read. */
    readonly commit: FactoryCommit | null;
    /** The commit the delivery's task was last approved for (its `lastReviewedSha`). */
    readonly approvedSha: string | null;
  } | null;
}

/**
 * What the engine folds in. The worker's results name the effect they answer by `effectId`;
 * the reactor's run and thread events name the thread and run they observed.
 */
export type FactoryEvent =
  /**
   * Starts a queued delivery. A parent starts its child with the child's task baseline: where the
   * parent's branch started for its first child, the commit the previous task was approved for
   * after that.
   */
  | { readonly type: "start"; readonly baseline?: string }
  /**
   * The owner's stop after the current step: a running delivery becomes `stopping`, finishes the
   * work of its stage and stops where it would begin the next one.
   */
  | { readonly type: "stop" }
  /**
   * The owner's resume: a stopping delivery runs on (`check` is null, nothing was read); a stopped
   * or blocked one picks up from its checkpoint with what `check` found.
   */
  | {
      readonly type: "resume";
      readonly check: FactoryResumeCheck | null;
      /**
       * Factory's own try of a merge blocked on an unreadable base (see `baseRetryDue`), taken
       * only while the delivery is still blocked on that very effect.
       */
      readonly baseTry?: { readonly effectId: number };
    }
  /** The owner's cancel: the delivery ends, whatever it awaits. */
  | { readonly type: "cancel" }
  /** The owner's merge from T3 Code: the close-out sets the item done (`closeItemOnMerge`). */
  | { readonly type: "item.close_on_merge" }
  /**
   * The owner asks Factory to merge the delivery's open pull requests, as a pipeline that merges
   * by itself would: one `merge_pr`, every one checked before any merges.
   */
  | { readonly type: "merge.requested" }
  /**
   * The owner's edit of the plan the delivery waits on at the plan gate, judged before it is
   * stepped: these tasks replace the plan's, and the delivery waits on.
   */
  | { readonly type: "plan.updated"; readonly tasks: ReadonlyArray<FactoryPlanTask> }
  /**
   * The owner's approval of the plan at the gate, judged before it is stepped: the plan is frozen
   * and the parent creates its children.
   */
  | { readonly type: "plan.approved" }
  /** The owner's rejection of the plan at the gate: the delivery ends cancelled. */
  | { readonly type: "plan.rejected" }
  /**
   * The owner's replan at the gate: the planner gets the note in a new plan round, and the next
   * accepted plan waits at the gate in place of this one.
   */
  | { readonly type: "plan.replanned"; readonly note: string }
  /**
   * A `launch_thread` result; `baseline` is HEAD before the thread's first turn. `worktreePath`
   * is null when the launch ended the run before a new worktree was recorded.
   */
  | {
      readonly type: "thread.launched";
      readonly effectId: number;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly worktreePath: string | null;
      readonly baseline: string;
      /**
       * In a project of several repositories, the commit each repository's worktree began at, by
       * its path. Such a delivery records these, and not `baseline`, which is then the first's.
       */
      readonly repositoryBaselines?: ReadonlyArray<{
        readonly path: string;
        readonly baseline: string;
      }>;
      /** An author launch's note for the owner, such as a push its credential will be refused. */
      readonly note?: string;
    }
  /**
   * A `send_fix_commit_turn`, `send_plan_retry_turn`, `send_replan_turn`,
   * `send_review_retry_turn`, `send_repair_turn`, `send_review_follow_up_turn` or
   * `send_conflict_turn` result: the run that turn started on the effect's thread. A conflict
   * turn's `baseline` is the base tip it asked the thread to merge, the task's baseline from then.
   */
  | {
      readonly type: "turn.started";
      readonly effectId: number;
      readonly runId: RunId;
      readonly baseline?: string;
      /** A workspace's conflict turn: each repository's base tip it asked to merge, by name. */
      readonly repositoryBaselines?: ReadonlyArray<{
        readonly name: string;
        readonly baseline: string;
      }>;
    }
  | {
      readonly type: "run.finished";
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly status: FactoryTerminalRunStatus;
    }
  | { readonly type: "thread.deleted"; readonly threadId: ThreadId }
  /**
   * The run failed on its provider's usage limit, which resets at `limit.resetAt`: core's recovery
   * continues it then. A delivery awaiting it waits instead of blocking, and one blocked on its
   * failure before Factory knew the limit waits again.
   */
  | {
      readonly type: "run.limited";
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly limit: FactoryUsageLimit;
    }
  /**
   * Core's restart continuation `runId` carries on the run `continues` on the same thread, which
   * a shutdown cut: a delivery running its stages and awaiting `continues` awaits it instead.
   */
  | {
      readonly type: "run.continued";
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly continues: RunId;
    }
  /**
   * A later run on the author thread of a delivery blocked `unsettled` completed, and the worker
   * read the branch settled: the delivery goes on to verify.
   */
  | { readonly type: "branch.settled"; readonly threadId: ThreadId }
  /** A `check_settle` result. */
  | {
      readonly type: "settle.checked";
      readonly effectId: number;
      readonly result: FactorySettleResult;
    }
  /** A `run_command` result. */
  | {
      readonly type: "command.finished";
      readonly effectId: number;
      readonly outcome: FactoryCommandOutcome;
    }
  /**
   * A planner's `factory_submit_plan` call, judged while its run is going. It names the plan round
   * and the planner run it was made in.
   */
  | {
      readonly type: "plan.submitted";
      readonly round: number;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly judgment: FactoryPlanJudgment;
    }
  /** A `read_fallback_plan` result. */
  | {
      readonly type: "plan.read";
      readonly effectId: number;
      readonly judgment: FactoryPlanJudgment;
    }
  /**
   * A reviewer's `factory_submit_review` call, judged while its run is going. It names the round
   * and the reviewer run it was made in.
   */
  | {
      readonly type: "review.submitted";
      readonly round: number;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly judgment: FactoryReviewJudgment;
    }
  /**
   * A single item's author's `factory_submit_done` call, taken while its run is going: the item is
   * already done, with nothing for it to change.
   */
  | {
      readonly type: "done.reported";
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly report: FactoryDoneReport;
    }
  /**
   * The author's `factory_ask_owner` call, taken while its run is going: it cannot go further
   * without its owner's answer to these questions.
   */
  | {
      readonly type: "owner.asked";
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly questions: ReadonlyArray<string>;
    }
  /** A `read_fallback_review` result. */
  | {
      readonly type: "review.read";
      readonly effectId: number;
      readonly judgment: FactoryReviewJudgment;
    }
  /** A `record_approval` result. */
  | {
      readonly type: "approval.recorded";
      readonly effectId: number;
      readonly outcome: FactoryRecordOutcome;
    }
  /**
   * An `open_pr` result. `pullRequestThread` is the linked thread (a parent's last child's
   * author's). `watch` is what the worker did about the watch there, absent when none.
   * `watchFailure` or `publicationFailure` is set when the watch could not start or the saved pull
   * request was not shown to comply; it is recorded either way.
   */
  | {
      readonly type: "pr.opened";
      readonly effectId: number;
      readonly pullRequest: FactoryOpenedPullRequest;
      readonly pullRequestThread?: ThreadId;
      readonly watch?: FactoryWatchState;
      readonly watchFailure?: string;
      readonly publicationFailure?: string;
    }
  /**
   * The PR stage of a delivery in a project of several repositories, part way: each repository's
   * name, and the pull request it opened there, recorded as each opens, so a stage that fails or
   * is cut short after it goes on with the others and opens none twice.
   */
  | {
      readonly type: "pr.repositories";
      readonly effectId: number;
      readonly repositories: ReadonlyArray<{
        readonly path: string;
        readonly name: string;
        readonly pullRequest?: FactoryOpenedPullRequest;
        /** Its parent's branch, once the stage moved its base onto it (see `baseRef`). */
        readonly baseRef?: string;
        /** A submodule's: the name of the repository that pins it. */
        readonly submoduleOf?: string;
        /** A submodule's: the branch its pull request targets. */
        readonly baseBranch?: string;
      }>;
    }
  /**
   * An `open_pr` result a restart lost after the stage's watch command, recovered by the boot sweep
   * from that command's records. Taken only while the delivery is blocked on that very effect with
   * no pull request recorded; it stays blocked for its owner.
   */
  | {
      readonly type: "pr.recovered";
      readonly effectId: number;
      readonly pullRequest: FactoryOpenedPullRequest;
      readonly pullRequestThread: ThreadId;
      readonly watch: FactoryWatchState;
    }
  /**
   * Factory's watch on `number`/`url` from `startedAt`, ended at log position `at`, first command
   * at `firstAt`, as its release found. Taken in any status, so a cancelled delivery knows which
   * wakes its watch sent even when its PR stage result was lost; `threadId` comes from the watch
   * command for the same reason.
   */
  | {
      readonly type: "watch.ended";
      readonly startedAt: string;
      readonly at: number;
      readonly firstAt: number;
      readonly number: number;
      readonly url: string;
      readonly threadId?: ThreadId;
    }
  /** The release of Factory's watch is done: it was ended, or found gone or someone else's. */
  | { readonly type: "watch.released" }
  /**
   * A pull request watch's wake, as core queued it on the thread a delivery's pull request is
   * linked to: the wake's run, what it reports, the pull request it reports on by number and URL,
   * the event-log position of the run's creation, the watch that sent it (null for the end that
   * removed it) and the position of the link update its command made.
   */
  | {
      readonly type: "pr.feedback";
      readonly kind: FactoryWakeKind;
      /**
       * Whether it carries a comment a person left, which a round answers past the follow-through
       * limit; absent counts as checks' or bots'.
       */
      readonly fromPerson?: boolean;
      /** What core summarized it reports of the pull request (`checks failed`); null when none. */
      readonly report?: string | null;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly number: number;
      readonly url: string;
      readonly sequence: number;
      readonly watchStartedAt: string | null;
      readonly linkSequence: number;
    }
  /**
   * A pull request left `open`, as core's pull request sync stored it on the thread the delivery's
   * pull request is linked to; it names that pull request by number and URL.
   */
  | {
      readonly type: "pr.merged" | "pr.closed";
      readonly number: number;
      readonly url: string;
    }
  /**
   * A `merge_pr` result: whether the host now holds the pull request merged, or only took the
   * merge in, as a merge queue does, for the watch to report.
   */
  | { readonly type: "pr.merge_requested"; readonly effectId: number; readonly merged: boolean }
  /**
   * A `merge_pr` result: the host refused the merge because the branch conflicts with its base,
   * or reported it as not mergeable, so Factory did not ask. `files` are the conflicted paths, as
   * far as Factory could read them.
   */
  | {
      readonly type: "pr.merge_conflicted";
      readonly effectId: number;
      readonly files: ReadonlyArray<string>;
    }
  /**
   * A `merge_pr` result for a delivery with a verify command: its base `branch` moved to `base`,
   * which its approved commit does not hold and which merges into it cleanly, so Factory asked the
   * host for nothing; it brings the base in and verifies again first. In a workspace, each moved
   * base, or each merged submodule's pin to move (`pins`).
   */
  | ({ readonly type: "pr.base_moved"; readonly effectId: number } & FactoryBaseRefresh)
  /** A `refresh_base` result: the base is merged in, and `headSha` is the merge commit. */
  | { readonly type: "base.refreshed"; readonly effectId: number; readonly headSha: string }
  /** A `close_out` result: the items are done and the worktree is removed, or kept. */
  | { readonly type: "closed_out"; readonly effectId: number }
  /** A merged parent's close-out finished: its approved child is done with it. */
  | { readonly type: "parent.done" }
  /** A `create_children` result: the child deliveries, in plan order. */
  | {
      readonly type: "children.created";
      readonly effectId: number;
      readonly children: ReadonlyArray<FactoryDeliveryId>;
    }
  /**
   * A `start_child` result: the child runs, or ran before. For the parent's first child, its
   * baseline, which is where the parent's branch started.
   */
  | { readonly type: "child.started"; readonly effectId: number; readonly baseline?: string }
  /** A parent's child reports that it ended approved at record. */
  | { readonly type: "child.approved"; readonly deliveryId: FactoryDeliveryId }
  /**
   * The worker could not carry out the effect; `detail` is bounded and safe to show. `unsent` says
   * the durable record shows its turn never started, so a review's allowance was not spent on it.
   */
  | {
      readonly type: "effect.failed";
      readonly effectId: number;
      readonly detail: string;
      readonly unsent?: true;
      readonly hostRefused?: FactoryHostRefusal;
      readonly credentialScope?: FactoryCredentialScope;
      /** When a merge failed because a base could not be read; see `FactoryBaseUnreadable`. */
      readonly baseUnreadableAt?: string;
    }
  /**
   * The awaited effect waits for admission (see `FactoryAdmission`): its job ended without
   * running it, and only a redispatch runs it.
   */
  | { readonly type: "admission.deferred"; readonly effectId: number }
  /** The awaited effect that waited for admission is admitted; its redispatched job runs it. */
  | { readonly type: "admission.granted"; readonly effectId: number }
  /**
   * A fresh owner review of a reviewed delivery, judged before it is stepped: these allowances
   * replace its approved ones under the new receipt, and what it used so far stays counted.
   */
  | {
      readonly type: "reviewed.amended";
      readonly receiptId: FactoryReviewedExecution["receiptId"];
      readonly reviewVersion: number;
      readonly allowances: FactoryReviewedAllowances;
    }
  /**
   * A fresh owner review of the whole of a reviewed delivery at rest, judged before it is stepped:
   * it runs on this from now on, under its receipt, and what it used so far stays counted.
   */
  | {
      readonly type: "reviewed.rebound";
      readonly execution: FactoryReviewedExecution;
      /** The review's confirmation resumes this delivery once; see `reviewResumeOwed`. */
      readonly owesResume: boolean;
    }
  /**
   * An automatic turn of a reviewed delivery could not run as reviewed, so it did not run. Taken
   * while the delivery waits on its pull request, where nothing else would show it.
   */
  | { readonly type: "reviewed.refused"; readonly detail: string };

/**
 * A push the forge refused because its credential lacks a token scope: the scope, the file that
 * needs it when the forge named one, and the command that adds it (see `git/credentialScope.ts`).
 * A resume checks the scope first and stays blocked while it is still missing.
 */
export interface FactoryCredentialScope {
  readonly host: string;
  readonly scope: string;
  readonly file?: string;
  readonly command: string;
}

/**
 * The mode a provider's host policy refused and what it could run instead. The block's `detail` is
 * cut to a sentence for the delivery's reason, so this keeps what the owner chooses among.
 */
export interface FactoryHostRefusal {
  readonly runtimeMode: RuntimeMode;
  readonly provider: string;
  readonly driver: string;
  readonly detail?: string;
  readonly choose: "resume" | "thread" | "automatic_turn" | "review" | "before_review";
  readonly alternatives: ReadonlyArray<RuntimeMode>;
  /** The thread whose turn it refused; a launch's has none yet. */
  readonly threadId?: ThreadId;
}

/** The events the reactor observes on a thread; they name the thread, not the delivery. */
export type FactoryThreadEvent = Extract<
  FactoryEvent,
  { readonly type: "run.finished" | "run.continued" | "run.limited" | "thread.deleted" }
>;

/** A run's usage limit: when it resets, and the provider instance and model that hit it. */
export interface FactoryUsageLimit {
  readonly resetAt: string;
  readonly instanceId: string;
  readonly model: string;
}

export type FactoryBlock =
  /** The awaited run ended without completing. */
  | {
      readonly reason: "run_ended";
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly runStatus: Exclude<FactoryTerminalRunStatus, "completed">;
    }
  | { readonly reason: "thread_deleted"; readonly threadId: ThreadId }
  | {
      readonly reason: "effect_failed";
      readonly effect: FactoryEffect;
      readonly detail: string;
      readonly hostRefused?: FactoryHostRefusal;
      /** Reported to clients as `credential_scope`; Resume pushes again only once it is held. */
      readonly credentialScope?: FactoryCredentialScope;
      readonly baseUnreadable?: FactoryBaseUnreadable;
    }
  | { readonly reason: "unsettled"; readonly problems: ReadonlyArray<string> }
  /**
   * The command ran and failed or timed out with no fix round left, or in a parent's integrate,
   * which has none; its receipt is the last in `receipts`.
   */
  | { readonly reason: "verify_failed" }
  /** The stage failed exactly as it failed before on this task: same failure, same tree. */
  | { readonly reason: "repeated_failure"; readonly stage: FactoryRepairedStage }
  | { readonly reason: "receipt_refused"; readonly refusals: ReadonlyArray<FactoryReceiptRefusal> }
  /** The pipeline reached a stage kind this server cannot run. */
  | { readonly reason: "unsupported_stage"; readonly stage: FactoryStageName }
  /**
   * The round's accepted review blocks the commit with no review round left, or a parent's
   * integrate review blocks its branch, which has none; its full text is in its evidence.
   */
  | { readonly reason: "review_changes_required"; readonly summary: FactoryReviewSummary }
  /**
   * A review refused the author's report that the item is already done for the second time; the
   * summary is that review's.
   */
  | { readonly reason: "done_refused"; readonly summary: FactoryReviewSummary }
  /**
   * Only the owner can go on: the author asked, the reviewer's unmet criteria are the owner's, or
   * the reviewer and the author's unchanged repair disagree (`disagreement`). A reply in `threadId`
   * answers and resumes it, as Resume does with the item's comments; a disagreement resumed with
   * no answer resumes as `repeated_failure` does.
   */
  | {
      readonly reason: "owner_decision";
      readonly role: FactoryOwnerAsker;
      readonly threadId: ThreadId;
      readonly questions: ReadonlyArray<string>;
      readonly disagreement?: true;
    }
  /** A review was submitted after HEAD moved from the verified receipt or the tree got dirty. */
  | { readonly reason: "code_changed"; readonly changes: ReadonlyArray<FactoryReceiptRefusal> }
  /**
   * The plan or review submission after the one corrected retry was invalid too; these are its
   * problems.
   */
  | { readonly reason: "invalid_submission"; readonly problems: ReadonlyArray<string> }
  /** The round's accepted plan has no tasks: planning ended with the planner's note, if any. */
  | { readonly reason: "plan_empty"; readonly note: string | null }
  /** Core's watch of the open pull request ended, so its feedback no longer reaches Factory. */
  | { readonly reason: "watch_ended" }
  /**
   * Feedback from checks or bots came after the delivery ran `rounds` follow-through rounds, its
   * limit; `report` is what the latest reported. A person's comment still starts a round.
   */
  | {
      readonly reason: "follow_through_exhausted";
      readonly rounds: number;
      readonly report: string | null;
    }
  /**
   * A reviewed delivery spent a count its owner approved, across every stop, resume and restart:
   * `problems` are a fix-commit turn's settle problems; a round's failure is its last receipt or
   * review.
   */
  | {
      readonly reason: "allowance_exhausted";
      readonly allowance: FactoryReviewedAllowance;
      readonly used: number;
      readonly approved: number;
      readonly problems: ReadonlyArray<string>;
    }
  /** See the `reviewed.refused` event; `detail` is fixed text. */
  | { readonly reason: "reviewed_refused"; readonly detail: string }
  /**
   * The pull request's branch conflicts with its base, and the follow-through rounds that resolve
   * conflicts are spent; `files` are the conflicted paths Factory could read.
   */
  | { readonly reason: "merge_conflict"; readonly files: ReadonlyArray<string> }
  /**
   * In a workspace of several repositories, a pull request closed without merging while another
   * had merged: the work is part landed, which only its owner can settle.
   */
  | {
      readonly reason: "pull_request_closed";
      readonly merged: ReadonlyArray<FactoryNamedPullRequest>;
      readonly closed: ReadonlyArray<FactoryNamedPullRequest>;
    }
  /** At record, the worktree no longer held the verified, reviewed commit on a clean tree. */
  | {
      readonly reason: "record_mismatch";
      readonly expected: FactoryCommit;
      readonly actual: FactoryCommit & { readonly clean: boolean };
      readonly differences: ReadonlyArray<FactoryRecordDifference>;
      /** In a workspace of several repositories, each one that moved, by its name there. */
      readonly repositories?: ReadonlyArray<string>;
    };

/** How many repair rounds of each kind a task may spend. */
export interface FactoryRoundLimits {
  readonly maxFixRounds: number;
  readonly maxReviewRounds: number;
  /**
   * The follow-through rounds that checks' and bots' feedback may start on the open pull request
   * before it blocks; `FOLLOW_THROUGH_ROUNDS` when absent, as for a reviewed delivery.
   */
  readonly maxFollowThroughRounds?: number;
}

/** The follow-through rounds a delivery stored or reviewed without its own limit may run. */
export const FOLLOW_THROUGH_ROUNDS = 3;

/** How a host words a merge it refuses because the branch conflicts with its base. */
export const MERGE_CONFLICT_TEXT = /merge conflict|not mergeable/i;

/**
 * Whether the delivery blocked on a merge its branch's conflicts refused: its conflict rounds
 * spent, or a merge refused for conflicts before Factory ran conflict rounds, which a resume
 * answers with one rather than the same refusal.
 */
export const blockedOnConflict = (delivery: FactoryDeliveryState) => {
  const { block } = delivery;
  return (
    block?.reason === "merge_conflict" ||
    // A workspace's merge block quotes each host's reason, whose words are no conflict round's.
    (block?.reason === "effect_failed" &&
      block.effect.type === "merge_pr" &&
      workspacePullRequests(delivery).length === 0 &&
      MERGE_CONFLICT_TEXT.test(block.detail))
  );
};

/** A count a review approves for a delivery as a whole. */
export type FactoryReviewedAllowance = "fix" | "review" | "fix_commit";

export type FactoryReviewedAllowances = Pick<
  FactoryReviewedExecution["limits"],
  "maxFixRounds" | "maxReviewRounds" | "maxFixCommitTurns"
>;

/** Repairable settle problems a delivery answers with a mechanical turn, unless reviewed for more. */
export const FIX_COMMIT_TURNS = 1;

/**
 * The project settings' default limits, for a delivery stored without its own. A literal, since
 * the engine imports only types; `engine.repair.test.ts` holds it to the settings schema's.
 */
export const defaultRoundLimits: FactoryRoundLimits = { maxFixRounds: 2, maxReviewRounds: 2 };

/**
 * A single item is its delivery's one task. A parent first plans its tasks, which wait at the
 * plan gate for the owner's approval; each approved task becomes a child, which runs like a single
 * item on the parent's branch and worktree but ends approved at record, since the parent's one
 * pull request carries its work.
 */
export type FactoryDeliveryKind = "single" | "parent" | "child";

export interface FactoryDeliveryState {
  readonly kind: FactoryDeliveryKind;
  readonly status: FactoryDeliveryStatus;
  /** Null until the delivery starts; afterwards the current (or last) stage. */
  readonly stage: FactoryStageName | null;
  readonly branch: string;
  readonly baseRef: string;
  /** Recorded by the first thread launch, or set at creation to share a worktree. */
  readonly worktreePath: string | null;
  /**
   * Settle checks require it to be an ancestor of HEAD and judge only commits after it. Set once:
   * HEAD before a single item's first author turn, where a parent's planner launch made its branch
   * (older parents: the start of a child it takes), or a child's, assigned by its parent.
   */
  readonly baseline: string | null;
  /**
   * A delivery in a project of several repositories: each repository its one workspace holds, in
   * the order core plans them. Absent for a delivery of a single repository.
   */
  readonly repositories?: ReadonlyArray<FactoryDeliveryRepository>;
  /**
   * With `repositories`, the project's `repositoryMergeOrder` as the delivery started, which its
   * merges keep (see `workspaceMergeOrder`); absent for a single repository.
   */
  readonly mergeOrder?: ReadonlyArray<string>;
  /**
   * With `repositories`, each submodule checked out in the workspace that the PR stage published,
   * with its pull request; absent until one is.
   */
  readonly submodules?: ReadonlyArray<FactoryDeliverySubmodule>;
  /** The latest thread of each role. */
  readonly threads: Partial<Readonly<Record<FactoryRole, ThreadId>>>;
  /**
   * The current task's author launch, recorded when it is issued. Its thread and checkout derive
   * from its id, so a launch whose result was lost can be found again, whatever happened after.
   */
  readonly authorLaunch: FactoryLaunchEffect | null;
  /** A parent's planner launch, recorded when it is issued, for the reason `authorLaunch` is. */
  readonly plannerLaunch: FactoryLaunchEffect | null;
  readonly awaiting: FactoryAwaiting | null;
  /**
   * Fix-commit turns spent on the current task's settle problems since it started, or for an
   * unreviewed delivery since it last resumed.
   */
  readonly fixCommitTurns: number;
  /** Effects issued so far; the next effect's id is one more. */
  readonly effectsIssued: number;
  readonly receipts: ReadonlyArray<FactoryVerifyReceipt>;
  /** The current (or last) review round, from 1; 0 before the first review. */
  readonly reviewRound: number;
  /**
   * Invalid submissions in the current plan or review round; the first earns one corrected retry.
   */
  readonly invalidSubmissions: number;
  /** Accepted reviews, oldest first; at most one per round. */
  readonly reviews: ReadonlyArray<FactoryAcceptedReview>;
  /** The project's limits when the delivery started, so a settings change never moves a loop. */
  readonly limits: FactoryRoundLimits;
  /** The task's risk; a single item's is normal. Turns of a high-risk task escalate effort. */
  readonly risk: FactoryTaskRisk;
  /**
   * The broadest runtime mode the delivery's threads launch with, set by whoever started it: each
   * launch takes the narrower of this and the project's default at that moment. Absent when the
   * start set none; its threads then launch with the project's default.
   */
  readonly runtimeModeCeiling?: RuntimeMode;
  /**
   * What its owner reviewed for this delivery, which every effect runs on instead of the project's
   * settings. A ceiling and never a grant: revocation and stricter policy still stop it. Absent
   * from a delivery started without a review, which reads the settings as each step runs.
   */
  readonly reviewedExecution?: FactoryReviewedExecution;
  /**
   * The receipts earlier reviews of this delivery stood under, oldest first, which can never
   * authorize anything again. Absent until a fresh review replaces the first.
   */
  readonly supersededReceipts?: ReadonlyArray<FactoryReviewedExecution["receiptId"]>;
  /**
   * The receipt of a fresh review that owes this delivery one resume, set in the step that rebinds
   * it and cleared by the step of its next resume, whoever asks for it. A repeat of the owner's
   * confirmation resumes only while this is set, so it finishes one a failure cut short and never
   * starts work again after a later stop or block.
   */
  readonly reviewResumeOwed?: FactoryReviewedExecution["receiptId"];
  /**
   * Repair rounds spent on the current task since it started, or for an unreviewed delivery since
   * it last resumed: fix-verify turns (`fix`), fix-review turns (`review`).
   */
  readonly rounds: { readonly fix: number; readonly review: number };
  /**
   * Failure fingerprints of the current task's failed verifies and blocking reviews since it
   * started or resumed, oldest first.
   */
  readonly fingerprints: ReadonlyArray<string>;
  /**
   * The author's latest fix-review run; the next review round reads its reply as claims. `answers`
   * is the round of the review it answers, absent on rows stored before review passes.
   */
  readonly reviewResponse: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly answers?: number;
  } | null;
  /**
   * The project's pipeline when the delivery was created, as `limits` are; a reviewed delivery
   * runs its review's instead. Absent from rows stored before pipelines (see `deliveryPipeline`).
   */
  readonly pipeline?: FactoryPipelineSettings;
  /** Which of `reviewPasses` the current review round runs, from 0; absent means 0. */
  readonly reviewPass?: number;
  /**
   * The review round whose reviewer run ended without a review and was launched once more; a
   * second such end in that round blocks. Absent until a round's run is relaunched.
   */
  readonly reviewRelaunched?: number;
  /** A parent's current (or last) plan round, from 1; 0 before planning, and for a single item. */
  readonly planRound: number;
  /**
   * The latest accepted plan, at most one per plan round. A parent waiting at `approve_plan`
   * waits on this one's tasks.
   */
  readonly plan: FactoryAcceptedPlan | null;
  /** Set once the owner approves a parent's plan, which freezes it as its tasks. */
  readonly planApproved: boolean;
  /** A parent's child deliveries in plan order, once they are created; none before. */
  readonly children: ReadonlyArray<FactoryDeliveryId>;
  /**
   * The children that reported their approval, in the order they did. A parent starts the first
   * of its children not among them, one at a time.
   */
  readonly approvedChildren: ReadonlyArray<FactoryDeliveryId>;
  /** Set once the PR stage has opened the delivery's pull request. */
  readonly pullRequest: FactoryOpenedPullRequest | null;
  /**
   * A parent's: the thread its PR stage linked its pull request to, its last child's author's,
   * where feedback wakes and follow-through turns go. Absent until the PR stage reports it or a
   * cancel's release finds it, for single items and children, and for parents stored before it
   * existed.
   */
  readonly pullRequestThread?: ThreadId;
  /**
   * Set once the PR stage has started a watch on the pull request; absent before, for children,
   * and for deliveries whose pull request opened before follow-through rounds existed, whose
   * feedback nothing adopts.
   */
  readonly followThrough?: FactoryFollowThrough;
  /**
   * Set by a cancel while the watch a Factory watch command started may still be on, to wake the
   * followed thread to new work: the worker ends it and takes the wakes it sent, then clears this;
   * the boot sweep finishes it when a stop came first.
   */
  readonly releaseWatch?: true;
  /**
   * Set by the owner's merge from the item's card: the close-out of this delivery's merged pull
   * request sets its own item done instead of holding it for the owner to mark.
   */
  readonly closeItemOnMerge?: true;
  /**
   * Set while the effect the delivery awaits waits for admission (see `FactoryAdmission`): no job
   * runs it until a redispatch, which clears this first. It names only the awaited effect, so it
   * goes once the delivery awaits anything else, as when it issues another effect or is
   * cancelled. Absent from rows stored before admission existed.
   */
  readonly admissionWait?: { readonly effectId: number };
  /**
   * What the latest author launch noted for its owner without blocking, such as a push its
   * credential will be refused (see `git/credentialScope.ts`). Absent when it noted nothing.
   */
  readonly note?: string;
  /**
   * Set while the awaited run failed on its usage limit, until core's recovery or the owner's
   * choice of another model continues it (see `waitsOnLimit`). Absent from older rows.
   */
  readonly limitWait?: FactoryUsageLimit & { readonly runId: RunId };
  /**
   * Set from Factory's own try of a merge blocked on an unreadable base until that merge resolves
   * or the delivery blocks: how many such tries ran, this one included.
   */
  readonly baseRetries?: number;
  /**
   * Set while a `refresh` round brings the base tip `base` of `branch` into an approved commit and
   * verifies it, until the merge commit is approved or the round fails. The review passed the
   * delivery's own change, so record approves that merge commit without a new review. A round of
   * `pins` commits each new pin instead, and holds no review only while every pin is `reviewed`.
   */
  readonly refresh?: FactoryBaseRefresh;
  /**
   * Set while the author's report that the item is already done stands: from the run that made it
   * until a repair turn. Its verify and review judge the untouched branch, and a passing review
   * ends the delivery done without a pull request.
   */
  readonly doneClaim?: FactoryDoneClaim;
  /** Reviews that refused such a report since the delivery started or last resumed. */
  readonly doneRefusals?: number;
  /** Set while the author's current run asked its owner questions (`factory_ask_owner`). */
  readonly ownerQuestions?: FactoryOwnerQuestions;
  /** Set by the resume that answered an `owner_decision` block, until a review is accepted. */
  readonly ownerAnswer?: FactoryOwnerAnswer;
  /** Set while the delivery is blocked. */
  readonly block: FactoryBlock | null;
  /**
   * Set while the delivery is stopped, and kept when a resume blocks it before it moved on: the
   * stage it would have begun when it stopped, where a resume picks up. Null for deliveries a
   * server stopped before checkpoints were recorded.
   */
  readonly checkpoint: FactoryStageName | null;
}

/**
 * Whether the delivery runs its stages: `running`, or `stopping`, which the owner asked to stop
 * after its step. A stopping delivery takes every event a running one does and stops only where it
 * would begin its next stage.
 */
export const runsStages = (delivery: FactoryDeliveryState) =>
  delivery.status === "running" || delivery.status === "stopping";

/** The usage limit the delivery waits on, while its awaited run is the one that hit it. */
export const waitsOnLimit = (delivery: FactoryDeliveryState) =>
  runsStages(delivery) &&
  delivery.awaiting?.type === "run" &&
  delivery.limitWait?.runId === delivery.awaiting.runId
    ? delivery.limitWait
    : undefined;

/**
 * Whether the server moves the delivery on by itself: running stages, approved, opening its pull
 * request, closing out a merge. Otherwise it waits on its owner or pull request, so no worker
 * result is coming for an effect it names. An approved child has nothing left to run.
 */
export const isProceeding = (delivery: FactoryDeliveryState) =>
  runsStages(delivery) ||
  (delivery.status === "approved" && delivery.kind !== "child") ||
  (delivery.status === "pr_open" && delivery.awaiting !== null);

/**
 * Whether anything of the delivery is under way now, as a client reads it. Narrower than
 * `isProceeding`, which says where the server would move it: a delivery approved before the PR
 * stage existed reads as proceeding there, though it awaits nothing and nothing opens its pull
 * request.
 */
export const isAdvancing = (delivery: FactoryDeliveryState) =>
  isProceeding(delivery) && delivery.awaiting !== null;

/** Done and cancelled deliveries never change again. */
export const isTerminal = (delivery: FactoryDeliveryState) =>
  delivery.status === "done" || delivery.status === "cancelled";

/** The result of one engine step: the new state and the effects to carry out, in order. */
export interface FactoryAdvance {
  readonly delivery: FactoryDeliveryState;
  readonly effects: ReadonlyArray<FactoryEffect>;
}

/** Issues one effect: numbers it and makes the delivery await its result. */
export const issue = (
  delivery: FactoryDeliveryState,
  request: FactoryEffectRequest,
): FactoryAdvance => {
  const effect = { ...request, id: delivery.effectsIssued + 1 };
  return {
    delivery: { ...delivery, effectsIssued: effect.id, awaiting: { type: "effect", effect } },
    effects: [effect],
  };
};

/** Blocks the delivery for `block`: it awaits nothing until its owner acts. */
export const blocked = (
  { baseRetries: _, ...delivery }: FactoryDeliveryState,
  block: FactoryBlock,
): FactoryAdvance => ({
  delivery: { ...delivery, status: "blocked", awaiting: null, block },
  effects: [],
});

/**
 * A merge that failed because a base could not be read, told apart by its error's tag: when it
 * failed, and how many of Factory's own tries came before it.
 */
export interface FactoryBaseUnreadable {
  readonly at: string;
  readonly tries: number;
}

/** How long after each such block Factory tries the merge again by itself, in order. */
const BASE_RETRY_DELAYS_MS = [5, 15, 30].map((minutes) => minutes * 60_000);

/**
 * The failed merge effect Factory tries again by itself now: the delivery is blocked on a merge
 * whose base could not be read, a try is left and its wait is over. Undefined otherwise.
 */
export const baseRetryDue = (delivery: FactoryDeliveryState, nowMs: number) => {
  const { block } = delivery;
  if (delivery.status !== "blocked" || block?.reason !== "effect_failed") return undefined;
  const { baseUnreadable } = block;
  if (block.effect.type !== "merge_pr" || baseUnreadable === undefined) return undefined;
  const delay = BASE_RETRY_DELAYS_MS[baseUnreadable.tries];
  if (delay === undefined || nowMs < Date.parse(baseUnreadable.at) + delay) return undefined;
  return block.effect.id;
};

/** One repository of a delivery in a project of several (see `FactoryDeliveryState.repositories`). */
export interface FactoryDeliveryRepository {
  /** The repository's own checkout, which the workspace holds a worktree of. */
  readonly path: string;
  /** Where its branch starts, by the rule a single repository's `baseRef` follows. */
  readonly baseRef: string;
  /** The commit its worktree's branch started at; absent until that worktree exists. */
  readonly baseline?: string;
  /** Its name in the workspace, `/`-separated (see `workspaceRepositoryName`); set by the PR stage. */
  readonly name?: string;
  /** The pull request the PR stage opened in it, recorded as it opens; absent for one unchanged. */
  readonly pullRequest?: FactoryOpenedPullRequest;
}

/**
 * A submodule checked out in a delivery's workspace that its PR stage published to its own remote
 * (see `FactoryDeliveryState.submodules`).
 */
export interface FactoryDeliverySubmodule {
  /** Its name in the workspace, `/`-separated (see `FactoryWorkspaceCheckout`). */
  readonly name: string;
  /** The name of the repository, or submodule, that pins it. */
  readonly submoduleOf: string;
  /** The pull request the PR stage opened in it. */
  readonly pullRequest?: FactoryOpenedPullRequest;
  /** The branch that pull request targets, as its host reported it. */
  readonly baseBranch?: string;
}

export const queuedDeliveryState = (input: {
  /** Single when absent. */
  readonly kind?: FactoryDeliveryKind;
  readonly branch: string;
  readonly baseRef: string;
  readonly worktreePath?: string;
  /** Each repository of a project of several, with its base; absent for a single repository. */
  readonly repositories?: ReadonlyArray<{ readonly path: string; readonly baseRef: string }>;
  /** With `repositories`, the project's merge order; empty when absent. */
  readonly mergeOrder?: ReadonlyArray<string>;
  /** The project's limits; the settings defaults when absent. */
  readonly limits?: FactoryRoundLimits;
  readonly risk?: FactoryTaskRisk;
  readonly runtimeModeCeiling?: RuntimeMode;
  readonly reviewedExecution?: FactoryReviewedExecution;
  readonly pipeline?: FactoryPipelineSettings;
}): FactoryDeliveryState => ({
  kind: input.kind ?? "single",
  status: "queued",
  stage: null,
  branch: input.branch,
  baseRef: input.baseRef,
  worktreePath: input.worktreePath ?? null,
  baseline: null,
  ...(input.repositories === undefined
    ? {}
    : {
        repositories: input.repositories.map(({ path, baseRef }) => ({ path, baseRef })),
        mergeOrder: [...(input.mergeOrder ?? [])],
      }),
  threads: {},
  authorLaunch: null,
  plannerLaunch: null,
  awaiting: null,
  fixCommitTurns: 0,
  effectsIssued: 0,
  receipts: [],
  reviewRound: 0,
  invalidSubmissions: 0,
  reviews: [],
  limits: input.limits ?? defaultRoundLimits,
  risk: input.risk ?? "normal",
  ...(input.runtimeModeCeiling === undefined
    ? {}
    : { runtimeModeCeiling: input.runtimeModeCeiling }),
  ...(input.reviewedExecution === undefined ? {} : { reviewedExecution: input.reviewedExecution }),
  ...(input.pipeline === undefined ? {} : { pipeline: input.pipeline }),
  rounds: { fix: 0, review: 0 },
  fingerprints: [],
  reviewResponse: null,
  planRound: 0,
  plan: null,
  planApproved: false,
  children: [],
  approvedChildren: [],
  pullRequest: null,
  block: null,
  checkpoint: null,
});

/**
 * The author launch a delivery issued but never recorded. Its result may be lost though it ran;
 * launches derive their ids from the effect's, so reissuing replays one that went through rather
 * than starting a second author. Rows from before launches were recorded name it only in their
 * block.
 */
export const unrecordedAuthorLaunch = (
  delivery: FactoryDeliveryState,
): FactoryLaunchEffect | undefined => {
  if (delivery.threads.author !== undefined) return undefined;
  if (delivery.authorLaunch !== null) return delivery.authorLaunch;
  const { block } = delivery;
  return block?.reason === "effect_failed" &&
    block.effect.type === "launch_thread" &&
    block.effect.role === "author"
    ? block.effect
    : undefined;
};

/**
 * A parent's planner launch that it issued but never recorded; see `unrecordedAuthorLaunch`.
 * Planner launches were recorded from the first parent delivery on, so no block names one alone.
 */
export const unrecordedPlannerLaunch = (
  delivery: FactoryDeliveryState,
): FactoryLaunchEffect | undefined =>
  delivery.threads.planner === undefined ? (delivery.plannerLaunch ?? undefined) : undefined;

/** The accepted plan of the current plan round, once there is one. */
export const acceptedPlan = (delivery: FactoryDeliveryState) => {
  const { plan } = delivery;
  return plan !== null && plan.round === delivery.planRound ? plan : undefined;
};

/**
 * The plan a parent waits on at the plan gate for its owner: the current round's accepted plan,
 * which has tasks, from its planner thread. Undefined for a delivery in any other state, which
 * takes no plan action.
 */
export const planAtGate = (delivery: FactoryDeliveryState) => {
  if (delivery.status !== "waiting" || delivery.stage !== "approve_plan") return undefined;
  const plan = acceptedPlan(delivery);
  return plan !== undefined && plan.tasks.length > 0 && delivery.threads.planner !== undefined
    ? plan
    : undefined;
};

/** The first of a parent's children that has not reported its approval; none once every one has. */
export const nextChild = (delivery: FactoryDeliveryState) =>
  delivery.children.find((child) => !delivery.approvedChildren.includes(child));

/** The accepted review of the current round, once there is one. */
export const acceptedReview = (delivery: FactoryDeliveryState) => {
  const last = delivery.reviews.at(-1);
  return last !== undefined && last.round === delivery.reviewRound ? last : undefined;
};

/**
 * A criterion its review left to the pull request stage or the owner, with the reviewer's evidence
 * and its requirement when the reviewer stated one.
 */
export interface FactoryLeftCriterion {
  readonly criterion: number;
  readonly leftFor: "pull_request" | "owner";
  readonly requirement: string | undefined;
  readonly evidence: string;
}

/**
 * The criteria the current round's accepted reviews left to the pull request or the owner, each
 * once, as the first pass that left it stated it, in criterion order.
 */
export const leftCriteria = (
  delivery: FactoryDeliveryState,
): ReadonlyArray<FactoryLeftCriterion> => {
  const left = new Map<number, FactoryLeftCriterion>();
  for (const review of delivery.reviews) {
    if (review.round !== delivery.reviewRound) continue;
    for (const { criterion, leftFor, detail } of review.details?.criteria ?? []) {
      if (leftFor === undefined || left.has(criterion)) continue;
      const requirement = review.summary.criteria?.find(
        (stated) => stated.criterion === criterion,
      )?.requirement;
      left.set(criterion, { criterion, leftFor, requirement, evidence: detail });
    }
  }
  return [...left.values()].sort((a, b) => a.criterion - b.criterion);
};

/** What a delivery stored before pipelines runs: the built-in review alone, plans the owner approves. */
const legacyPipeline: FactoryPipelineSettings = {
  start: "owner",
  codeReview: true,
  planApproval: "owner",
  reviewers: [],
  merge: "owner",
};

/** The pipeline the delivery runs: its review's when reviewed, else the one it was created with. */
export const deliveryPipeline = (delivery: FactoryDeliveryState): FactoryPipelineSettings =>
  (delivery.reviewedExecution === undefined
    ? delivery.pipeline
    : delivery.reviewedExecution.pipeline) ?? legacyPipeline;

/**
 * A task's review passes in order: null for the built-in code review, then each project reviewer.
 * Settings refuse a pipeline with none; one that has none anyway runs the built-in review.
 */
export const reviewPasses = (
  delivery: FactoryDeliveryState,
): ReadonlyArray<FactoryReviewerSpec | null> => {
  const { codeReview, reviewers } = deliveryPipeline(delivery);
  const passes = [...(codeReview ? [null] : []), ...reviewers];
  return passes.length === 0 ? [null] : passes;
};

/** The pass of the current review round: a task's, never a parent's integrate review. */
export const currentReviewPass = (delivery: FactoryDeliveryState): FactoryReviewerSpec | null =>
  delivery.stage === "review" ? (reviewPasses(delivery)[delivery.reviewPass ?? 0] ?? null) : null;

/**
 * The accepted review the author's fix-review reply answers; none without a reply. A reply stored
 * before review passes answers the last review, as it did then.
 */
export const answeredReview = (
  delivery: FactoryDeliveryState,
): FactoryAcceptedReview | undefined => {
  const response = delivery.reviewResponse;
  if (response === null) return undefined;
  return response.answers === undefined
    ? delivery.reviews.at(-1)
    : delivery.reviews.find((review) => review.round === response.answers);
};

/**
 * The reviewer thread a later review round sends the author's reply to: the thread of the review
 * it answers. None without a reply.
 */
export const followUpReviewerThread = (delivery: FactoryDeliveryState): ThreadId | undefined =>
  delivery.reviewResponse === null
    ? undefined
    : (answeredReview(delivery)?.threadId ?? delivery.threads.reviewer);
