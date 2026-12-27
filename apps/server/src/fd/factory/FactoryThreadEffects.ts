import { AuthWorkReadScope } from "@t3tools/contracts/auth";
import {
  CommandId,
  MessageId,
  ProjectId,
  type RunId,
  type RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type VcsListRefsResult } from "@t3tools/contracts/git";
import { type ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type ServerProvider, providerRuntimeModeRestriction } from "@t3tools/contracts/server";
import { type WorktreeSetupSnapshot } from "@t3tools/contracts/worktreeSetup";
import {
  FACTORY_CONFLICT_MESSAGE,
  type FactoryCommand,
  type FactoryDeliveryExecution,
  FactoryDeliveryId,
  type FactoryPromptName,
  type FactoryReviewedExecution,
  FactoryRole,
  type FactoryRoleExecution,
  type FactoryStageRunUsage,
  type FactoryVerifyReceipt,
} from "@t3tools/contracts/fd/factory";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  RUNTIME_MODE_CHOICE_TEXT,
  runtimeModeRefusal,
  runtimeModeRefusalText,
} from "@t3tools/shared/fd/approvals";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { getProviderOptionCurrentValue, modelSelectionsEqual } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type * as ServerConfig from "../../config.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { firstProjectSelection, projectAllowsSelection } from "../project-providers/index.ts";
import { PullRequestReviewEvidence } from "../pull-request-checks/index.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as RuntimePolicy from "../../orchestration-v2/RuntimePolicy.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../../orchestration-v2/ThreadMessageIntake.ts";
import * as WorktreeSetupTracker from "../../project/WorktreeSetupTracker.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as SourceControlProviderRegistry from "../../sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import { type WorkActor, WorkService, workItemScopeFingerprint } from "../work-management/index.ts";
import * as FactoryAdmission from "./FactoryAdmission.ts";
import { taskOfChild } from "./FactoryChildren.ts";
import {
  FactoryReviewBasisMissingError,
  readReviewEvidence,
  reviewBasis,
} from "./FactoryReview.ts";
import type { FactoryDeliveryBaseConflict } from "./git/baseConflict.ts";
import { FactoryBranchStartError, readBranchCreation } from "./git/branchStart.ts";
import { FactoryForgeScopes, workflowScopeNoteOf } from "./git/credentialScope.ts";
import * as FactorySettings from "./FactorySettings.ts";
import { resolveSetupCommandAtCommit } from "./lockfileSetup.ts";
import { shownText } from "./git/shownText.ts";
import { resolveVerifyCommand } from "./verifyScript.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import type { StoredFactoryDelivery } from "./persistence/FactoryDeliveryStore.ts";
import type { StoredFactoryStageRun } from "./persistence/FactoryStageRunStore.ts";
import * as FactoryTaskStore from "./persistence/FactoryTaskStore.ts";
import * as FactoryTurnSelectionStore from "./persistence/FactoryTurnSelectionStore.ts";
import { escalateEffort, mechanicalEffort } from "./pipeline/effort.ts";
import {
  adoptedRuns,
  answeredReview,
  deliveryPipeline,
  type FactoryDeliveryState,
  type FactoryEffect,
  type FactoryEvent,
  type FactoryLaunchEffect,
  type FactoryTerminalRunStatus,
  type FactoryUsageLimit,
  FIX_COMMIT_TURNS,
  isTerminalRunStatus,
  isTurnEffect,
  reviewPasses,
  unrecordedAuthorLaunch,
  unrecordedPlannerLaunch,
} from "./pipeline/state.ts";
import { childItemFingerprint } from "./plan/childItem.ts";
import { readStageUsage } from "./stageUsage.ts";
import { armLimitResume as armLimitResumeCommand, usageLimitOf } from "./usageLimit.ts";
import { authorThreadTitle, renderAuthorPrompt } from "./prompts/author.ts";
import {
  makeDeliveryCheckouts,
  reviewedRepositories,
  taskFolderCheckout,
  trackedStarts,
  workspaceRepositoryName,
} from "./git/deliveryWorkspace.ts";
import { classifyOnce, readCriteriaClasses } from "./review/criteriaClasses.ts";
import * as FactoryEvidence from "./verify/FactoryEvidence.ts";
import { renderConflictPrompt, renderWorkspaceConflictPrompt } from "./prompts/conflict.ts";
import { renderFixCommitPrompt } from "./prompts/fixCommit.ts";
import { otherBlockingReasons, renderFixReviewPrompt } from "./prompts/fixReview.ts";
import { renderFixVerifyPrompt } from "./prompts/fixVerify.ts";
import { renderOwnerAnswerPrompt, withOwnerAnswer } from "./prompts/ownerAnswer.ts";
import { withCurrentItem } from "./prompts/itemUpdate.ts";
import { integrateThreadTitle, renderIntegratePrompt } from "./prompts/integrate.ts";
import { FactoryPromptOverrideError, MAX_PROMPT_OVERRIDE_BYTES } from "./prompts/overrides.ts";
import {
  planThreadTitle,
  renderPlanPrompt,
  renderPlanRetryPrompt,
  renderReplanPrompt,
} from "./prompts/plan.ts";
import {
  commandLine,
  renderReviewPrompt,
  renderReviewRetryPrompt,
  reviewThreadTitle,
} from "./prompts/review.ts";
import { renderReviewFollowUpPrompt } from "./prompts/reviewFollowUp.ts";
import { pipelines } from "./pipeline/definitions.ts";
import {
  FactoryReviewedExecutionRefusedError,
  type FactoryReviewedPreview,
  publicationTargetUnbound,
  reviewedContentHash,
  sameReviewedExecution,
  reviewedRoleOf,
} from "./reviewedExecution.ts";
import { findingsToFix } from "./review/validate.ts";
import { readLogTail } from "./verify/logTail.ts";

export class FactoryProjectMissingError extends Schema.TaggedError<FactoryProjectMissingError>()(
  "FactoryProjectMissingError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project ${this.projectId} is not available on this environment.`;
  }
}

/**
 * No model is chosen for the role: none in Factory's settings and none as the project's default,
 * or `turnedOff` names the provider of the one chosen, which the project keeps out. Nothing picks
 * another for it, so nothing was started or launched.
 */
export class FactoryModelMissingError extends Schema.TaggedError<FactoryModelMissingError>()(
  "FactoryModelMissingError",
  { projectId: ProjectId, role: FactoryRole, turnedOff: Schema.optional(ProviderInstanceId) },
) {
  override get message(): string {
    return this.turnedOff === undefined
      ? `No model is chosen for Factory's ${this.role}. Choose the ${this.role}'s model in the project's Factory settings, or set the project's default model.`
      : `Provider ${this.turnedOff}, chosen for Factory's ${this.role}, is turned off for this project. Choose another ${this.role} model in the project's Factory settings, or turn the provider on for the project in Settings → Providers.`;
  }
}

/**
 * The provider offers no runtime mode within the broadest the delivery's launch may use (the
 * narrower of its ceiling and the project's default); nothing was launched.
 */
export class FactoryRuntimeModeUnavailableError extends Schema.TaggedError<FactoryRuntimeModeUnavailableError>()(
  "FactoryRuntimeModeUnavailableError",
  { role: FactoryRole, instanceId: ProviderInstanceId, runtimeMode: RuntimeMode },
) {
  override get message(): string {
    return `Provider ${this.instanceId} offers no runtime mode within ${this.runtimeMode}, the broadest this delivery's ${this.role} may launch with.`;
  }
}

/**
 * The provider's host policy is known to refuse the mode a role would run in, so nothing ran and no
 * mode changed: another mode is for the owner to choose, never for Factory to step to.
 */
export class FactoryRuntimeModeRefusedError extends Schema.TaggedError<FactoryRuntimeModeRefusedError>()(
  "FactoryRuntimeModeRefusedError",
  {
    /** The role whose thread it is; a delegated thread has none. */
    role: Schema.optional(FactoryRole),
    instanceId: ProviderInstanceId,
    runtimeMode: RuntimeMode,
    provider: Schema.String,
    driver: Schema.String,
    alternatives: Schema.Array(RuntimeMode),
    detail: Schema.optional(Schema.String),
    /** How the owner chooses another: a reviewed delivery's mode changes only by a new review. */
    choose: Schema.Literals(["resume", "thread", "automatic_turn", "review", "before_review"]),
    /** The thread whose turn it refused; a launch's has none yet. */
    threadId: Schema.optional(ThreadId),
  },
) {
  // A delivery's reason is cut to a sentence or two, so what the policy allows stays with the rest
  // of the refusal on the block, and this keeps to what the owner has to do.
  override get message(): string {
    const { summary } = runtimeModeRefusalText({
      provider: this.provider,
      mode: this.runtimeMode,
      alternatives: this.alternatives,
    });
    return `${summary} Nothing ran and no mode changed. ${RUNTIME_MODE_CHOICE_TEXT[this.choose]}`;
  }
}

export const isFactoryRuntimeModeRefusedError = Schema.is(FactoryRuntimeModeRefusedError);

/** The ref does not name a commit in the directory, or git could not read it. */
export class FactoryBaselineError extends Schema.TaggedError<FactoryBaselineError>()(
  "FactoryBaselineError",
  { path: Schema.String, ref: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Factory could not resolve ${this.ref} to a commit in ${this.path}.`;
  }
}

/** The launch reported no run for the author prompt it was given. */
export class FactoryLaunchRunMissingError extends Schema.TaggedError<FactoryLaunchRunMissingError>()(
  "FactoryLaunchRunMissingError",
  { deliveryId: FactoryDeliveryId, threadId: ThreadId },
) {
  override get message(): string {
    return `Factory launched thread ${this.threadId} for delivery ${this.deliveryId} without a run.`;
  }
}

/** The thread's event stream ended before its launch recorded a worktree or ended its run. */
export class FactoryLaunchWatchEndedError extends Schema.TaggedError<FactoryLaunchWatchEndedError>()(
  "FactoryLaunchWatchEndedError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return `Factory stopped watching thread ${this.threadId} before its workspace was prepared.`;
  }
}

/**
 * A launch made without its opening message ended its workspace preparation without a worktree, or
 * its thread was deleted first; nothing was run in it and no opening turn was sent. `reason` says
 * what failed, so a resume is not a guess.
 */
export class FactoryWorkspacePreparationError extends Schema.TaggedError<FactoryWorkspacePreparationError>()(
  "FactoryWorkspacePreparationError",
  { threadId: ThreadId, reason: Schema.optional(Schema.String) },
) {
  override get message(): string {
    const why =
      this.reason === undefined ? "" : `: ${shownText(this.reason).replace(/[.!?…]$/, "")}`;
    return `Factory could not prepare the workspace of thread ${this.threadId}${why}.`;
  }
}

const PREPARATION_STAGES: Record<WorktreeSetupSnapshot["stages"][number]["id"], string> = {
  "check-project": "checking the project folder",
  fetch: "fetching the base",
  checkout: "creating the git worktree",
  submodules: "updating submodules",
  "setup-script": "running the project's setup command",
  agent: "starting the agent",
};

/** Why core's preparation ended without a worktree: the stage that failed and core's error. */
export const preparationFailureReason = (snapshot: WorktreeSetupSnapshot | null) => {
  if (snapshot === null) return "its preparation ended without a worktree";
  const stage = snapshot.stages.find(({ status }) => status === "failed");
  const step = stage === undefined ? undefined : PREPARATION_STAGES[stage.id];
  const error = snapshot.error ?? stage?.detail ?? stage?.tail.at(-1) ?? null;
  const ended = snapshot.phase === "cancelled" ? "was cancelled" : "failed";
  if (step === undefined) {
    return error === null || error.trim().length === 0 ? `its preparation ${ended}` : error;
  }
  // Core's error repeats the step it names; the step is said here already.
  const detail = error?.replace(/^Workspace preparation failed(?: during [^:]+)?: /, "");
  return detail === undefined || detail.trim().length === 0
    ? `${step} ${ended}`
    : `${step} ${ended}: ${detail}`;
};

/** The delivery records nothing for the turn to act on: no failed receipt, accepted review or baseline. */
export class FactoryTurnBasisMissingError extends Schema.TaggedError<FactoryTurnBasisMissingError>()(
  "FactoryTurnBasisMissingError",
  {
    deliveryId: FactoryDeliveryId,
    turn: Schema.Literals(["fix-verify", "fix-review", "review-follow-up", "review-owner-answer"]),
  },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} records nothing for its ${this.turn} turn to act on.`;
  }
}

