import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import {
  type MessageId,
  ProjectId,
  type RuntimeRequestId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { T3_PROJECT_FILE_NAME } from "@t3tools/contracts/t3ProjectFile";
import {
  TASK_FOLDER_DEFAULT_REPOSITORIES_MAX,
  type TaskFolderError,
} from "@t3tools/contracts/workspaceFolders";
import {
  factoryMainCheckCommand,
  FACTORY_REPLAN_NOTE_MAX_LENGTH,
  FACTORY_SNAPSHOT_STAGE_RUNS_MAX,
  boundedPendingActions,
  factoryCountsAgainstLimit,
  FACTORY_FINISHED_DELIVERIES_MAX,
  type FactoryCommand,
  type FactoryDeliveryBlockLog,
  type FactoryDeliveryExecution,
  factoryDeliveryItem,
  FactoryDeliveryId,
  type FactoryDeliveryItem,
  type FactoryDeliverySource,
  FactoryDeliveryStatus,
  type FactoryFinishedDelivery,
  type FactoryNotStarted,
  type FactoryQueueHolding,
  type FactoryPendingAction,
  type FactoryPendingActions,
  FactoryPlanField,
  type FactoryProjectSettings,
  FactoryReplanNote,
  type FactoryReviewedExecution,
  type FactoryStageName,
  type FactoryStageRunUsage,
  type FactoryStartFailureReason,
  FactoryTaskId,
  factoryLiftedPickOrder,
  FACTORY_NEXT_OVERLAP_CANDIDATES,
  FACTORY_NEEDS_OWNER_LABEL,
} from "@t3tools/contracts/fd/factory";
import { isOwnerDecidedRequest } from "@t3tools/shared/fd/approvals";
import {
  type WorkComment,
  type WorkHeldOutcome,
  type WorkItemId,
  workItemAtPickup,
  workItemHeld,
  type WorkItemRef,
  workItemRefString,
  type WorkItemSummary,
  type WorkListResult,
  type WorkSourceId,
  type WorkSourceKind,
} from "@t3tools/contracts/fd/work-management";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { exceededDispatchModeLimit } from "../../orchestration-v2/DispatchModeLimit.ts";
import type * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import type * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import {
  type WorkActor,
  type WorkDomainError,
  WorkService,
  workBranchName,
} from "../work-management/index.ts";
import * as FactoryActivity from "./FactoryActivity.ts";
import {
  ownerPendingActions,
  refusedTurnPendingAction,
  requestPendingAction,
  withRefusedTurns,
} from "./pendingActions.ts";
import * as FactoryAdmission from "./FactoryAdmission.ts";
import * as FactoryBuildBehind from "./FactoryBuildBehind.ts";
import * as FactoryChanges from "./FactoryChanges.ts";
import * as FactoryPlanning from "./FactoryPlanning.ts";
import * as FactoryReview from "./FactoryReview.ts";
import * as FactorySettings from "./FactorySettings.ts";
import { isOwnerClientMessage } from "./FactoryOwnership.ts";
import * as FactoryThreadEffects from "./FactoryThreadEffects.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import { type FactoryBranchUnavailableError, freshBranchName } from "./git/freshBranch.ts";
import { FactoryForgeScopes } from "./git/credentialScope.ts";
import { hasNoCommit } from "./git/headCommit.ts";
import { FactoryRemoteMissingError, hasNoRemote } from "./git/remote.ts";
import {
  makeItemWorkBaseRef,
  type ParentBranchError,
  type ProjectStartBaseError,
} from "./git/startBase.ts";
import { makeDeliveryCheckouts, readDeliveryWorkspace } from "./git/deliveryWorkspace.ts";
import { restoreWorkspace } from "./git/restoreWorkspace.ts";
import { readSettle } from "./git/settleCheck.ts";
import { readWorktreeState } from "./git/worktreeState.ts";
import { readChangedPaths } from "./git/changedPaths.ts";
import { namedPathCandidates, orderAvoidingOverlap } from "./overlap.ts";
import { blockedAtVerify } from "./snapshot.ts";
import { boundBlockLog, readLogTail } from "./verify/logTail.ts";
import { FactoryStoreError } from "./persistence/errors.ts";
import { limitWaitOverdue } from "./usageLimit.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import type { StoredMainCheck } from "./persistence/FactorySettingsStore.ts";
import * as FactoryBranchStore from "./persistence/FactoryBranchStore.ts";
import * as FactoryStageRunStore from "./persistence/FactoryStageRunStore.ts";
import * as FactoryTaskStore from "./persistence/FactoryTaskStore.ts";
import {
  acceptedPlan,
  acceptedReview,
  baseRetryDue,
  type FactoryAcceptedPlan,
  type FactoryAcceptedReview,
  type FactoryBlock,
  type FactoryDeliveryKind,
  type FactoryDoneReport,
  deliveryPullRequests,
  type FactoryEvent,
  type FactoryLaunchEffect,
  type FactoryResumeCheck,
  type FactorySettleResult,
  type FactoryReviewedAllowances,
  followUpReviewerThread,
  isTerminal,
  planAtGate,
  queuedDeliveryState,
  runsStages,
  unrecordedAuthorLaunch,
  unrecordedPlannerLaunch,
  waitsOnLimit,
} from "./pipeline/state.ts";
import { uncreatableTasks } from "./plan/childItem.ts";
import { validatePlanEdit } from "./plan/edit.ts";
import {
  FactoryReviewedAmendmentRefusedError,
  FactoryReviewedExecutionInvalidError,
  isFactoryReviewedExecutionInvalid,
  isFactoryReviewedExecutionRefusedError,
  FactoryReviewedRebindRefusedError,
  parseReviewedExecution,
  sameReviewedExecution,
} from "./reviewedExecution.ts";

const FactoryReceiptRefusal = Schema.Literals(["head_changed", "tree_dirty"]);

/** A review submission refused before it was judged: nothing was recorded. */
export class FactoryReviewRefusedError extends Schema.TaggedError<FactoryReviewRefusedError>()(
  "FactoryReviewRefusedError",
  {
    threadId: ThreadId,
    /**
     * `not_reviewer`: no active delivery has this thread as its reviewer. `review_not_active`:
     * its delivery is not running the review or integrate stage, or not this thread's run (in
     * integrate, not the run the thread is live in). `already_accepted`: this round's review is
     * already accepted.
     */
    reason: Schema.Literals(["not_reviewer", "review_not_active", "already_accepted"]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_reviewer":
        return `Thread ${this.threadId} is not the reviewer of an active Factory delivery.`;
      case "review_not_active":
        return `The Factory review of thread ${this.threadId} is not waiting for a submission.`;
      case "already_accepted":
        return `Factory already accepted this round's review from thread ${this.threadId}.`;
    }
  }
}

/** The submitted review is invalid. The first is the reviewer's to correct; a second blocks. */
export class FactoryReviewInvalidError extends Schema.TaggedError<FactoryReviewInvalidError>()(
  "FactoryReviewInvalidError",
  {
    deliveryId: FactoryDeliveryId,
    /** Bounded descriptions of what to correct. */
    problems: Schema.Array(Schema.String),
    /** The delivery blocked on this submission: no further one is taken. */
    blocked: Schema.Boolean,
  },
) {
  override get message(): string {
    const problems = this.problems.join(" ");
    return this.blocked
      ? `The review is invalid again, so Factory blocked the delivery: ${problems}`
      : `The review is invalid. Correct these problems and submit the whole review again: ${problems}`;
  }
}

/** The worktree no longer holds the verified commit, clean; the delivery blocked. */
export class FactoryReviewCodeChangedError extends Schema.TaggedError<FactoryReviewCodeChangedError>()(
  "FactoryReviewCodeChangedError",
  { deliveryId: FactoryDeliveryId, changes: Schema.Array(FactoryReceiptRefusal) },
) {
  override get message(): string {
    return `The code changed during review (${this.changes.join(", ")}), so Factory blocked the delivery.`;
  }
}

/** Why a review submission was not accepted. Refusals and judging failures record nothing. */
type FactorySubmitReviewError =
  | FactoryReviewRefusedError
  | FactoryReviewInvalidError
  | FactoryReviewCodeChangedError
  | FactoryReview.FactoryReviewJudgeError
  | ProjectionStore.ProjectionStoreV2Error
  | FactoryStoreError;

/** A plan submission refused before it was judged: nothing was recorded. */
export class FactoryPlanRefusedError extends Schema.TaggedError<FactoryPlanRefusedError>()(
  "FactoryPlanRefusedError",
  {
    threadId: ThreadId,
    /**
     * `not_planner`: no active delivery has this thread as its planner. `plan_not_active`: its
     * delivery is not running the plan stage, or awaits a run of the thread other than the one
     * the thread is live in. `already_accepted`: this plan round's plan is already accepted.
     */
    reason: Schema.Literals(["not_planner", "plan_not_active", "already_accepted"]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_planner":
        return `Thread ${this.threadId} is not the planner of an active Factory delivery.`;
      case "plan_not_active":
        return `The Factory plan of thread ${this.threadId} is not waiting for a submission.`;
      case "already_accepted":
        return `Factory already accepted this round's plan from thread ${this.threadId}.`;
    }
  }
}

/** Factory did not take an author's questions for its owner; nothing was recorded. */
export class FactoryOwnerAskRefusedError extends Schema.TaggedError<FactoryOwnerAskRefusedError>()(
  "FactoryOwnerAskRefusedError",
  {
    threadId: ThreadId,
    /**
     * `not_author`: no active delivery has this thread as its author. `ask_not_active`: it awaits
     * no author run of the thread, or another than the one the thread is live in.
     */
    reason: Schema.Literals(["not_author", "ask_not_active"]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_author":
        return `Thread ${this.threadId} is not the author of an active Factory delivery.`;
      case "ask_not_active":
        return `The Factory delivery of thread ${this.threadId} is not waiting on this author turn.`;
    }
  }
}

/** Factory did not take an author's report that its item is already done; nothing was recorded. */
export class FactoryDoneRefusedError extends Schema.TaggedError<FactoryDoneRefusedError>()(
  "FactoryDoneRefusedError",
  {
    threadId: ThreadId,
    /**
     * `not_author`: no active delivery has this thread as its author. `done_not_offered`: its
     * delivery is a parent's child, or already opened a pull request. `done_not_active`: it awaits
     * no author run of the thread, or another than the one the thread is live in.
     * `branch_changed`: the branch is no longer the untouched base.
     */
    reason: Schema.Literals([
      "not_author",
      "done_not_offered",
      "done_not_active",
      "branch_changed",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_author":
        return `Thread ${this.threadId} is not the author of an active Factory delivery.`;
      case "done_not_offered":
        return "This delivery cannot end as already done: its work belongs to a planned parent, or to a pull request already open. Do the work instead.";
      case "done_not_active":
        return `The Factory delivery of thread ${this.threadId} is not waiting on this author turn.`;
      case "branch_changed":
        return "The branch has changes since the base: report the item already done only with nothing committed or changed. Do the work instead, or undo your own uncommitted changes and report again.";
    }
  }
}

/** The submitted plan is invalid. The first is the planner's to correct; a second blocks. */
export class FactoryPlanInvalidError extends Schema.TaggedError<FactoryPlanInvalidError>()(
  "FactoryPlanInvalidError",
  {
    deliveryId: FactoryDeliveryId,
    /** Bounded descriptions of what to correct. */
    problems: Schema.Array(Schema.String),
    /** The delivery blocked on this submission: no further one is taken. */
    blocked: Schema.Boolean,
  },
) {
  override get message(): string {
    const problems = this.problems.join(" ");
    return this.blocked
      ? `The plan is invalid again, so Factory blocked the delivery: ${problems}`
      : `The plan is invalid. Correct these problems and submit the whole plan again: ${problems}`;
  }
}

/** Why a plan submission was not accepted. Refusals and judging failures record nothing. */
type FactorySubmitPlanError =
  | FactoryPlanRefusedError
  | FactoryPlanInvalidError
  | FactoryPlanning.FactoryPlanJudgeError
  | ProjectionStore.ProjectionStoreV2Error
  | FactoryStoreError;

/** What a refused parent start says, wherever it is asked for. */
const FACTORY_PARENT_RETIRED_TEXT =
  "Factory no longer starts a parent delivery. Split the item with Break down in Work, then deliver the items you create.";

/** Factory starts no new parent; one stored before keeps going. Nothing was written. */
export class FactoryParentRetiredError extends Schema.TaggedError<FactoryParentRetiredError>()(
  "FactoryParentRetiredError",
  {},
) {
  override get message(): string {
    return FACTORY_PARENT_RETIRED_TEXT;
  }
}

/**
 * Off in the server. Tests that need a stored parent, planned and gated as before, turn it on
 * until the planner itself is removed.
 */
export const ParentStartsForTests = Context.Reference<boolean>(
  "t3/fd/factory/ParentStartsForTests",
  { defaultValue: () => false },
);

/**
 * A project of several repositories tracks more than a workspace holds by default, so its
 * delivery's workspace would hold none of them. Nothing was written.
 */
export class FactoryTooManyRepositoriesError extends Schema.TaggedError<FactoryTooManyRepositoriesError>()(
  "FactoryTooManyRepositoriesError",
  { count: Schema.Number, max: Schema.Number },
) {
  override get message(): string {
    return `Nothing started: the project holds ${this.count} repositories, more than the ${this.max} one delivery's workspace holds by default. List those to leave out under "ignoreRepositories" in the project's ${T3_PROJECT_FILE_NAME}.`;
  }
}

/**
 * A repository of a project of several cannot start a delivery: it has no commit to branch from,
 * or no remote for its pull request. `repository` is its folder, from the project's. Nothing was
 * written.
 */
export class FactoryRepositoryUnreadyError extends Schema.TaggedError<FactoryRepositoryUnreadyError>()(
  "FactoryRepositoryUnreadyError",
  { repository: Schema.String, reason: Schema.Literals(["no_commit", "no_remote"]) },
) {
  override get message(): string {
    return this.reason === "no_commit"
      ? `Nothing started: the project's repository ${this.repository} has no commit yet, so a delivery has nothing to start it from. Commit to it, then deliver again.`
      : `Nothing started: the project's repository ${this.repository} has no Git remote, and Factory needs one to open its pull request. Add one with \`git remote add origin <url>\`, push its main branch, then deliver again.`;
  }
}

/** No delivery id could be minted; nothing was written. */
export class FactoryDeliveryIdError extends Schema.TaggedError<FactoryDeliveryIdError>()(
  "FactoryDeliveryIdError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Factory could not mint a delivery id.";
  }
}

/**
 * A caller's intended delivery id already names a delivery of another item, kind, ceiling or
 * review; nothing was written.
 */
export class FactoryDeliveryIdConflictError extends Schema.TaggedError<FactoryDeliveryIdConflictError>()(
  "FactoryDeliveryIdConflictError",
  { deliveryId: FactoryDeliveryId },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} already exists for another item, kind, runtime ceiling or review.`;
  }
}

/** No delivery has this id. */
export class FactoryDeliveryNotFoundError extends Schema.TaggedError<FactoryDeliveryNotFoundError>()(
  "FactoryDeliveryNotFoundError",
  { deliveryId: FactoryDeliveryId },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} does not exist.`;
  }
}

/** Only a running delivery can stop after its step; nothing changed. */
export class FactoryStopRefusedError extends Schema.TaggedError<FactoryStopRefusedError>()(
  "FactoryStopRefusedError",
  { deliveryId: FactoryDeliveryId, status: FactoryDeliveryStatus },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} is ${this.status}; only a running delivery can stop after its step.`;
  }
}

/** Only a stopping, stopped or blocked delivery can resume; nothing changed. */
/** A review's resume that was taken already, or whose delivery ended. Nothing changed. */
class FactoryResumeNotOwedError extends Schema.TaggedError<FactoryResumeNotOwedError>()(
  "FactoryResumeNotOwedError",
  { deliveryId: FactoryDeliveryId },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} is not owed this review's resume.`;
  }
}

/**
 * The owner's choice of another model for a stage refused: `not_waiting` when the delivery's stage
 * does not wait for its model's usage limit, `unavailable` when its thread could not be continued.
 */
export class FactoryRunOnModelRefusedError extends Schema.TaggedError<FactoryRunOnModelRefusedError>()(
  "FactoryRunOnModelRefusedError",
  { deliveryId: FactoryDeliveryId, reason: Schema.Literals(["not_waiting", "unavailable"]) },
) {
  override get message(): string {
    return this.reason === "not_waiting"
      ? `Factory delivery ${this.deliveryId} is not waiting for its model's usage limit.`
      : `Factory could not continue delivery ${this.deliveryId}'s stage on another model.`;
  }
}

export class FactoryResumeRefusedError extends Schema.TaggedError<FactoryResumeRefusedError>()(
  "FactoryResumeRefusedError",
  { deliveryId: FactoryDeliveryId, status: FactoryDeliveryStatus },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} is ${this.status}; only a stopping, stopped or blocked delivery can resume.`;
  }
}

/**
 * The delivery's PR stage published a pull request and started a watch on it, but a server
 * restart lost which pull request, and its records cannot tell: a resume would publish again and
 * could open a second one. Nothing changed; a cancel still ends the delivery, keeping its work.
 */
export class FactoryPullRequestUnknownError extends Schema.TaggedError<FactoryPullRequestUnknownError>()(
  "FactoryPullRequestUnknownError",
  { deliveryId: FactoryDeliveryId },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} published a pull request a server restart lost track of, so it cannot resume.`;
  }
}

/** A done or cancelled delivery cannot be cancelled; nothing changed. */
export class FactoryCancelRefusedError extends Schema.TaggedError<FactoryCancelRefusedError>()(
  "FactoryCancelRefusedError",
  { deliveryId: FactoryDeliveryId, status: FactoryDeliveryStatus },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} is already ${this.status}, so it cannot be cancelled.`;
  }
}

/** A done, cancelled or child delivery has no merge of its own to close its item on. */
export class FactoryCloseItemOnMergeRefusedError extends Schema.TaggedError<FactoryCloseItemOnMergeRefusedError>()(
  "FactoryCloseItemOnMergeRefusedError",
  { deliveryId: FactoryDeliveryId, status: FactoryDeliveryStatus },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} is ${this.status} or a child, so its own merge cannot close its item.`;
  }
}

/** Only a delivery whose pull request is open and waits on nothing takes its owner's merge. */
export class FactoryMergeRefusedError extends Schema.TaggedError<FactoryMergeRefusedError>()(
  "FactoryMergeRefusedError",
  { deliveryId: FactoryDeliveryId, status: FactoryDeliveryStatus },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} is ${this.status} with no open pull request waiting, so Factory cannot merge it now.`;
  }
}

/**
 * Only a delivery waiting at the plan gate takes its owner's plan approval, edit, rejection or
 * replan; nothing changed.
 */
export class FactoryPlanGateRefusedError extends Schema.TaggedError<FactoryPlanGateRefusedError>()(
  "FactoryPlanGateRefusedError",
  { deliveryId: FactoryDeliveryId, status: FactoryDeliveryStatus },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} is ${this.status} and not waiting at the plan gate, so its plan cannot be approved, edited, rejected or replanned.`;
  }
}

/**
 * The parent's Markdown source would refuse these tasks' child items: longer than a Work item
 * holds, or with a title or body its files cannot store as written. Nothing of a task is cut or
 * changed to fit; nothing changed.
 */
export class FactoryChildItemUncreatableError extends Schema.TaggedError<FactoryChildItemUncreatableError>()(
  "FactoryChildItemUncreatableError",
  { deliveryId: FactoryDeliveryId, taskIds: Schema.Array(FactoryTaskId) },
) {
  override get message(): string {
    return `The parent's Work source cannot hold the child items of tasks ${this.taskIds.join(", ")} of Factory delivery ${this.deliveryId} as written.`;
  }
}

/**
 * The owner's edit of the plan at the gate fails the plan validator or changes what an edit may
 * not; nothing changed.
 */
export class FactoryPlanEditInvalidError extends Schema.TaggedError<FactoryPlanEditInvalidError>()(
  "FactoryPlanEditInvalidError",
  {
    deliveryId: FactoryDeliveryId,
    /** Bounded descriptions of what to correct. */
    problems: Schema.Array(Schema.String),
    /** The parts of the recorded plan the problems are in, for the owner's client to show. */
    fields: Schema.Array(FactoryPlanField),
  },
) {
  override get message(): string {
    return `The edited plan of Factory delivery ${this.deliveryId} is invalid: ${this.problems.join(" ")}`;
  }
}

/** A replan note is blank or longer than the contract's bound; nothing changed. */
export class FactoryReplanNoteInvalidError extends Schema.TaggedError<FactoryReplanNoteInvalidError>()(
  "FactoryReplanNoteInvalidError",
  { deliveryId: FactoryDeliveryId },
) {
  override get message(): string {
    return `A replan note for Factory delivery ${this.deliveryId} must be nonblank and at most ${FACTORY_REPLAN_NOTE_MAX_LENGTH} characters.`;
  }
}

/** Why a start was refused. Every refusal comes before the delivery's row is written. */
export type FactoryStartError =
  | WorkDomainError
  | FactoryParentRetiredError
  | FactoryTooManyRepositoriesError
  | FactoryRepositoryUnreadyError
  | FactorySettings.FactorySettingsStorageError
  | FactorySettings.FactoryVerifyCommandMissingError
  | ProjectStore.ProjectStoreV2Error
  | FactoryThreadEffects.FactoryProjectMissingError
  | FactoryThreadEffects.FactoryModelMissingError
  | ThreadLaunch.ThreadLaunchBaseRefError
  | ThreadLaunch.ThreadLaunchBranchExistsError
  | ThreadLaunch.ThreadLaunchBranchConflictError
  | ThreadLaunch.ThreadLaunchNotRepositoryError
  | ThreadLaunch.ThreadLaunchRepositoryUnusableError
  | TaskFolderError
  | FactoryBranchUnavailableError
  | FactoryRemoteMissingError
  | ProjectStartBaseError
  | ParentBranchError
  | FactoryDeliveryIdError
  | FactoryDeliveryIdConflictError
  | FactoryReviewedExecutionInvalidError
  | FactoryDeliveryStore.FactoryDeliveryActive
  | FactoryStoreError;

/**
 * A stored delivery with its newest stage attempts, as many as a snapshot carries, in the order
 * they started.
 */
/** A listing reads what its items say for at most this many deliveries, the newest. */
const LISTING_FACTS_MAX = 100;
/** How long a listing waits on a Work source before showing its deliveries without its facts. */
const LISTING_FACTS_TIMEOUT = "3 seconds";

export type FactoryDeliveryWithRuns = FactoryDeliveryStore.StoredFactoryDelivery & {
  /** The newest attempts, at most `FACTORY_SNAPSHOT_STAGE_RUNS_MAX`, for its timeline. */
  readonly stageRuns: ReadonlyArray<FactoryStageRunStore.StoredFactoryStageRun>;
  /** Its attempts per stage over its whole history, which that window cannot count. */
  readonly stageAttempts: FactoryStageRunStore.FactoryStageAttempts;
  /** What became of its branch; absent until it ended. */
  readonly branchCleanup?: FactoryBranchStore.StoredBranchCleanup;
  /** In a workspace of several repositories, what became of its branch in each; else absent. */
  readonly repositoryCleanups?: ReadonlyArray<FactoryBranchStore.StoredBranchCleanup>;
  /** What `listForClients` read of its Work item; absent elsewhere, or when it could not. */
  readonly source?: FactoryDeliverySource;
  /** What `listForClients` read of its Work item for its row; absent as `source` is. */
  readonly item?: FactoryDeliveryItem;
  /** What `listForClients` read of its queue rank; absent when nothing manages it. */
  readonly queuePriority?: number | null;
  /** What `listForClients` found it waiting on someone for; absent while nothing is. */
  readonly pendingActions?: FactoryPendingActions;
  /** What `getForClient` found its roles running on; absent elsewhere, or when it could not. */
  readonly execution?: FactoryDeliveryExecution;
  /** What `getForClient` read of its stage attempts' own runs' usage, by run; absent elsewhere. */
  readonly stageUsage?: ReadonlyMap<RunId, FactoryStageRunUsage>;
  /** What `getForClient` read of the failed verify log that blocked it; absent elsewhere. */
  readonly blockLog?: FactoryDeliveryBlockLog;
  /**
   * What `listForClients` and `getForClient` read of its project's verify settings while it is
   * blocked at verify; absent elsewhere, or when they could not.
   */
  readonly savedVerify?: FactorySavedVerify;
};

/** A project's verify command saved now, and when its settings were last saved. */
export interface FactorySavedVerify {
  readonly verifyCommand: FactoryCommand | null;
  readonly savedAt: string | undefined;
}

/**
 * What `startNext` did. `incomplete` says a source could not be listed whole, so an item it did
 * not show may be Ready. `at_limit` has `active` deliveries counted against its `limit` at once,
 * blocked ones left out. `paused` names, oldest first, two or more of the project's deliveries
 * blocked for one reason at one stage; nothing starts until the owner resumes or cancels one.
 */
export type FactoryStartNextResult =
  | { readonly type: "started"; readonly delivery: FactoryDeliveryWithRuns }
  | {
      readonly type: "nothing_ready";
      readonly incomplete: boolean;
      /** The source, and the file in it, that made it incomplete. */
      readonly holding?: FactoryQueueHolding;
    }
  | { readonly type: "at_limit"; readonly active: number; readonly limit: number }
  | {
      readonly type: "paused";
      readonly reason: FactoryBlock["reason"];
      readonly stage: FactoryStageName | null;
      readonly items: ReadonlyArray<string>;
    }
  /** The project's last main check failed on `commit`; nothing starts until one passes. */
  | { readonly type: "main_failing"; readonly commit: string; readonly logPath: string }
  /** A main check is queued or running, on `commit` once read; nothing starts until it ends. */
  | { readonly type: "main_checking"; readonly commit: string | null }
  /**
   * A delivery of the project waits for the usage limit of the model a new one would start on,
   * which resets at `resetAt`; nothing starts on it until then.
   */
  | { readonly type: "usage_limited"; readonly resetAt: string };

/** A todo item `startNext` would pass over, and what keeps it from starting. */
export type FactoryQueueSkip = { readonly item: WorkItemSummary } & (
  | { readonly reason: "blocked"; readonly blockedBy: ReadonlyArray<WorkItemId> }
  | { readonly reason: "held"; readonly outcome: WorkHeldOutcome }
  /** Labeled `FACTORY_NEEDS_OWNER_LABEL`; it starts once the owner removes the label. */
  | { readonly reason: "needs_owner" }
  | { readonly reason: "delivering"; readonly deliveryId: FactoryDeliveryId }
  | { readonly reason: "open_thread"; readonly threadId: ThreadId }
  | { readonly reason: "start_failed"; readonly failure: FactoryNotStarted }
  /** The project itself refuses every start; see `FactoryService.start`. */
  | {
      readonly reason: "project_refused";
      readonly error: ThreadLaunch.ThreadLaunchNotRepositoryError;
    }
);

/** The queue a next start with a label would walk, as `startNext` lists it, starting nothing. */
export interface FactoryQueue {
  /** In the order a next start would try them. */
  readonly queue: ReadonlyArray<WorkItemSummary>;
  /** More candidates exist than were checked for an open thread. */
  readonly truncated: boolean;
  readonly notStarting: ReadonlyArray<FactoryQueueSkip>;
  /** A source could not be listed whole; the rest holds what was seen. */
  readonly incomplete: boolean;
}

/** What holds the project's next automatic start, as `startNext` answers it without starting. */
export type FactoryStartHold = Extract<
  FactoryStartNextResult,
  { readonly type: "at_limit" | "paused" | "main_failing" | "main_checking" | "usage_limited" }
>;

/**
 * Factory's deliveries for transports, MCP tools and scheduled tasks. Each returned delivery
 * carries its stage attempts from the same moment. A control whose attempt read fails fails,
 * though its step stands and the change epoch has moved.
 */