/** A native inherited effort must be known before a temporary override can be sent safely. */
export class FactoryMechanicalEffortUnavailableError extends Schema.TaggedError<FactoryMechanicalEffortUnavailableError>()(
  "FactoryMechanicalEffortUnavailableError",
  { threadId: ThreadId, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Factory could not read the current effort of thread ${this.threadId}.`;
  }
}

/** Whether a thread exists, was deleted, or has no record at all. */
type FactoryThreadState = "present" | "deleted" | "missing";

/**
 * The thread a delivery's launch effect creates. Derived from the effect, like the launch's
 * command and message ids, so a launch issued again replays its thread instead of starting one.
 */
export const launchThreadId = (deliveryId: FactoryDeliveryId, effectId: number) =>
  ThreadId.make(`factory-thread:${deliveryId}:${effectId}`);

const LAUNCH_THREAD = /^factory-thread:(.+):\d+$/;

/** The delivery whose launch made the thread (see `launchThreadId`); none for any other thread. */
export const launchDeliveryId = (threadId: ThreadId) => {
  const deliveryId = LAUNCH_THREAD.exec(threadId)?.[1];
  return deliveryId === undefined ? undefined : FactoryDeliveryId.make(deliveryId);
};

/**
 * What `t3_background_wait` adds when a delivery's thread marks work as awaited: Factory reads
 * the branch as soon as the turn ends, so a mark that leaves the turn waiting costs a fix turn.
 */
export const backgroundWaitNote = (threadId: ThreadId) =>
  launchDeliveryId(threadId) === undefined
    ? undefined
    : "Factory acts on this thread the moment your turn ends, and this mark does not hold the turn open. Get the task's result in the foreground before you end the turn.";

/** An approval waiting on an answer: the split the client's pending-approval pill makes. */
export const isPendingApproval = (
  request: Pick<OrchestrationV2RuntimeRequest, "status" | "kind">,
) =>
  request.status === "pending" && request.kind !== "user_input" && request.kind !== "auth_refresh";

/** The first message of a launch's thread, which starts the launch's run. */
const launchMessageId = (deliveryId: FactoryDeliveryId, effectId: number) =>
  MessageId.make(`factory-launch-message:${deliveryId}:${effectId}`);

/** The message of a follow-up turn an effect sends; its id derives from the effect. */
const turnMessageId = (kind: string, deliveryId: FactoryDeliveryId, effectId: number) =>
  MessageId.make(`factory-${kind}-message:${deliveryId}:${effectId}`);

/** Every message Factory sends: a launch's first message, or a turn's (see `sendTurn`). */
const FACTORY_MESSAGE = /^factory-[a-z-]+-message:/;

const FACTORY_MESSAGE_DELIVERY = /^factory-[a-z-]+-message:(.+):\d+$/;

const QUESTION_MESSAGE = "factory-question-message:";

/**
 * The message of a `FactoryQuestions` question. Shaped as a Factory message, so its run is the
 * delivery's to stop; it is no turn of the delivery's own and carries no selection of its own.
 */
export const questionMessageId = (deliveryId: FactoryDeliveryId, number: string) =>
  MessageId.make(`${QUESTION_MESSAGE}${deliveryId}:${number}`);

export const isQuestionMessage = (messageId: string) => messageId.startsWith(QUESTION_MESSAGE);

/** Whether the message asked its thread to resolve the pull request's conflicts with its base. */
export const isConflictMessage = (messageId: string) =>
  messageId.startsWith(FACTORY_CONFLICT_MESSAGE);

/**
 * The delivery that sent the message, when Factory sent it: each id names the delivery and the
 * effect it was sent for. None for any other message.
 */
export const factoryMessageDeliveryId = (messageId: MessageId) => {
  const deliveryId = FACTORY_MESSAGE_DELIVERY.exec(messageId)?.[1];
  return deliveryId === undefined ? undefined : FactoryDeliveryId.make(deliveryId);
};

/**
 * What became of a launch: it made no thread, made one that was deleted since, or made one whose
 * run is unfinished (or not created yet) or has ended.
 */
type FactoryLaunchState = "missing" | "deleted" | "unfinished" | "ended";

/** A launched thread, as `thread.launched` records it. */
type FactoryThreadLaunch = Omit<
  Extract<FactoryEvent, { readonly type: "thread.launched" }>,
  "type" | "effectId"
>;

/** A failed thread effect. Only its tag reaches the delivery's block, never its message. */
interface FactoryThreadEffectFailure {
  readonly _tag: string;
}

/** What keeps a project from a reviewed delivery, in its error's own fixed words. */
const reviewRefusalText = (failure: FactoryThreadEffectFailure) =>
  "message" in failure && typeof failure.message === "string"
    ? failure.message
    : "This project cannot run a reviewed delivery right now.";

/**
 * Carries out `FactoryWorker`'s thread effects: launches, follow-up turns, and interrupting a
 * cancelled delivery's runs. Checks run before anything is dispatched, so a refused launch leaves
 * no thread behind; a read failing after the launch still fails the effect, recording no result.
 */
export class FactoryThreadEffects extends Context.Service<
  FactoryThreadEffects,
  {
    /**
     * Launches the thread with its first turn and reports the worktree path (null if the run ended
     * first). `beforeOpening` runs in the worktree before that turn and its failure fails the launch;
     * a replay after the turn was sent reruns nothing (see `recoverWorktree`). A managed root's
     * manager vets the turn first; a refusal fails with `FactoryOpeningRefusedError`.
     */
    readonly launchThread: (
      delivery: StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "launch_thread" }>,
      beforeOpening?: (worktreePath: string) => Effect.Effect<void, FactoryThreadEffectFailure>,
    ) => Effect.Effect<FactoryThreadLaunch, FactoryThreadEffectFailure>;
    /** Sends the turn and reports the run it started on the effect's thread. */
    readonly sendFixCommitTurn: (
      delivery: StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "send_fix_commit_turn" }>,
    ) => Effect.Effect<{ readonly runId: RunId }, FactoryThreadEffectFailure>;
    /**
     * Sends the planner's turn asking for its whole plan again and reports the run it started on
     * the effect's thread.
     */
    readonly sendPlanRetryTurn: (
      delivery: StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "send_plan_retry_turn" }>,
    ) => Effect.Effect<{ readonly runId: RunId }, FactoryThreadEffectFailure>;
    /**
     * Sends the owner's replan note to the planner thread, queued behind whatever the thread is
     * doing, and reports the run it started on the effect's thread.
     */
    readonly sendReplanTurn: (
      delivery: StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "send_replan_turn" }>,
    ) => Effect.Effect<{ readonly runId: RunId }, FactoryThreadEffectFailure>;
    /** Sends the reviewer's retry turn and reports the run it started on the effect's thread. */
    readonly sendReviewRetryTurn: (
      delivery: StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "send_review_retry_turn" }>,
    ) => Effect.Effect<{ readonly runId: RunId }, FactoryThreadEffectFailure>;
    /**
     * Sends a repair turn on the author thread and reports its run: fix-verify names the end of
     * the delivery's last receipt's log, fix-review the findings of its last accepted review.
     */
    readonly sendRepairTurn: (
      delivery: StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "send_repair_turn" }>,
    ) => Effect.Effect<{ readonly runId: RunId }, FactoryThreadEffectFailure>;
    /**
     * Sends a later review round on the reviewer thread and reports its run: the delivery's last
     * receipt, the previous round's findings and the author's fix-review reply as claims.
     */
    readonly sendReviewFollowUpTurn: (
      delivery: StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "send_review_follow_up_turn" }>,
    ) => Effect.Effect<{ readonly runId: RunId }, FactoryThreadEffectFailure>;
    /**
     * Sends the owner's answer to the thread that asked for it, the delivery's `ownerAnswer`, and
     * reports its run: an author goes on with its task, a reviewer judges the last receipt again.
     */
    readonly sendOwnerAnswerTurn: (
      delivery: StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "send_owner_answer_turn" }>,
    ) => Effect.Effect<{ readonly runId: RunId }, FactoryThreadEffectFailure>;
    /**
     * Sends a conflict round on the thread the pull request is linked to, asking it to merge the
     * fetched base tip and resolve `base.files`, and reports its run with that tip as the baseline.
     * In a workspace, each listed repository's, with its files under it.
     */
    readonly sendConflictTurn: (
      delivery: StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "send_conflict_turn" }>,
      base: FactoryDeliveryBaseConflict,
    ) => Effect.Effect<
      {
        readonly runId: RunId;
        readonly baseline?: string;
        readonly repositoryBaselines?: ReadonlyArray<{
          readonly name: string;
          readonly baseline: string;
        }>;
      },
      FactoryThreadEffectFailure
    >;
    /**
     * Whether a reviewed delivery may run `effect` as everything stands now, asked by the worker
     * right before running it. A review is a ceiling, never a grant: any drift from what was
     * reviewed (target, pipeline, mode, provider offer, model or option) refuses. Nothing to judge
     * for an unreviewed delivery.
     */
    readonly checkReviewed: (
      delivery: StoredFactoryDelivery,
      effect: FactoryEffect,
    ) => Effect.Effect<void, FactoryThreadEffectFailure>;
    /**
     * Whether the durable record shows that a turn whose count a review charges (a repair or
     * fix-commit turn) started a run. Any other effect, and a read that fails, counts as sent, so
     * doubt never gives a count back.
     */
    readonly chargedTurnSent: (
      delivery: StoredFactoryDelivery,
      effect: FactoryEffect,
    ) => Effect.Effect<boolean>;
    /**
     * What an owner would review under `runtimeCeiling` now, for a review receipt: each role's
     * selection and the ceiling narrowed to the project default and providers' offers. Refused
     * without a verify command, with an unusable prompt override, with no offered mode within the
     * ceiling, or when the pull request's target repository cannot be named.
     */
    readonly resolveReviewedExecution: (input: {
      readonly projectId: ProjectId;
      readonly receiptId: FactoryReviewedExecution["receiptId"];
      readonly reviewVersion: number;
      readonly runtimeCeiling: RuntimeMode;
    }) => Effect.Effect<FactoryReviewedExecution, FactoryThreadEffectFailure>;
    /**
     * What an owner reviewing the project sees now: the settings, every role as it resolves, and
     * what a start would bind or the text saying why nothing could be. Writes nothing. Fails only
     * for a project this environment does not have, settings it cannot read, or a role nothing
     * names a model for.
     */
    readonly previewReviewedExecution: (input: {
      readonly projectId: ProjectId;
      readonly runtimeCeiling: RuntimeMode;
    }) => Effect.Effect<FactoryReviewedPreview, FactoryThreadEffectFailure>;
    /**
     * Refuses a start whose role has no model chosen, in Factory's settings or as the project's
     * default, before any row exists. A start reads it for the author, whom the other roles fall
     * back to.
     */
    readonly requireRoleModel: (
      project: { readonly projectId: ProjectId } & Parameters<typeof resolveProjectSettings>[2],
      role: FactoryRole,
    ) => Effect.Effect<
      ModelSelection,
      FactoryModelMissingError | FactorySettings.FactorySettingsStorageError
    >;
    /** Arms core's recovery to continue the run at its usage limit's reset; see `usageLimit.ts`. */
    readonly armLimitResume: (
      threadId: ThreadId,
      runId: RunId,
      limit: FactoryUsageLimit,
    ) => Effect.Effect<void, FactoryThreadEffectFailure>;
    /** The usage limit the run failed on, while core's recovery can still continue it. */
    readonly runUsageLimit: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<FactoryUsageLimit | undefined, FactoryThreadEffectFailure>;
    /**
     * Continues the run the delivery's stage waits on for its usage limit now, on the model the
     * owner chose, which the project must allow; the delivery takes the new run as it would core's
     * resume at the reset. Keyed by delivery and run, so a repeat replays the first.
     */
    readonly continueOnModel: (
      delivery: StoredFactoryDelivery,
      run: { readonly threadId: ThreadId; readonly runId: RunId },
      modelSelection: ModelSelection,
    ) => Effect.Effect<void, FactoryThreadEffectFailure>;
    /**
     * What each role the delivery launches runs on, as a client shows it: its latest turn's
     * recorded selection or, with no thread yet, what `launchSelection` would ask, beside the
     * reviewed binding and provider reports. A parent lists no author; an ended delivery lists only
     * the threads it ran. Writes nothing.
     */
    readonly deliveryExecution: (
      delivery: StoredFactoryDelivery,
    ) => Effect.Effect<FactoryDeliveryExecution, FactoryThreadEffectFailure>;
    /**
     * What each stage attempt's own run used, summed over its provider turns, keyed by run; a run
     * whose provider reports no usage has no entry. Writes nothing.
     */
    readonly stageUsage: (
      runs: ReadonlyArray<Pick<StoredFactoryStageRun, "threadId" | "runId">>,
    ) => Effect.Effect<
      ReadonlyMap<RunId, FactoryStageRunUsage>,
      ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * Whether the review still says what `resolveReviewedExecution` would bind now, reading only the
     * database and files beside it, so a transaction can ask with nothing slower than a read held
     * open: everything but where publication goes, which takes asking Git and the source control
     * provider. A read that fails, or a project that cannot run, is no longer what was reviewed.
     */
    readonly reviewedExecutionHolds: (input: {
      readonly projectId: ProjectId;
      /** What the review was resolved under, before the project and providers narrowed it. */
      readonly runtimeCeiling: RuntimeMode;
      readonly execution: FactoryReviewedExecution;
    }) => Effect.Effect<boolean>;
    /**
     * Whether `launchedBy`'s review still allows new work on its family thread `threadId`:
     * `checkReviewed` of the delivery, then of the thread by its launch role. A delegated thread
     * has no role and stays under the reviewed mode as its provider offers it. Nothing to judge for
     * a delivery without a review.
     */
    readonly checkReviewedThread: (
      threadId: ThreadId,
      launchedBy: FactoryDeliveryId,
    ) => Effect.Effect<void, FactoryThreadEffectFailure>;
    /**
     * Refuses an unsent turn on `threadId` with `FactoryRuntimeModeRefusedError` when host policy
     * refuses its mode on its provider, whoever's thread it is. Used by the automatic turn gate and
     * managed delegations. Read-only; a missing thread is left for the dispatch to report.
     */
    readonly checkThreadHostPolicy: (
      threadId: ThreadId,
      launchedBy: FactoryDeliveryId | null,
    ) => Effect.Effect<void, FactoryThreadEffectFailure>;
    /**
     * Prepares an automatic turn about to run on `threadId`: `checkReviewedThread`'s judgment, then
     * a role's thread's selection set back to the reviewed one, since core runs such a turn with the
     * thread's selection. The review names no selection for a delegated thread. Refused, changing
     * nothing, as `checkReviewedThread` refuses.
     */
    readonly prepareReviewedTurn: (
      threadId: ThreadId,
      launchedBy: FactoryDeliveryId,
    ) => Effect.Effect<void, FactoryThreadEffectFailure>;
    /** What became of the launch effect's thread and its first run. */
    readonly launchState: (
      delivery: StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "launch_thread" }>,
    ) => Effect.Effect<FactoryLaunchState, ProjectionStore.ProjectionStoreV2Error>;
    /** Whether the thread exists, was deleted, or has no record at all. */
    readonly threadState: (
      threadId: ThreadId,
    ) => Effect.Effect<FactoryThreadState, ProjectionStore.ProjectionStoreV2Error>;
    /**
     * The run the thread is live in now, read from its shell as the MCP access gate reads it;
     * null when it runs nothing, or was deleted or archived.
     */
    readonly liveRun: (
      threadId: ThreadId,
    ) => Effect.Effect<RunId | null, ProjectionStore.ProjectionStoreV2Error>;
    /** The thread's user-role messages, oldest first; none for a thread with no record. */
    readonly userMessages: (
      threadId: ThreadId,
    ) => Effect.Effect<
      ReadonlyArray<OrchestrationV2ConversationMessage>,
      ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * Whether the thread is open as Work counts a linked thread: it exists and is not deleted,
     * settled or archived, whether it works, waits for input or is idle.
     */
    readonly openThread: (
      threadId: ThreadId,
    ) => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
    /**
     * Whether the run carries on a turn Factory sent on the thread: the run's own message is
     * Factory's, or it is one of `adopted` (pull request wakes the delivery took as its
     * follow-through rounds), or the run continues, through a server restart's continuations, a
     * run that is. A turn the owner sent on the thread, and its continuations, are not.
     */
    readonly carriesFactoryTurn: (
      threadId: ThreadId,
      runId: RunId,
      adopted: ReadonlyArray<RunId>,
    ) => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
    /**
     * The run each of the threads is live in now, archived or not; a thread running nothing, or
     * deleted, has none.
     */
    readonly liveRunsOn: (
      threadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly threadId: ThreadId; readonly runId: RunId }>,
      ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * `liveRunsOn` every thread a Factory launch made, among the threads core recovery keeps
     * track of (any with an unfinished run).
     */
    readonly launchedLiveRuns: Effect.Effect<
      ReadonlyArray<{ readonly threadId: ThreadId; readonly runId: RunId }>,
      ProjectionStore.ProjectionStoreV2Error
    >;
    /** The run's status once it has ended; none while it has not. */
    readonly runEnded: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<Option.Option<FactoryTerminalRunStatus>, FactoryThreadEffectFailure>;
    /**
     * For a cancelled delivery, stops `runId` (or the thread's live run) as the thread's Stop does,
     * only while it carries Factory's turn (see `carriesFactoryTurn`); an owner's turn is theirs.
     * Ended runs, idle threads and deleted threads are left as they are.
     */
    readonly interruptRun: (
      delivery: StoredFactoryDelivery,
      run: { readonly threadId: ThreadId; readonly runId?: RunId; readonly reason?: string },
    ) => Effect.Effect<void, FactoryThreadEffectFailure>;
    /**
     * Settles each open, idle thread the deliveries' launches made, as the owner's Settle does.
     * One someone wrote in after Factory's last message, or with a pull request watch or an armed
     * limit resume a settle would end, stays open. Never fails: a failure is logged per thread.
     */
    readonly settleFinished: (
      deliveries: ReadonlyArray<StoredFactoryDelivery>,
    ) => Effect.Effect<void>;
    /**
     * Archives, as the owner's Archive does, each thread the launches of a delivery done or
     * cancelled more than `ARCHIVE_ENDED_AFTER` ago made, while it is settled, idle, unpinned,
     * without a pull request watch, and nobody wrote in it after Factory's last message. Never
     * fails: a failure is logged per delivery or thread.
     */
    readonly archiveEnded: Effect.Effect<void>;
    /**
     * Declines every approval still pending on a reviewer's thread, or only those of `requestIds`,
     * as nobody answers an unattended reviewer. Questions are left. Never fails: a request it
     * cannot read or decline is logged and skipped.
     */
    readonly declineReviewerApprovals: (
      threadId: ThreadId,
      requestIds?: ReadonlyArray<RuntimeRequestId>,
    ) => Effect.Effect<void>;
  }
>()("t3/fd/factory/FactoryThreadEffects") {}

/** How long after a delivery ended its settled threads stay in the thread list. */
const ARCHIVE_ENDED_AFTER = Duration.days(7);

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const decodeNativeThinking = Schema.decodeUnknownEffect(
  Schema.Struct({
    nativeThreadId: Schema.String,
    thinkingLevel: Schema.Literals(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
  }),
);

/** Runtime modes from the narrowest to the broadest. */
const runtimeModeRank: Record<RuntimeMode, number> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};

/**
 * The runtime mode to ask under `bound`: `bound` if offered (or nothing is advertised), else the
 * broadest offered mode below it, else none. A provider runs an unoffered mode as one it offers,
 * possibly broader (see `RuntimePolicy`), so a bounded launch only asks for an offered one.
 */
const offeredWithin = (bound: RuntimeMode, offered: ReadonlyArray<RuntimeMode> | undefined) =>
  offered === undefined || offered.length === 0 || offered.includes(bound)
    ? bound
    : offered
        .filter((mode) => runtimeModeRank[mode] < runtimeModeRank[bound])
        .toSorted((left, right) => runtimeModeRank[right] - runtimeModeRank[left])[0];

/** A thread's own record, as a turn reads it. */
type ThreadRead = Effect.Effect<
  ProjectionStore.ProjectionRecords<never>,
  ProjectionStore.ProjectionStoreV2Error
>;

/** Whose thread each kind of follow-up turn goes to. */
const TURN_ROLES = {
  "fix-commit": "author",
  "fix-verify": "author",
  "fix-review": "author",
  "plan-retry": "planner",
  replan: "planner",
  "review-retry": "reviewer",
  "review-follow-up": "reviewer",
  "merge-conflict": "author",
  "owner-answer": "author",
  "review-owner-answer": "reviewer",
} as const satisfies Record<string, FactoryRole>;

/** Factory reads its delivery's item and writes nothing to Work under this actor. */
const itemReader = (deliveryId: FactoryDeliveryId): WorkActor => ({
  id: `factory:${deliveryId}`,
  grants: [AuthWorkReadScope],
  label: "Factory",
});

/** Remove only the temporary effort, preserving any other options the owner changed. */
const restoreMechanicalSelection = (
  current: ModelSelection,
  saved: { readonly before: ModelSelection; readonly mechanical: ModelSelection | null },
): ModelSelection => {
  const { before, mechanical } = saved;
  if (
    mechanical === null ||
    current.instanceId !== mechanical.instanceId ||
    current.model !== mechanical.model
  )
    return current;
  if (modelSelectionsEqual(current, mechanical)) return before;
  // mechanicalEffort changes exactly one option. Its absence in `before` means the default.
  const changed = mechanical.options?.find(
    (option) => before.options?.find(({ id }) => id === option.id)?.value !== option.value,
  );
  if (
    changed === undefined ||
    current.options?.find(({ id }) => id === changed.id)?.value !== changed.value
  )
    return current;
  const original = before.options?.find(({ id }) => id === changed.id);
  return {
    ...current,
    options: [
      ...(current.options ?? []).filter(({ id }) => id !== changed.id),
      ...(original === undefined ? [] : [original]),
    ],
  };
};

/**
 * A role's selection, with the role's profile as the explicit choice, then the project's default.
 * A planner or reviewer without a profile of its own uses the author's. Null when nothing names
 * one: no model stands in for a choice nobody made.
 */
const roleSelection = (
  roles: { readonly [role in FactoryRole]: ModelSelection | null },
  role: FactoryRole,
  projectDefault: ModelSelection | null | undefined,
): ModelSelection | null =>
  (role === "author" ? roles.author : (roles[role] ?? roles.author)) ?? projectDefault ?? null;

/** What a project's providers allow; a role never runs on one the project keeps out. */
type ProjectProviders = Parameters<typeof projectAllowsSelection>[0];

/** A project's settings as a new thread of it takes them, from `projectDefaults`. */
type ProjectDefaults = ProjectProviders & {
  readonly defaultModelSelection: ModelSelection | null | undefined;
  readonly defaultRuntimeMode: RuntimeMode;
};

const requireRoleSelection = (
  projectId: ProjectId,
  providers: ProjectProviders,
  ...[roles, role, projectDefault]: Parameters<typeof roleSelection>
) =>
  requireAllowedSelection(projectId, providers, role, roleSelection(roles, role, projectDefault));

const requireAllowedSelection = (
  projectId: ProjectId,
  providers: ProjectProviders,
  role: FactoryRole,
  selection: ModelSelection | null,
) =>
  selection === null
    ? Effect.fail(new FactoryModelMissingError({ projectId, role }))
    : projectAllowsSelection(providers, projectId, selection)
      ? Effect.succeed(selection)
      : Effect.fail(
          new FactoryModelMissingError({ projectId, role, turnedOff: selection.instanceId }),
        );

/**
 * Whether a model's descriptors offer each option a selection names, with a value of its type. A
 * model that lists no descriptors offers none: an option it cannot represent would not run as
 * reviewed.
 */
const offersOptions = (
  selection: ModelSelection,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
) =>
  (selection.options ?? []).every(({ id, value }) => {
    const descriptor = descriptors?.find((candidate) => candidate.id === id);
    if (descriptor === undefined) return false;
    return descriptor.type === "select"
      ? descriptor.options.some((option) => option.id === value)
      : typeof value === "boolean";
  });

/** Whether two sorted lists of remote URLs name the same targets. */
const sameUrls = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((url, index) => url === right[index]);

const make = Effect.gen(function* () {
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const reviewEvidence = yield* PullRequestReviewEvidence;
  // A first review runs before the pull request exists; a follow-through round's does not.
  const pullRequestEvidence = (delivery: StoredFactoryDelivery) =>
    delivery.state.pullRequest === null
      ? Effect.undefined
      : reviewEvidence({
          projectId: delivery.projectId,
          number: delivery.state.pullRequest.number,
        }).pipe(Effect.map((evidence) => evidence ?? undefined));
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const factorySettings = yield* FactorySettings.FactorySettings;
  const turnSelections = yield* FactoryTurnSelectionStore.FactoryTurnSelectionStore;
  const events = yield* EventStore.EventStoreV2;
  const work = yield* WorkService.WorkService;
  const admission = yield* FactoryAdmission.FactoryAdmission;
  const forgeScopes = yield* FactoryForgeScopes;
  const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
  const tasks = yield* FactoryTaskStore.FactoryTaskStore;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const sourceControl = yield* SourceControlProviderRegistry.SourceControlProviderRegistry;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  // Core owns this manager. A missing runtime capability fails only a turn that needs it.
  const sessions = yield* Effect.serviceOption(ProviderSessionManager.ProviderSessionManagerV2);
  const runtimePolicy = yield* Effect.serviceOption(RuntimePolicy.RuntimePolicyV2);
  // Where core reports a launch's workspace preparation when it has no run to report it on. The
  // server always provides it; without it a launch waits on the recorded worktree alone.
  const setupTracker = yield* Effect.serviceOption(WorktreeSetupTracker.WorktreeSetupTracker);
  // Lays out a project of several repositories; always in a server, and absent from tests whose
  // projects are a single repository.
  const taskFolders = Option.getOrUndefined(yield* Effect.serviceOption(TaskFolders.TaskFolders));
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const checkoutsOf = yield* makeDeliveryCheckouts;
  /** Where a path is from the project folder, `/`-separated, as the author's list shows it. */
  const fromProject = (projectPath: string, target: string) =>
    path.relative(projectPath, target).split(path.sep).join("/");
  /**
   * The author's list for a first launch, before the workspace exists: each repository by the
   * name its checkout will have, from the task folder plan's anchor that the workspace mirrors.
   * Undefined for a project of one repository.
   */
  const openingRepositories = Effect.fn("FactoryThreadEffects.openingRepositories")(function* (
    state: FactoryDeliveryState,
    project: { readonly projectId: ProjectId; readonly workspaceRoot: string },
  ) {
    const { repositories } = state;
    if (repositories === undefined) return undefined;
    const plan =
      taskFolders === undefined
        ? null
        : yield* taskFolders
            .plan({ projectId: project.projectId })
            .pipe(Effect.orElseSucceed(() => null));
    const layout = {
      projectPath: project.workspaceRoot,
      root: plan?.anchor ?? project.workspaceRoot,
    };
    return repositories.map((repository) => ({
      name: workspaceRepositoryName(path, layout, repository.path, path.basename(repository.path)),
      path: fromProject(project.workspaceRoot, repository.path),
    }));
  });
  /** The author's list for a turn in a workspace that exists: each checkout by its name there. */
  const turnRepositories = Effect.fn("FactoryThreadEffects.turnRepositories")(function* (
    delivery: StoredFactoryDelivery,
  ) {
    const { worktreePath } = delivery.state;
    const checkouts = yield* checkoutsOf(delivery.state);
    if (checkouts === null || worktreePath === null) return undefined;
    return checkouts.map(({ name, path: checkout, submoduleOf }) => ({
      name,
      path: fromProject(worktreePath, checkout),
      ...(submoduleOf === undefined ? {} : { submoduleOf }),
    }));
  });
  /** Each repository a review of a workspace judges; undefined for a single repository. */
  const reviewedRepositoriesOf = Effect.fn("FactoryThreadEffects.reviewedRepositories")(function* (
    state: FactoryDeliveryState,
    receipt: FactoryVerifyReceipt,
  ) {
    const checkouts = yield* checkoutsOf(state);
    return checkouts === null ? undefined : reviewedRepositories(checkouts, receipt);
  });
  const evidenceFiles = yield* FactoryEvidence.FactoryEvidence;
  /** The item's criteria as classed when its delivery started: its first author launch. */
  const classedCriteria = (deliveryId: FactoryDeliveryId, description: string) =>
    classifyOnce(deliveryId, description).pipe(
      Effect.provideService(FactoryEvidence.FactoryEvidence, evidenceFiles),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
  /** The criteria `classedCriteria` stored for a delivery; none before its first launch. */
  const storedCriteria = (deliveryId: FactoryDeliveryId) =>
    readCriteriaClasses(deliveryId).pipe(
      Effect.map((criteria) => criteria ?? []),
      Effect.provideService(FactoryEvidence.FactoryEvidence, evidenceFiles),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    );
  /**
   * What a review binds as setup: the saved command, or the install of the lockfile committed at
   * the checkout's HEAD, which a delivery's worktree starts from, not its uncommitted files.
   */
  const setupCommandIn = (saved: FactoryCommand | null, root: string) =>
    resolveSetupCommandAtCommit(saved, root, "HEAD").pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, git),
    );
  /** What a delivery verifies with: the saved command, or the checkout's own verify script. */
  const verifyCommandIn = (saved: FactoryCommand | null, root: string) =>
    resolveVerifyCommand(saved, root).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
  const exists = (path: string) => fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
  const realPath = (path: string) =>
    fileSystem.realPath(path).pipe(Effect.orElseSucceed(() => path));
  const intakeContext = yield* Effect.context<
    | ThreadManagement.ThreadManagementService
    | ServerConfig.ServerConfig
    | FileSystem.FileSystem
    | DocumentText.DocumentText
  >();
  const sendToThread = yield* ThreadMessageIntake.makeAttachmentSender;

  /** Read only the canonical checkout, on every send; absence alone selects the built-in rules. */
  const readOverride = Effect.fn("FactoryThreadEffects.readOverride")(
    function* (root: string, prompt: FactoryPromptName) {
      const invalid = new FactoryPromptOverrideError({ prompt });
      const segments = [".foredeck", "factory", "prompts", `${prompt}.md`];
      let current = root;
      let canonicalRoot: string | undefined;
      for (const segment of segments) {
        // A directory entry distinguishes absence from a present but dangling symlink. Once
        // present, resolution/read failures must not fall back to the built-in prompt.
        const entries = yield* fileSystem.readDirectory(current).pipe(
          Effect.catchTags({
            PlatformError: (cause) =>
              current === root && cause.reason._tag === "NotFound"
                ? Effect.succeed<Array<string>>([])
                : Effect.fail(cause),
          }),
        );
        if (!entries.includes(segment)) return undefined;
        canonicalRoot ??= yield* fileSystem.realPath(root);
        current = yield* fileSystem.realPath(path.join(current, segment));
        const relative = path.relative(canonicalRoot, current);
        if (
          relative === ".." ||
          relative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relative)
        ) {
          return yield* invalid;
        }
      }
      // Refuse directories and special files before opening (in particular a FIFO must not wait).
      const info = yield* fileSystem.stat(current);
      if (info.type !== "File" || info.size > MAX_PROMPT_OVERRIDE_BYTES) return yield* invalid;
      const file = yield* fileSystem.open(current, { noFollow: platform !== "win32" });
      const opened = yield* file.stat;
      if (opened.type !== "File" || opened.size > MAX_PROMPT_OVERRIDE_BYTES) return yield* invalid;
      const buffer = new Uint8Array(MAX_PROMPT_OVERRIDE_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const bytesRead = yield* file.read(buffer.subarray(length));
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > MAX_PROMPT_OVERRIDE_BYTES) return yield* invalid;
      const text = yield* Effect.try({
        try: () =>
          new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
            buffer.subarray(0, length),
          ),
        catch: (cause) => new FactoryPromptOverrideError({ prompt, cause }),
      });
      if (text.trim().length === 0) return yield* invalid;
      return text;
    },
    Effect.scoped,
    (effect, _root, prompt) =>
      effect.pipe(
        Effect.catchTags({
          PlatformError: (cause) => Effect.fail(new FactoryPromptOverrideError({ prompt, cause })),
        }),
      ),
  );

  /**
   * The rules of `prompt` for the delivery's next launch or turn: the override as it reads now, or
   * for a reviewed delivery only the very text its owner reviewed. A file edited, added, removed or
   * unusable since is refused naming only the prompt, so restoring its exact bytes lets a resume
   * go on. What is hashed is what renders, read once, and only these seven files are ever bound.
   */
  const overrideOf = Effect.fn("FactoryThreadEffects.overrideOf")(function* (
    delivery: StoredFactoryDelivery,
    root: string,
    prompt: FactoryPromptName,
  ) {
    const { reviewedExecution: reviewed } = delivery.state;
    if (reviewed === undefined) return yield* readOverride(root, prompt);
    const refuse = (cause?: unknown) =>
      new FactoryReviewedExecutionRefusedError({
        reason: "prompt",
        prompt,
        ...(cause === undefined ? {} : { cause }),
      });
    const text = yield* readOverride(root, prompt).pipe(Effect.mapError(refuse));
    const hash = text === undefined ? "absent" : reviewedContentHash(text);
    return hash === reviewed.promptOverrides[prompt] ? text : yield* refuse();
  });

  const projectOverride = Effect.fn("FactoryThreadEffects.projectOverride")(function* (
    delivery: StoredFactoryDelivery,
    prompt: FactoryPromptName,
  ) {
    const { projectId } = delivery;
    const project = Option.getOrUndefined(yield* projects.get(projectId));
    if (project === undefined) return yield* new FactoryProjectMissingError({ projectId });
    return yield* overrideOf(delivery, project.workspaceRoot, prompt);
  });

  /**
   * `selection` for a turn of `round`, with its effort raised when the task's risk or the round
   * calls for it and the selected model's options offer the project's `highRiskEffort`.
   */
  const escalated = (
    delivery: StoredFactoryDelivery,
    selection: ModelSelection,
    round: number,
    highRiskEffort: string,
  ) =>
    providers.getProviders.pipe(
      Effect.map((available) =>
        escalateEffort({
          selection,
          descriptors: available
            .find((provider) => provider.instanceId === selection.instanceId)
            ?.models.find((model) => model.slug === selection.model)?.capabilities
            ?.optionDescriptors,
          round,
          risk: delivery.state.risk,
          highRiskEffort,
        }),
      ),
    );

  // Queued runs persist their selection on the thread. Medium belongs only to the mechanical
  // turn: use its saved baseline while that selection is still on the thread. An owner change
  // takes precedence. The store is keyed by thread too, for a parent's last-child follow-through.
  const beforeMechanical = Effect.fn("FactoryThreadEffects.beforeMechanical")(function* (
    threadId: ThreadId,
    current: ModelSelection,
  ) {
    const selections = yield* turnSelections.list(threadId);
    if (selections.length === 0) return current;
    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
    const throughSequence = yield* events.latestSequence({ threadId });
    // Core applies selection on entering `starting`, before provider startup sets startedAt.
    // Its persisted transition distinguishes a startup failure from a never-dequeued cancel.
    const selectionApplied = Effect.fn("FactoryThreadEffects.selectionApplied")(function* (
      run: OrchestrationV2Run,
      afterSequence: number,
    ) {
      if (run.startedAt !== null) return true;
      for (const eventType of ["run.created", "run.updated"] as const) {
        const starting = yield* events
          .read({
            threadId,
            afterSequence,
            throughSequence,
            eventType,
          })
          .pipe(
            Stream.filter(
              ({ event }) =>
                (event.type === "run.created" || event.type === "run.updated") &&
                event.payload.id === run.id &&
                event.payload.status === "starting",
            ),
            Stream.runHead,
          );
        if (Option.isSome(starting)) return true;
      }
      return false;
    });
    // A refused, never-dequeued or selection-free intent cannot hide an older applied override.
    for (const saved of selections) {
      if (saved.mechanical === null) continue;
      const messageId = `factory-fix-commit-message:${saved.deliveryId}:${saved.effectId}`;
      const fixed = runs.findIndex((run) => run.userMessageId === messageId);
      if (fixed < 0) continue;
      const mechanicalCommandId = CommandId.make(
        `factory-fix-commit:${saved.deliveryId}:${saved.effectId}`,
      );
      const sent = yield* events
        .readByCommandId({
          commandId: mechanicalCommandId,
        })
        .pipe(Stream.runCollect);
      const afterSequence = (sent[0]?.sequence ?? 1) - 1;
      if (!(yield* selectionApplied(runs[fixed]!, afterSequence))) continue;
      // A later Factory turn that applied selection spends this override, even if startup fails.
      for (const run of runs.slice(fixed + 1)) {
        if (
          FACTORY_MESSAGE.test(run.userMessageId ?? "") &&
          !isQuestionMessage(run.userMessageId ?? "") &&
          !selections.some(
            (later) =>
              later.mechanical === null &&
              run.userMessageId ===
                `factory-fix-commit-message:${later.deliveryId}:${later.effectId}`,
          ) &&
          (yield* selectionApplied(run, afterSequence))
        )
          return current;
      }
      // Keep the preceding selection, including system writes: choosing medium while a
      // mechanical turn is queued changes effort, but editing another option at medium
      // after it starts does not. Only command-bearing changes express owner intent.
      const changes = [...(yield* turnSelections.legacyHistory({ threadId, throughSequence }))];
      for (const eventType of [
        "thread.created",
        "thread.model-selection-updated",
        "thread.provider-switched",
      ] as const) {
        const history = yield* events
          .read({ threadId, throughSequence, eventType })
          .pipe(Stream.runCollect);
        for (const { event, commandId, sequence } of history) {
          if (
            event.type === "thread.created" ||
            event.type === "thread.model-selection-updated" ||
            event.type === "thread.provider-switched"
          )
            changes.push({ selection: event.payload.modelSelection, commandId, sequence });
        }
      }
      changes.sort((left, right) => left.sequence - right.sequence);
      const effortId = saved.mechanical?.options?.find(
        (option) =>
          saved.before.options?.find(({ id }) => id === option.id)?.value !== option.value,
      )?.id;
      // Core's event log pruning keeps selection changes but drops the rest of the mechanical
      // command's events, and the legacy archive holds its selection change alone: either still
      // marks where the mechanical turn was sent.
      const sentThrough = Math.max(
        sent.at(-1)?.sequence ?? 0,
        ...changes
          .filter(({ commandId }) => commandId === mechanicalCommandId)
          .map(({ sequence }) => sequence),
      );
      let preceding = saved.before;
      let ownerSelection: ModelSelection | undefined;
      let ownerEffort = false;
      for (const { selection, commandId, sequence } of changes) {
        if (sequence > sentThrough && commandId !== null && commandId !== mechanicalCommandId) {
          ownerSelection = selection;
          if (
            selection.instanceId !== preceding.instanceId ||
            selection.model !== preceding.model ||
            selection.options?.find(({ id }) => id === effortId)?.value !==
              preceding.options?.find(({ id }) => id === effortId)?.value
          )
            ownerEffort = true;
        }
        preceding = selection;
      }
      return ownerSelection === undefined
        ? restoreMechanicalSelection(current, saved)
        : ownerEffort
          ? ownerSelection
          : restoreMechanicalSelection(ownerSelection, saved);
    }
    return current;
  });

  /**
   * The selection a reviewed role's thread goes back to after any drift: what its owner reviewed,
   * with the native effort a mechanical turn on that thread found the review inheriting. A provider
   * that keeps an omitted effort would otherwise stay on the mechanical turn's after the review's
   * selection is sent again.
   */
  const reviewedSelection = (
    reviewed: FactoryReviewedExecution,
    role: FactoryRole,
    threadId: ThreadId,
  ) =>
    Effect.map(turnSelections.list(threadId), (saved): ModelSelection => {
      const selection = reviewed.roles[role];
      const inherited = saved
        .filter(
          ({ before, mechanical }) =>
            mechanical !== null &&
            before.instanceId === selection.instanceId &&
            before.model === selection.model,
        )
        .flatMap(({ before }) => before.options ?? [])
        .filter(({ id }) => !selection.options?.some((option) => option.id === id));
      return inherited.length === 0
        ? selection
        : { ...selection, options: [...(selection.options ?? []), ...inherited] };
    });

  /**
   * The selection of a turn of `role` on its thread in `round`. A reviewed delivery sends its
   * role's reviewed selection however the thread drifted, escalated only to the reviewed effort;
   * an unreviewed one sends a selection only when the turn changes the thread's.
   */
  const turnSelection = Effect.fn("FactoryThreadEffects.turnSelection")(function* (
    delivery: StoredFactoryDelivery,
    role: FactoryRole,
    threadId: ThreadId,
    round: number,
  ) {
    const { reviewedExecution: reviewed } = delivery.state;
    if (reviewed !== undefined) {
      return yield* escalated(
        delivery,
        yield* reviewedSelection(reviewed, role, threadId),
        round,
        reviewed.highRiskEffort,
      );
    }
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    const before = yield* beforeMechanical(threadId, thread.modelSelection);
    const { highRiskEffort } = yield* factorySettings.get(delivery.projectId);
    const selection = yield* escalated(delivery, before, round, highRiskEffort);
    return selection === thread.modelSelection ? undefined : selection;
  });

  /**
   * What a role's launch asks for. A launch starts a first round, so only a high-risk task escalates
   * it. A review's roles hold what they resolved to. `own` is a project reviewer's model, which a
   * reviewed delivery never runs: its review approved the reviewer's selection alone.
   */
  const launchSelection = Effect.fn("FactoryThreadEffects.launchSelection")(function* (
    delivery: StoredFactoryDelivery,
    role: FactoryRole,
    defaults: ProjectDefaults,
    own: ModelSelection | null = null,
  ) {
    const { reviewedExecution } = delivery.state;
    const { roles, highRiskEffort } =
      reviewedExecution ?? (yield* factorySettings.get(delivery.projectId));
    return yield* escalated(
      delivery,
      yield* requireAllowedSelection(
        delivery.projectId,
        defaults,
        role,
        (reviewedExecution === undefined ? own : null) ??
          roleSelection(roles, role, defaults.defaultModelSelection),
      ),
      1,
      highRiskEffort,
    );
  });

  /**
   * The selection of a retry or replan turn: a reviewed delivery's as `turnSelection` says for the
   * round it retries, and none otherwise, so the turn runs on the thread's own.
   */
  const retrySelection = (
    delivery: StoredFactoryDelivery,
    role: FactoryRole,
    threadId: ThreadId,
    round: number,
  ) =>
    delivery.state.reviewedExecution === undefined
      ? Effect.void
      : turnSelection(delivery, role, threadId, round);

  const nativeThinking = Effect.fnUntraced(function* (threadId: ThreadId, before: ModelSelection) {
    if (Option.isNone(sessions) || Option.isNone(runtimePolicy))
      return yield* new FactoryMechanicalEffortUnavailableError({ threadId });
    const context = yield* projections.getThreadProviderContext(threadId, before.instanceId);
    const providerThread = context.providerThreads.find(
      (candidate) =>
        candidate.appThreadId === threadId &&
        candidate.providerInstanceId === before.instanceId &&
        candidate.ownerNodeId === null &&
        candidate.id === context.thread.activeProviderThreadId,
    );
    if (
      context.thread.deletedAt !== null ||
      providerThread === undefined ||
      providerThread.providerSessionId === null
    )
      return yield* new FactoryMechanicalEffortUnavailableError({ threadId });
    const policy = yield* runtimePolicy.value.resolve({
      thread: context.thread,
      modelSelection: before,
    });
    const live = yield* sessions.value.get(providerThread.providerSessionId);
    const existingSession = context.providerSessions.find(
      ({ id }) => id === providerThread.providerSessionId,
    );
    const session = Option.isSome(live)
      ? live.value
      : yield* sessions.value.open({
          threadId,
          providerSessionId: providerThread.providerSessionId,
          modelSelection: before,
          runtimePolicy: policy,
          ...(existingSession === undefined ? {} : { resumeFromSession: existingSession }),
          ...(providerThread.nativeThreadRef?.nativeId == null
            ? {}
            : { initialNativeThreadId: providerThread.nativeThreadRef.nativeId }),
          ...(providerThread.nativeMetadata?.itemIdentityVersion === undefined
            ? {}
            : {
                initialProviderItemIdentityVersion:
                  providerThread.nativeMetadata.itemIdentityVersion,
              }),
        });
    // An active bound thread already hosts the native session. Re-registering it can fail
    // when an owner changed selection since loading it. Inactive runtimes still need loading.
    const loaded =
      Option.isSome(live) &&
      providerThread.status === "active" &&
      providerThread.nativeThreadRef !== null
        ? providerThread
        : providerThread.nativeThreadRef === null
          ? yield* session.ensureThread({
              threadId,
              modelSelection: before,
              runtimePolicy: policy,
              providerSessionId: providerThread.providerSessionId,
              existingProviderThread: providerThread,
            })
          : yield* session.resumeThread({
              threadId,
              providerThread,
              modelSelection: before,
              runtimePolicy: policy,
            });
    if (
      loaded.id !== providerThread.id ||
      loaded.appThreadId !== threadId ||
      loaded.providerSessionId !== providerThread.providerSessionId ||
      loaded.providerInstanceId !== before.instanceId ||
      (providerThread.nativeThreadRef !== null &&
        loaded.nativeThreadRef?.nativeId !== providerThread.nativeThreadRef.nativeId)
    )
      return yield* new FactoryMechanicalEffortUnavailableError({ threadId });
    const snapshot = yield* session.readThreadSnapshot({ providerThread: loaded });
    const payload = yield* decodeNativeThinking(snapshot.providerPayload).pipe(
      Effect.mapError((cause) => new FactoryMechanicalEffortUnavailableError({ threadId, cause })),
    );
    if (
      snapshot.providerThread.id !== loaded.id ||
      snapshot.providerThread.appThreadId !== threadId ||
      snapshot.providerThread.providerSessionId !== providerThread.providerSessionId ||
      snapshot.providerThread.providerInstanceId !== before.instanceId ||
      payload.nativeThreadId !== loaded.nativeThreadRef?.nativeId
    )
      return yield* new FactoryMechanicalEffortUnavailableError({ threadId });
    return payload.thinkingLevel;
  }, Effect.scoped);

  const fixCommitSelection = Effect.fn("FactoryThreadEffects.fixCommitSelection")(function* (
    delivery: StoredFactoryDelivery,
    effect: { readonly id: number; readonly threadId: ThreadId },
    threadRead: ThreadRead,
  ) {
    const key = { deliveryId: delivery.deliveryId, effectId: effect.id };
    const { reviewedExecution: reviewed } = delivery.state;
    // A reviewed turn never runs on the thread's own selection, which may have drifted.
    const sent = (selection: {
      readonly before: ModelSelection;
      readonly mechanical: ModelSelection | null;
    }) => selection.mechanical ?? (reviewed === undefined ? undefined : selection.before);
    const saved = yield* turnSelections.get(key);
    if (Option.isSome(saved)) return sent(saved.value);
    const before =
      reviewed !== undefined
        ? yield* reviewedSelection(reviewed, "author", effect.threadId)
        : yield* beforeMechanical(effect.threadId, (yield* threadRead).thread.modelSelection);
    const available = yield* providers.getProviders;
    const provider = available.find((provider) => provider.instanceId === before.instanceId);
    const descriptors = provider?.models.find((model) => model.slug === before.model)?.capabilities
      ?.optionDescriptors;
    const mechanical = mechanicalEffort({ selection: before, descriptors });
    const inherited = descriptors?.find(
      (option) =>
        option.type === "select" &&
        mechanical !== before &&
        mechanical.options?.some(({ id, value }) => id === option.id && value === "medium") &&
        !before.options?.some(({ id }) => id === option.id),
    );
    const defaultValue =
      provider?.driver === "pi" && inherited?.id === "thinking"
        ? yield* nativeThinking(effect.threadId, before)
        : getProviderOptionCurrentValue(inherited);
    // Pi retains omitted thinking on concrete models. Its catalog default cannot tell us
    // the native session's current level; persist that level before imposing medium.
    const effectiveBefore =
      inherited !== undefined && typeof defaultValue === "string"
        ? {
            ...before,
            options: [...(before.options ?? []), { id: inherited.id, value: defaultValue }],
          }
        : before;
    yield* turnSelections.record({
      ...key,
      threadId: effect.threadId,
      before: effectiveBefore,
      mechanical: mechanical === before ? null : mechanical,
    });
    // Read back the winner if the same effect was dispatched concurrently.
    return sent((yield* turnSelections.get(key)).pipe(Option.getOrThrow));
  });

  /** A provider instance's snapshot, read where a run's runtime policy reads it. */
  const instanceSnapshot = Effect.fn("FactoryThreadEffects.instanceSnapshot")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const instance = yield* providerInstances.getInstance(instanceId);
    return instance === undefined ? undefined : yield* instance.snapshot.getSnapshot;
  });

  /** The modes a provider instance advertises. */
  const offeredModes = (instanceId: ProviderInstanceId) =>
    Effect.map(instanceSnapshot(instanceId), (snapshot) => snapshot?.supportedRuntimeModes);

  /**
   * Fails when `snapshot`, the provider's as its caller already read it, says its host policy
   * refuses the mode `role` would run in, before anything is dispatched. Only what the provider read
   * counts, so an unknown policy launches as it always has; and it only refuses, since stepping to
   * another mode is what nobody chose.
   */
  const refuseHostDisallowed = Effect.fn("FactoryThreadEffects.refuseHostDisallowed")(function* (
    snapshot: ServerProvider | undefined,
    role: FactoryRole | undefined,
    instanceId: ProviderInstanceId,
    runtimeMode: RuntimeMode,
    choose: FactoryRuntimeModeRefusedError["choose"],
    options: { readonly ceiling?: RuntimeMode; readonly threadId?: ThreadId } = {},
  ) {
    const { ceiling, threadId } = options;
    if (snapshot === undefined) return;
    const refusal = runtimeModeRefusal(snapshot, runtimeMode);
    if (refusal === null) return;
    const { detail } = providerRuntimeModeRestriction(snapshot, runtimeMode);
    return yield* new FactoryRuntimeModeRefusedError({
      ...(role === undefined ? {} : { role }),
      instanceId,
      runtimeMode,
      provider: snapshot.displayName ?? snapshot.driver,
      driver: snapshot.driver,
      // A delivery capped by its starter cannot be raised by a project default.
      alternatives: refusal.alternatives
        .map(({ mode }) => mode)
        .filter(
          (mode) => ceiling === undefined || runtimeModeRank[mode] <= runtimeModeRank[ceiling],
        ),
      ...(detail === undefined ? {} : { detail }),
      choose,
      ...(threadId === undefined ? {} : { threadId }),
    });
  });

  /**
   * The runtime mode a launch of `role` asks for: the project default, or under a ceiling the
   * narrower of the two stepped down to an offered mode (none offered fails before dispatch).
   * A reviewed delivery uses its reviewed mode; `checkReviewed` refuses when that no longer holds.
   */
  const launchRuntimeMode = Effect.fn("FactoryThreadEffects.launchRuntimeMode")(function* (
    delivery: StoredFactoryDelivery,
    role: FactoryRole,
    instanceId: ProviderInstanceId,
    projectDefault: RuntimeMode,
  ) {
    if (delivery.state.reviewedExecution !== undefined) {
      return delivery.state.reviewedExecution.runtimeCeiling;
    }
    const ceiling = delivery.state.runtimeModeCeiling;
    if (ceiling === undefined) return projectDefault;
    const bound =
      runtimeModeRank[ceiling] < runtimeModeRank[projectDefault] ? ceiling : projectDefault;
    const mode = offeredWithin(bound, yield* offeredModes(instanceId));
    return (
      mode ??
      (yield* new FactoryRuntimeModeUnavailableError({ role, instanceId, runtimeMode: bound }))
    );
  });

  /** The full object id `ref` names in `cwd`. */
  const resolveCommit = Effect.fn("FactoryThreadEffects.resolveCommit")(function* (
    cwd: string,
    ref: string,
  ) {
    // A leading dash would reach git as an option.
    if (ref.startsWith("-")) return yield* new FactoryBaselineError({ path: cwd, ref });
    const result = yield* git
      .execute({
        operation: "FactoryThreadEffects.baseline",
        cwd,
        args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
        allowNonZeroExit: true,
        timeoutMs: 30_000,
      })
      .pipe(
        Effect.catchTags({
          GitCommandError: (cause) =>
            Effect.fail(new FactoryBaselineError({ path: cwd, ref, cause })),
        }),
      );
    const sha = result.stdout.trim();
    return result.exitCode === 0 && OBJECT_ID.test(sha)
      ? sha
      : yield* new FactoryBaselineError({ path: cwd, ref });
  });

  /**
   * The commit a new worktree's branch started at. Preparation creates the worktree after
   * `launch` returns, from whatever the base ref names by then, so the commit resolved before the
   * launch can be stale. The branch's reflog records where `worktree add -b` created it; without
   * one (reflogs turned off), the earlier commit stands only while HEAD has not moved from it.
   */
  const branchStart = Effect.fn("FactoryThreadEffects.branchStart")(function* (
    worktreePath: string,
    branch: string,
    resolved: string,
  ) {
    const created = yield* readBranchCreation(worktreePath, branch).pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, git),
    );
    if (Option.isSome(created)) return created.value;
    const head = yield* resolveCommit(worktreePath, "HEAD");
    return head === resolved
      ? head
      : yield* new FactoryBranchStartError({ path: worktreePath, branch });
  });

  const readThreadRun = (threadId: ThreadId, runId: RunId) =>
    projections.getThreadRecords(threadId, ["runs"], { runIds: [runId] }).pipe(
      Effect.map(({ thread, runs }) => ({
        worktreePath: thread.worktreePath,
        deleted: thread.deletedAt !== null,
        status: runs.find((run) => run.id === runId)?.status,
      })),
    );
  // A new worktree is created after `launch` returns, and recorded before the run leaves
  // preparation. A run that left it without one failed or was cancelled while preparing.
  const prepared = (read: Effect.Success<ReturnType<typeof readThreadRun>>) =>
    read.worktreePath !== null || read.deleted || read.status !== "preparing";

  /**
   * The thread's worktree path once its launch has prepared the workspace. Re-reads the
   * projection on each of the thread's events from before the first read, so an update between
   * the read and the subscription is not missed.
   */
  const awaitWorkspace = Effect.fn("FactoryThreadEffects.awaitWorkspace")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const afterSequence = yield* threads.getThreadEventSequence(threadId);
    const first = yield* readThreadRun(threadId, runId);
    if (prepared(first)) return first.worktreePath;
    const next = yield* threads.streamStoredEventsFrom({ threadId, afterSequence }).pipe(
      Stream.filter(
        ({ event }) =>
          event.type === "thread.metadata-updated" ||
          event.type === "run.updated" ||
          event.type === "thread.deleted",
      ),
      Stream.mapEffect(() => readThreadRun(threadId, runId)),
      Stream.filter(prepared),
      Stream.runHead,
    );
    if (Option.isNone(next)) return yield* new FactoryLaunchWatchEndedError({ threadId });
    return next.value.worktreePath;
  });

  /** Whether core's preparation got as far as it starts an opening turn's run from. */
  const releasable = (snapshot: WorktreeSetupSnapshot) =>
    snapshot.phase === "done" ||
    snapshot.stages.some(
      ({ id, status }) => id === "agent" && (status === "running" || status === "done"),
    );

  // The tracker first: a preparation it shows past the worktree recorded that worktree before.
  const readRunlessPreparation = Effect.fn("FactoryThreadEffects.readRunlessPreparation")(
    function* (threadId: ThreadId) {
      const snapshot = Option.isSome(setupTracker) ? yield* setupTracker.value.get(threadId) : null;
      const { thread } = yield* projections.getThreadRecords(threadId, []);
      return { snapshot, worktreePath: thread.worktreePath, deleted: thread.deletedAt !== null };
    },
  );

  /**
   * The first of `decide`'s answers to what the thread and its preparation show, read again on
   * each of the thread's events and each change the setup tracker reports, from before the first
   * read, so nothing in between is missed.
   */
  const awaitPreparation = Effect.fn("FactoryThreadEffects.awaitPreparation")(function* <A>(
    threadId: ThreadId,
    decide: (read: Effect.Success<ReturnType<typeof readRunlessPreparation>>) => A | undefined,
  ) {
    const afterSequence = yield* threads.getThreadEventSequence(threadId);
    const first = decide(yield* readRunlessPreparation(threadId));
    if (first !== undefined) return first;
    const next = yield* Stream.merge(
      threads.streamStoredEventsFrom({ threadId, afterSequence }),
      Option.isSome(setupTracker) ? setupTracker.value.stream({ threadId }) : Stream.empty,
    ).pipe(
      Stream.mapEffect(() => readRunlessPreparation(threadId)),
      Stream.map(decide),
      Stream.filter((decision) => decision !== undefined),
      Stream.runHead,
    );
    return Option.isSome(next) ? next.value : yield* new FactoryLaunchWatchEndedError({ threadId });
  });

  /**
   * The new worktree of a thread just launched without a message, once core's preparation got as
   * far as it would have before starting that message's run: past the project's own setup script,
   * which clients follow on the setup tracker, as no run reports it. A preparation that ended
   * without a worktree, and a deleted thread, fail.
   */
  const awaitRunlessWorkspace = (threadId: ThreadId) =>
    awaitPreparation(threadId, ({ snapshot, worktreePath, deleted }) => {
      if (deleted) return { prepared: false, reason: "its thread was deleted" } as const;
      const failed = { prepared: false, reason: preparationFailureReason(snapshot) } as const;
      if (snapshot !== null && !releasable(snapshot)) {
        return snapshot.phase === "running" ? undefined : failed;
      }
      if (worktreePath !== null) return { prepared: true, worktreePath } as const;
      // Waits only for a preparation that has not begun yet.
      return snapshot !== null ? failed : undefined;
    }).pipe(
      Effect.flatMap((decision) =>
        decision.prepared
          ? Effect.succeed(decision.worktreePath)
          : Effect.fail(
              new FactoryWorkspacePreparationError({ threadId, reason: decision.reason }),
            ),
      ),
    );

  /** Where Git has `branch` checked out from the project's checkout at `root`; none when nowhere. */
  const branchWorktree = Effect.fn("FactoryThreadEffects.branchWorktree")(function* (
    root: string,
    branch: string,
  ) {
    // The query matches by substring, so the branch itself can be on any page.
    for (let cursor: number | null = 0; cursor !== null;) {
      const page: VcsListRefsResult = yield* git.listRefs({
        cwd: root,
        query: branch,
        refKind: "local",
        refresh: cursor === 0,
        cursor,
        limit: 200,
      });
      const ref = page.refs.find(({ name, isRemote }) => !isRemote && name === branch);
      if (ref !== undefined) return { exists: true, worktreePath: ref.worktreePath } as const;
      cursor = page.nextCursor;
    }
    return { exists: false, worktreePath: null } as const;
  });

  /**
   * Claims a replayed launch's thread for recovery: one deleted, or holding messages or runs, is
   * refused before any checkout changes. Core checks the message count and runs atomically,
   * including messages outside a bounded projection.
   */
  const claimRecovery = Effect.fn("FactoryThreadEffects.claimRecovery")(function* (
    threadId: ThreadId,
    commandId: CommandId,
  ) {
    const afterSequence = yield* threads.getThreadEventSequence(threadId);
    const { thread, runs } = yield* projections.getThreadRecords(threadId, ["runs"]);
    if (thread.deletedAt !== null) {
      return yield* new FactoryWorkspacePreparationError({
        threadId,
        reason: "its thread was deleted",
      });
    }
    if (runs.length > 0 || (yield* projections.getMessageCount(threadId)) > 0) {
      return yield* new FactoryWorkspacePreparationError({
        threadId,
        reason: "its thread already holds messages or runs",
      });
    }
    const recorded = thread.worktreePath;
    yield* threads.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make(`${commandId}:recover:${afterSequence}`),
      threadId,
      expectedEmpty: true,
      expectedWorktreePath: recorded,
    });
    return { afterSequence, recorded };
  });

  /** Records a recovered worktree on its thread, only if the thread is as the claim found it. */
  const recordRecovered = (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly branch: string;
    readonly afterSequence: number;
    readonly recorded: string | null;
    readonly worktreePath: string;
  }) =>
    input.worktreePath === input.recorded
      ? Effect.void
      : threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`${input.commandId}:worktree:${input.afterSequence}`),
          threadId: input.threadId,
          branch: input.branch,
          worktreePath: input.worktreePath,
          expectedWorktreePath: input.recorded,
          expectedEmpty: true,
        });

  /**
   * Reconciles a replayed launch's new worktree with Git, since an interrupted preparation can
   * leave the branch without its worktree and asking core again would collide with that branch.
   * A recorded worktree must be Git's checkout of the branch, never the project's; otherwise reuse,
   * attach or create it as core's preparation would, recorded only if the workspace is unchanged.
   */
  const recoverWorktree = Effect.fn("FactoryThreadEffects.recoverWorktree")(function* (input: {
    readonly threadId: ThreadId;
    readonly root: string;
    readonly branch: string;
    readonly baseRef: string;
    /** The worktree settings core's preparation creates a worktree with. */
    readonly options: GitVcsDriver.CreateWorktreeOptions;
    readonly commandId: CommandId;
  }) {
    const { threadId, root, branch } = input;
    const { afterSequence, recorded } = yield* claimRecovery(threadId, input.commandId);
    const checkedOut = yield* branchWorktree(root, branch);
    const recordedExists = recorded !== null && (yield* exists(recorded));
    if (
      checkedOut.worktreePath !== null &&
      (yield* realPath(checkedOut.worktreePath)) === (yield* realPath(root))
    ) {
      return yield* new FactoryWorkspacePreparationError({
        threadId,
        reason: `branch ${branch} is checked out in the project's own checkout`,
      });
    }
    if (
      recordedExists &&
      (checkedOut.worktreePath === null ||
        (yield* realPath(recorded)) !== (yield* realPath(checkedOut.worktreePath)))
    ) {
      return yield* new FactoryWorkspacePreparationError({
        threadId,
        reason: `its recorded worktree ${recorded} is not Git's checkout of branch ${branch}`,
      });
    }
    const worktreePath =
      (recordedExists ? recorded : checkedOut.worktreePath) ??
      (yield* git.createWorktree(
        checkedOut.exists
          ? { cwd: root, refName: branch, path: null }
          : {
              cwd: root,
              refName: input.baseRef,
              newRefName: branch,
              baseRefName: input.baseRef,
              path: null,
            },
        input.options,
      )).worktree.path;
    yield* recordRecovered({ ...input, afterSequence, recorded, worktreePath });
    return worktreePath;
  });

  /**
   * The workspace of a project of several repositories that a restart cut short while core laid
   * it out, made whole on `branch`: the folder the thread records, else the one a repository has
   * the branch checked out in, completed with every repository; with none, laid out afresh. A
   * repository whose checkout cannot be made is named.
   */
  const recoverWorkspace = Effect.fn("FactoryThreadEffects.recoverWorkspace")(function* (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly branch: string;
    readonly repositories: ReadonlyArray<{ readonly path: string; readonly baseRef: string }>;
    /** The project folder, resolved; one of `repositories` when it is a repository itself. */
    readonly projectRoot: string;
    readonly commandId: CommandId;
  }) {
    const { threadId, branch } = input;
    const repositories = trackedStarts(input.repositories, input.projectRoot);
    const projectBase =
      input.repositories.find(({ path }) => path === input.projectRoot)?.baseRef ?? "HEAD";
    const refuse = (reason: string) => new FactoryWorkspacePreparationError({ threadId, reason });
    if (taskFolders === undefined) return yield* refuse("this server lays out no workspace");
    const { afterSequence, recorded } = yield* claimRecovery(threadId, input.commandId);
    const findFolder = (target: string) =>
      taskFolders.find(target).pipe(Effect.orElseSucceed(() => null));
    let folder = recorded === null ? null : yield* findFolder(recorded);
    for (const repository of input.repositories) {
      if (folder !== null) break;
      const { worktreePath } = yield* branchWorktree(repository.path, branch);
      if (worktreePath === null) continue;
      folder = yield* findFolder(worktreePath);
      if (folder === null) {
        return yield* refuse(
          `branch ${branch} of repository ${path.basename(repository.path)} is checked out at ${worktreePath}, outside a workspace`,
        );
      }
    }
    const named = (cause: { readonly detail: string }) => refuse(cause.detail);
    if (folder === null) {
      const plan = yield* taskFolders.plan({ projectId: input.projectId, repositories });
      if (plan === null) return yield* refuse("the project no longer tracks its repositories");
      const created = yield* taskFolders
        .create({
          plan,
          branch,
          projectStart: { refName: projectBase, baseRefName: projectBase },
          repositoryStarts: repositories,
          startFromOrigin: true,
          projectCommands: "permitted",
        })
        .pipe(Effect.mapError(named));
      if (created.branch !== branch) {
        yield* taskFolders
          .remove({
            root: created.taskFolder.root,
            force: true,
            forget: true,
            projectCommands: "permitted",
            deleteBranch: created.branch,
          })
          .pipe(Effect.ignoreCause({ log: true }));
        return yield* refuse(`branch ${branch} appeared in a repository meanwhile`);
      }
      folder = created.taskFolder;
    } else {
      folder = yield* taskFolders
        .complete({ root: folder.root, branch, repositories })
        .pipe(Effect.mapError(named));
    }
    const worktreePath = folder.projectPath;
    yield* recordRecovered({ ...input, afterSequence, recorded, worktreePath });
    return worktreePath;
  });

  /** Whether an existing thread has its opening turn; undefined when no thread exists yet. */
  const openingSent = (threadId: ThreadId, messageId: MessageId) =>
    projections.getThreadRecords(threadId, ["runs"]).pipe(
      Effect.map(({ runs }) => runs.some((run) => run.userMessageId === messageId)),
      Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.void }),
    );

  /**
   * The tasks a parent's plan approval froze, as their rows store them, in plan order; a row
   * without its plan, or none at all, leaves nothing to review.
   */
  const frozenTasks = (deliveryId: FactoryDeliveryId) =>
    tasks.listByDelivery(deliveryId).pipe(
      Effect.flatMap((rows) => {
        const plans = rows.flatMap(({ plan }) => (plan === null ? [] : [plan]));
        return plans.length === 0 || plans.length !== rows.length
          ? Effect.fail(new FactoryReviewBasisMissingError({ deliveryId }))
          : Effect.succeed(plans);
      }),
    );

  /**
   * Whether a child's item still says what Factory wrote for its task: `fingerprint`, its read's,
   * equals that of `childItemInput` rendered from the parent's frozen task row. A parent or task
   * row that cannot be found proves nothing, so it does not match.
   */
  const childScopeMatches = Effect.fn("FactoryThreadEffects.childScopeMatches")(function* (
    parentId: FactoryDeliveryId,
    childId: FactoryDeliveryId,
    fingerprint: string,
  ) {
    const parent = Option.getOrUndefined(yield* deliveries.get(parentId));
    if (parent === undefined) return false;
    const task = taskOfChild(parentId, yield* tasks.listByDelivery(parentId), childId);
    if (task === undefined || task.plan === null) return false;
    return (
      childItemFingerprint({ parent: parent.itemRef, deliveryId: parentId, task: task.plan }) ===
      fingerprint
    );
  });

  /**
   * Each of `repositories`' worktrees in the workspace of a project of several, as core laid it
   * out, in their order. One without its worktree there leaves no baseline to read.
   */
  const workspaceCheckouts = Effect.fn("FactoryThreadEffects.workspaceCheckouts")(function* (
    worktreePath: string,
    repositories: ReadonlyArray<{ readonly path: string }>,
  ) {
    const folder =
      taskFolders === undefined
        ? null
        : yield* taskFolders.find(worktreePath).pipe(Effect.orElseSucceed(() => null));
    return yield* Effect.forEach(repositories, (repository) => {
      const checkout = folder === null ? undefined : taskFolderCheckout(folder, repository.path);
      return checkout === undefined
        ? Effect.fail(new FactoryBaselineError({ path: repository.path, ref: "HEAD" }))
        : Effect.succeed(checkout);
    });
  });

  const launchThread: FactoryThreadEffects["Service"]["launchThread"] = Effect.fn(
    "FactoryThreadEffects.launchThread",
  )(function* (delivery, effect, beforeOpening) {
    const { role } = effect;
    const { deliveryId, projectId, state } = delivery;
    // A project reviewer's pass; none for the built-in review and every other launch.
    const pass =
      effect.reviewer === undefined
        ? undefined
        : deliveryPipeline(state).reviewers.find(({ id }) => id === effect.reviewer);
    const root = delivery.parentId ?? deliveryId;
    // A managed root's launches send their opening, the one message that renders the item,
    // only once its manager allows what that message renders (see `authorizeOpening` below); a
    // root nothing manages launches as it always has.
    const governed = (yield* admission.management(root)) !== "never";
    // A review starts from the verified commit; without one, nothing is launched.
    const basis = role === "reviewer" ? yield* reviewBasis(delivery) : null;
    const project = Option.getOrUndefined(yield* projects.get(projectId));
    if (project === undefined) return yield* new FactoryProjectMissingError({ projectId });
    const rulesOverride = yield* overrideOf(
      delivery,
      project.workspaceRoot,
      role === "reviewer"
        ? basis?.tasks === null
          ? "review"
          : "integrate"
        : role === "planner"
          ? "plan"
          : "author",
    );
    const resolved = yield* projectDefaults(project);
    const item = yield* work.getItem(itemReader(deliveryId), { ref: delivery.itemRef });
    // What the manager is asked about: this very read, which the opening renders. A child's
    // launch also says whether its item still says what its parent's frozen task does.
    const fingerprint = workItemScopeFingerprint(item);
    // Classed once, at the author's first launch; every later author and task review reads those.
    const criteria =
      role === "author" || (role === "reviewer" && basis?.tasks === null)
        ? yield* classedCriteria(deliveryId, item.body)
        : [];
    const scope: FactoryAdmission.FactoryOpening | null = governed
      ? {
          root,
          deliveryId,
          role,
          fingerprint,
          status: item.status,
          ...(delivery.parentId === null
            ? {}
            : {
                childScopeMatches: yield* childScopeMatches(
                  delivery.parentId,
                  deliveryId,
                  fingerprint,
                ),
              }),
        }
      : null;
    // A managed parent's integrate reviewer judges the tasks its approval froze, as their rows
    // store them.
    const reviewed =
      governed && basis !== null && basis.tasks !== null
        ? { ...basis, tasks: yield* frozenTasks(deliveryId) }
        : basis;

    const { workspace } = effect;
    // A project of several repositories: one workspace, each repository from its own base.
    const several = state.repositories;
    // Read before anything is dispatched, so a base ref that names no commit launches nothing.
    // A later thread's baseline is its worktree's HEAD now, before its first turn.
    const repositoriesBefore =
      several === undefined
        ? undefined
        : workspace.type === "worktree"
          ? yield* Effect.forEach(several, (repository) =>
              resolveCommit(repository.path, repository.baseRef).pipe(
                Effect.map((baseline) => ({ path: repository.path, baseline })),
              ),
            )
          : yield* Effect.forEach(
              yield* workspaceCheckouts(workspace.worktreePath, several),
              ({ repositoryPath, worktreePath }) =>
                resolveCommit(worktreePath, "HEAD").pipe(
                  Effect.map((baseline) => ({ path: repositoryPath, baseline })),
                ),
            );
    const before =
      repositoriesBefore !== undefined
        ? (repositoriesBefore[0]?.baseline ??
          (yield* new FactoryBaselineError({ path: project.workspaceRoot, ref: "HEAD" })))
        : workspace.type === "worktree"
          ? yield* resolveCommit(project.workspaceRoot, workspace.baseRef)
          : yield* resolveCommit(workspace.worktreePath, "HEAD");

    const modelSelection = yield* launchSelection(delivery, role, resolved, pass?.model);
    const runtimeMode = yield* launchRuntimeMode(
      delivery,
      role,
      modelSelection.instanceId,
      resolved.defaultRuntimeMode,
    );
    // The snapshot clients read, so a composer and a launch agree. Every launch reads it already,
    // for its effort, and an uncapped one reads nothing else of its provider.
    yield* refuseHostDisallowed(
      (yield* providers.getProviders).find(
        (provider) => provider.instanceId === modelSelection.instanceId,
      ),
      role,
      modelSelection.instanceId,
      runtimeMode,
      state.reviewedExecution === undefined ? "resume" : "review",
      state.reviewedExecution === undefined && state.runtimeModeCeiling !== undefined
        ? { ceiling: state.runtimeModeCeiling }
        : {},
    );
    // A task's reviewer judges its commits; a parent's integrate reviewer its whole branch, by
    // every approved task's criteria.
    const evidence = role === "reviewer" ? yield* pullRequestEvidence(delivery) : undefined;
    const reviewedRepositoryList =
      basis === null ? undefined : yield* reviewedRepositoriesOf(state, basis.receipt);
    const reviewOpening = ({ baseline, receipt, tasks }: NonNullable<typeof basis>) =>
      tasks === null
        ? {
            title: reviewThreadTitle(item, pass?.name),
            text: renderReviewPrompt(
              {
                item,
                branch: state.branch,
                baseline,
                receipt,
                ...(pass === undefined ? {} : { reviewer: pass }),
                pullRequestEvidence: evidence,
                doneReport: state.doneClaim?.report,
                criteria,
                repositories: reviewedRepositoryList,
              },
              rulesOverride,
            ),
          }
        : {
            title: integrateThreadTitle(item),
            text: renderIntegratePrompt({
              item,
              branch: state.branch,
              baseRef: state.baseRef,
              base: baseline,
              receipt,
              tasks,
              rulesOverride,
              pullRequestEvidence: evidence,
            }),
          };
    // A later author launch works in the workspace the first one made, so its checkouts name them.
    const authorRepositories =
      role !== "author"
        ? undefined
        : workspace.type === "existing_worktree"
          ? yield* turnRepositories(delivery)
          : yield* openingRepositories(state, project);
    // What the verify stage will run: a reviewed delivery's command, else the project's.
    const verifyCommand =
      role !== "author"
        ? null
        : state.reviewedExecution !== undefined
          ? state.reviewedExecution.verifyCommand
          : yield* verifyCommandIn(
              (yield* factorySettings.get(projectId)).verifyCommand,
              project.workspaceRoot,
            );
    // Planners and reviewers work in plan mode: they read and judge, and never change the
    // worktree.
    const opening =
      reviewed !== null
        ? { ...reviewOpening(reviewed), interactionMode: "plan" as const }
        : role === "planner"
          ? {
              title: planThreadTitle(item),
              text: renderPlanPrompt({ item, branch: state.branch, rulesOverride }),
              interactionMode: "plan" as const,
            }
          : {
              title: authorThreadTitle(item),
              text: renderAuthorPrompt({
                item,
                branch: state.branch,
                verifyCommand:
                  verifyCommand === null ? null : commandLine({ command: verifyCommand }),
                rulesOverride,
                offerAlreadyDone: state.kind === "single",
                criteria,
                repositories: authorRepositories,
              }),
              interactionMode: "default" as const,
            };
    // Derived from the effect, so a retried launch replays its receipt instead of starting a
    // second thread, and finds its Work link already stored.
    const commandId = CommandId.make(`factory-launch:${deliveryId}:${effect.id}`);
    const messageId = launchMessageId(deliveryId, effect.id);
    const threadId = launchThreadId(deliveryId, effect.id);
    const openingMessage = {
      messageId,
      text: role === "planner" ? opening.text : withOwnerAnswer(opening.text, state.ownerAnswer),
      attachments: [],
    };
    const launchInput = {
      commandId,
      threadId,
      projectId,
      title: opening.title,
      modelSelection,
      // The default as it is now, so a narrowed one narrows later launches too; a raised one
      // never takes a launch past the ceiling the delivery started with.
      runtimeMode,
      interactionMode: opening.interactionMode,
      workspaceStrategy:
        workspace.type === "existing_worktree"
          ? { type: "existing_worktree", worktreePath: workspace.worktreePath }
          : several === undefined
            ? { type: "worktree", baseRef: workspace.baseRef, branch: workspace.branch }
            : {
                type: "worktree",
                baseRef: workspace.baseRef,
                branch: workspace.branch,
                // Each repository from the base its start chose; one retried from the stored
                // run, without them, from its own default branch freshly fetched. The project
                // folder's own repository starts from the workspace's base.
                startFromOrigin: true,
                repositories: trackedStarts(several, path.resolve(project.workspaceRoot)).map(
                  ({ path, baseRef }) => ({ path, baseRef }),
                ),
              },
      // A replay's worktree is restored below, on the delivery's own branch.
      recoversWorkspace: true,
      createdBy: "system",
      creationSource: "server",
    } satisfies ThreadLaunch.ThreadLaunchInput;
    // Asked last before the opening goes out, after whatever preparation, setup, recovery or
    // replay came first, so a refusal sends none; the launch fails, and a resume that replays it
    // asks again. Nothing to ask for a root nothing manages.
    const authorizeOpening =
      scope === null
        ? Effect.void
        : admission.authorizeOpening(scope).pipe(
            Effect.flatMap((decision) =>
              decision.type === "allow"
                ? Effect.void
                : Effect.fail(
                    new FactoryAdmission.FactoryOpeningRefusedError({
                      deliveryId,
                      role,
                      category: decision.category,
                    }),
                  ),
            ),
          );
    // An existing worktree gets `beforeOpening` (unless a replay finds the turn sent), then the
    // manager's say, then launches with the opening turn. A new one exists only once core
    // prepares it, so that launch leaves the turn for Factory to send after.
    if (
      (beforeOpening !== undefined || scope !== null) &&
      workspace.type === "existing_worktree" &&
      !(yield* openingSent(threadId, messageId))
    ) {
      if (beforeOpening !== undefined) yield* beforeOpening(workspace.worktreePath);
      yield* authorizeOpening;
    }
    // An existing thread without its opening still needs recovery if setup was cleared since
    // the runless launch. A fresh unconfigured launch keeps core's with-message path, unless a
    // manager has to allow its opening once the worktree is ready: core would send it then.
    const runless =
      workspace.type === "worktree" &&
      (scope !== null ||
        beforeOpening !== undefined ||
        (yield* openingSent(threadId, messageId)) === false)
        ? { workspace, setup: beforeOpening }
        : undefined;
    // Work links the thread to the delivery's item before the launch runs, so a run that ends
    // before the launch returns is recorded on the link; a launch that creates no thread leaves
    // no link.
    const launched = yield* work.linkLaunch(
      {
        ref: delivery.itemRef,
        threadId,
        origin: "factory",
        // Nothing stops a launch its delivery's cancel overtook; its item must not start.
        cancelled: deliveries.get(deliveryId).pipe(
          Effect.map(
            (stored) => Option.isSome(stored) && stored.value.state.status === "cancelled",
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("factory could not read a launching delivery", cause).pipe(
                  Effect.as(false),
                ),
          ),
        ),
      },
      launches.launch(
        runless === undefined ? { ...launchInput, initialMessage: openingMessage } : launchInput,
      ),
    );
    // Under the command core's own launch sends it with, so a launch replayed without setup
    // (its command since cleared) replays this turn instead of queuing a second.
    const sendOpening = sendToThread({
      retryable: false,
      projectId,
      commandId: CommandId.make(`${commandId}:initial-message`),
      threadId,
      ...openingMessage,
      modelSelection,
      // After a turn the owner may have sent meanwhile; never steering it.
      mode: "queue",
      createdBy: "system",
      creationSource: "server",
    }).pipe(Effect.provideContext(intakeContext));
    // A replay after the opening turn was sent finds its run, and runs nothing before it again.
    const run =
      launched.projection.runs.find((candidate) => candidate.userMessageId === messageId) ??
      (runless === undefined
        ? undefined
        : !launched.resumed
          ? // oxlint-disable-next-line effecttsgo/nested-effect-gen-yield -- one branch of the expression that picks the run.
            yield* Effect.gen(function* () {
              const worktreePath = yield* awaitRunlessWorkspace(threadId);
              if (runless.setup !== undefined) yield* runless.setup(worktreePath);
              yield* authorizeOpening;
              return (yield* sendOpening).run;
            })
          : // A replay without the turn takes the worktree as the preparation left it, runs
            // setup there and launches into it as into any existing worktree, so core starts
            // the turn once it has prepared the workspace. A preparation already at readiness
            // has handed off the workspace, even while it observes async setup completion.
            // oxlint-disable-next-line effecttsgo/nested-effect-gen-yield -- one branch of the expression that picks the run.
            yield* Effect.gen(function* () {
              const prepared = yield* awaitPreparation(threadId, ({ snapshot }) =>
                snapshot?.phase === "running" && !releasable(snapshot)
                  ? undefined
                  : snapshot !== null && releasable(snapshot),
              );
              const { branch, baseRef } = runless.workspace;
              const worktreePath =
                several === undefined
                  ? yield* recoverWorktree({
                      threadId,
                      root: project.workspaceRoot,
                      branch,
                      baseRef,
                      options: {
                        worktreesDirectory: resolved.worktreesDirectory,
                        submodules: resolved.worktreeSubmodules,
                      },
                      commandId,
                    })
                  : yield* recoverWorkspace({
                      threadId,
                      projectId,
                      branch,
                      repositories: several,
                      projectRoot: path.resolve(project.workspaceRoot),
                      commandId,
                    });
              if (runless.setup !== undefined) yield* runless.setup(worktreePath);
              yield* authorizeOpening;
              // Releasing through the same still-running core preparation would leave the new
              // run waiting behind its async observer. It already handed off this workspace.
              if (prepared) return (yield* sendOpening).run;
              const relaunched = yield* launches.launch({
                ...launchInput,
                workspaceStrategy: { type: "existing_worktree", worktreePath, branch },
                initialMessage: openingMessage,
              });
              return relaunched.projection.runs.find(
                (candidate) => candidate.userMessageId === messageId,
              );
            }));
    if (run === undefined) {
      return yield* new FactoryLaunchRunMissingError({ deliveryId, threadId });
    }
    const worktreePath = yield* awaitWorkspace(threadId, run.id);
    // A launch that recorded no new worktree ended its run before anything ran.
    const repositoryBaselines =
      repositoriesBefore === undefined || workspace.type !== "worktree" || worktreePath === null
        ? repositoriesBefore
        : yield* Effect.forEach(
            yield* workspaceCheckouts(worktreePath, repositoriesBefore),
            ({ repositoryPath, worktreePath: checkout }, index) =>
              branchStart(checkout, workspace.branch, repositoriesBefore[index]!.baseline).pipe(
                Effect.map((baseline) => ({ path: repositoryPath, baseline })),
              ),
          );
    const baseline =
      repositoryBaselines !== undefined
        ? (repositoryBaselines[0]?.baseline ?? before)
        : workspace.type === "worktree" && worktreePath !== null
          ? yield* branchStart(worktreePath, workspace.branch, before)
          : before;
    const note =
      role === "author"
        ? yield* workflowScopeNoteOf(forgeScopes, [
            item.title,
            item.body,
            ...(state.plan?.tasks ?? []).flatMap((task) => [
              task.title,
              task.summary,
              ...task.acceptance,
              ...task.likelyPaths,
            ]),
          ])
        : undefined;
    return {
      threadId,
      runId: run.id,
      worktreePath,
      baseline,
      ...(repositoryBaselines === undefined ? {} : { repositoryBaselines }),
      ...(note === undefined ? {} : { note }),
    };
  });

  /**
   * Sends a follow-up turn on the effect's thread, with the thread's own model unless
   * `modelSelection` is given. Its ids derive from the effect, so a retried send replays its
   * receipt instead of sending twice.
   */
  const sendTurn = Effect.fn("FactoryThreadEffects.sendTurn")(function* (
    delivery: StoredFactoryDelivery,
    effect: { readonly id: number; readonly threadId: ThreadId },
    kind: keyof typeof TURN_ROLES,
    text: string,
    modelSelection?: ModelSelection | void,
    threadRead: ThreadRead = projections.getThreadRecords(effect.threadId, []),
  ) {
    let selection = modelSelection ?? undefined;
    const { thread } = yield* threadRead;
    if (selection === undefined && kind !== "fix-commit") {
      const restored = yield* beforeMechanical(effect.threadId, thread.modelSelection);
      if (restored !== thread.modelSelection) selection = restored;
    }
    // The provider this turn would run on and the mode it would run in, as its run would resolve
    // them; refusing here leaves both as they are, and queues nothing.
    const { instanceId } = selection ?? thread.modelSelection;
    const snapshot = (yield* providers.getProviders).find(
      (provider) => provider.instanceId === instanceId,
    );
    yield* refuseHostDisallowed(
      snapshot,
      TURN_ROLES[kind],
      instanceId,
      RuntimePolicy.providerRuntimeMode(thread.runtimeMode, snapshot?.supportedRuntimeModes),
      delivery.state.reviewedExecution === undefined ? "thread" : "review",
      { threadId: effect.threadId },
    );
    // A question to the author runs in plan mode (see `FactoryQuestions`); one that a restart cut
    // off left it there, and an author's own turns always write.
    if (TURN_ROLES[kind] === "author" && thread.interactionMode === "plan") {
      yield* threads.dispatch({
        type: "thread.interaction-mode.set",
        commandId: CommandId.make(`factory-author-mode:${delivery.deliveryId}:${effect.id}`),
        threadId: effect.threadId,
        interactionMode: "default",
      });
    }
    return yield* sendToThread({
      retryable: false,
      projectId: delivery.projectId,
      commandId: CommandId.make(`factory-${kind}:${delivery.deliveryId}:${effect.id}`),
      threadId: effect.threadId,
      messageId: turnMessageId(kind, delivery.deliveryId, effect.id),
      // Every turn goes to a thread that already read the item, maybe before it was edited.
      text: yield* currentItemText(
        delivery,
        effect.threadId,
        TURN_ROLES[kind] === "planner" || kind === "owner-answer" || kind === "review-owner-answer"
          ? text
          : withOwnerAnswer(text, delivery.state.ownerAnswer),
      ),
      attachments: [],
      ...(selection === undefined ? {} : { modelSelection: selection }),
      // After whatever the thread is still doing; never steering or interrupting it.
      mode: "queue",
      createdBy: "system",
      creationSource: "server",
    }).pipe(
      Effect.map((sent) => ({ runId: sent.run.id })),
      Effect.provideContext(intakeContext),
    );
  });

  /** The text of the run's last assistant message that has any; null when it has none. */
  const lastAssistantText = (threadId: ThreadId, runId: RunId) =>
    projections
      .getThreadRecords(threadId, ["messages"], {
        messageRunIds: [runId],
        messageRoles: ["assistant"],
      })
      .pipe(
        Effect.map(
          ({ messages }) =>
            messages.findLast((message) => message.text.trim().length > 0)?.text ?? null,
        ),
      );

  const repairText = Effect.fn("FactoryThreadEffects.repairText")(function* (
    delivery: StoredFactoryDelivery,
    effect: Extract<FactoryEffect, { readonly type: "send_repair_turn" }>,
  ) {
    const { deliveryId, state } = delivery;
    const missing = new FactoryTurnBasisMissingError({ deliveryId, turn: effect.kind });
    const rulesOverride = yield* projectOverride(delivery, effect.kind);
    if (effect.kind === "fix-verify") {
      const receipt = state.receipts.at(-1);
      if (receipt === undefined) return yield* missing;
      const tail = yield* readLogTail(receipt.logPath);
      return renderFixVerifyPrompt({
        receipt,
        tail: tail.text,
        tailCut: tail.cut,
        branch: state.branch,
        round: effect.round,
        rulesOverride,
        repositories: yield* turnRepositories(delivery),
      });
    }
    const accepted = state.reviews.at(-1);
    if (accepted === undefined) return yield* missing;
    const evidence = yield* readReviewEvidence(accepted.evidencePath);
    const lastReceipt = state.receipts.at(-1);
    const { blockingSeverities } =
      state.reviewedExecution ?? (yield* factorySettings.get(delivery.projectId));
    return renderFixReviewPrompt({
      headSha: accepted.summary.headSha,
      findings: findingsToFix(evidence.review, blockingSeverities),
      otherReasons: otherBlockingReasons(evidence),
      branch: state.branch,
      round: effect.round,
      verifyCommand: lastReceipt === undefined ? undefined : commandLine(lastReceipt),
      rulesOverride,
      repositories: yield* turnRepositories(delivery),
    });
  }, Effect.provideContext(intakeContext));

  const followUpText = Effect.fn("FactoryThreadEffects.followUpText")(function* (
    delivery: StoredFactoryDelivery,
  ) {
    const { deliveryId, state } = delivery;
    const basis = yield* reviewBasis(delivery);
    const previous = answeredReview(state) ?? state.reviews.at(-1);
    if (previous === undefined) {
      return yield* new FactoryTurnBasisMissingError({ deliveryId, turn: "review-follow-up" });
    }
    const evidence = yield* readReviewEvidence(previous.evidencePath);
    const response = state.reviewResponse;
    return renderReviewFollowUpPrompt({
      rulesOverride: yield* projectOverride(delivery, "review"),
      round: basis.round,
      branch: state.branch,
      baseline: basis.baseline,
      receipt: basis.receipt,
      previous: { headSha: previous.summary.headSha, findings: evidence.review.findings },
      authorResponse:
        response === null ? null : yield* lastAssistantText(response.threadId, response.runId),
      pullRequestEvidence: yield* pullRequestEvidence(delivery),
      repositories: yield* reviewedRepositoriesOf(state, basis.receipt),
      // The criteria the first review was given; an integrate review has none.
      criteria: basis.tasks === null ? yield* storedCriteria(deliveryId) : [],
    });
  }, Effect.provideContext(intakeContext));

  /**
   * A turn's prompt, led by the item as it now reads when its description changed after the
   * thread started, so the thread judges the criteria the item asks for now. A managed root's
   * turns render no item scope: only an opening its manager allowed does.
   */
  const currentItemText = Effect.fn("FactoryThreadEffects.currentItemText")(function* (
    delivery: StoredFactoryDelivery,
    threadId: ThreadId,
    text: string,
  ) {
    if ((yield* admission.management(delivery.parentId ?? delivery.deliveryId)) !== "never") {
      return text;
    }
    const item = yield* work.getItem(itemReader(delivery.deliveryId), { ref: delivery.itemRef });
    return withCurrentItem(text, item, threadId);
  });

  const carriesFactoryTurn: FactoryThreadEffects["Service"]["carriesFactoryTurn"] = (
    threadId,
    runId,
    adopted,
  ) =>
    projections.getThreadRecords(threadId, ["runs"]).pipe(
      Effect.map(({ runs }) => {
        let run = runs.find((candidate) => candidate.id === runId);
        // Each continuation names the run it continues; a chain is never longer than the runs.
        for (let hops = 0; run !== undefined && hops <= runs.length; hops += 1) {
          if (FACTORY_MESSAGE.test(run.userMessageId) || adopted.includes(run.id)) return true;
          const continued = run.restartContinuationOfRunId;
          run =
            continued === undefined
              ? undefined
              : runs.find((candidate) => candidate.id === continued);
        }
        return false;
      }),
    );

  /**
   * The run the thread is live in, when it carries on a turn Factory sent or a wake the delivery
   * took as its own; none when it runs nothing, or runs the owner's turn.
   */
  const factoryLiveRun = Effect.fn("FactoryThreadEffects.factoryLiveRun")(function* (
    delivery: StoredFactoryDelivery,
    threadId: ThreadId,
  ) {
    const [live] = yield* liveRunsOn([threadId]);
    if (live === undefined) return undefined;
    const factory = yield* carriesFactoryTurn(threadId, live.runId, adoptedRuns(delivery.state));
    return factory ? live.runId : undefined;
  });

  /** Whether the thread's last written message is Factory's, with the thread's runs. */
  const factoryWroteLast = Effect.fn("FactoryThreadEffects.factoryWroteLast")(function* (
    threadId: ThreadId,
  ) {
    const { runs, messages } = yield* projections.getThreadRecords(threadId, ["runs", "messages"], {
      messageRoles: ["user"],
    });
    // Wakes, notices, compactions and restart continuations are the system's; any other message
    // not Factory's was written.
    const continuations = new Set(
      runs.flatMap((run) =>
        run.restartContinuationOfRunId === undefined ? [] : [run.userMessageId],
      ),
    );
    const lastWritten = messages.findLast(
      (message) =>
        FACTORY_MESSAGE.test(message.id) ||
        (message.createdBy !== "system" && !continuations.has(message.id)),
    );
    return { runs, factory: lastWritten !== undefined && FACTORY_MESSAGE.test(lastWritten.id) };
  });

  const settleIdle = Effect.fn("FactoryThreadEffects.settleIdle")(function* (
    deliveryId: FactoryDeliveryId,
    threadId: ThreadId,
  ) {
    const shell = yield* projections.getThreadShell(threadId);
    if (
      shell === null ||
      shell.deletedAt !== null ||
      shell.archivedAt !== null ||
      shell.settledAt !== null ||
      shell.settledOverride === "settled" ||
      shell.activeRunId !== null ||
      // Settling also ends every watch, the owner's too, and disarms a limit resume unseen: both
      // are work still pending there, left for their own paths to end.
      (shell.pullRequests ?? []).some((link) => link.watch !== undefined) ||
      shell.limitRecovery?.autoResume === true
    ) {
      return;
    }
    const written = yield* factoryWroteLast(threadId);
    if (!written.factory) return;
    const latest = written.runs.reduce<(typeof written.runs)[number] | undefined>(
      (found, run) => (found === undefined || run.ordinal > found.ordinal ? run : found),
      undefined,
    );
    yield* threads.dispatch({
      type: "thread.settle",
      commandId: CommandId.make(`factory-settle:${deliveryId}:${threadId}`),
      threadId,
      // Core refuses it if a turn arrived since these reads.
      ...(latest === undefined ? {} : { expectedLatestRunId: latest.id }),
    });
  });

  const settleFinished: FactoryThreadEffects["Service"]["settleFinished"] = (finished) =>
    Effect.forEach(
      finished.flatMap(({ deliveryId, state }) =>
        Array.from({ length: state.effectsIssued }, (_, index) => ({
          deliveryId,
          threadId: launchThreadId(deliveryId, index + 1),
        })),
      ),
      ({ deliveryId, threadId }) =>
        settleIdle(deliveryId, threadId).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("factory could not settle a finished delivery's thread", {
                  threadId,
                  cause,
                }),
          ),
        ),
      { discard: true },
    );

  const archiveSettled = Effect.fn("FactoryThreadEffects.archiveSettled")(function* (
    deliveryId: FactoryDeliveryId,
    threadId: ThreadId,
  ) {
    const shell = yield* projections.getThreadShell(threadId);
    if (
      shell === null ||
      shell.deletedAt !== null ||
      shell.archivedAt !== null ||
      shell.settledAt === null ||
      shell.settledOverride === "active" ||
      shell.pinnedAt != null ||
      shell.activeRunId !== null ||
      (shell.pullRequests ?? []).some((link) => link.watch !== undefined)
    ) {
      return;
    }
    if (!(yield* factoryWroteLast(threadId)).factory) return;
    yield* threads.dispatch({
      type: "thread.archive",
      commandId: CommandId.make(`factory-archive:${deliveryId}:${threadId}`),
      threadId,
    });
  });

  const archiveEnded: FactoryThreadEffects["Service"]["archiveEnded"] = Effect.gen(function* () {
    const before = (yield* Clock.currentTimeMillis) - Duration.toMillis(ARCHIVE_ENDED_AFTER);
    const ended = (yield* deliveries.list({})).filter(
      ({ state, updatedAt }) =>
        (state.status === "done" || state.status === "cancelled") && Date.parse(updatedAt) < before,
    );
    for (const { deliveryId, state } of ended) {
      for (let index = 1; index <= state.effectsIssued; index += 1) {
        const threadId = launchThreadId(deliveryId, index);
        yield* archiveSettled(deliveryId, threadId).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("factory could not archive an ended delivery's thread", {
                  threadId,
                  cause,
                }),
          ),
        );
      }
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("factory could not list its ended deliveries to archive", cause),
    ),
  );

  const logDeclineFailure = (threadId: ThreadId) => (cause: Cause.Cause<unknown>) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning("factory could not decline a reviewer's approval request", {
          threadId,
          cause,
        });

  const declineReviewerApprovals: FactoryThreadEffects["Service"]["declineReviewerApprovals"] = (
    threadId,
    requestIds,
  ) =>
    projections.getThreadRecords(threadId, ["runtimeRequests"]).pipe(
      Effect.flatMap(({ runtimeRequests }) =>
        Effect.forEach(
          runtimeRequests.filter(
            (request) =>
              isPendingApproval(request) &&
              (requestIds === undefined || requestIds.includes(request.id)),
          ),
          (request) =>
            threads
              .dispatch({
                type: "runtime-request.respond",
                commandId: CommandId.make(`factory-decline:${request.id}`),
                threadId,
                requestId: request.id,
                decision: "decline",
              })
              .pipe(Effect.catchCause(logDeclineFailure(threadId))),
          { discard: true },
        ),
      ),
      Effect.catchCause(logDeclineFailure(threadId)),
    );

  const liveRunsOn: FactoryThreadEffects["Service"]["liveRunsOn"] = (threadIds) =>
    Effect.forEach(threadIds, (threadId) =>
      projections
        .getThreadShell(threadId)
        .pipe(
          Effect.map((shell) =>
            shell === null || shell.deletedAt !== null || shell.activeRunId === null
              ? []
              : [{ threadId, runId: shell.activeRunId }],
          ),
        ),
    ).pipe(Effect.map((runs) => runs.flat()));

  /**
   * Where a publication from `cwd` would go now (see `FactoryReviewedExecution`), asked of Git's
   * driver and the provider rather than worked out here. All of `remoteConfig` is bound since
   * anything else choosing a remote reads it. `tracked` covers the upstream remote, which a push
   * can use and the pull request's head is read from.
   */
  const publicationOf = Effect.fn("FactoryThreadEffects.publicationOf")(function* (
    cwd: string,
    branch: string | null,
  ) {
    const lines = (args: ReadonlyArray<string>) =>
      git
        .execute({
          operation: "FactoryThreadEffects.publicationOf",
          cwd,
          args: [...args],
          allowNonZeroExit: true,
          timeoutMs: 30_000,
        })
        .pipe(
          Effect.map(({ exitCode, stdout }) =>
            exitCode === 0 ? stdout.split("\n").filter((line) => line.length > 0) : [],
          ),
        );
    const urls = (remote: string | null, flags: ReadonlyArray<string>) =>
      remote === null
        ? Effect.succeed<ReadonlyArray<string>>([])
        : Effect.map(lines(["remote", "get-url", ...flags, "--", remote]), (found) =>
            [...new Set(found)].toSorted(),
          );
    const picked = yield* git.resolvePushRemoteName(cwd, branch);
    const upstream =
      branch === null ? null : yield* git.readConfigValue(cwd, `branch.${branch}.remote`);
    const { provider } = yield* sourceControl.resolveHandle({ cwd });
    return {
      push: yield* urls(picked, ["--push", "--all"]),
      head: yield* urls(picked, ["--all"]),
      provider: provider.kind,
      repository:
        provider.resolveChangeRequestRepository === undefined
          ? null
          : yield* provider.resolveChangeRequestRepository({ cwd }),
      remoteConfig: reviewedContentHash(
        (yield* lines(["config", "--get-regexp", "^(remote|url)\\."])).join("\n"),
      ),
      tracked:
        upstream === null || upstream === "."
          ? null
          : {
              push: yield* urls(upstream, ["--push", "--all"]),
              head: yield* urls(upstream, ["--all"]),
            },
    };
  });

  /** The project's default runtime mode as a new thread of it takes it now. */
  const projectDefaults = (
    project: { readonly projectId: ProjectId } & Parameters<typeof resolveProjectSettings>[2],
  ) =>
    Effect.map(serverSettings.getSettings, (settings) => {
      const resolved = resolveProjectSettings(settings, project.projectId, project).settings;
      // A machine default the project keeps out is no default for it.
      return {
        ...resolved,
        defaultModelSelection:
          firstProjectSelection(resolved, project.projectId, resolved.defaultModelSelection) ??
          null,
      };
    });

  /**
   * Each repository a delivery in the project spans, as core lays it out (see
   * `FactoryService.requireDeliverableProject`): the project folder's own first when it is one,
   * then each it tracks, with its name in the workspace. Undefined for a project of one.
   */
  const spannedRepositories = Effect.fn("FactoryThreadEffects.spannedRepositories")(
    function* (project: { readonly projectId: ProjectId; readonly workspaceRoot: string }) {
      if (taskFolders === undefined) return undefined;
      const plan = yield* taskFolders.plan({ projectId: project.projectId });
      if (plan === null || plan.trackedRepositories.length === 0) return undefined;
      const layout = { projectPath: project.workspaceRoot, root: plan.anchor };
      const folders = plan.projectIsRepository
        ? [plan.projectRoot, ...plan.trackedRepositories]
        : plan.trackedRepositories;
      return folders.map((folder) => ({
        name: workspaceRepositoryName(path, layout, folder, path.basename(folder)),
        path: folder,
      }));
    },
  );

  /**
   * Refuses a publication from `cwd` that is not `bound`, naming the repository of several it is
   * from, or one whose provider cannot name its target.
   */
  const checkPublication = Effect.fn("FactoryThreadEffects.checkPublication")(function* (
    cwd: string,
    branch: string | null,
    bound: FactoryReviewedExecution["repository"]["publication"],
    name: string | undefined,
  ) {
    const publication = yield* publicationOf(cwd, branch).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (publication !== undefined && publicationTargetUnbound(publication)) {
      return yield* new FactoryReviewedExecutionRefusedError({
        reason: "publication_target",
        provider: publication.provider,
      });
    }
    if (
      publication === undefined ||
      !sameUrls(publication.push, bound.push) ||
      !sameUrls(publication.head, bound.head) ||
      publication.provider !== bound.provider ||
      publication.repository !== bound.repository ||
      publication.remoteConfig !== bound.remoteConfig ||
      (publication.tracked !== null &&
        (!sameUrls(publication.tracked.push, bound.push) ||
          !sameUrls(publication.tracked.head, bound.head)))
    ) {
      return yield* new FactoryReviewedExecutionRefusedError({
        reason: "repository",
        ...(name === undefined ? {} : { repository: name || path.basename(cwd) }),
      });
    }
  });

  /**
   * Refuses what any effect of the delivery depends on: its repository and publication target, its
   * pipeline, the project's default mode and what the providers of the roles it uses offer. It reads
   * where publication runs, its worktree once it has one; a target that cannot be read, or that its
   * provider cannot name, is refused.
   */
  const checkReviewedDelivery = Effect.fn("FactoryThreadEffects.checkReviewedDelivery")(function* (
    { projectId, state }: StoredFactoryDelivery,
    reviewed: FactoryReviewedExecution,
  ) {
    const project = Option.getOrUndefined(yield* projects.get(projectId));
    const { repository } = reviewed;
    const refuse = (reason: "repository" | "pipeline") =>
      new FactoryReviewedExecutionRefusedError({ reason });
    const refuseRepository = (name: string) =>
      new FactoryReviewedExecutionRefusedError({
        reason: "repository",
        repository: name || path.basename(repository.workspaceRoot),
      });
    if (
      project === undefined ||
      repository.projectId !== projectId ||
      repository.workspaceRoot !== project.workspaceRoot
    ) {
      return yield* refuse("repository");
    }
    const listed = repository.repositories;
    const spanned = yield* spannedRepositories(project).pipe(Effect.orElseSucceed(() => null));
    if (listed === undefined && (spanned === undefined || spanned === null)) {
      yield* checkPublication(
        state.worktreePath ?? project.workspaceRoot,
        state.branch,
        repository.publication,
        undefined,
      );
    } else if (spanned === null) {
      return yield* refuse("repository");
    } else {
      // Every repository the delivery or the project spans now is one the review listed, each
      // still publishing where it did; one added, gone or moved is named.
      const now = [...(spanned ?? []), ...(state.repositories ?? [])];
      const unlisted = now.find((each) => !listed?.some(({ path: at }) => at === each.path));
      if (unlisted !== undefined) {
        return yield* refuseRepository(
          spanned?.find(({ path: at }) => at === unlisted.path)?.name ??
            path.basename(unlisted.path),
        );
      }
      for (const each of listed ?? []) {
        if (!now.some(({ path: at }) => at === each.path)) {
          return yield* refuseRepository(each.name);
        }
        yield* checkPublication(each.path, state.branch, each.publication, each.name);
      }
    }
    if (!pipelines.has(reviewed.pipelineId)) return yield* refuse("pipeline");
    const defaults = yield* projectDefaults(project);
    if (runtimeModeRank[defaults.defaultRuntimeMode] < runtimeModeRank[reviewed.runtimeCeiling]) {
      return yield* new FactoryReviewedExecutionRefusedError({
        reason: "project_default",
        runtimeMode: reviewed.runtimeCeiling,
      });
    }
    // A parent plans; every delivery's later turns are an author's and a reviewer's.
    const used = state.kind === "parent" ? FactoryRole.literals : (["author", "reviewer"] as const);
    for (const role of used) {
      const { instanceId } = reviewed.roles[role];
      if (!projectAllowsSelection(defaults, projectId, reviewed.roles[role])) {
        return yield* new FactoryReviewedExecutionRefusedError({
          reason: "project_provider",
          role,
          instanceId,
        });
      }
      yield* checkOfferedMode(instanceId, reviewed.runtimeCeiling, role);
    }
  });

  /**
   * Refuses a mode the provider no longer offers, which it would run as another, for a role's
   * thread or, with none, a delegated one.
   */
  const checkOfferedMode = Effect.fn("FactoryThreadEffects.checkOfferedMode")(function* (
    instanceId: ProviderInstanceId,
    runtimeMode: RuntimeMode,
    role: FactoryRole | undefined,
  ) {
    const modes = yield* offeredModes(instanceId);
    if (modes !== undefined && modes.length > 0 && !modes.includes(runtimeMode)) {
      return yield* new FactoryReviewedExecutionRefusedError({
        reason: "provider_mode",
        ...(role === undefined ? {} : { role }),
        instanceId,
        runtimeMode,
      });
    }
  });

  /** Refuses a role's selection its provider no longer offers, or a mode it would not run in. */
  const checkReviewedRole = Effect.fn("FactoryThreadEffects.checkReviewedRole")(function* (
    reviewed: FactoryReviewedExecution,
    role: FactoryRole,
    runtimeMode: RuntimeMode,
  ) {
    const { instanceId, model } = reviewed.roles[role];
    const offered = (yield* providers.getProviders)
      .find((provider) => provider.instanceId === instanceId)
      ?.models.find(({ slug }) => slug === model);
    if (offered === undefined) {
      return yield* new FactoryReviewedExecutionRefusedError({
        reason: "model",
        role,
        instanceId,
        model,
      });
    }
    if (!offersOptions(reviewed.roles[role], offered.capabilities?.optionDescriptors)) {
      return yield* new FactoryReviewedExecutionRefusedError({
        reason: "options",
        role,
        instanceId,
      });
    }
    yield* checkOfferedMode(instanceId, runtimeMode, role);
  });

  /**
   * The mode a turn would run in on the thread, refusing one broader than the review, for a role's
   * thread or, with none, a delegated one.
   */
  const reviewedThreadMode = Effect.fn("FactoryThreadEffects.reviewedThreadMode")(function* (
    reviewed: FactoryReviewedExecution,
    role: FactoryRole | undefined,
    threadId: ThreadId,
  ) {
    const { runtimeMode } = (yield* projections.getThreadRecords(threadId, [])).thread;
    if (runtimeModeRank[runtimeMode] > runtimeModeRank[reviewed.runtimeCeiling]) {
      return yield* new FactoryReviewedExecutionRefusedError({
        reason: "thread_mode",
        ...(role === undefined ? {} : { role }),
        runtimeMode: reviewed.runtimeCeiling,
      });
    }
    return runtimeMode;
  });

  /** Refuses an automatic turn or a delegation of a reviewed delivery in a mode its host refuses. */
  const refuseReviewedHostDisallowed = Effect.fn(
    "FactoryThreadEffects.refuseReviewedHostDisallowed",
  )(function* (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode) {
    const snapshot = yield* instanceSnapshot(instanceId);
    if (snapshot === undefined || runtimeModeRefusal(snapshot, runtimeMode) === null) return;
    return yield* new FactoryReviewedExecutionRefusedError({
      reason: "host_policy",
      instanceId,
      runtimeMode,
      provider: snapshot.displayName ?? snapshot.driver,
    });
  });

  /**
   * The role this delivery's launch made the thread for. An author's or a planner's launch is
   * recorded as it is issued and never replaced, so any other launch of the delivery is a
   * reviewer's, which a later review's launch leaves in no role. None for a thread no launch of the
   * delivery made, which is a delegated one.
   */
  const launchedRole = (
    { deliveryId, state }: StoredFactoryDelivery,
    threadId: ThreadId,
  ): FactoryRole | undefined => {
    const current = FactoryRole.literals.find((role) => state.threads[role] === threadId);
    if (current !== undefined) return current;
    if (launchDeliveryId(threadId) !== deliveryId) return undefined;
    const madeBy = (launch: FactoryLaunchEffect | undefined) =>
      launch !== undefined && launchThreadId(deliveryId, launch.id) === threadId;
    if (madeBy(unrecordedAuthorLaunch(state))) return "author";
    if (madeBy(unrecordedPlannerLaunch(state))) return "planner";
    return "reviewer";
  };

  /** Refuses what the review no longer allows on the thread; returns the role it judged it by. */
  const judgeReviewedThread = Effect.fn("FactoryThreadEffects.judgeReviewedThread")(function* (
    delivery: StoredFactoryDelivery,
    reviewed: FactoryReviewedExecution,
    threadId: ThreadId,
  ) {
    yield* checkReviewedDelivery(delivery, reviewed);
    const role = launchedRole(delivery, threadId);
    const runtimeMode = yield* reviewedThreadMode(reviewed, role, threadId);
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* refuseReviewedHostDisallowed(
      role === undefined ? thread.modelSelection.instanceId : reviewed.roles[role].instanceId,
      runtimeMode,
    );
    if (role !== undefined) {
      yield* checkReviewedRole(reviewed, role, runtimeMode);
      return role;
    }
    yield* checkOfferedMode(thread.modelSelection.instanceId, runtimeMode, undefined);
    return undefined;
  });

  const checkReviewed: FactoryThreadEffects["Service"]["checkReviewed"] = Effect.fn(
    "FactoryThreadEffects.checkReviewed",
  )(function* (delivery, effect) {
    const { reviewedExecution: reviewed } = delivery.state;
    if (reviewed === undefined) return;
    yield* checkReviewedDelivery(delivery, reviewed);
    const role = reviewedRoleOf(effect);
    if (role === undefined) return;
    yield* checkReviewedRole(
      reviewed,
      role,
      isTurnEffect(effect)
        ? yield* reviewedThreadMode(reviewed, role, effect.threadId)
        : reviewed.runtimeCeiling,
    );
  });

  const checkThreadHostPolicy: FactoryThreadEffects["Service"]["checkThreadHostPolicy"] = Effect.fn(
    "FactoryThreadEffects.checkThreadHostPolicy",
  )(
    function* (threadId, launchedBy) {
      const { thread } = yield* projections.getThreadRecords(threadId, []);
      const delivery =
        launchedBy === null ? undefined : Option.getOrUndefined(yield* deliveries.get(launchedBy));
      const { instanceId } = thread.modelSelection;
      const snapshot = (yield* providers.getProviders).find(
        (provider) => provider.instanceId === instanceId,
      );
      yield* refuseHostDisallowed(
        snapshot,
        delivery === undefined ? undefined : launchedRole(delivery, threadId),
        instanceId,
        RuntimePolicy.providerRuntimeMode(thread.runtimeMode, snapshot?.supportedRuntimeModes),
        delivery?.state.reviewedExecution === undefined ? "automatic_turn" : "review",
        { threadId },
      );
    },
    Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.void }),
  );

  const checkReviewedThread: FactoryThreadEffects["Service"]["checkReviewedThread"] = Effect.fn(
    "FactoryThreadEffects.checkReviewedThread",
  )(function* (threadId, launchedBy) {
    const delivery = Option.getOrUndefined(yield* deliveries.get(launchedBy));
    const reviewed = delivery?.state.reviewedExecution;
    if (delivery === undefined || reviewed === undefined) return;
    yield* judgeReviewedThread(delivery, reviewed, threadId);
  });

  const prepareReviewedTurn: FactoryThreadEffects["Service"]["prepareReviewedTurn"] = Effect.fn(
    "FactoryThreadEffects.prepareReviewedTurn",
  )(function* (threadId, launchedBy) {
    const delivery = Option.getOrUndefined(yield* deliveries.get(launchedBy));
    const reviewed = delivery?.state.reviewedExecution;
    if (delivery === undefined || reviewed === undefined) return;
    const role = yield* judgeReviewedThread(delivery, reviewed, threadId);
    if (role === undefined) return;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    const selection = yield* reviewedSelection(reviewed, role, threadId);
    if (modelSelectionsEqual(thread.modelSelection, selection)) return;
    yield* threads.dispatch({
      type: "thread.model-selection.set",
      // Per thread position, so a repeat replays and a later drift is set back again.
      commandId: CommandId.make(
        `factory-reviewed-selection:${threadId}:${yield* threads.getThreadEventSequence(threadId)}`,
      ),
      threadId,
      modelSelection: selection,
    });
  });

  /**
   * What a review binds of the settings given, all but where publication goes. Each caller passes
   * the one read of them it judges, so what it shows and what it binds can never differ.
   */
  const reviewedValues = Effect.fn("FactoryThreadEffects.reviewedValues")(function* (
    project: { readonly projectId: ProjectId; readonly workspaceRoot: string },
    settings: FactorySettings.FactoryDeliverySettings,
    defaults: ProjectDefaults,
    runtimeCeiling: RuntimeMode,
  ) {
    const selected = (role: FactoryRole) =>
      requireRoleSelection(
        project.projectId,
        defaults,
        settings.roles,
        role,
        defaults.defaultModelSelection,
      );
    const roles = {
      planner: yield* selected("planner"),
      author: yield* selected("author"),
      reviewer: yield* selected("reviewer"),
    };
    let ceiling =
      runtimeModeRank[runtimeCeiling] < runtimeModeRank[defaults.defaultRuntimeMode]
        ? runtimeCeiling
        : defaults.defaultRuntimeMode;
    for (const role of FactoryRole.literals) {
      const { instanceId } = roles[role];
      const mode = offeredWithin(ceiling, yield* offeredModes(instanceId));
      if (mode === undefined) {
        return yield* new FactoryRuntimeModeUnavailableError({
          role,
          instanceId,
          runtimeMode: ceiling,
        });
      }
      ceiling = mode;
    }
    // What a review would run is one it can never launch: said now, rather than after the start.
    // Read as the modes above are, since this also runs inside a start's transaction.
    for (const role of FactoryRole.literals) {
      const { instanceId } = roles[role];
      yield* refuseHostDisallowed(
        yield* instanceSnapshot(instanceId),
        role,
        instanceId,
        ceiling,
        "before_review",
      );
    }
    const override = (prompt: FactoryPromptName) =>
      readOverride(project.workspaceRoot, prompt).pipe(
        Effect.map((text) =>
          text === undefined ? ("absent" as const) : reviewedContentHash(text),
        ),
      );
    return {
      roles,
      verifyCommand: settings.verifyCommand,
      setupCommand: yield* setupCommandIn(settings.setupCommand, project.workspaceRoot),
      limits: {
        maxFixRounds: settings.limits.maxFixRounds,
        maxReviewRounds: settings.limits.maxReviewRounds,
        maxFixCommitTurns: FIX_COMMIT_TURNS,
        verifyTimeoutMinutes: settings.limits.verifyTimeoutMinutes,
      },
      blockingSeverities: settings.blockingSeverities,
      highRiskEffort: settings.highRiskEffort,
      pipelineId: settings.pipelineId,
      // Reviewers run on the reviewer's selection, which the checks above cover.
      pipeline: {
        ...settings.pipeline,
        reviewers: settings.pipeline.reviewers.map((reviewer) => ({ ...reviewer, model: null })),
      },
      runtimeCeiling: ceiling,
      promptOverrides: {
        plan: yield* override("plan"),
        author: yield* override("author"),
        review: yield* override("review"),
        "fix-verify": yield* override("fix-verify"),
        "fix-review": yield* override("fix-review"),
        "fix-commit": yield* override("fix-commit"),
        integrate: yield* override("integrate"),
      },
    };
  });

  /** The whole of a review of the settings given, with where publication goes as asked now. */
  const reviewedExecutionOf = Effect.fn("FactoryThreadEffects.reviewedExecutionOf")(function* (
    project: { readonly projectId: ProjectId; readonly workspaceRoot: string },
    settings: FactorySettings.FactoryDeliverySettings,
    defaults: ProjectDefaults,
    input: {
      readonly receiptId: FactoryReviewedExecution["receiptId"];
      readonly reviewVersion: number;
      readonly runtimeCeiling: RuntimeMode;
    },
  ) {
    // Named by no branch yet: only the delivery's start names it.
    const publicationFrom = Effect.fn("FactoryThreadEffects.reviewedPublication")(function* (
      cwd: string,
    ) {
      const { tracked: _tracked, ...publication } = yield* publicationOf(cwd, null);
      if (publicationTargetUnbound(publication)) {
        return yield* new FactoryReviewedExecutionRefusedError({
          reason: "publication_target",
          provider: publication.provider,
        });
      }
      return publication;
    });
    // In a project of several, each repository a delivery spans, and where each publishes. A plan
    // that cannot be read binds the project folder alone, as before, which a start then refuses.
    const spanned = yield* spannedRepositories(project).pipe(Effect.orElseSucceed(() => undefined));
    const repositories =
      spanned === undefined
        ? undefined
        : yield* Effect.forEach(spanned, ({ name, path: folder }) =>
            Effect.map(publicationFrom(folder), (publication) => ({
              name,
              path: folder,
              publication,
            })),
          );
    const publication =
      repositories?.[0]?.publication ?? (yield* publicationFrom(project.workspaceRoot));
    const values = yield* reviewedValues(project, settings, defaults, input.runtimeCeiling);
    return {
      receiptId: input.receiptId,
      reviewVersion: input.reviewVersion,
      ...values,
      repository: {
        projectId: project.projectId,
        workspaceRoot: project.workspaceRoot,
        publication,
        ...(repositories === undefined ? {} : { repositories }),
      },
    } satisfies FactoryReviewedExecution;
  });

  const resolveReviewedExecution: FactoryThreadEffects["Service"]["resolveReviewedExecution"] =
    Effect.fn("FactoryThreadEffects.resolveReviewedExecution")(function* ({
      projectId,
      receiptId,
      reviewVersion,
      runtimeCeiling,
    }) {
      const settings = yield* factorySettings.requireDeliverySettings(projectId);
      const project = Option.getOrUndefined(yield* projects.get(projectId));
      if (project === undefined) return yield* new FactoryProjectMissingError({ projectId });
      return yield* reviewedExecutionOf(project, settings, yield* projectDefaults(project), {
        receiptId,
        reviewVersion,
        runtimeCeiling,
      });
    });

  const requireRoleModel: FactoryThreadEffects["Service"]["requireRoleModel"] = Effect.fn(
    "FactoryThreadEffects.requireRoleModel",
  )(function* (project, role) {
    const { roles } = yield* factorySettings.get(project.projectId);
    const defaults = yield* projectDefaults(project).pipe(
      Effect.mapError(
        (cause) =>
          new FactorySettings.FactorySettingsStorageError({
            operation: "get",
            projectId: project.projectId,
            cause,
          }),
      ),
    );
    return yield* requireRoleSelection(
      project.projectId,
      defaults,
      roles,
      role,
      defaults.defaultModelSelection,
    );
  });

  const previewReviewedExecution: FactoryThreadEffects["Service"]["previewReviewedExecution"] =
    Effect.fn("FactoryThreadEffects.previewReviewedExecution")(function* ({
      projectId,
      runtimeCeiling,
    }) {
      const project = Option.getOrUndefined(yield* projects.get(projectId));
      if (project === undefined) return yield* new FactoryProjectMissingError({ projectId });
      const settings = yield* factorySettings.get(projectId);
      const defaults = yield* projectDefaults(project);
      const available = yield* providers.getProviders;
      // A role nothing names a model for has nothing to show: the review is refused whole.
      const selected = (role: FactoryRole) =>
        requireRoleSelection(
          projectId,
          defaults,
          settings.roles,
          role,
          defaults.defaultModelSelection,
        );
      const selections = {
        planner: yield* selected("planner"),
        author: yield* selected("author"),
        reviewer: yield* selected("reviewer"),
      };
      const describe = (role: FactoryRole) => {
        const selection = selections[role];
        const model = available
          .find((provider) => provider.instanceId === selection.instanceId)
          ?.models.find(({ slug }) => slug === selection.model);
        return {
          selection,
          offered: model !== undefined,
          options: (selection.options ?? []).map((option) => ({
            id: option.id,
            value: option.value,
            supported: offersOptions(
              { ...selection, options: [option] },
              model?.capabilities?.optionDescriptors,
            ),
          })),
        };
      };
      const verifyCommand = yield* verifyCommandIn(settings.verifyCommand, project.workspaceRoot);
      const resolved = yield* Effect.result(
        Effect.gen(function* () {
          if (verifyCommand === null) {
            return yield* new FactorySettings.FactoryVerifyCommandMissingError({ projectId });
          }
          return yield* reviewedExecutionOf(project, { ...settings, verifyCommand }, defaults, {
            // A start replaces both with its own.
            receiptId: "preview",
            reviewVersion: 1,
            runtimeCeiling,
          });
        }),
      );
      return {
        roles: {
          planner: describe("planner"),
          author: describe("author"),
          reviewer: describe("reviewer"),
        },
        verifyCommand,
        setupCommand: yield* setupCommandIn(settings.setupCommand, project.workspaceRoot),
        limits: settings.limits,
        blockingSeverities: settings.blockingSeverities,
        highRiskEffort: settings.highRiskEffort,
        pipelineId: settings.pipelineId,
        execution: Result.isSuccess(resolved) ? resolved.success : null,
        refusal: Result.isSuccess(resolved) ? null : reviewRefusalText(resolved.failure),
      };
    });

  const deliveryExecution: FactoryThreadEffects["Service"]["deliveryExecution"] = Effect.fn(
    "FactoryThreadEffects.deliveryExecution",
  )(function* (delivery) {
    const { state, projectId } = delivery;
    const reviewed = state.reviewedExecution;
    const ended = state.status === "done" || state.status === "cancelled";
    const used: ReadonlyArray<FactoryRole> =
      state.kind === "parent" ? ["planner", "reviewer"] : ["author", "reviewer"];
    const roles: Array<FactoryRoleExecution> = [];
    for (const role of used) {
      const threadId = state.threads[role];
      const records =
        threadId === undefined
          ? undefined
          : yield* projections.getThreadRecords(threadId, ["providerThreads", "runs"]).pipe(
              Effect.catchTags({
                ProjectionStoreThreadNotFoundError: () => Effect.undefined,
              }),
            );
      if (records === undefined && ended) continue;
      const bound = {
        role,
        binding: reviewed === undefined ? ("read_now" as const) : ("reviewed" as const),
        ...(reviewed === undefined ? {} : { reviewed: reviewed.roles[role] }),
      };
      if (records === undefined) {
        const project = Option.getOrUndefined(yield* projects.get(projectId));
        if (project === undefined) return yield* new FactoryProjectMissingError({ projectId });
        const defaults = yield* projectDefaults(project);
        roles.push({
          ...bound,
          selection: yield* launchSelection(
            delivery,
            role,
            defaults,
            // A task's first review pass launches on its own model when it names one.
            role === "reviewer" && state.kind !== "parent" ? reviewPasses(state)[0]?.model : null,
          ),
        });
        continue;
      }
      // Only the active provider thread's report is about this thread as it runs now.
      const acknowledged = records.providerThreads.find(
        (candidate) =>
          candidate.id === records.thread.activeProviderThreadId &&
          candidate.providerInstanceId === records.thread.modelSelection.instanceId,
      )?.nativeMetadata?.modelSelection;
      const latest = records.runs.reduce<(typeof records.runs)[number] | undefined>(
        (newest, run) => (newest === undefined || run.ordinal > newest.ordinal ? run : newest),
        undefined,
      );
      roles.push({
        ...bound,
        selection: latest?.modelSelection ?? records.thread.modelSelection,
        ...(acknowledged === undefined ? {} : { acknowledged }),
      });
    }
    return { roles };
  });

  const reviewedExecutionHolds: FactoryThreadEffects["Service"]["reviewedExecutionHolds"] =
    Effect.fn("FactoryThreadEffects.reviewedExecutionHolds")(
      function* ({ projectId, runtimeCeiling, execution }) {
        const project = Option.getOrUndefined(yield* projects.get(projectId));
        if (project === undefined) return false;
        const settings = yield* factorySettings.get(projectId);
        const verifyCommand = yield* verifyCommandIn(settings.verifyCommand, project.workspaceRoot);
        if (verifyCommand === null) return false;
        const values = yield* reviewedValues(
          project,
          { ...settings, verifyCommand },
          yield* projectDefaults(project),
          runtimeCeiling,
        );
        return sameReviewedExecution(execution, {
          ...execution,
          ...values,
          repository: { ...execution.repository, workspaceRoot: project.workspaceRoot },
        });
      },
      Effect.orElseSucceed(() => false),
    );

  const chargedTurnSent: FactoryThreadEffects["Service"]["chargedTurnSent"] = (
    { deliveryId },
    effect,
  ) => {
    if (effect.type !== "send_fix_commit_turn" && effect.type !== "send_repair_turn") {
      return Effect.succeed(true);
    }
    const kind = effect.type === "send_repair_turn" ? effect.kind : "fix-commit";
    const messageId = turnMessageId(kind, deliveryId, effect.id);
    return projections.getThreadRecords(effect.threadId, ["runs"]).pipe(
      Effect.map(({ runs }) => runs.some((run) => run.userMessageId === messageId)),
      Effect.orElseSucceed(() => true),
    );
  };

  const armLimitResume: FactoryThreadEffects["Service"]["armLimitResume"] = Effect.fn(
    "FactoryThreadEffects.armLimitResume",
  )(function* (threadId, runId, limit) {
    yield* threads.dispatch(armLimitResumeCommand(threadId, runId, limit));
  });

  const runUsageLimit: FactoryThreadEffects["Service"]["runUsageLimit"] = Effect.fn(
    "FactoryThreadEffects.runUsageLimit",
  )(function* (threadId, runId) {
    const { runs, turnItems } = yield* projections.getThreadRecords(
      threadId,
      ["runs", "turnItems"],
      { runIds: [runId], turnItemRunIds: [runId], turnItemTypes: ["error"] },
    );
    const run = runs.find((candidate) => candidate.id === runId);
    if (run === undefined) return undefined;
    return usageLimitOf(run, turnItems, DateTime.toEpochMillis(yield* DateTime.now));
  });

  const continueOnModel: FactoryThreadEffects["Service"]["continueOnModel"] = Effect.fn(
    "FactoryThreadEffects.continueOnModel",
  )(function* (delivery, { threadId, runId }, modelSelection) {
    const { projectId, state } = delivery;
    const project = Option.getOrUndefined(yield* projects.get(projectId));
    if (project === undefined) return yield* new FactoryProjectMissingError({ projectId });
    const role =
      (["author", "reviewer", "planner"] as const).find(
        (candidate) => state.threads[candidate] === threadId,
      ) ?? "author";
    const selection = yield* requireAllowedSelection(
      projectId,
      yield* projectDefaults(project),
      role,
      modelSelection,
    );
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    const snapshot = (yield* providers.getProviders).find(
      (provider) => provider.instanceId === selection.instanceId,
    );
    yield* refuseHostDisallowed(
      snapshot,
      role,
      selection.instanceId,
      RuntimePolicy.providerRuntimeMode(thread.runtimeMode, snapshot?.supportedRuntimeModes),
      state.reviewedExecution === undefined ? "thread" : "review",
      { threadId },
    );
    const key = `${delivery.deliveryId}:${runId}`;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`factory-run-on-model:${key}`),
      messageId: MessageId.make(`factory-run-on-model:${key}`),
      threadId,
      manualContinuationOfRunId: runId,
      modelSelection: selection,
      text: "Continue where you left off.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "server",
    });
  });

  return FactoryThreadEffects.of({
    armLimitResume,
    runUsageLimit,
    continueOnModel,
    launchThread,
    checkReviewed,
    previewReviewedExecution,
    requireRoleModel,
    deliveryExecution,
    stageUsage: readStageUsage(projections),
    reviewedExecutionHolds,
    chargedTurnSent,
    checkThreadHostPolicy,
    checkReviewedThread,
    prepareReviewedTurn,
    resolveReviewedExecution,
    sendFixCommitTurn: Effect.fn("FactoryThreadEffects.sendFixCommitTurn")(
      function* (delivery, effect) {
        const rulesOverride = yield* projectOverride(delivery, "fix-commit");
        // One read of the thread, for its selection and the mode this turn would run in.
        const threadRead = yield* Effect.cached(projections.getThreadRecords(effect.threadId, []));
        const selection = yield* fixCommitSelection(delivery, effect, threadRead);
        return yield* sendTurn(
          delivery,
          effect,
          "fix-commit",
          renderFixCommitPrompt({
            problems: effect.problems,
            branch: delivery.state.branch,
            baseline: delivery.state.baseline,
            checkpoint: effect.checkpoint ?? null,
            rulesOverride,
            repositories: yield* turnRepositories(delivery),
          }),
          selection,
          threadRead,
        );
      },
    ),
    sendPlanRetryTurn: Effect.fn("FactoryThreadEffects.sendPlanRetryTurn")(
      function* (delivery, effect) {
        const rulesOverride = yield* projectOverride(delivery, "plan");
        return yield* sendTurn(
          delivery,
          effect,
          "plan-retry",
          renderPlanRetryPrompt({
            problems: effect.problems,
            checkpoint: effect.checkpoint ?? null,
            rulesOverride,
          }),
          yield* retrySelection(delivery, "planner", effect.threadId, 1),
        );
      },
    ),
    sendReplanTurn: Effect.fn("FactoryThreadEffects.sendReplanTurn")(function* (delivery, effect) {
      const rulesOverride = yield* projectOverride(delivery, "plan");
      return yield* sendTurn(
        delivery,
        effect,
        "replan",
        renderReplanPrompt({ note: effect.note, rulesOverride }),
        yield* retrySelection(delivery, "planner", effect.threadId, 1),
      );
    }),
    sendReviewRetryTurn: Effect.fn("FactoryThreadEffects.sendReviewRetryTurn")(
      function* (delivery, effect) {
        const { state } = delivery;
        const integrating = state.stage === "integrate";
        const rulesOverride = yield* projectOverride(
          delivery,
          integrating ? "integrate" : "review",
        );
        // `reviewRound` counts a task's passes too, so a task's round is its repairs so far plus
        // one; a parent's integrate review repairs nothing and counts its re-integrations there.
        const round = integrating ? state.reviewRound : state.rounds.review + 1;
        return yield* sendTurn(
          delivery,
          effect,
          "review-retry",
          renderReviewRetryPrompt({ problems: effect.problems, rulesOverride }),
          yield* retrySelection(delivery, "reviewer", effect.threadId, round),
        );
      },
    ),
    sendRepairTurn: Effect.fn("FactoryThreadEffects.sendRepairTurn")(function* (delivery, effect) {
      const text = yield* repairText(delivery, effect);
      const selection = yield* turnSelection(delivery, "author", effect.threadId, effect.round);
      return yield* sendTurn(delivery, effect, effect.kind, text, selection);
    }),
    sendConflictTurn: Effect.fn("FactoryThreadEffects.sendConflictTurn")(
      function* (delivery, effect, base) {
        const { state, projectId } = delivery;
        const project = Option.getOrUndefined(yield* projects.get(projectId));
        if (project === undefined) return yield* new FactoryProjectMissingError({ projectId });
        const verifyCommand =
          state.reviewedExecution !== undefined
            ? state.reviewedExecution.verifyCommand
            : yield* verifyCommandIn(
                (yield* factorySettings.get(projectId)).verifyCommand,
                project.workspaceRoot,
              );
        const verifyLine = verifyCommand === null ? null : commandLine({ command: verifyCommand });
        if ("repositories" in base) {
          const text = renderWorkspaceConflictPrompt({
            branch: state.branch,
            repositories: base.repositories,
            verifyCommand: verifyLine,
          });
          const { runId } = yield* sendTurn(delivery, effect, "merge-conflict", text);
          return {
            runId,
            repositoryBaselines: base.repositories.map(({ repository, sha }) => ({
              name: repository,
              baseline: sha,
            })),
          };
        }
        const text = renderConflictPrompt({
          branch: state.branch,
          baseBranch: base.branch,
          baseSha: base.sha,
          files: base.files,
          verifyCommand: verifyLine,
        });
        const { runId } = yield* sendTurn(delivery, effect, "merge-conflict", text);
        return { runId, baseline: base.sha };
      },
    ),
    sendReviewFollowUpTurn: Effect.fn("FactoryThreadEffects.sendReviewFollowUpTurn")(
      function* (delivery, effect) {
        const text = yield* followUpText(delivery);
        const selection = yield* turnSelection(delivery, "reviewer", effect.threadId, effect.round);
        return yield* sendTurn(delivery, effect, "review-follow-up", text, selection);
      },
    ),
    sendOwnerAnswerTurn: Effect.fn("FactoryThreadEffects.sendOwnerAnswerTurn")(
      function* (delivery, effect) {
        const { deliveryId, state } = delivery;
        const answer = state.ownerAnswer ?? { questions: [], answer: null };
        if (effect.role === "author") {
          const selection = yield* turnSelection(delivery, "author", effect.threadId, effect.round);
          return yield* sendTurn(
            delivery,
            effect,
            "owner-answer",
            renderOwnerAnswerPrompt({ role: "author", answer }),
            selection,
          );
        }
        const receipt = state.receipts.at(-1);
        if (receipt === undefined) {
          return yield* new FactoryTurnBasisMissingError({
            deliveryId,
            turn: "review-owner-answer",
          });
        }
        const selection = yield* turnSelection(delivery, "reviewer", effect.threadId, effect.round);
        return yield* sendTurn(
          delivery,
          effect,
          "review-owner-answer",
          renderOwnerAnswerPrompt({
            role: "reviewer",
            answer,
            round: effect.round,
            receipt,
            rulesOverride: yield* projectOverride(delivery, "review"),
          }),
          selection,
        );
      },
    ),
    launchState: Effect.fn("FactoryThreadEffects.launchState")(({ deliveryId }, effect) => {
      const messageId = launchMessageId(deliveryId, effect.id);
      return projections.getThreadRecords(launchThreadId(deliveryId, effect.id), ["runs"]).pipe(
        Effect.map(({ thread, runs }): FactoryLaunchState => {
          if (thread.deletedAt !== null) return "deleted";
          const run = runs.find((candidate) => candidate.userMessageId === messageId);
          return run !== undefined && isTerminalRunStatus(run.status) ? "ended" : "unfinished";
        }),
        Effect.catchTags({
          ProjectionStoreThreadNotFoundError: () => Effect.succeed<FactoryLaunchState>("missing"),
        }),
      );
    }),
    threadState: Effect.fn("FactoryThreadEffects.threadState")((threadId) =>
      projections.getThreadRecords(threadId, []).pipe(
        Effect.map(({ thread }): FactoryThreadState =>
          thread.deletedAt === null ? "present" : "deleted",
        ),
        Effect.catchTags({
          ProjectionStoreThreadNotFoundError: () => Effect.succeed<FactoryThreadState>("missing"),
        }),
      ),
    ),
    liveRun: Effect.fn("FactoryThreadEffects.liveRun")((threadId) =>
      projections
        .getThreadShell(threadId)
        .pipe(
          Effect.map((shell) =>
            shell === null || shell.deletedAt !== null || shell.archivedAt !== null
              ? null
              : shell.activeRunId,
          ),
        ),
    ),
    userMessages: Effect.fn("FactoryThreadEffects.userMessages")((threadId) =>
      projections.getThreadRecords(threadId, ["messages"], { messageRoles: ["user"] }).pipe(
        Effect.map(({ messages }) => messages),
        Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed([]) }),
      ),
    ),
    openThread: Effect.fn("FactoryThreadEffects.openThread")((threadId) =>
      projections
        .getThreadShell(threadId)
        .pipe(
          Effect.map(
            (shell) =>
              shell !== null &&
              shell.deletedAt === null &&
              shell.settledAt === null &&
              shell.archivedAt === null,
          ),
        ),
    ),
    carriesFactoryTurn,
    liveRunsOn,
    settleFinished,
    archiveEnded,
    declineReviewerApprovals,
    launchedLiveRuns: projections
      .getRecoveryThreadIds("runtime")
      .pipe(
        Effect.flatMap((threadIds) =>
          liveRunsOn(threadIds.filter((threadId) => launchDeliveryId(threadId) !== undefined)),
        ),
      ),
    runEnded: Effect.fn("FactoryThreadEffects.runEnded")((threadId, runId) =>
      readThreadRun(threadId, runId).pipe(
        Effect.map(({ status }) =>
          isTerminalRunStatus(status) ? Option.some(status) : Option.none(),
        ),
      ),
    ),
    interruptRun: Effect.fn("FactoryThreadEffects.interruptRun")(
      function* (delivery, { threadId, runId, reason = "Factory delivery cancelled" }) {
        const target = runId ?? (yield* factoryLiveRun(delivery, threadId));
        if (target === undefined) return;
        yield* threads.interruptThread({
          projectId: delivery.projectId,
          // One interrupt per run of the delivery, however often it is asked.
          commandId: CommandId.make(`factory-cancel:${delivery.deliveryId}:${target}`),
          threadId,
          runId: target,
          reason,
        });
      },
      Effect.catchTags({ ThreadManagementThreadNotFoundError: () => Effect.void }),
    ),
  });
});

export const layer = Layer.effect(FactoryThreadEffects, make).pipe(Layer.provide(EventStore.layer));