export class FactoryService extends Context.Service<
  FactoryService,
  {
    /**
     * Starts a delivery of a Work item on a new worktree whose branch is the first free
     * `freshBranchName`. No thread runs broader than `runtimeModeCeiling`. `deliveryId` makes the
     * start idempotent, a stored parent's included; `reviewedExecution` pins it to the review.
     * Refused, writing nothing, for an unreadable item, a new parent or an active delivery.
     */
    readonly start: (input: {
      readonly itemRef: WorkItemRef;
      /** Single when absent. A child is started by its parent, never on its own. */
      readonly kind?: Exclude<FactoryDeliveryKind, "child">;
      readonly runtimeModeCeiling?: RuntimeMode;
      /** The delivery's id, minted by the caller; a random one when absent. */
      readonly deliveryId?: FactoryDeliveryId;
      /** The review receipt's execution, as any value it was stored as; judged here. */
      readonly reviewedExecution?: unknown;
    }) => Effect.Effect<FactoryDeliveryWithRuns, FactoryStartError>;
    /**
     * What an owner would review for a delivery of the project, for a review receipt; see
     * `FactoryThreadEffects.resolveReviewedExecution`.
     */
    readonly resolveReviewedExecution: FactoryThreadEffects.FactoryThreadEffects["Service"]["resolveReviewedExecution"];
    /** What an owner reviewing the project sees; see `FactoryThreadEffects`. */
    readonly previewReviewedExecution: FactoryThreadEffects.FactoryThreadEffects["Service"]["previewReviewedExecution"];
    /** Whether a review still says what would be bound now; see `FactoryThreadEffects`. */
    readonly reviewedExecutionHolds: FactoryThreadEffects.FactoryThreadEffects["Service"]["reviewedExecutionHolds"];
    /**
     * Rebinds an idle reviewed delivery to a fresh owner review, keeping usage counted. Only a new
     * receipt of a later version takes effect; repeating one is harmless and an older one never
     * authorizes again. `resume` owes one resume, refused if effects ran since the confirmation.
     * Refused with `FactoryReviewedRebindRefusedError`, changing nothing, otherwise.
     */
    readonly rebindReviewed: (input: {
      readonly deliveryId: FactoryDeliveryId;
      readonly execution: FactoryReviewedExecution;
      readonly resume?: { readonly effectsIssued: number };
    }) => Effect.Effect<
      FactoryDeliveryWithRuns,
      FactoryReviewedRebindRefusedError | FactoryDeliveryNotFoundError | FactoryStoreError
    >;
    /**
     * Raises a reviewed delivery's allowances under a fresh receipt; usage so far stays counted.
     * Only a later receipt version can raise one, none can lower one, and repeating a receipt is
     * harmless. Refused with `FactoryReviewedAmendmentRefusedError`, changing nothing, otherwise.
     */
    readonly amendReviewedAllowance: (input: {
      readonly deliveryId: FactoryDeliveryId;
      readonly receiptId: FactoryReviewedExecution["receiptId"];
      readonly reviewVersion: number;
      readonly allowances: FactoryReviewedAllowances;
    }) => Effect.Effect<
      FactoryDeliveryWithRuns,
      FactoryReviewedAmendmentRefusedError | FactoryDeliveryNotFoundError | FactoryStoreError
    >;
    /**
     * Starts the first Work-Ready item without an active delivery, optionally by `label`, through
     * `start`; one a concurrent start took is skipped. Nothing Ready, the limit reached, two
     * deliveries blocked alike (each new item would block too) or a failed main check is a
     * result. An unreadable or stale page ends the walk as incomplete. Refused as `start` refuses.
     */
    readonly startNext: (input: {
      readonly projectId: ProjectId;
      readonly label?: string;
      readonly runtimeModeCeiling?: RuntimeMode;
    }) => Effect.Effect<
      FactoryStartNextResult,
      FactoryStartError | ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * The project's queued items a next start passes over because their last start failed for a
     * reason of their own, each until it changes or its wait ends. Held in memory only.
     */
    readonly notStarted: (projectId: ProjectId) => Effect.Effect<ReadonlyArray<FactoryNotStarted>>;
    /**
     * The Ready items the project's last next start that read its queue put after the others,
     * because they name files a delivery in progress changes, in the order it would try them.
     * Held in memory only.
     */
    readonly overlapping: (projectId: ProjectId) => Effect.Effect<ReadonlyArray<WorkItemRef>>;
    /**
     * The items carrying `label` that a next start would try, in its order, and the todo ones it
     * would skip with why, listed as `startNext` lists them. Only the first `limit` candidates are
     * checked for an open thread. Starts nothing; like every read of the queue, it moves back to
     * todo an item a delivery started that no active delivery holds any more (see `repairDrift`).
     */
    readonly queue: (input: {
      readonly projectId: ProjectId;
      readonly label: string;
      readonly limit: number;
    }) => Effect.Effect<
      FactoryQueue,
      WorkDomainError | ProjectionStore.ProjectionStoreV2Error | FactoryStoreError
    >;
    /**
     * Moves back to todo, with a note, each of the project's Markdown items a delivery's launch
     * set in progress while no delivery of the item is active any more, as a cancel would have.
     * Every read of the queue does the same for the items it lists. Never fails.
     */
    readonly repairDrift: (projectId: ProjectId) => Effect.Effect<void>;
    /**
     * A project's Factory state beside its deliveries: its settings (defaults when unsaved), what
     * holds its next automatic start (checked as `startNext` checks before reading Work), its last
     * and pending main checks, and how far this build is behind. Starts and writes nothing.
     */
    readonly projectOverview: (projectId: ProjectId) => Effect.Effect<
      {
        readonly settings: FactoryProjectSettings;
        readonly holding: Option.Option<FactoryStartHold>;
        readonly lastMainCheck: Option.Option<StoredMainCheck>;
        readonly runningMainCheck: Option.Option<{
          readonly commit: string | null;
          readonly startedAt: string;
        }>;
        readonly buildBehind: number;
      },
      FactoryStoreError | FactorySettings.FactorySettingsStorageError
    >;
    readonly get: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<Option.Option<FactoryDeliveryWithRuns>, FactoryStoreError>;
    /**
     * Every delivery, or one project's, whatever its status, newest first. Their attempts are
     * one bounded read, however many deliveries there are.
     */
    readonly list: (input: {
      readonly projectId?: ProjectId;
      /** Only those not done or cancelled. */
      readonly activeOnly?: boolean;
    }) => Effect.Effect<ReadonlyArray<FactoryDeliveryWithRuns>, FactoryStoreError>;
    /**
     * `get` for a client showing this one delivery, with what each role it uses runs on. A failed read
     * of that leaves it out rather than fail the delivery; it costs a read per thread, so no listing
     * asks.
     */
    readonly getForClient: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<Option.Option<FactoryDeliveryWithRuns>, FactoryStoreError>;
    /**
     * `list` as a client shows it: every delivery (only those not done or cancelled with
     * `activeOnly`) with its queue rank, and each not done or cancelled with what its Work item
     * says now. Those reads never fail or hold up the list: one that cannot answer in time leaves
     * its part out. It writes nothing, here or at any source.
     */
    readonly listForClients: (input: {
      readonly projectId?: ProjectId;
      readonly activeOnly?: boolean;
    }) => Effect.Effect<ReadonlyArray<FactoryDeliveryWithRuns>, FactoryStoreError>;
    /**
     * Deliveries ended at or after `endedSince`, newest first, at most the cap with cancelled ones
     * kept before done ones, plus uncapped counts of each. A source that cannot answer in time
     * leaves its items' key and title out; a time that does not parse lists none. With
     * `projectId`, only that project's deliveries, listed and counted.
     */
    readonly listFinished: (input: {
      readonly endedSince: string;
      readonly projectId?: ProjectId;
    }) => Effect.Effect<
      {
        readonly deliveries: ReadonlyArray<FactoryFinishedDelivery>;
        readonly done: number;
        readonly cancelled: number;
      },
      FactoryStoreError
    >;
    /**
     * The item in Work's canonical spelling, which deliveries are stored under, and every
     * delivery of it, whatever its status, newest first. An item without deliveries has none,
     * and an item of an unknown source keeps the spelling given.
     */
    readonly listByItem: (itemRef: WorkItemRef) => Effect.Effect<
      {
        readonly itemRef: WorkItemRef;
        readonly deliveries: ReadonlyArray<FactoryDeliveryWithRuns>;
      },
      WorkDomainError | FactoryStoreError
    >;
    /**
     * Stops a running delivery after its current step: stored `stopping`, nothing is interrupted,
     * and it becomes `stopped` where the next stage would begin, which is its checkpoint.
     * Refused, with nothing changed, unless running or stopping.
     */
    readonly stop: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<
      FactoryDeliveryWithRuns,
      FactoryStopRefusedError | FactoryDeliveryNotFoundError | FactoryStoreError
    >;
    /**
     * Resumes a stopping, stopped or blocked delivery from its checkpoint (see `advance`) with a
     * fresh retry allowance; a reviewed delivery keeps its counts. A delivery blocked on a lost PR
     * stage result first runs `FactoryWorker.recoverPullRequest`, since the resume clears the only
     * sign it published. Refused, with nothing changed, otherwise.
     */
    readonly resume: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<
      FactoryDeliveryWithRuns,
      | FactoryResumeRefusedError
      | FactoryPullRequestUnknownError
      | FactoryDeliveryNotFoundError
      | FactoryStoreError
      | ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * Takes the step an owner's Resume takes for each delivery blocked on a merge whose base could
     * not be read once its wait is over (see `baseRetryDue`), decided again under its lock so an
     * owner's Resume or Cancel since wins. A delivery it cannot try is logged and left as it was.
     */
    readonly retryUnreadableBases: Effect.Effect<void>;
    /**
     * The owner's message that started `runId` on `threadId`, for a delivery blocked
     * `owner_decision` by a question asked there: the answer, which resumes the delivery as
     * Resume would, with that run as the answer's turn. Nothing for any other thread, delivery,
     * block or message; none when nothing was resumed.
     */
    readonly answerInThread: (run: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly userMessageId: MessageId;
    }) => Effect.Effect<
      FactoryDeliveryWithRuns | undefined,
      FactoryStoreError | ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * `resume`, as the one resume a fresh review's receipt owes the delivery (see `rebindReviewed`):
     * whether it still does is judged in the very step that resumes it and clears it, so a resume
     * that anyone else took first leaves none to take. None when it is not owed, changing nothing.
     */
    readonly resumeOwedByReview: (
      deliveryId: FactoryDeliveryId,
      receiptId: FactoryReviewedExecution["receiptId"],
    ) => Effect.Effect<
      FactoryDeliveryWithRuns | null,
      | FactoryResumeRefusedError
      | FactoryPullRequestUnknownError
      | FactoryDeliveryNotFoundError
      | FactoryStoreError
      | ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * Cancels a delivery at once and interrupts its threads' runs; the project's cleanup
     * settings say what becomes of its branch and worktree. A parent cancels its unapproved
     * children and a child its parent. Nothing later changes it, and its item can be delivered again. Refused once done or cancelled.
     */
    readonly cancel: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<
      FactoryDeliveryWithRuns,
      FactoryCancelRefusedError | FactoryDeliveryNotFoundError | FactoryStoreError
    >;
    /**
     * Has the close-out of the delivery's merged pull request set its own item done, as Mark done
     * would, instead of holding it for the owner. A pull request closed unmerged ignores it.
     * Refused once done or cancelled, and for a child, whose parent's pull request merges.
     */
    readonly closeItemOnMerge: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<
      FactoryDeliveryWithRuns,
      FactoryCloseItemOnMergeRefusedError | FactoryDeliveryNotFoundError | FactoryStoreError
    >;
    /**
     * The owner's merge through Factory: one merge of every open pull request of the delivery, as
     * a pipeline that merges by itself runs it (see the `merge_pr` effect). Refused unless its
     * pull request is open and it waits on nothing.
     */
    readonly merge: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<
      FactoryDeliveryWithRuns,
      FactoryMergeRefusedError | FactoryDeliveryNotFoundError | FactoryStoreError
    >;
    /**
     * The owner's choice to run the stage that waits for its model's usage limit on another model
     * now, for this delivery only (see `FactoryThreadEffects.continueOnModel`). Factory never
     * switches models by itself. Refused, changing nothing, for a delivery that does not wait.
     */
    readonly runOnModel: (input: {
      readonly deliveryId: FactoryDeliveryId;
      readonly modelSelection: ModelSelection;
    }) => Effect.Effect<
      FactoryDeliveryWithRuns,
      | FactoryRunOnModelRefusedError
      | FactoryThreadEffects.FactoryModelMissingError
      | FactoryDeliveryNotFoundError
      | FactoryStoreError
    >;
    /**
     * Queues the admission-deferred effect `effectId` once (see `FactoryWorker.redispatch`); the
     * job asks `FactoryAdmission` again before it runs. `stale`, changing nothing, unless it is
     * awaited, marked waiting and no job is in flight.
     */
    readonly redispatch: (
      deliveryId: FactoryDeliveryId,
      effectId: number,
    ) => Effect.Effect<"dispatched" | "stale", FactoryStoreError>;
    /**
     * Makes sure an awaited effect waits marked for admission, never running anything: `deferred`
     * once it is marked, storing the mark when the effect has neither mark nor job (a deferral
     * whose mark could not be stored); `running` while a job of the delivery is in flight;
     * `stale` when the delivery does not await effect `effectId`.
     */
    readonly ensureDeferred: (
      deliveryId: FactoryDeliveryId,
      effectId: number,
    ) => Effect.Effect<"deferred" | "running" | "stale", FactoryStoreError>;
    /**
     * The root delivery whose family the thread belongs to: one a Factory launch made, or one
     * delegated from a family thread at most eight levels down. Null for any other thread. Fails
     * when a record cannot be read or the lineage goes deeper.
     */
    readonly familyRoot: (
      threadId: ThreadId,
    ) => Effect.Effect<FactoryDeliveryId | null, FactoryActivity.FactoryOwnershipReadError>;
    /**
     * Why the review of the delivery whose family the thread belongs to no longer allows new work
     * from it, or the host's policy refuses the mode that work would run in, as text fit to show the
     * thread's agent, for a caller policy judging a delegation. None when neither holds, or for a
     * thread of no delivery. Fails, deciding nothing, when what it judges cannot be read.
     */
    readonly reviewedRefusal: (
      threadId: ThreadId,
    ) => Effect.Effect<string | undefined, { readonly _tag: string }>;
    /**
     * Whose the runtime request on the thread is, read-only, for a caller policy judging an
     * answer to it: the root of the thread's family (null for none, as `familyRoot` says), the
     * request's status, kind, response capability and run, and that run's status and class on the
     * root's family. Fails when a record cannot be read or the lineage goes deeper.
     */
    readonly requestOwnership: (input: {
      readonly threadId: ThreadId;
      readonly requestId: RuntimeRequestId;
    }) => Effect.Effect<
      FactoryActivity.FactoryRequestOwnership,
      FactoryActivity.FactoryOwnershipReadError
    >;
    /**
     * What the root delivery's family is doing, read-only (see `FactoryActivity`): its phase,
     * whether work Factory cannot show to be the owner's is under way or about to start on its
     * threads, whether an effect waits for admission, what its runs wait for, and whether any of
     * that could not be read. An unknown delivery is `missing`.
     */
    readonly activity: (
      root: FactoryDeliveryId,
    ) => Effect.Effect<FactoryActivity.FactoryActivityReport, FactoryStoreError>;
    /** Where the turn sent as the message is, read-only (see `FactoryActivity.turnRunState`). */
    readonly turnRunState: FactoryActivity.FactoryActivity["Service"]["turnRunState"];
    /** Every request still pending on the root's family's threads, read-only. */
    readonly familyRequests: FactoryActivity.FactoryActivity["Service"]["familyRequests"];
    /** The automatic turns the host refused on the delivery's threads, judged again now. */
    readonly refusedTurnActions: (delivery: {
      readonly deliveryId: FactoryDeliveryId;
      readonly projectId: ProjectId;
    }) => Effect.Effect<ReadonlyArray<FactoryPendingAction>>;
    /** Every request pending on a delivery's thread, starting from the threads holding one. */
    readonly pendingRequests: FactoryActivity.FactoryActivity["Service"]["pendingRequests"];
    /**
     * The owner's edit of the plan waiting at the gate: `plan`, unvalidated as it arrived, replaces
     * it if `validatePlanEdit` accepts it under the delivery's lock. The planner's evidence stays.
     * Refused, with nothing changed, for an invalid edit or a delivery not at the gate.
     */
    readonly updatePlan: (input: {
      readonly deliveryId: FactoryDeliveryId;
      readonly plan: unknown;
    }) => Effect.Effect<
      FactoryDeliveryWithRuns,
      | FactoryPlanGateRefusedError
      | FactoryPlanEditInvalidError
      | FactoryDeliveryNotFoundError
      | FactoryStoreError
    >;
    /**
     * The owner's approval of the plan at the gate, which freezes it. The parent then creates a
     * child item and delivery per task (see `FactoryChildren`) and runs them in plan order. Refused,
     * with nothing changed, for a delivery not at the gate or a task whose child item the source
     * would refuse (see `uncreatableTasks`).
     */
    readonly approvePlan: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<
      FactoryDeliveryWithRuns,
      | FactoryPlanGateRefusedError
      | FactoryChildItemUncreatableError
      | FactoryDeliveryNotFoundError
      | FactoryStoreError
    >;
    /**
     * The owner's rejection of the plan a parent waits on at the plan gate: the delivery ends
     * cancelled, issuing nothing; its planner thread, worktree and branch stay. Refused, with
     * nothing changed, for a delivery not waiting at the gate.
     */
    readonly rejectPlan: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<
      FactoryDeliveryWithRuns,
      FactoryPlanGateRefusedError | FactoryDeliveryNotFoundError | FactoryStoreError
    >;
    /**
     * The owner's replan at the gate: a new plan round with a fresh retry allowance, and `note`
     * (trimmed) queued as the planner's follow-up turn. Refused, with nothing changed, for a blank
     * or overlong note or a delivery not at the gate.
     */
    readonly replan: (input: {
      readonly deliveryId: FactoryDeliveryId;
      readonly note: string;
    }) => Effect.Effect<
      FactoryDeliveryWithRuns,
      | FactoryPlanGateRefusedError
      | FactoryReplanNoteInvalidError
      | FactoryDeliveryNotFoundError
      | FactoryStoreError
    >;
    /**
     * A reviewer's `factory_submit_review`, taken only from the registered reviewer's awaited run
     * before the round has an accepted review; anything else is refused unchanged. The judgment
     * (see `FactoryReview`) is recorded: accepted acts when the run completes, a second invalid one
     * in a round blocks, and changed code blocks.
     */
    readonly submitReview: (input: {
      readonly threadId: ThreadId;
      readonly review: unknown;
    }) => Effect.Effect<
      { readonly deliveryId: FactoryDeliveryId; readonly review: FactoryAcceptedReview },
      FactorySubmitReviewError
    >;
    /**
     * A planner's `factory_submit_plan`, taken only from the registered planner's awaited run before
     * the round has an accepted plan, so no run's plan is recorded as another's; anything else is
     * refused unchanged. The judgment (see `FactoryPlanning`) is recorded: accepted acts when the
     * run completes, and a second invalid one in a round blocks.
     */
    readonly submitPlan: (input: {
      readonly threadId: ThreadId;
      readonly plan: unknown;
    }) => Effect.Effect<
      { readonly deliveryId: FactoryDeliveryId; readonly plan: FactoryAcceptedPlan },
      FactorySubmitPlanError
    >;
    /**
     * A single item's author's `factory_submit_done`: the item is already done on the base branch.
     * Taken only from the registered author's awaited run, before any pull request, with the branch
     * still the untouched base; anything else is refused unchanged. The report acts when the run
     * completes: verify and review judge the untouched branch.
     */
    readonly submitDone: (input: {
      readonly threadId: ThreadId;
      readonly report: FactoryDoneReport;
    }) => Effect.Effect<
      { readonly deliveryId: FactoryDeliveryId },
      FactoryDoneRefusedError | ProjectionStore.ProjectionStoreV2Error | FactoryStoreError
    >;
    /**
     * An author's `factory_ask_owner`: it cannot go further without its owner's answer to these
     * questions. Taken only from the registered author's awaited run; when that run completes, the
     * delivery blocks `owner_decision` with them.
     */
    readonly askOwner: (input: {
      readonly threadId: ThreadId;
      readonly questions: ReadonlyArray<string>;
    }) => Effect.Effect<
      { readonly deliveryId: FactoryDeliveryId },
      FactoryOwnerAskRefusedError | ProjectionStore.ProjectionStoreV2Error | FactoryStoreError
    >;
    /**
     * Factory's change epoch: its value on subscribe, then each move. It moves after every
     * committed write and never for a refusal, so a subscriber refetches on each value.
     */
    readonly subscribe: Stream.Stream<number>;
    /**
     * What a client's reads follow: moves with `subscribe` and whenever what `listForClients` shows
     * beside a delivery may have changed. A sum of rising counters, so a new subscription with
     * nothing moved answers the same value and the client does not refetch.
     */
    readonly listingChanges: Stream.Stream<number>;
  }
>()("t3/fd/factory/FactoryService") {}

/** Factory reads the item to start and writes nothing to Work under this actor. */
const itemReader: WorkActor = { id: "factory", grants: [AuthWorkReadScope], label: "Factory" };

/** Writes the note on an item Factory moved back to todo; not an agent's, so it carries no attribution. */
const driftWriter: WorkActor = {
  id: "factory",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "Factory",
};

const driftNote = (deliveryId: FactoryDeliveryId) =>
  `Factory moved this item back to To do: Factory delivery ${deliveryId} set it In progress and no delivery of it is running any more, so nothing was working on it. Any earlier note asking to resume or cancel that delivery no longer applies.`;

/** A single item is its delivery's one task; its approval is `approval-item.json`. */
const SINGLE_ITEM_TASK = FactoryTaskId.make("item");

/** Every page `startNext` reads holds up to this many items, the most Work serves. */
const NEXT_PAGE = 100;

/** `startNext` reads at most this many pages of a source; a longer listing is incomplete. */
export const NEXT_PAGES_PER_SOURCE = 20;

/** A failed start's first wait before the item is tried again; each failure in a row doubles it. */
const START_RETRY_FIRST = Duration.minutes(1);
/** The longest wait between tries of an item whose start keeps failing. */
const START_RETRY_MAX = Duration.hours(1);

/**
 * Why a start failed, when the failure is the item's own and the next item may still start: its
 * branch, its task folder, Work's read of it, or its parent's branch. A parent branch the remote
 * could not be read for is the remote's fault, shared by every item, so like anything else it
 * ends the attempt.
 */
const itemStartFailure = (error: FactoryStartError): FactoryStartFailureReason | undefined => {
  switch (error._tag) {
    case "FactoryBranchUnavailableError":
    case "ThreadLaunchBranchExistsError":
    case "ThreadLaunchBranchConflictError":
      return "branch";
    case "TaskFolderError":
      return "task_folder";
    case "WorkItemNotFound":
    case "WorkInvalid":
    case "WorkStale":
    case "WorkConflict":
      return "item_unreadable";
    case "ParentBranchError":
      return error.reason === "fetch_failed" ? undefined : "parent_branch";
    default:
      return undefined;
  }
};

/** A failed start remembered against its item, and the item as that start saw it. */
interface StartFailure {
  readonly projectId: ProjectId;
  readonly failure: FactoryNotStarted;
  readonly retryAtMillis: number;
  readonly updatedAt: string | null;
}

const make = Effect.gen(function* () {
  const work = yield* WorkService.WorkService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const settings = yield* FactorySettings.FactorySettings;
  const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
  const stageRuns = yield* FactoryStageRunStore.FactoryStageRunStore;
  const branchStore = yield* FactoryBranchStore.FactoryBranchStore;
  const tasks = yield* FactoryTaskStore.FactoryTaskStore;
  const worker = yield* FactoryWorker.FactoryWorker;
  const buildBehind = yield* FactoryBuildBehind.FactoryBuildBehind;
  const plans = yield* FactoryPlanning.FactoryPlanning;
  const reviews = yield* FactoryReview.FactoryReview;
  const threads = yield* FactoryThreadEffects.FactoryThreadEffects;
  const changes = yield* FactoryChanges.FactoryChanges;
  const activity = yield* FactoryActivity.FactoryActivity;
  const admission = yield* FactoryAdmission.FactoryAdmission;
  const forgeScopes = yield* FactoryForgeScopes;
  const sql = yield* SqlClient.SqlClient;
  const crypto = yield* SecureRandom.SecureRandom;
  const gitContext = yield* Effect.context<FileSystem.FileSystem | GitVcsDriver.GitVcsDriver>();
  const path = yield* Path.Path;
  const checkoutsOf = yield* makeDeliveryCheckouts;
  // Always in a server. Tests that fake the project's checkout leave it out, and their projects
  // start as a single repository.
  const taskFolders = Option.getOrUndefined(yield* Effect.serviceOption(TaskFolders.TaskFolders));
  const itemWorkBase = yield* makeItemWorkBaseRef;
  // Starts of one item, by its canonical spelling. One server owns a T3 home, so an in-process
  // lock is enough, as for Work's thread starts.
  const itemLocks = yield* KeyedLock.make<string>();
  // Serializes a project's next starts, so two of them never both count below its limit.
  const nextLocks = yield* KeyedLock.make<ProjectId>();
  // Items whose last start failed for a reason of their own, by canonical spelling. Changed only
  // under their project's next lock.
  const startFailures = new Map<string, StartFailure>();
  // By project, what its last next start that read the queue put last for overlapping files.
  const lastOverlapping = new Map<ProjectId, ReadonlyArray<WorkItemRef>>();

  /**
   * Refuses a project no delivery can work in, before anything reads Git in its folder: a folder
   * that is no repository and tracks none. Else the repositories one delivery spans, as core lays
   * them out (see `TaskFolders.plan`): the project folder's own first when it is one, then each it
   * tracks. Undefined for a project of one repository.
   */
  const requireDeliverableProject = Effect.fn("FactoryService.requireDeliverableProject")(
    function* (project: Pick<ProjectStore.ProjectRow, "projectId" | "title" | "workspaceRoot">) {
      if (taskFolders === undefined) return;
      const plan = yield* taskFolders.plan({ projectId: project.projectId });
      const notRepository = new ThreadLaunch.ThreadLaunchNotRepositoryError({
        projectId: project.projectId,
        projectTitle: project.title,
        workspaceRoot: project.workspaceRoot,
      });
      if (plan === null) {
        // Tracking nothing, a folder inside a repository delivers as that repository, as before.
        const fileSystem = Context.get(gitContext, FileSystem.FileSystem);
        let folder = path.resolve(project.workspaceRoot);
        while (true) {
          const found = yield* fileSystem
            .exists(path.join(folder, ".git"))
            .pipe(Effect.orElseSucceed(() => false));
          if (found) return;
          const parent = path.dirname(folder);
          if (parent === folder) return yield* notRepository;
          folder = parent;
        }
      }
      if (plan.trackedRepositories.length === 0) {
        return plan.projectIsRepository ? undefined : yield* notRepository;
      }
      return {
        projectRoot: plan.projectIsRepository ? plan.projectRoot : undefined,
        tracked: plan.trackedRepositories,
      };
    },
  );

  /** The item's remembered failure while it still holds: the item is unchanged and its wait on. */
  const failureHolding = (item: WorkItemSummary, nowMillis: number) => {
    const failed = startFailures.get(workItemRefString(item.ref));
    return failed !== undefined &&
      failed.updatedAt === item.updatedAt &&
      nowMillis < failed.retryAtMillis
      ? failed.failure
      : undefined;
  };

  const rememberFailure = Effect.fn("FactoryService.rememberFailure")(function* (
    projectId: ProjectId,
    item: WorkItemSummary,
    reason: FactoryStartFailureReason,
  ) {
    const now = yield* DateTime.now;
    const failures = (startFailures.get(workItemRefString(item.ref))?.failure.failures ?? 0) + 1;
    const wait = Duration.min(
      Duration.times(START_RETRY_FIRST, 2 ** Math.min(failures - 1, 16)),
      START_RETRY_MAX,
    );
    const retryAt = DateTime.addDuration(now, wait);
    startFailures.set(workItemRefString(item.ref), {
      projectId,
      updatedAt: item.updatedAt,
      retryAtMillis: DateTime.toEpochMillis(retryAt),
      failure: {
        itemRef: item.ref,
        key: item.key,
        reason,
        failures,
        retryAt: DateTime.formatIso(retryAt),
      },
    });
  });

  /** What one source says of the items a listing shows, or nothing if it cannot say in time. */
  const listedSummaries = (sourceId: WorkSourceId, itemIds: ReadonlyArray<WorkItemId>) =>
    work.currentSummaries(sourceId, itemIds).pipe(
      Effect.timeoutOption(LISTING_FACTS_TIMEOUT),
      Effect.map(Option.getOrElse(() => [])),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.as(Effect.logWarning("factory listing read no Work facts", cause), []),
      ),
    );

  /**
   * The automatic turns the host refused on these deliveries' threads, judged again now: a thread
   * whose owner has since changed its mode shows nothing, even before its turn is asked for again.
   * One it cannot read shows nothing and says so in the log. Costs nothing while no turn was
   * refused, then a local read per refused thread of these deliveries, and writes nothing.
   */
  const refusedTurnActions = Effect.fn("FactoryService.refusedTurnActions")(function* (
    deliveries: ReadonlyArray<{
      readonly deliveryId: FactoryDeliveryId;
      readonly projectId: ProjectId;
    }>,
  ) {
    const byDelivery = new Map<FactoryDeliveryId, ReadonlyArray<FactoryPendingAction>>();
    const recorded = yield* changes.refusedTurns;
    if (recorded.size === 0) return byDelivery;
    const projectOf = new Map(
      deliveries.map((delivery) => [delivery.deliveryId, delivery.projectId]),
    );
    for (const [threadId, { root, launchedBy }] of recorded) {
      const projectId = projectOf.get(root) ?? projectOf.get(launchedBy);
      if (projectId === undefined) continue;
      const refusal = yield* threads.checkThreadHostPolicy(threadId, launchedBy).pipe(
        Effect.as(undefined),
        Effect.catch((cause) =>
          FactoryThreadEffects.isFactoryRuntimeModeRefusedError(cause)
            ? Effect.succeed(cause)
            : Effect.as(
                Effect.logWarning("factory listing read no refused turn", cause),
                undefined,
              ),
        ),
      );
      if (refusal === undefined) continue;
      const action = refusedTurnPendingAction(projectId, refusal);
      for (const deliveryId of new Set([root, launchedBy])) {
        byDelivery.set(deliveryId, [...(byDelivery.get(deliveryId) ?? []), action]);
      }
    }
    return byDelivery;
  });

  /**
   * What a listing shows beside its deliveries. Every delivery takes its local queue rank; only
   * active ones read their item, with one tracker request per source, since clients refetch the
   * list on every step and must not cost a read per delivery.
   */
  const withListingFacts = Effect.fn("FactoryService.withListingFacts")(function* (
    listed: ReadonlyArray<FactoryDeliveryWithRuns>,
  ) {
    const active = listed.filter(({ state }) => !isTerminal(state)).slice(0, LISTING_FACTS_MAX);
    const bySource = new Map<WorkSourceId, Array<WorkItemId>>();
    for (const { itemRef } of active) {
      bySource.set(itemRef.sourceId, [...(bySource.get(itemRef.sourceId) ?? []), itemRef.itemId]);
    }
    const summaries = yield* Effect.forEach(
      [...bySource],
      ([sourceId, itemIds]) => listedSummaries(sourceId, itemIds),
      { concurrency: "unbounded" },
    );
    const sources = new Map(
      summaries.flat().map((summary) => [workItemRefString(summary.ref), summary] as const),
    );
    const refusedTurns = yield* refusedTurnActions(active);
    const noRequests = (complete: boolean): FactoryActivity.FactoryPendingRequests => ({
      byDelivery: new Map(),
      complete,
    });
    const pending =
      active.length === 0
        ? noRequests(true)
        : yield* activity.pendingRequests.pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.as(
                    Effect.logWarning("factory listing read no pending requests", cause),
                    noRequests(false),
                  ),
            ),
          );
    const rootOf = ({ deliveryId, parentId }: FactoryDeliveryWithRuns) => parentId ?? deliveryId;
    const priorities = yield* admission
      .queuePriorities([...new Set(listed.map(rootOf))])
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.as(
                Effect.logWarning("factory listing read no queue priority", cause),
                new Map<FactoryDeliveryId, number | null>(),
              ),
        ),
      );
    return listed.map((delivery) => {
      const summary = isTerminal(delivery.state)
        ? undefined
        : sources.get(workItemRefString(delivery.itemRef));
      const priority = priorities.get(rootOf(delivery));
      // A parent waiting on its child shows what that child waits on, or nothing would say why.
      const { awaiting } = delivery.state;
      const child =
        awaiting?.type === "child"
          ? listed.find(({ deliveryId }) => deliveryId === awaiting.deliveryId)
          : undefined;
      const actions = isTerminal(delivery.state)
        ? []
        : [
            ...withRefusedTurns(
              [
                ...ownerPendingActions(delivery),
                ...(child === undefined ? [] : ownerPendingActions(child)),
              ],
              refusedTurns.get(delivery.deliveryId) ?? [],
            ),
            ...(pending.byDelivery.get(delivery.deliveryId) ?? [])
              .filter(({ kind }) => isOwnerDecidedRequest(kind))
              .map(requestPendingAction),
          ];
      return {
        ...delivery,
        ...(isTerminal(delivery.state) || (actions.length === 0 && pending.complete)
          ? {}
          : { pendingActions: boundedPendingActions(actions, pending.complete) }),
        ...(summary === undefined
          ? {}
          : {
              source: {
                key: summary.key,
                title: summary.title,
                status: summary.status,
                statusName: summary.nativeStatus?.name ?? null,
                assignee: summary.assignee?.label ?? null,
              },
              item: factoryDeliveryItem(summary),
            }),
        ...(priority === undefined ? {} : { queuePriority: priority }),
      };
    });
  });

  const listFinished: FactoryService["Service"]["listFinished"] = Effect.fn(
    "FactoryService.listFinished",
  )(function* ({ endedSince, projectId }) {
    const since = DateTime.make(endedSince);
    if (Option.isNone(since)) return { deliveries: [], done: 0, cancelled: 0 };
    const sinceIso = DateTime.formatIso(since.value);
    const ofProject = projectId === undefined ? {} : { projectId };
    const [cancelled, counts] = yield* Effect.all([
      deliveries.listEnded({
        status: "cancelled",
        endedSince: sinceIso,
        limit: FACTORY_FINISHED_DELIVERIES_MAX,
        ...ofProject,
      }),
      deliveries.countEnded({ endedSince: sinceIso, ...ofProject }),
    ]);
    const done =
      cancelled.length < FACTORY_FINISHED_DELIVERIES_MAX
        ? yield* deliveries.listEnded({
            status: "done",
            endedSince: sinceIso,
            limit: FACTORY_FINISHED_DELIVERIES_MAX - cancelled.length,
            ...ofProject,
          })
        : [];
    const ended = [...cancelled, ...done].sort((left, right) =>
      left.updatedAt === right.updatedAt
        ? right.deliveryId.localeCompare(left.deliveryId)
        : right.updatedAt.localeCompare(left.updatedAt),
    );
    const bySource = new Map<WorkSourceId, Array<WorkItemId>>();
    for (const { itemRef } of ended) {
      bySource.set(itemRef.sourceId, [...(bySource.get(itemRef.sourceId) ?? []), itemRef.itemId]);
    }
    const summaries = yield* Effect.forEach(
      [...bySource],
      ([sourceId, itemIds]) => listedSummaries(sourceId, itemIds),
      { concurrency: "unbounded" },
    );
    const named = new Map(
      summaries.flat().map((summary) => [workItemRefString(summary.ref), summary] as const),
    );
    // The item's status is its status now, and an item is delivered again after a cancel: a cancel
    // reads as merged by hand only when it is the item's newest ended delivery, which a later done
    // or cancelled one, listed under the cap or not, rules out.
    const doneItems = new Map<string, WorkItemRef>();
    for (const { itemRef, state } of ended) {
      const ref = workItemRefString(itemRef);
      if (state.status !== "done" && named.get(ref)?.status === "done") doneItems.set(ref, itemRef);
    }
    const newestEnded = new Map<string, FactoryDeliveryId>();
    for (const [ref, itemRef] of doneItems) {
      const newest = (yield* deliveries.listByItem(itemRef))
        .filter(({ state }) => state.status === "done" || state.status === "cancelled")
        .reduce<FactoryDeliveryStore.StoredFactoryDelivery | undefined>(
          (latest, delivery) =>
            latest === undefined ||
            delivery.updatedAt > latest.updatedAt ||
            (delivery.updatedAt === latest.updatedAt &&
              delivery.deliveryId.localeCompare(latest.deliveryId) > 0)
              ? delivery
              : latest,
          undefined,
        );
      if (newest !== undefined) newestEnded.set(ref, newest.deliveryId);
    }
    const runsOf = yield* stageRuns.listNewestByDeliveries({
      deliveryIds: ended.map(({ deliveryId }) => deliveryId),
      limit: FACTORY_SNAPSHOT_STAGE_RUNS_MAX,
    });
    const finished = ended.map(
      ({ deliveryId, projectId, itemRef, state, createdAt, updatedAt }) => {
        const summary = named.get(workItemRefString(itemRef));
        const notPassed = (runsOf.get(deliveryId) ?? []).flatMap(({ stage, attempt, outcome }) =>
          outcome === null || outcome === "passed" ? [] : [{ stage, attempt, outcome }],
        );
        return {
          deliveryId,
          projectId,
          itemRef,
          ...(summary === undefined
            ? {}
            : { key: summary.key, title: summary.title, item: factoryDeliveryItem(summary) }),
          status: state.status === "done" ? "done" : "cancelled",
          ...(state.pullRequest === null
            ? {}
            : { pullRequest: { number: state.pullRequest.number, url: state.pullRequest.url } }),
          startedAt: createdAt,
          endedAt: updatedAt,
          ...(state.stage === null ? {} : { stage: state.stage }),
          ...(newestEnded.get(workItemRefString(itemRef)) === deliveryId && state.status !== "done"
            ? { itemDone: true }
            : {}),
          rounds: { fix: state.rounds.fix, review: state.rounds.review },
          ...(notPassed.length === 0 ? {} : { notPassed }),
        } satisfies FactoryFinishedDelivery;
      },
    );
    return { deliveries: finished, ...counts };
  });

  /** The deliveries with their newest attempts, in one read however many there are. */
  const withRuns = (stored: ReadonlyArray<FactoryDeliveryStore.StoredFactoryDelivery>) => {
    const deliveryIds = stored.map(({ deliveryId }) => deliveryId);
    return Effect.all([
      stageRuns.listNewestByDeliveries({ deliveryIds, limit: FACTORY_SNAPSHOT_STAGE_RUNS_MAX }),
      stageRuns.attemptTotals(deliveryIds),
      branchStore.listByDeliveries(deliveryIds),
    ]).pipe(
      Effect.map(([runs, totals, cleanups]) =>
        stored.map((delivery): FactoryDeliveryWithRuns => {
          const rows = cleanups.get(delivery.deliveryId) ?? [];
          const branchCleanup = rows.find(({ repository }) => repository === "");
          const repositoryCleanups = rows.filter(({ repository }) => repository !== "");
          return {
            ...delivery,
            stageRuns: runs.get(delivery.deliveryId) ?? [],
            stageAttempts: totals.get(delivery.deliveryId) ?? {},
            ...(branchCleanup === undefined ? {} : { branchCleanup }),
            ...(repositoryCleanups.length === 0 ? {} : { repositoryCleanups }),
          };
        }),
      ),
    );
  };

  /**
   * Reads deliveries and their attempts in one read-only transaction, a single snapshot of the
   * database: a step stored between the two reads would otherwise pair one state with the next
   * state's attempts.
   */
  const readWithRuns = (
    operation: string,
    read: Effect.Effect<
      ReadonlyArray<FactoryDeliveryStore.StoredFactoryDelivery>,
      FactoryStoreError
    >,
  ) =>
    sql.withTransaction(read.pipe(Effect.flatMap(withRuns))).pipe(
      NodeSqliteClient.readOnly,
      Effect.catchTags({
        SqlError: (cause) => Effect.fail(new FactoryStoreError({ operation, cause })),
      }),
    );

  /** A stepped delivery with the attempts of that step. */
  const steppedWithRuns = (stepped: {
    readonly delivery: FactoryDeliveryStore.StoredFactoryDelivery;
    readonly stageRuns: ReadonlyArray<FactoryStageRunStore.StoredFactoryStageRun>;
    readonly stageAttempts: FactoryStageRunStore.FactoryStageAttempts;
  }) => ({
    ...stepped.delivery,
    stageRuns: stepped.stageRuns,
    stageAttempts: stepped.stageAttempts,
  });

  const start: FactoryService["Service"]["start"] = Effect.fn("FactoryService.start")(
    function* (input) {
      // The active-item index keys on Work's spelling, so another spelling of the item cannot
      // hold a second delivery.
      const itemRef = yield* work.canonicalRef(input.itemRef);
      const kind = input.kind ?? "single";
      const { deliveryId: intended } = input;
      const parsed =
        input.reviewedExecution === undefined
          ? undefined
          : parseReviewedExecution(input.reviewedExecution);
      if (isFactoryReviewedExecutionInvalid(parsed)) return yield* parsed;
      const reviewed = parsed;
      // A review is a ceiling and never a grant: it cannot run broader than whoever starts it.
      if (
        reviewed !== undefined &&
        input.runtimeModeCeiling !== undefined &&
        exceededDispatchModeLimit(
          { runtimeMode: input.runtimeModeCeiling, interactionMode: "default" },
          { runtimeMode: reviewed.runtimeCeiling, interactionMode: "default" },
        ) !== undefined
      ) {
        return yield* new FactoryReviewedExecutionInvalidError({ reason: "runtime_ceiling" });
      }
      // A review's ceiling is the delivery's, so a replay is judged against the same one.
      const ceiling = reviewed?.runtimeCeiling ?? input.runtimeModeCeiling;
      /** The delivery the caller's id already names, if any; another item's is a conflict. */
      const named = Effect.gen(function* () {
        if (intended === undefined) return Option.none();
        const stored = yield* deliveries.get(intended);
        if (Option.isNone(stored)) return stored;
        const { itemRef: storedItem, state } = stored.value;
        return workItemRefString(storedItem) === workItemRefString(itemRef) &&
          state.kind === kind &&
          state.runtimeModeCeiling === ceiling &&
          sameReviewedExecution(state.reviewedExecution, reviewed)
          ? stored
          : yield* new FactoryDeliveryIdConflictError({ deliveryId: intended });
      });
      /**
       * The start step, for a queued delivery alone: the engine takes it once however many ask,
       * and one further along is returned as it is.
       */
      const started = (delivery: FactoryDeliveryStore.StoredFactoryDelivery) =>
        delivery.state.status !== "queued"
          ? withRuns([delivery]).pipe(
              Effect.map(([found]) => found ?? { ...delivery, stageRuns: [], stageAttempts: {} }),
            )
          : // A storage failure here leaves the delivery queued with nothing launched.
            worker
              .stepWith(delivery.deliveryId, () =>
                Effect.succeed({ event: { type: "start" } as const, value: undefined }),
              )
              .pipe(
                Effect.map(
                  Option.match({
                    onNone: () => ({ ...delivery, stageRuns: [], stageAttempts: {} }),
                    onSome: steppedWithRuns,
                  }),
                ),
              );
      // A delivery the id names needs nothing else to be true: what it was started from may be
      // gone by now, and a repeat still finds it.
      if (intended !== undefined) {
        const existing = yield* itemLocks.withLock(workItemRefString(itemRef), named);
        if (Option.isSome(existing)) return yield* started(existing.value);
      }
      // Owner decision: Break down is the one way to split an item.
      if (kind === "parent" && !(yield* ParentStartsForTests)) {
        return yield* new FactoryParentRetiredError();
      }
      const source = (yield* work.resolveSource(itemRef.sourceId)).stored;
      const { projectId } = source;
      // A review carries its limits and pipeline, whatever the settings say by now.
      // A reviewed delivery runs its review's pipeline (see `deliveryPipeline`).
      const { limits, pipeline } =
        reviewed === undefined
          ? yield* settings.requireDeliverySettings(projectId)
          : { limits: reviewed.limits, pipeline: undefined };
      const project = Option.getOrUndefined(yield* projects.get(projectId));
      if (project === undefined) {
        return yield* new FactoryThreadEffects.FactoryProjectMissingError({ projectId });
      }
      const spanned = yield* requireDeliverableProject(project);
      if (spanned !== undefined && spanned.tracked.length > TASK_FOLDER_DEFAULT_REPOSITORIES_MAX) {
        return yield* new FactoryTooManyRepositoriesError({
          count: spanned.tracked.length,
          max: TASK_FOLDER_DEFAULT_REPOSITORIES_MAX,
        });
      }
      const several =
        spanned === undefined
          ? undefined
          : [
              ...(spanned.projectRoot === undefined ? [] : [spanned.projectRoot]),
              ...spanned.tracked,
            ];
      if (reviewed !== undefined) {
        if (reviewed.repository.projectId !== projectId) {
          return yield* new FactoryReviewedExecutionInvalidError({ reason: "project" });
        }
        if (reviewed.repository.workspaceRoot !== project.workspaceRoot) {
          return yield* new FactoryReviewedExecutionInvalidError({ reason: "repository" });
        }
      } else {
        // A review carries its roles' models. Any other start needs the author's: a planner or
        // reviewer falls back to it, and a parent's children launch on it after the plan.
        yield* threads.requireRoleModel(project, "author");
      }
      const item = yield* work.getItem(itemReader, { ref: itemRef });

      // From reading the item's earlier deliveries to storing this one, no other start of the
      // item runs: a delivery stored meanwhile, then cancelled before its launch made its
      // branch, would otherwise leave this start on the branch it chose.
      let stored = false;
      const queued = yield* Effect.gen(function* () {
        // A start of the same item and id that got here first holds its row by now.
        const raced = yield* named;
        if (Option.isSome(raced)) return raced.value;
        // A new delivery starts over: a cancelled or finished one keeps its branch and worktree.
        const earlier = yield* deliveries.listByItem(itemRef);
        const branch = yield* freshBranchName({
          cwd: several ?? project.workspaceRoot,
          base: workBranchName(item),
          taken: earlier.map(({ state }) => state.branch),
        }).pipe(Effect.provideContext(gitContext));
        const { branches, repositoryMergeOrder } = yield* settings.get(projectId);
        // Across several repositories a parent's branch is made only where the item's work is
        // published (see `FactoryPullRequest.open`); until then a repository without it starts
        // from its own base.
        const workBase = (cwd: string) =>
          itemWorkBase({
            cwd,
            branches,
            item,
            read: (ref) => work.getItem(itemReader, { ref }),
            ...(several === undefined ? {} : { parentBranches: "existing" as const }),
          });
        // One workspace holds every repository, each on the branch from its own base, as a
        // single repository's (see `TaskFolders.create`).
        const repositories =
          several === undefined
            ? undefined
            : yield* Effect.forEach(several, (repositoryPath) =>
                Effect.gen(function* () {
                  const unready = (reason: FactoryRepositoryUnreadyError["reason"]) =>
                    new FactoryRepositoryUnreadyError({
                      repository:
                        path.relative(project.workspaceRoot, repositoryPath) ||
                        path.basename(repositoryPath),
                      reason,
                    });
                  if (yield* hasNoCommit(repositoryPath)) return yield* unready("no_commit");
                  if (yield* hasNoRemote(repositoryPath)) return yield* unready("no_remote");
                  return { path: repositoryPath, baseRef: yield* workBase(repositoryPath) };
                }).pipe(Effect.provideContext(gitContext)),
              );
        // The workspace the first launch asks for (see `agentStage`), checked before any row
        // exists: the launch itself would accept a base with no commit and fail inside the
        // thread. Core's check lets HEAD through in a repository with no commits yet, so Factory
        // looks for one itself.
        if (
          repositories === undefined &&
          (yield* hasNoCommit(project.workspaceRoot).pipe(Effect.provideContext(gitContext)))
        ) {
          return yield* new ThreadLaunch.ThreadLaunchBaseRefError({
            projectId,
            projectTitle: project.title,
            workspaceRoot: project.workspaceRoot,
            baseRef: "HEAD",
          });
        }
        if (
          repositories === undefined &&
          (yield* hasNoRemote(project.workspaceRoot).pipe(Effect.provideContext(gitContext)))
        ) {
          return yield* new FactoryRemoteMissingError({ workspaceRoot: project.workspaceRoot });
        }
        // An item with a parent starts on its parent's branch, made and pushed if it is new. A
        // workspace's project folder starts from its own repository's base when it is one; a plain
        // one has no base: each repository keeps its own.
        const baseRef =
          repositories === undefined
            ? yield* workBase(project.workspaceRoot)
            : (repositories.find(({ path }) => path === spanned?.projectRoot)?.baseRef ?? "HEAD");
        const workspace = { type: "worktree", baseRef, branch } as const;
        yield* launches.checkWorktreeBase({ projectId, workspaceStrategy: workspace });

        const deliveryId = intended ?? FactoryDeliveryId.make(yield* crypto.uuidV4());
        // The insert refuses an item with an active delivery in its transaction, so of two starts
        // only one is stored, and a single item's task row lands with it. The lock is the item's,
        // so another item's start may have stored this id since the check above; this
        // transaction's read holds until it commits.
        return yield* named.pipe(
          Effect.flatMap(
            Option.match({
              onSome: Effect.succeed,
              onNone: () =>
                deliveries
                  .insert({
                    deliveryId,
                    projectId,
                    itemRef,
                    // The round limits stay those the delivery started with.
                    state: queuedDeliveryState({
                      kind,
                      branch: workspace.branch,
                      baseRef: workspace.baseRef,
                      ...(repositories === undefined
                        ? {}
                        : { repositories, mergeOrder: repositoryMergeOrder }),
                      limits: {
                        maxFixRounds: limits.maxFixRounds,
                        maxReviewRounds: limits.maxReviewRounds,
                        ...("maxFollowThroughRounds" in limits
                          ? { maxFollowThroughRounds: limits.maxFollowThroughRounds }
                          : {}),
                      },
                      ...(ceiling === undefined ? {} : { runtimeModeCeiling: ceiling }),
                      ...(reviewed === undefined ? {} : { reviewedExecution: reviewed }),
                      ...(pipeline === undefined ? {} : { pipeline }),
                    }),
                  })
                  .pipe(
                    Effect.tap(() =>
                      kind === "single"
                        ? tasks.insert({ deliveryId, taskId: SINGLE_ITEM_TASK })
                        : Effect.void,
                    ),
                    Effect.tap(() =>
                      Effect.sync(() => {
                        stored = true;
                      }),
                    ),
                  ),
            }),
          ),
          (write) => changes.transact(write),
          Effect.catchTags({
            SqlError: (cause) =>
              Effect.fail(new FactoryStoreError({ operation: "service.start", cause })),
          }),
        );
      }).pipe((locked) => itemLocks.withLock(workItemRefString(itemRef), locked));
      // A new delivery answers whatever result waited on the item; a repeat of one already
      // stored answers nothing. The row is stored by now, so a hold that cannot be dropped must
      // not keep the delivery from starting: its own end writes the item's result again.
      if (stored) {
        yield* Effect.suspend(() => work.clearResult(itemRef)).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("factory could not drop a delivered item's held result", cause),
          ),
        );
      }
      return yield* started(queued);
    },
  );

  /**
   * The item's open linked thread, as Work's own starts judge one: a launch Work has in flight,
   * checked before the thread because it holds until the thread exists, or a thread that is not
   * deleted, settled or archived. A link with neither is a launch that died.
   */
  const openThreadOf = Effect.fn("FactoryService.openThreadOf")(function* (ref: WorkItemRef) {
    const { links } = yield* work.listLinks(itemReader, { ref });
    for (const { threadId } of links) {
      if ((yield* work.isLaunching(threadId)) || (yield* threads.openThread(threadId))) {
        return Option.some(threadId);
      }
    }
    return Option.none<ThreadId>();
  });

  /**
   * The project's todo items, optionally by `label`, a next start would try, in the order it would
   * try them, and those it skips with why; open threads are left to the caller, who reads links
   * only for the items it needs. `incomplete` ends the walk: a source could not be listed whole.
   */
  const listQueue = Effect.fn("FactoryService.listQueue")(function* (
    projectId: ProjectId,
    label: string | undefined,
    inProgress: ReadonlyArray<FactoryDeliveryStore.StoredFactoryDelivery>,
    sourceKinds?: ReadonlyArray<WorkSourceKind>,
  ) {
    const drifted: Array<WorkItemSummary> = [];
    const listed = yield* walkQueue(projectId, label, inProgress, drifted, sourceKinds);
    let moved = false;
    for (const item of drifted) moved = (yield* repairDrift(item.ref)) || moved;
    // Listed again so this read already offers what it moved back.
    return moved ? yield* walkQueue(projectId, label, inProgress, [], sourceKinds) : listed;
  });

  /**
   * Moves back to todo, with a note, an item a delivery's launch moved to in progress once that
   * delivery was cancelled without undoing it or is missing and none of the item is active. Work
   * moves it only if that link auto-started it and nothing linked it since. Runs under the item's
   * start lock, so a delivery starting now counts as active.
   */
  const repairDrift = Effect.fn("FactoryService.repairDriftItem")(
    function* (ref: WorkItemRef) {
      const active = new Set(
        (yield* deliveries.listByItem(ref))
          .filter(({ state }) => !isTerminal(state))
          .map(({ deliveryId }) => deliveryId),
      );
      if (active.size > 0) return false;
      const { links } = yield* work.listLinks(itemReader, { ref });
      const launched = links.flatMap((link) => {
        const deliveryId = FactoryThreadEffects.launchDeliveryId(link.threadId);
        return deliveryId === undefined ? [] : [{ link, deliveryId }];
      });
      // A delivery of another item, such as a parent running on this child's thread, still holds it.
      const done = new Set<FactoryDeliveryId>();
      for (const deliveryId of new Set(launched.map(({ deliveryId }) => deliveryId))) {
        const stored = Option.getOrUndefined(yield* deliveries.get(deliveryId));
        if (stored !== undefined && !isTerminal(stored.state)) return false;
        if (stored?.state.status === "done") done.add(deliveryId);
      }
      const last = launched
        .filter(({ link }) => link.snapshot.autoStarted)
        .toSorted((a, b) => Date.parse(a.link.linkedAt) - Date.parse(b.link.linkedAt))
        .at(-1);
      if (last === undefined) return false;
      // Only a cancel gives the item up, or a row this database lost. A done delivery's item stays
      // where its close-out left it: held in progress for its owner on a merge.
      if (done.has(last.deliveryId)) return false;
      // Every thread of the ended deliveries, so a later one of them does not read as newer work.
      const moved = yield* work.undoAutoStart({
        ref,
        threadIds: launched.map(({ link }) => link.threadId),
      });
      if (!moved) return false;
      yield* Effect.logInfo("factory moved an item with no active delivery back to todo").pipe(
        Effect.annotateLogs({ itemId: ref.itemId, deliveryId: last.deliveryId }),
      );
      // The move stands without its note: a note that cannot be written is only logged.
      yield* work
        .addComment(driftWriter, { ref, body: driftNote(last.deliveryId) })
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("factory could not note an item it moved back to todo", cause),
          ),
        );
      return true;
    },
    (repair, ref) =>
      itemLocks
        .withLock(workItemRefString(ref), repair)
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("factory could not repair an item left in progress", cause).pipe(
                  Effect.as(false),
                ),
          ),
        ),
  );

  const walkQueue = Effect.fn("FactoryService.walkQueue")(function* (
    projectId: ProjectId,
    label: string | undefined,
    inProgress: ReadonlyArray<FactoryDeliveryStore.StoredFactoryDelivery>,
    drifted: Array<WorkItemSummary>,
    sourceKinds: ReadonlyArray<WorkSourceKind> | undefined,
  ) {
    const listedSources = yield* work.listSources(itemReader, {
      projectId,
      includeDisconnected: false,
    });
    const sources = listedSources.sources.filter(
      ({ kind }) => sourceKinds === undefined || sourceKinds.includes(kind),
    );
    // `start` refuses these too; skipping them first saves reading their items and branches.
    const active = new Map(
      inProgress.map(({ itemRef, deliveryId }) => [workItemRefString(itemRef), deliveryId]),
    );
    // The best pick may be anywhere, so every page of every source is read before any start.
    const candidates: Array<WorkItemSummary> = [];
    const skipped: Array<FactoryQueueSkip> = [];
    // Those skipped too, since an item another queued item waits on starts at its priority.
    const queued: Array<WorkItemSummary> = [];
    const listed = (incomplete: boolean, holding?: FactoryQueueHolding) => ({
      candidates: candidates.toSorted(factoryLiftedPickOrder(queued)),
      skipped,
      incomplete,
      ...(holding === undefined ? {} : { holding }),
    });
    for (const source of sources) {
      // Markdown lists unreadable task files as unlabeled items of unknown status, which a label
      // or `todo` filter would hide, so it is listed without its finished items only and filtered
      // here. A finished file, invalid or a duplicate, can never be picked, so it holds nothing.
      // The remote sources fail the page instead, so they filter at the source.
      const filtered = source.kind !== "markdown";
      let cursor: string | null = null;
      let pages = 0;
      const unread = { sourceId: source.sourceId, source: source.label };
      do {
        if (pages === NEXT_PAGES_PER_SOURCE) return listed(true, unread);
        pages += 1;
        // A page Work cannot serve is a part of the listing nobody saw, never an empty one.
        const page: Option.Option<WorkListResult> = yield* Effect.option(
          work.listItems(itemReader, {
            sourceId: source.sourceId,
            ...(filtered
              ? { statuses: ["todo"], ...(label === undefined ? {} : { labels: [label] }) }
              : { statuses: ["todo", "in_progress", "unknown"] }),
            limit: NEXT_PAGE,
            ...(cursor === null ? {} : { cursor }),
          }),
        );
        if (Option.isNone(page) || page.value.stale) return listed(true, unread);
        for (const item of page.value.items) {
          // Work could not read it whole, so what it lists of the item may be wrong, and the
          // item may be the best Ready one. Only filenames leave: never a path or its message.
          if (item.invalid !== null) {
            return listed(true, {
              ...unread,
              item: {
                ref: item.ref,
                key: item.key,
                files: item.invalid.files ?? [],
                problem: item.invalid.code,
              },
            });
          }
          if (!filtered && label !== undefined && !item.labels.includes(label)) continue;
          // Only a Markdown source moves an item on start, and only it is listed whole here.
          if (
            item.status === "in_progress" &&
            !filtered &&
            !active.has(workItemRefString(item.ref))
          ) {
            drifted.push(item);
          }
          if (item.status !== "todo") continue;
          // A source that names its pickup status queues only the items waiting in it.
          if (!workItemAtPickup(source.config, item)) continue;
          queued.push(item);
          if (item.blocked) {
            skipped.push({ item, reason: "blocked", blockedBy: item.blockedBy });
            continue;
          }
          // A result of the item waits on the owner: nothing is delivered again until they act.
          if (workItemHeld(item) && item.held !== undefined) {
            skipped.push({ item, reason: "held", outcome: item.held.outcome });
            continue;
          }
          if (item.labels.includes(FACTORY_NEEDS_OWNER_LABEL)) {
            skipped.push({ item, reason: "needs_owner" });
            continue;
          }
          const deliveryId = active.get(workItemRefString(item.ref));
          if (deliveryId !== undefined) {
            skipped.push({ item, reason: "delivering", deliveryId });
            continue;
          }
          candidates.push(item);
        }
        cursor = page.value.nextCursor;
      } while (cursor !== null);
    }
    return listed(false);
  });

  /**
   * `candidates` in the order a next start tries them: of the first few, those naming no file a
   * running delivery touches (its branch's changes and its item's paths) go first. An item or
   * branch it cannot read touches nothing, so nothing unreadable holds a start.
   */
  const overlapOrder = Effect.fn("FactoryService.overlapOrder")(function* (
    workspaceRoot: string,
    projectId: ProjectId,
    candidates: ReadonlyArray<WorkItemSummary>,
    inProgress: ReadonlyArray<FactoryDeliveryStore.StoredFactoryDelivery>,
  ) {
    const running = inProgress.filter((delivery) => delivery.projectId === projectId);
    const unchanged = { order: candidates, overlapping: [] as ReadonlyArray<WorkItemSummary> };
    if (running.length === 0 || candidates.length === 0) return unchanged;
    const fileSystem = Context.get(gitContext, FileSystem.FileSystem);
    const exists = new Map<string, boolean>();
    const named = Effect.fn("FactoryService.namedPaths")(function* (ref: WorkItemRef) {
      const body = yield* work.getItem(itemReader, { ref }).pipe(
        Effect.map((item) => item.body),
        Effect.orElseSucceed(() => ""),
      );
      const paths: Array<string> = [];
      for (const path of namedPathCandidates(body)) {
        let found = exists.get(path);
        if (found === undefined) {
          found = yield* fileSystem
            .exists(`${workspaceRoot}/${path}`)
            .pipe(Effect.orElseSucceed(() => false));
          exists.set(path, found);
        }
        if (found) paths.push(path);
      }
      return paths;
    });
    const busy = new Set<string>();
    const readWorktrees = new Set<string>();
    for (const { itemRef, state } of running) {
      for (const path of yield* named(itemRef)) busy.add(path);
      const { worktreePath, baseline } = state;
      // A child shares its parent's worktree, so one read covers both.
      if (worktreePath === null || baseline === null || readWorktrees.has(worktreePath)) continue;
      readWorktrees.add(worktreePath);
      const changed = yield* readChangedPaths(worktreePath, baseline, "HEAD").pipe(
        Effect.provideContext(gitContext),
        Effect.orElseSucceed(() => []),
      );
      for (const path of changed) busy.add(path);
    }
    if (busy.size === 0) return unchanged;
    const compared: Array<{ item: WorkItemSummary; paths: ReadonlyArray<string> }> = [];
    for (const item of candidates.slice(0, FACTORY_NEXT_OVERLAP_CANDIDATES)) {
      compared.push({ item, paths: yield* named(item.ref) });
    }
    const { order, overlapping } = orderAvoidingOverlap(compared, [...busy]);
    return { order: [...order, ...candidates.slice(FACTORY_NEXT_OVERLAP_CANDIDATES)], overlapping };
  });

  /** The project's queue as `listQueue` lists it, its candidates in the order a start tries them. */
  const orderedQueue = Effect.fn("FactoryService.orderedQueue")(function* (
    workspaceRoot: string,
    projectId: ProjectId,
    label: string | undefined,
    inProgress: ReadonlyArray<FactoryDeliveryStore.StoredFactoryDelivery>,
  ) {
    const listed = yield* listQueue(projectId, label, inProgress);
    if (listed.incomplete) return { ...listed, overlapping: [] };
    const { order, overlapping } = yield* overlapOrder(
      workspaceRoot,
      projectId,
      listed.candidates,
      inProgress,
    );
    return { ...listed, candidates: order, overlapping };
  });

  const queue: FactoryService["Service"]["queue"] = Effect.fn("FactoryService.queue")(function* ({
    projectId,
    label,
    limit,
  }) {
    const inProgress = yield* deliveries.listActive();
    // A project it cannot read lists in pick order, as a start would refuse it anyway.
    const project = Option.getOrUndefined(
      yield* projects.get(projectId).pipe(Effect.orElseSucceed(() => Option.none())),
    );
    // A start would refuse every item for the project, so each is listed with that reason. A
    // plan that cannot be read leaves the queue as it is: a start would say why.
    const refused =
      project === undefined
        ? undefined
        : yield* requireDeliverableProject(project).pipe(
            Effect.flip,
            Effect.map((error) =>
              error._tag === "TaskFolderError"
                ? undefined
                : { reason: "project_refused" as const, error },
            ),
            Effect.orElseSucceed(() => undefined),
          );
    const listed =
      project === undefined || refused !== undefined
        ? yield* listQueue(projectId, label, inProgress)
        : yield* orderedQueue(project.workspaceRoot, projectId, label, inProgress);
    if (refused !== undefined) {
      return {
        queue: [],
        truncated: listed.candidates.length > limit,
        notStarting: [
          ...listed.skipped,
          ...listed.candidates.slice(0, limit).map((item) => ({ item, ...refused })),
        ],
        incomplete: listed.incomplete,
      };
    }
    const ready: Array<WorkItemSummary> = [];
    const open: Array<FactoryQueueSkip> = [];
    const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
    for (const item of listed.candidates.slice(0, limit)) {
      const failure = failureHolding(item, nowMillis);
      if (failure !== undefined) {
        open.push({ item, reason: "start_failed", failure });
        continue;
      }
      const threadId = yield* openThreadOf(item.ref);
      if (Option.isSome(threadId)) {
        open.push({ item, reason: "open_thread", threadId: threadId.value });
      } else {
        ready.push(item);
      }
    }
    return {
      queue: ready,
      truncated: listed.candidates.length > limit,
      notStarting: [...listed.skipped, ...open],
      incomplete: listed.incomplete,
    };
  });

  /** The first block reason and stage two or more of the project's deliveries share, if any. */
  const sharedBlock = Effect.fn("FactoryService.sharedBlock")(function* (projectId: ProjectId) {
    const groups = new Map<string, Extract<FactoryStartNextResult, { type: "paused" }>>();
    const listed = yield* deliveries.list({ projectId, activeOnly: true });
    for (const { itemRef, state } of listed.toReversed()) {
      if (state.status !== "blocked" || state.block === null) continue;
      const key = `${state.block.reason} ${state.stage ?? ""}`;
      const group = groups.get(key);
      const item = workItemRefString(itemRef);
      groups.set(
        key,
        group === undefined
          ? { type: "paused", reason: state.block.reason, stage: state.stage, items: [item] }
          : { ...group, items: [...group.items, item] },
      );
    }
    return [...groups.values()].find(({ items }) => items.length >= 2);
  });

  /** What holds the project's next start, given its settings and every active delivery. */
  const holdOf = Effect.fn("FactoryService.holdOf")(function* (
    projectId: ProjectId,
    {
      limits,
      ...commands
    }: Pick<FactoryProjectSettings, "limits" | "mainCheckCommand" | "verifyCommand">,
    inProgress: ReadonlyArray<FactoryDeliveryStore.StoredFactoryDelivery>,
    authorModel: ModelSelection | undefined,
    mainFailing: "holds" | "ignored" = "holds",
  ) {
    // A failing main fails every new item's verify too. No command to check main holds nothing.
    if (mainFailing === "holds" && factoryMainCheckCommand(commands) !== null) {
      // Held from a merge's close-out until its check ends, so Work's debounced signal cannot
      // start an item on the result before it.
      const checking = Option.getOrUndefined(yield* worker.mainCheckPending(projectId));
      if (checking !== undefined) {
        return { type: "main_checking", commit: checking.commit } as const;
      }
      const last = Option.getOrUndefined(yield* settings.mainCheck(projectId));
      if (last !== undefined && !last.passed) {
        return { type: "main_failing", commit: last.commit, logPath: last.logPath } as const;
      }
    }
    // Checked before the limit: the shared block is what the owner has to act on.
    const paused = yield* sharedBlock(projectId);
    if (paused !== undefined) return paused;
    // A new delivery's author would fail on the limit its model hit, as its stage did.
    const limitedUntil = inProgress
      .filter(({ projectId: own }) => own === projectId)
      .flatMap(({ state }) => {
        const limit = waitsOnLimit(state);
        return limit !== undefined &&
          limit.instanceId === authorModel?.instanceId &&
          limit.model === authorModel.model
          ? [limit.resetAt]
          : [];
      })
      .toSorted((a, b) => Date.parse(b) - Date.parse(a))[0];
    if (limitedUntil !== undefined) {
      return { type: "usage_limited", resetAt: limitedUntil } as const;
    }
    // A blocked delivery waits on its owner and holds no place.
    const ownActive = inProgress.filter(
      (delivery) =>
        delivery.projectId === projectId &&
        factoryCountsAgainstLimit({
          status: delivery.state.status,
          child: delivery.parentId !== null,
        }),
    ).length;
    const limit = limits.maxActiveDeliveries;
    if (limit !== null && ownActive >= limit) {
      return { type: "at_limit", active: ownActive, limit } as const;
    }
    return undefined;
  });

  const startNext: FactoryService["Service"]["startNext"] = Effect.fn("FactoryService.startNext")(
    function* ({ projectId, label, runtimeModeCeiling }) {
      const project = Option.getOrUndefined(yield* projects.get(projectId));
      if (project === undefined) {
        return yield* new FactoryThreadEffects.FactoryProjectMissingError({ projectId });
      }
      // Every item would be refused for this, so none is read or tried.
      yield* requireDeliverableProject(project);
      // Every start would be refused without these, so a scheduled run hears it even with nothing
      // Ready.
      const deliverySettings = yield* settings.requireDeliverySettings(projectId);
      const authorModel = yield* threads.requireRoleModel(project, "author");
      const inProgress = yield* deliveries.listActive();
      const held = yield* holdOf(projectId, deliverySettings, inProgress, authorModel);
      // A failed main check lets its fix item start, under every other hold, and nothing else.
      const fixOnly =
        held?.type === "main_failing"
          ? Option.getOrUndefined(yield* settings.mainCheck(projectId))?.fixItem
          : undefined;
      if (held !== undefined) {
        if (fixOnly === undefined) return held;
        const other = yield* holdOf(
          projectId,
          deliverySettings,
          inProgress,
          authorModel,
          "ignored",
        );
        if (other !== undefined) return held;
      }
      const listed = yield* orderedQueue(project.workspaceRoot, projectId, label, inProgress);
      lastOverlapping.set(
        projectId,
        listed.overlapping.map(({ ref }) => ref),
      );
      if (listed.incomplete) {
        return (
          held ??
          ({
            type: "nothing_ready",
            incomplete: true,
            ...(listed.holding === undefined ? {} : { holding: listed.holding }),
          } as const)
        );
      }
      // An item that left the queue starts over when it is queued again.
      const queued = new Set(listed.candidates.map(({ ref }) => workItemRefString(ref)));
      for (const [ref, failed] of startFailures) {
        if (failed.projectId === projectId && !queued.has(ref)) startFailures.delete(ref);
      }
      const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
      for (const item of listed.candidates) {
        if (fixOnly !== undefined && workItemRefString(item.ref) !== workItemRefString(fixOnly)) {
          continue;
        }
        // Checked in pick order, so only the items tried read their links.
        if (failureHolding(item, nowMillis) !== undefined) continue;
        if (Option.isSome(yield* openThreadOf(item.ref))) continue;
        const started = yield* start({
          itemRef: item.ref,
          ...(runtimeModeCeiling === undefined ? {} : { runtimeModeCeiling }),
        }).pipe(
          Effect.asSome,
          Effect.catch((error) => {
            // A concurrent start took it first; the next Ready item is this call's.
            if (error._tag === "FactoryDeliveryActive") return Effect.succeedNone;
            const reason = itemStartFailure(error);
            if (reason === undefined) return Effect.fail(error);
            // Only this item cannot start: it waits, and the items behind it go on.
            return rememberFailure(projectId, item, reason).pipe(
              Effect.andThen(
                Effect.logWarning("factory could not start an item and goes on to the next", {
                  item: workItemRefString(item.ref),
                  reason,
                  cause: error,
                }),
              ),
              Effect.as(Option.none()),
            );
          }),
        );
        if (Option.isSome(started)) {
          const startedKey = workItemRefString(item.ref);
          startFailures.delete(startedKey);
          lastOverlapping.set(
            projectId,
            (lastOverlapping.get(projectId) ?? []).filter(
              (ref) => workItemRefString(ref) !== startedKey,
            ),
          );
          return { type: "started", delivery: started.value } as const;
        }
      }
      return held ?? ({ type: "nothing_ready", incomplete: false } as const);
    },
    (effect, { projectId }) => nextLocks.withLock(projectId, effect),
  );

  const submitReview: FactoryService["Service"]["submitReview"] = Effect.fn(
    "FactoryService.submitReview",
  )(function* ({ threadId, review }) {
    const refuse = (reason: FactoryReviewRefusedError["reason"]) =>
      Effect.fail(new FactoryReviewRefusedError({ threadId, reason }));
    // A reviewer thread belongs to the one delivery that launched it.
    const owner = (yield* deliveries.listActive()).find(
      ({ state }) => state.threads.reviewer === threadId,
    );
    if (owner === undefined) return yield* refuse("not_reviewer");
    const { deliveryId } = owner;

    // Judged and recorded under the delivery's lock, so the run cannot end in between: the
    // engine then takes the judgment exactly when these checks pass.
    const stepped = yield* worker.stepWith(deliveryId, (current) =>
      Effect.gen(function* () {
        const { state } = current;
        const { awaiting } = state;
        if (state.threads.reviewer !== threadId) return yield* refuse("not_reviewer");
        const integrating = state.stage === "integrate";
        // A stopping delivery still finishes its review round.
        if (
          !runsStages(state) ||
          (state.stage !== "review" && !integrating) ||
          awaiting?.type !== "run" ||
          awaiting.threadId !== threadId
        ) {
          return yield* refuse("review_not_active");
        }
        // As for a plan: a tool call names its thread, not its run, and a later turn of the
        // integrate reviewer can be live before the awaited run's end reaches the parent.
        if (integrating && (yield* threads.liveRun(threadId)) !== awaiting.runId) {
          return yield* refuse("review_not_active");
        }
        if (acceptedReview(state) !== undefined) return yield* refuse("already_accepted");
        const judgment = yield* reviews.judge(current, { source: "mcp", threadId, review });
        const event: FactoryEvent = {
          type: "review.submitted",
          round: state.reviewRound,
          threadId,
          runId: awaiting.runId,
          judgment,
        };
        return { event, value: { judgment, round: state.reviewRound } };
      }),
    );
    // Deliveries are never deleted, so this one is still stored.
    if (Option.isNone(stepped)) return yield* refuse("not_reviewer");
    const { delivery, value } = stepped.value;
    const { judgment } = value;
    switch (judgment.type) {
      case "accepted":
        yield* threads.declineReviewerApprovals(threadId);
        return { deliveryId, review: { ...judgment.review, round: value.round } };
      case "invalid":
        return yield* new FactoryReviewInvalidError({
          deliveryId,
          problems: judgment.problems,
          blocked: delivery.state.status === "blocked",
        });
      case "code_changed":
        return yield* new FactoryReviewCodeChangedError({ deliveryId, changes: judgment.changes });
    }
  });

  const submitPlan: FactoryService["Service"]["submitPlan"] = Effect.fn(
    "FactoryService.submitPlan",
  )(function* ({ threadId, plan }) {
    const refuse = (reason: FactoryPlanRefusedError["reason"]) =>
      Effect.fail(new FactoryPlanRefusedError({ threadId, reason }));
    // A planner thread belongs to the one delivery that launched it.
    const owner = (yield* deliveries.listActive()).find(
      ({ state }) => state.threads.planner === threadId,
    );
    if (owner === undefined) return yield* refuse("not_planner");
    const { deliveryId } = owner;

    // Judged and recorded under the delivery's lock, so the run cannot end in between: the
    // engine then takes the judgment exactly when these checks pass.
    const stepped = yield* worker.stepWith(deliveryId, (current) =>
      Effect.gen(function* () {
        const { state } = current;
        const { awaiting } = state;
        if (state.threads.planner !== threadId) return yield* refuse("not_planner");
        // A stopping delivery still finishes its plan round.
        if (
          !runsStages(state) ||
          state.stage !== "plan" ||
          awaiting?.type !== "run" ||
          awaiting.threadId !== threadId
        ) {
          return yield* refuse("plan_not_active");
        }
        // A tool call names its thread, not its run, so the run the thread is live in is read
        // here, under the lock. A later turn of the thread can be live before the awaited run's
        // end reaches the delivery, and its plan must never stand as the awaited run's.
        if ((yield* threads.liveRun(threadId)) !== awaiting.runId) {
          return yield* refuse("plan_not_active");
        }
        if (acceptedPlan(state) !== undefined) return yield* refuse("already_accepted");
        const judgment = yield* plans.judge(current, { source: "mcp", threadId, plan });
        const event: FactoryEvent = {
          type: "plan.submitted",
          round: state.planRound,
          threadId,
          runId: awaiting.runId,
          judgment,
        };
        return { event, value: { judgment, round: state.planRound } };
      }),
    );
    // Deliveries are never deleted, so this one is still stored.
    if (Option.isNone(stepped)) return yield* refuse("not_planner");
    const { delivery, value } = stepped.value;
    const { judgment } = value;
    return judgment.type === "accepted"
      ? { deliveryId, plan: { ...judgment.plan, round: value.round } }
      : yield* new FactoryPlanInvalidError({
          deliveryId,
          problems: judgment.problems,
          blocked: delivery.state.status === "blocked",
        });
  });

  const submitDone: FactoryService["Service"]["submitDone"] = Effect.fn(
    "FactoryService.submitDone",
  )(function* ({ threadId, report }) {
    const refuse = (reason: FactoryDoneRefusedError["reason"]) =>
      Effect.fail(new FactoryDoneRefusedError({ threadId, reason }));
    const owner = (yield* deliveries.listActive()).find(
      ({ state }) => state.threads.author === threadId,
    );
    if (owner === undefined) return yield* refuse("not_author");
    const { deliveryId } = owner;
    // Taken under the delivery's lock, so the run cannot end between these checks and the step.
    const stepped = yield* worker.stepWith(deliveryId, (current) =>
      Effect.gen(function* () {
        const { state } = current;
        const { awaiting } = state;
        if (state.threads.author !== threadId) return yield* refuse("not_author");
        if (state.kind !== "single" || state.pullRequest !== null) {
          return yield* refuse("done_not_offered");
        }
        if (
          !runsStages(state) ||
          (state.stage !== "author" && state.stage !== "repair") ||
          awaiting?.type !== "run" ||
          awaiting.threadId !== threadId ||
          (yield* threads.liveRun(threadId)) !== awaiting.runId
        ) {
          return yield* refuse("done_not_active");
        }
        // Verify and review judge the base as it is: a change of the author's would go unpublished.
        const untouched =
          state.worktreePath !== null &&
          state.baseline !== null &&
          (yield* readWorktreeState(state.worktreePath).pipe(
            Effect.map(({ headSha, clean }) => clean && headSha === state.baseline),
            Effect.catchTags({
              FactoryWorktreeMissingError: () => Effect.succeed(false),
              FactoryBranchReadError: () => Effect.succeed(false),
            }),
            Effect.provideContext(gitContext),
          ));
        if (!untouched) return yield* refuse("branch_changed");
        const event: FactoryEvent = {
          type: "done.reported",
          threadId,
          runId: awaiting.runId,
          report,
        };
        return { event, value: undefined };
      }),
    );
    if (Option.isNone(stepped)) return yield* refuse("not_author");
    return { deliveryId };
  });

  const askOwner: FactoryService["Service"]["askOwner"] = Effect.fn("FactoryService.askOwner")(
    function* ({ threadId, questions }) {
      const refuse = (reason: FactoryOwnerAskRefusedError["reason"]) =>
        Effect.fail(new FactoryOwnerAskRefusedError({ threadId, reason }));
      const owner = (yield* deliveries.listActive()).find(
        ({ state }) => state.threads.author === threadId,
      );
      if (owner === undefined) return yield* refuse("not_author");
      const { deliveryId } = owner;
      // Taken under the delivery's lock, so the run cannot end between these checks and the step.
      const stepped = yield* worker.stepWith(deliveryId, (current) =>
        Effect.gen(function* () {
          const { state } = current;
          const { awaiting } = state;
          if (state.threads.author !== threadId) return yield* refuse("not_author");
          if (
            !runsStages(state) ||
            (state.stage !== "author" && state.stage !== "repair") ||
            awaiting?.type !== "run" ||
            awaiting.threadId !== threadId ||
            (yield* threads.liveRun(threadId)) !== awaiting.runId
          ) {
            return yield* refuse("ask_not_active");
          }
          const event: FactoryEvent = {
            type: "owner.asked",
            threadId,
            runId: awaiting.runId,
            questions,
          };
          return { event, value: undefined };
        }),
      );
      if (Option.isNone(stepped)) return yield* refuse("not_author");
      return { deliveryId };
    },
  );

  // Both decide and step under the delivery's lock, so no run end or effect result lands between
  // the status they check and the step.
  const stop: FactoryService["Service"]["stop"] = Effect.fn("FactoryService.stop")(
    function* (deliveryId) {
      const stepped = yield* worker.stepWith(deliveryId, ({ state }) =>
        runsStages(state)
          ? Effect.succeed({ event: { type: "stop" } as const, value: undefined })
          : Effect.fail(new FactoryStopRefusedError({ deliveryId, status: state.status })),
      );
      if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
      return steppedWithRuns(stepped.value);
    },
  );

  /**
   * The owner's own messages in the thread that asked, since the delivery blocked `owner_decision`,
   * oldest first. Factory's turns and agents' messages are not theirs. None when the thread cannot
   * be read.
   */
  const ownerRepliesOf = (delivery: FactoryDeliveryStore.StoredFactoryDelivery) => {
    const { block } = delivery.state;
    if (block?.reason !== "owner_decision") return Effect.succeed([]);
    const blockedAt = Date.parse(delivery.updatedAt);
    return threads.userMessages(block.threadId).pipe(
      Effect.map((messages) =>
        messages
          .filter(
            (message) =>
              isOwnerClientMessage(message) &&
              message.text.trim().length > 0 &&
              DateTime.toEpochMillis(message.createdAt) >= blockedAt,
          )
          .map((message) => ({
            id: message.id,
            at: DateTime.toEpochMillis(message.createdAt),
            text: message.text.trim(),
          })),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("factory could not read the owner's replies", cause).pipe(Effect.as([])),
      ),
    );
  };

  /**
   * The owner's answer to a delivery blocked `owner_decision`: their messages in the thread that
   * asked and the comments people left on its item since it blocked, oldest first, as one text.
   * Work's own posts, Factory's updates among them, are not answers. None when there are none, or
   * neither can be read: the asker then goes on without one.
   */
  const ownerAnswerOf = Effect.fn("FactoryService.ownerAnswerOf")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
  ) {
    const blockedAt = Date.parse(delivery.updatedAt);
    const replies = yield* ownerRepliesOf(delivery);
    const comments = yield* work.getItem(itemReader, { ref: delivery.itemRef }).pipe(
      Effect.map((item) => item.comments),
      Effect.catchCause((cause) =>
        Effect.logWarning("factory could not read the owner's answer", cause).pipe(
          Effect.as([] as ReadonlyArray<WorkComment>),
        ),
      ),
    );
    const answers = [
      ...replies,
      ...comments
        .filter(
          (comment) =>
            comment.postedByWork !== true &&
            comment.body.trim().length > 0 &&
            Date.parse(comment.createdAt) >= blockedAt,
        )
        .map((comment) => ({
          at: Date.parse(comment.createdAt),
          text:
            comment.author === null
              ? comment.body.trim()
              : `${comment.author.label}: ${comment.body.trim()}`,
        })),
    ]
      .toSorted((left, right) => left.at - right.at)
      .map(({ text }) => text);
    return answers.length === 0 ? undefined : answers.join("\n\n");
  });

  /**
   * What a resume of a stopped or blocked delivery finds: which of its threads are gone and, once
   * its author has launched, its branch, HEAD and the commit its task was approved for. A parent
   * has no author, but once it recorded the thread its pull request is linked to, its follow-through
   * rounds' turns go there, and its branch is read as an author's is.
   */
  const resumeCheck = Effect.fn("FactoryService.resumeCheck")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
  ) {
    const { deliveryId, state } = delivery;
    const ownerAnswer =
      state.block?.reason === "owner_decision" ? yield* ownerAnswerOf(delivery) : undefined;
    const answered = ownerAnswer === undefined ? {} : { ownerAnswer };
    const recorded = [
      ...new Set([
        ...Object.values(state.threads),
        state.pullRequestThread,
        followUpReviewerThread(state),
      ]),
    ].filter((threadId): threadId is ThreadId => threadId !== undefined);
    const gone = yield* Effect.filter(recorded, (threadId) =>
      threads.threadState(threadId).pipe(Effect.map((found) => found !== "present")),
    );
    if (state.threads.author === undefined && state.pullRequestThread === undefined) {
      // An author or planner launch whose result was never recorded is issued again and
      // replays the thread it made, if any; a thread it made and the owner deleted since blocks
      // instead.
      const lostLaunch = (launch: FactoryLaunchEffect | undefined) =>
        launch === undefined
          ? Effect.succeed({ found: "missing" as const, deleted: [] })
          : threads.launchState(delivery, launch).pipe(
              Effect.map((found) => ({
                found,
                deleted:
                  found === "deleted"
                    ? [FactoryThreadEffects.launchThreadId(deliveryId, launch.id)]
                    : [],
              })),
            );
      const author = yield* lostLaunch(unrecordedAuthorLaunch(state));
      const plannerLaunch = unrecordedPlannerLaunch(state);
      const planner = yield* lostLaunch(plannerLaunch);
      return {
        deletedThreads: [...gone, ...author.deleted, ...planner.deleted],
        unrecordedAuthorRunEnded: author.found === "ended",
        ...(plannerLaunch === undefined
          ? {}
          : { unrecordedPlannerRunEnded: planner.found === "ended" }),
        worktree: null,
        ...answered,
      } satisfies FactoryResumeCheck;
    }
    // A workspace's repository whose worktree is gone comes back from its branch first.
    const unrestored =
      taskFolders === undefined
        ? []
        : yield* checkoutsOf(state).pipe(
            Effect.flatMap((checkouts) =>
              checkouts === null
                ? Effect.succeed([])
                : restoreWorkspace(taskFolders, state, checkouts),
            ),
            Effect.catchTags({ FactoryBranchReadError: () => Effect.succeed([]) }),
            Effect.provideContext(gitContext),
            Effect.provideService(Path.Path, path),
          );
    const settle: FactorySettleResult =
      unrestored.length > 0
        ? { status: "unrepairable", problems: unrestored }
        : yield* readSettle(state, checkoutsOf).pipe(Effect.provideContext(gitContext));
    // A worktree that cannot be read does not settle, and is never the approved commit. A
    // workspace of several repositories is read as one, as its receipts record it.
    const { worktreePath } = state;
    const commit =
      worktreePath === null
        ? null
        : yield* checkoutsOf(state).pipe(
            Effect.flatMap((checkouts) => readDeliveryWorkspace(worktreePath, checkouts)),
            Effect.map(({ headSha, tree }) => ({ headSha, tree })),
            Effect.catchTags({
              FactoryWorktreeMissingError: () => Effect.succeed(null),
              FactoryBranchReadError: () => Effect.succeed(null),
            }),
            Effect.provideContext(gitContext),
          );
    const stored = yield* tasks.listByDelivery(deliveryId);
    const approvedSha = stored.length === 1 ? (stored[0]?.lastReviewedSha ?? null) : null;
    return {
      deletedThreads: gone,
      unrecordedAuthorRunEnded: false,
      worktree: { settle, commit, approvedSha },
      ...answered,
    } satisfies FactoryResumeCheck;
  });

  // Decided under the delivery's lock, like stop and cancel: the worktree is read and judged with
  // no run end or effect result landing in between.
  const resumeStep = Effect.fn("FactoryService.resumeStep")(function* (
    deliveryId: FactoryDeliveryId,
    owedBy?: FactoryReviewedExecution["receiptId"],
  ) {
    // First, under the delivery's lock, what a PR stage a restart cut short published: the
    // resume clears its block, which is then all that says the stage ran, and a cancel after
    // it would leave that stage's watch on. Its records do not change, so what this found
    // still holds when the resume is decided.
    if ((yield* worker.recoverPullRequest(deliveryId)) === "unknown") {
      return yield* new FactoryPullRequestUnknownError({ deliveryId });
    }
    const stepped = yield* worker.stepWith(deliveryId, (current) =>
      Effect.gen(function* () {
        const { status } = current.state;
        if (
          owedBy !== undefined &&
          (current.state.reviewResumeOwed !== owedBy || isTerminal(current.state))
        ) {
          return yield* new FactoryResumeNotOwedError({ deliveryId });
        }
        if (status === "stopping") {
          return { event: { type: "resume", check: null } as const, value: undefined };
        }
        if (status !== "stopped" && status !== "blocked") {
          return yield* new FactoryResumeRefusedError({ deliveryId, status });
        }
        // A run that failed on a usage limit core can still continue at its reset: running it
        // again now would only fail the same way, so the delivery waits for the reset instead,
        // unless that reset is so long past that the wait would only block again.
        const { block } = current.state;
        if (block?.reason === "run_ended" && block.runStatus === "failed") {
          const limit = yield* threads
            .runUsageLimit(block.threadId, block.runId)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("factory could not read a failed run's usage limit", cause).pipe(
                  Effect.as(undefined),
                ),
              ),
            );
          if (
            limit !== undefined &&
            !limitWaitOverdue(limit, DateTime.toEpochMillis(yield* DateTime.now))
          ) {
            const event = {
              type: "run.limited",
              threadId: block.threadId,
              runId: block.runId,
              limit,
            } as const;
            return { event, value: undefined };
          }
        }
        const check = yield* resumeCheck(current);
        // A push refused for a token scope goes again only once the forge reports the scope.
        const scope = block?.reason === "effect_failed" ? block.credentialScope : undefined;
        const missing =
          scope !== undefined && (yield* forgeScopes.holds(scope.host, scope.scope)) === false;
        return {
          event: {
            type: "resume",
            check: missing ? { ...check, credentialScopeMissing: true } : check,
          } as const,
          value: undefined,
        };
      }),
    );
    if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
    return steppedWithRuns(stepped.value);
  });

  /** The delivery blocked `owner_decision` by a question asked on the thread, if any. */
  const askedOn = (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery | undefined,
    threadId: ThreadId,
  ) =>
    delivery !== undefined &&
    delivery.state.status === "blocked" &&
    delivery.state.block?.reason === "owner_decision" &&
    delivery.state.block.threadId === threadId;

  const answerInThread: FactoryService["Service"]["answerInThread"] = Effect.fn(
    "FactoryService.answerInThread",
  )(function* ({ threadId, runId, userMessageId }) {
    const deliveryId = FactoryThreadEffects.launchDeliveryId(threadId);
    if (deliveryId === undefined) return undefined;
    if (!askedOn(Option.getOrUndefined(yield* deliveries.get(deliveryId)), threadId)) {
      return undefined;
    }
    // Decided again under the delivery's lock, as Resume is: nothing lands in between.
    const stepped = yield* worker
      .stepWith(deliveryId, (current) =>
        Effect.gen(function* () {
          if (!askedOn(current, threadId)) {
            return yield* new FactoryResumeRefusedError({
              deliveryId,
              status: current.state.status,
            });
          }
          const replies = yield* ownerRepliesOf(current);
          if (!replies.some((reply) => reply.id === userMessageId)) {
            return yield* new FactoryResumeRefusedError({
              deliveryId,
              status: current.state.status,
            });
          }
          const check = yield* resumeCheck(current);
          return {
            event: { type: "resume", check: { ...check, answerRun: runId } } as const,
            value: undefined,
          };
        }),
      )
      .pipe(Effect.catchTags({ FactoryResumeRefusedError: () => Effect.succeedNone }));
    return Option.isNone(stepped) ? undefined : steppedWithRuns(stepped.value);
  });

  const retryUnreadableBases: FactoryService["Service"]["retryUnreadableBases"] = Effect.gen(
    function* () {
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      for (const { deliveryId, state } of yield* deliveries.listActive()) {
        const effectId = baseRetryDue(state, nowMs);
        if (effectId === undefined) continue;
        const block = state.block?.reason === "effect_failed" ? state.block : undefined;
        yield* Effect.logInfo("factory tries a merge whose base it could not read again", {
          deliveryId,
          try: (block?.baseUnreadable?.tries ?? 0) + 1,
        });
        yield* worker
          .stepWith(deliveryId, (current) =>
            Effect.gen(function* () {
              const due = baseRetryDue(current.state, nowMs) === effectId;
              const check = due ? yield* resumeCheck(current) : null;
              return {
                event: { type: "resume", check, baseTry: { effectId } } as const,
                value: undefined,
              };
            }),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning("factory could not try a merge again", cause),
            ),
          );
      }
    },
  ).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("factory could not list merges to try again", cause),
    ),
  );

  const resume: FactoryService["Service"]["resume"] = (deliveryId) =>
    resumeStep(deliveryId).pipe(
      Effect.catchTags({ FactoryResumeNotOwedError: (cause) => Effect.die(cause) }),
    );

  const resumeOwedByReview: FactoryService["Service"]["resumeOwedByReview"] = (
    deliveryId,
    receiptId,
  ) =>
    resumeStep(deliveryId, receiptId).pipe(
      Effect.catchTags({ FactoryResumeNotOwedError: () => Effect.succeed(null) }),
    );

  const amendReviewedAllowance: FactoryService["Service"]["amendReviewedAllowance"] = Effect.fn(
    "FactoryService.amendReviewedAllowance",
  )(function* ({ deliveryId, receiptId, reviewVersion, allowances }) {
    const refuse = (reason: FactoryReviewedAmendmentRefusedError["reason"]) =>
      new FactoryReviewedAmendmentRefusedError({ deliveryId, reason });
    const stepped = yield* worker.stepWith(deliveryId, ({ state }) =>
      Effect.gen(function* () {
        const { reviewedExecution: reviewed } = state;
        if (reviewed === undefined) return yield* refuse("not_reviewed");
        if (isTerminal(state)) return yield* refuse("ended");
        const { limits } = reviewed;
        if (state.supersededReceipts?.includes(receiptId) === true) {
          return yield* refuse("reused_receipt");
        }
        if (reviewed.receiptId === receiptId) {
          const same =
            limits.maxFixRounds === allowances.maxFixRounds &&
            limits.maxReviewRounds === allowances.maxReviewRounds &&
            limits.maxFixCommitTurns === allowances.maxFixCommitTurns;
          if (!same) return yield* refuse("same_receipt");
        } else {
          if (reviewVersion <= reviewed.reviewVersion) return yield* refuse("stale_version");
          if (
            allowances.maxFixRounds < limits.maxFixRounds ||
            allowances.maxReviewRounds < limits.maxReviewRounds ||
            allowances.maxFixCommitTurns < limits.maxFixCommitTurns
          ) {
            return yield* refuse("lower_allowance");
          }
        }
        const event: FactoryEvent = {
          type: "reviewed.amended",
          receiptId,
          reviewVersion,
          allowances,
        };
        return { event, value: undefined };
      }),
    );
    if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
    return steppedWithRuns(stepped.value);
  });

  const rebindReviewed: FactoryService["Service"]["rebindReviewed"] = Effect.fn(
    "FactoryService.rebindReviewed",
  )(function* ({ deliveryId, execution, resume }) {
    const refuse = (reason: FactoryReviewedRebindRefusedError["reason"]) =>
      new FactoryReviewedRebindRefusedError({ deliveryId, reason });
    const stepped = yield* worker.stepWith(deliveryId, ({ projectId, state }) =>
      Effect.gen(function* () {
        const { reviewedExecution: reviewed } = state;
        if (reviewed === undefined) return yield* refuse("not_reviewed");
        const event: FactoryEvent = {
          type: "reviewed.rebound",
          execution,
          owesResume: resume !== undefined,
        };
        if (reviewed.receiptId === execution.receiptId) return { event, value: undefined };
        if (state.supersededReceipts?.includes(execution.receiptId) === true) {
          return yield* refuse("reused_receipt");
        }
        if (isTerminal(state)) return yield* refuse("ended");
        if (execution.repository.projectId !== projectId) return yield* refuse("project");
        if (execution.reviewVersion <= reviewed.reviewVersion) {
          return yield* refuse("stale_version");
        }
        const atRest =
          state.status === "stopped" ||
          state.status === "blocked" ||
          state.status === "queued" ||
          state.awaiting?.type === "child";
        if (!atRest || (resume !== undefined && resume.effectsIssued !== state.effectsIssued)) {
          return yield* refuse("not_at_rest");
        }
        return { event, value: undefined };
      }),
    );
    if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
    return steppedWithRuns(stepped.value);
  });

  const cancel: FactoryService["Service"]["cancel"] = Effect.fn("FactoryService.cancel")(
    function* (deliveryId) {
      const stepped = yield* worker.stepWith(deliveryId, ({ state }) =>
        isTerminal(state)
          ? Effect.fail(new FactoryCancelRefusedError({ deliveryId, status: state.status }))
          : Effect.succeed({ event: { type: "cancel" } as const, value: undefined }),
      );
      if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
      return steppedWithRuns(stepped.value);
    },
  );

  const closeItemOnMerge: FactoryService["Service"]["closeItemOnMerge"] = Effect.fn(
    "FactoryService.closeItemOnMerge",
  )(function* (deliveryId) {
    const stepped = yield* worker.stepWith(deliveryId, ({ state, parentId }) =>
      isTerminal(state) || parentId !== null
        ? Effect.fail(new FactoryCloseItemOnMergeRefusedError({ deliveryId, status: state.status }))
        : Effect.succeed({ event: { type: "item.close_on_merge" } as const, value: undefined }),
    );
    if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
    return steppedWithRuns(stepped.value);
  });

  const merge: FactoryService["Service"]["merge"] = Effect.fn("FactoryService.merge")(
    function* (deliveryId) {
      const stepped = yield* worker.stepWith(deliveryId, ({ state }) =>
        state.status !== "pr_open" ||
        state.awaiting !== null ||
        !deliveryPullRequests(state).some(({ outcome }) => outcome === undefined)
          ? Effect.fail(new FactoryMergeRefusedError({ deliveryId, status: state.status }))
          : Effect.succeed({ event: { type: "merge.requested" } as const, value: undefined }),
      );
      if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
      return steppedWithRuns(stepped.value);
    },
  );

  const isModelMissing = Schema.is(FactoryThreadEffects.FactoryModelMissingError);

  const runOnModel: FactoryService["Service"]["runOnModel"] = Effect.fn(
    "FactoryService.runOnModel",
  )(function* ({ deliveryId, modelSelection }) {
    const delivery = Option.getOrUndefined(yield* deliveries.get(deliveryId));
    if (delivery === undefined) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
    const limitWait = waitsOnLimit(delivery.state);
    if (limitWait === undefined) {
      return yield* new FactoryRunOnModelRefusedError({ deliveryId, reason: "not_waiting" });
    }
    const awaiting = delivery.state.awaiting;
    if (awaiting?.type !== "run") {
      return yield* new FactoryRunOnModelRefusedError({ deliveryId, reason: "not_waiting" });
    }
    // The continuation's run reaches the delivery as `run.continued`, which ends the wait.
    yield* threads
      .continueOnModel(
        delivery,
        { threadId: awaiting.threadId, runId: awaiting.runId },
        modelSelection,
      )
      .pipe(
        Effect.tapError((error) =>
          isModelMissing(error)
            ? Effect.void
            : Effect.logWarning("factory could not run a stage on another model", error),
        ),
        Effect.mapError((error) =>
          isModelMissing(error)
            ? error
            : new FactoryRunOnModelRefusedError({ deliveryId, reason: "unavailable" }),
        ),
      );
    // The wait ends once the reactor takes the new run; clients follow the change epoch.
    const [read] = yield* readWithRuns(
      "service.runOnModel",
      deliveries.get(deliveryId).pipe(Effect.map(Option.toArray)),
    );
    return read ?? (yield* new FactoryDeliveryNotFoundError({ deliveryId }));
  });

  // The plan gate's actions decide under the delivery's lock, like stop and cancel: the plan they
  // judge is the one stored when they step.
  const atGate = (delivery: FactoryDeliveryStore.StoredFactoryDelivery) => {
    const plan = planAtGate(delivery.state);
    return plan === undefined
      ? Effect.fail(
          new FactoryPlanGateRefusedError({
            deliveryId: delivery.deliveryId,
            status: delivery.state.status,
          }),
        )
      : Effect.succeed(plan);
  };

  const updatePlan: FactoryService["Service"]["updatePlan"] = Effect.fn(
    "FactoryService.updatePlan",
  )(function* ({ deliveryId, plan }) {
    const stepped = yield* worker.stepWith(deliveryId, (current) =>
      Effect.gen(function* () {
        const recorded = yield* atGate(current);
        const used = (yield* tasks.listByDelivery(deliveryId)).map(({ taskId }) => taskId);
        const edit = validatePlanEdit(recorded, plan, used);
        if (edit.status === "invalid") {
          return yield* new FactoryPlanEditInvalidError({
            deliveryId,
            problems: edit.problems.map((problem) => problem.description),
            fields: edit.fields,
          });
        }
        return {
          event: { type: "plan.updated", tasks: edit.plan.tasks } as const,
          value: undefined,
        };
      }),
    );
    if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
    return steppedWithRuns(stepped.value);
  });

  const approvePlan: FactoryService["Service"]["approvePlan"] = Effect.fn(
    "FactoryService.approvePlan",
  )(function* (deliveryId) {
    const stepped = yield* worker.stepWith(deliveryId, (current) =>
      Effect.gen(function* () {
        const plan = yield* atGate(current);
        // The source would refuse such a child; the owner edits the plan rather than lose any of it.
        const taskIds = uncreatableTasks(current.itemRef, deliveryId, plan.tasks);
        if (taskIds.length > 0) {
          return yield* new FactoryChildItemUncreatableError({ deliveryId, taskIds });
        }
        return { event: { type: "plan.approved" } as const, value: undefined };
      }),
    );
    if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
    return steppedWithRuns(stepped.value);
  });

  const rejectPlan: FactoryService["Service"]["rejectPlan"] = Effect.fn(
    "FactoryService.rejectPlan",
  )(function* (deliveryId) {
    const stepped = yield* worker.stepWith(deliveryId, (current) =>
      atGate(current).pipe(
        Effect.as({ event: { type: "plan.rejected" } as const, value: undefined }),
      ),
    );
    if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
    return steppedWithRuns(stepped.value);
  });

  const decodeReplanNote = Schema.decodeUnknownOption(FactoryReplanNote);

  const replan: FactoryService["Service"]["replan"] = Effect.fn("FactoryService.replan")(
    function* (input) {
      const { deliveryId } = input;
      const note = decodeReplanNote(input.note);
      if (Option.isNone(note)) return yield* new FactoryReplanNoteInvalidError({ deliveryId });
      const stepped = yield* worker.stepWith(deliveryId, (current) =>
        atGate(current).pipe(
          Effect.as({
            event: { type: "plan.replanned", note: note.value } as const,
            value: undefined,
          }),
        ),
      );
      if (Option.isNone(stepped)) return yield* new FactoryDeliveryNotFoundError({ deliveryId });
      return steppedWithRuns(stepped.value);
    },
  );

  /** Leaves a read's fields out, with a warning, when it fails for any reason but interruption. */
  const orNothing =
    (message: string) =>
    <A extends object, E, R>(read: Effect.Effect<A, E, R>) =>
      read.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.as(Effect.logWarning(message, cause), {}),
        ),
      );

  /** Adds its project's verify settings to each delivery blocked at verify, where they read. */
  const withSavedVerify = Effect.fn("FactoryService.withSavedVerify")(function* (
    listed: ReadonlyArray<FactoryDeliveryWithRuns>,
  ) {
    const projectIds = new Set(
      listed.flatMap(({ projectId, state }) =>
        state.status === "blocked" && blockedAtVerify(state.block) ? [projectId] : [],
      ),
    );
    const read = yield* Effect.forEach(
      [...projectIds],
      (projectId) =>
        settings.savedVerify(projectId).pipe(
          Effect.map((saved) => [[projectId, saved] as const]),
          orNothing("factory read no verify settings"),
        ),
      { concurrency: "unbounded" },
    );
    const saved = new Map<ProjectId, FactorySavedVerify>(
      read.flatMap((entry) => (Array.isArray(entry) ? entry : [])),
    );
    return listed.map((delivery) => {
      const savedVerify = saved.get(delivery.projectId);
      return savedVerify === undefined ? delivery : { ...delivery, savedVerify };
    });
  });

  /**
   * The bounded end of the failed verify log that blocked a delivery: when it is blocked for a
   * failed verify, or for one that failed as before, and its last receipt failed.
   */
  const readBlockLog = (delivery: FactoryDeliveryStore.StoredFactoryDelivery) => {
    const { state } = delivery;
    const receipt = state.receipts.at(-1);
    if (
      state.status !== "blocked" ||
      !blockedAtVerify(state.block) ||
      receipt === undefined ||
      (receipt.code === 0 && !receipt.timedOut)
    ) {
      return Effect.succeed({});
    }
    return readLogTail(receipt.logPath).pipe(
      Effect.map((tail) => {
        const blockLog = boundBlockLog(tail);
        return blockLog === undefined ? {} : { blockLog };
      }),
      Effect.provideContext(gitContext),
      orNothing("factory read no block log"),
    );
  };

  const repairProjectDrift: FactoryService["Service"]["repairDrift"] = (projectId) =>
    deliveries.listActive().pipe(
      // Only a Markdown source moves an item on start, and listing it reaches no tracker.
      Effect.flatMap((inProgress) => listQueue(projectId, undefined, inProgress, ["markdown"])),
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("factory could not check a project's items left in progress", cause),
      ),
      Effect.withSpan("FactoryService.repairDrift"),
    );

  return FactoryService.of({
    start,
    resolveReviewedExecution: threads.resolveReviewedExecution,
    amendReviewedAllowance,
    rebindReviewed,
    resumeOwedByReview,
    retryUnreadableBases,
    previewReviewedExecution: threads.previewReviewedExecution,
    reviewedExecutionHolds: threads.reviewedExecutionHolds,
    startNext,
    queue,
    repairDrift: repairProjectDrift,
    notStarted: Effect.fn("FactoryService.notStarted")(function* (projectId) {
      const nowMillis = DateTime.toEpochMillis(yield* DateTime.now);
      return [...startFailures.values()]
        .filter((failed) => failed.projectId === projectId && nowMillis < failed.retryAtMillis)
        .map(({ failure }) => failure);
    }),
    overlapping: Effect.fn("FactoryService.overlapping")((projectId) =>
      Effect.sync(() => lastOverlapping.get(projectId) ?? []),
    ),
    get: Effect.fn("FactoryService.get")((deliveryId) =>
      readWithRuns("service.get", deliveries.get(deliveryId).pipe(Effect.map(Option.toArray))).pipe(
        Effect.map(([delivery]) => Option.fromUndefinedOr(delivery)),
      ),
    ),
    getForClient: Effect.fn("FactoryService.getForClient")((deliveryId) =>
      readWithRuns("service.get", deliveries.get(deliveryId).pipe(Effect.map(Option.toArray))).pipe(
        Effect.flatMap(([delivery]) =>
          delivery === undefined
            ? Effect.succeedNone
            : Effect.all([
                threads.deliveryExecution(delivery).pipe(
                  Effect.map((execution) => ({ execution })),
                  orNothing("factory read no role execution"),
                ),
                readBlockLog(delivery),
                withSavedVerify([delivery]),
                threads.stageUsage(delivery.stageRuns).pipe(
                  Effect.map((stageUsage) => ({ stageUsage })),
                  orNothing("factory read no stage usage"),
                ),
              ]).pipe(
                Effect.map(([execution, blockLog, [withSettings = delivery], stageUsage]) =>
                  Option.some({ ...withSettings, ...execution, ...blockLog, ...stageUsage }),
                ),
              ),
        ),
      ),
    ),
    list: Effect.fn("FactoryService.list")((input) =>
      readWithRuns("service.list", deliveries.list(input)),
    ),
    listForClients: Effect.fn("FactoryService.listForClients")((input) =>
      readWithRuns("service.list", deliveries.list(input)).pipe(
        Effect.flatMap(withListingFacts),
        Effect.flatMap(withSavedVerify),
      ),
    ),
    listFinished,
    projectOverview: Effect.fn("FactoryService.projectOverview")(function* (projectId) {
      const projectSettings = yield* settings.get(projectId);
      const inProgress = yield* deliveries.listActive();
      const project = yield* projects.get(projectId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      const authorModel =
        project === undefined
          ? undefined
          : yield* threads
              .requireRoleModel(project, "author")
              .pipe(Effect.orElseSucceed(() => undefined));
      const [holding, lastMainCheck, runningMainCheck, behind] = yield* Effect.all(
        [
          holdOf(projectId, projectSettings, inProgress, authorModel),
          settings.mainCheck(projectId),
          worker.mainCheckPending(projectId),
          buildBehind.get(projectId),
        ],
        { concurrency: "unbounded" },
      );
      return {
        settings: projectSettings,
        holding: Option.fromUndefinedOr(holding),
        lastMainCheck,
        runningMainCheck,
        buildBehind: behind,
      };
    }),
    listByItem: Effect.fn("FactoryService.listByItem")(function* (input) {
      const itemRef = yield* work.canonicalRef(input);
      const read = yield* readWithRuns("service.listByItem", deliveries.list({ itemRef }));
      return { itemRef, deliveries: read };
    }),
    stop,
    resume,
    answerInThread,
    cancel,
    closeItemOnMerge,
    merge,
    runOnModel,
    redispatch: worker.redispatch,
    ensureDeferred: worker.ensureDeferred,
    familyRoot: Effect.fn("FactoryService.familyRoot")((threadId) =>
      activity.family(threadId).pipe(Effect.map((family) => family?.root ?? null)),
    ),
    reviewedRefusal: Effect.fn("FactoryService.reviewedRefusal")(
      function* (threadId) {
        const family = yield* activity.family(threadId);
        if (family === null) return undefined;
        yield* threads.checkReviewedThread(threadId, family.launchedBy);
        yield* threads.checkThreadHostPolicy(threadId, family.launchedBy);
        return undefined;
      },
      Effect.catchIf(
        (cause) =>
          isFactoryReviewedExecutionRefusedError(cause) ||
          FactoryThreadEffects.isFactoryRuntimeModeRefusedError(cause),
        (cause) => Effect.succeed(cause.message),
      ),
    ),
    requestOwnership: activity.requestOwnership,
    activity: activity.activity,
    turnRunState: activity.turnRunState,
    familyRequests: activity.familyRequests,
    pendingRequests: activity.pendingRequests,
    refusedTurnActions: Effect.fn("FactoryService.refusedTurnActions")((delivery) =>
      refusedTurnActions([delivery]).pipe(
        Effect.map((byDelivery) => byDelivery.get(delivery.deliveryId) ?? []),
      ),
    ),
    updatePlan,
    approvePlan,
    rejectPlan,
    replan,
    submitPlan,
    submitDone,
    askOwner,
    submitReview,
    subscribe: changes.changes,
    listingChanges: Stream.suspend(() =>
      Stream.zipLatestAll(changes.changes, work.subscribeRefreshes, admission.queueChanges),
    ).pipe(
      Stream.map(([factoryEpoch, workEpoch, queueEpoch]) => factoryEpoch + workEpoch + queueEpoch),
    ),
  });
});

/** The service, reading its family's activity through its own readers (see `FactoryActivity`). */
export const layer = Layer.effect(FactoryService, make).pipe(
  Layer.provide(Layer.mergeAll(FactoryActivity.layer, FactoryBuildBehind.layer)),
);
