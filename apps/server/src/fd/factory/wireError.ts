import type { TaskFolderError } from "@t3tools/contracts/workspaceFolders";
import { FACTORY_REPLAN_NOTE_MAX_LENGTH, FactoryError } from "@t3tools/contracts/fd/factory";

import type * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import type * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import type * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import type * as ServerRuntimeStartup from "../../serverRuntimeStartup.ts";
import type { WorkDomainError } from "../work-management/index.ts";
import type * as FactoryMainCheck from "./FactoryMainCheck.ts";
import type * as FactoryService from "./FactoryService.ts";
import type * as FactorySettings from "./FactorySettings.ts";
import type * as FactoryThreadEffects from "./FactoryThreadEffects.ts";
import type { FactoryBranchUnavailableError } from "./git/freshBranch.ts";
import type { FactoryRemoteMissingError } from "./git/remote.ts";
import type { ParentBranchError, ProjectStartBaseError } from "./git/startBase.ts";
import type { FactoryStoreError } from "./persistence/errors.ts";
import type { FactoryReviewedExecutionInvalidError } from "./reviewedExecution.ts";
import type * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";

/** What the Factory services fail with, as the RPC and MCP handlers meet them. */
export type FactoryServiceError =
  | WorkDomainError
  | FactorySettings.FactorySettingsStorageError
  | FactorySettings.FactoryUnknownPipelineError
  | FactorySettings.FactoryPipelineInvalidError
  | FactorySettings.FactoryBranchPatternInvalidError
  | FactorySettings.FactoryVerifyCommandMissingError
  | FactoryService.FactoryParentRetiredError
  | FactoryService.FactoryTooManyRepositoriesError
  | FactoryService.FactoryRepositoryUnreadyError
  | FactoryService.FactoryDeliveryIdError
  | FactoryService.FactoryDeliveryIdConflictError
  | FactoryReviewedExecutionInvalidError
  | FactoryService.FactoryDeliveryNotFoundError
  | FactoryService.FactoryStopRefusedError
  | FactoryService.FactoryResumeRefusedError
  | FactoryService.FactoryPullRequestUnknownError
  | FactoryService.FactoryCancelRefusedError
  | FactoryService.FactoryCloseItemOnMergeRefusedError
  | FactoryService.FactoryMergeRefusedError
  | FactoryService.FactoryRunOnModelRefusedError
  | FactoryService.FactoryPlanGateRefusedError
  | FactoryService.FactoryChildItemUncreatableError
  | FactoryService.FactoryPlanEditInvalidError
  | FactoryService.FactoryReplanNoteInvalidError
  | FactoryDeliveryStore.FactoryDeliveryActive
  | FactoryThreadEffects.FactoryProjectMissingError
  | FactoryThreadEffects.FactoryModelMissingError
  | FactoryBranchUnavailableError
  | FactoryRemoteMissingError
  | ProjectStartBaseError
  | ParentBranchError
  | FactoryStoreError
  | ThreadLaunch.ThreadLaunchBaseRefError
  | ThreadLaunch.ThreadLaunchBranchExistsError
  | ThreadLaunch.ThreadLaunchBranchConflictError
  | ThreadLaunch.ThreadLaunchNotRepositoryError
  | ThreadLaunch.ThreadLaunchRepositoryUnusableError
  | TaskFolderError
  | ProjectStore.ProjectStoreV2Error
  | ProjectionStore.ProjectionStoreV2Error
  | ServerRuntimeStartup.ServerRuntimeStartupError
  | FactoryMainCheck.FactoryMainCheckRunError;

const STORAGE_FAILED = "Factory could not read or save its records. Try again.";

const mainCheckFailure = ({ reason }: FactoryMainCheck.FactoryMainCheckError): FactoryError => {
  switch (reason) {
    case "no_project":
      return new FactoryError({
        reason: "not_found",
        message: "The project is not on this environment.",
      });
    case "no_commit":
      return new FactoryError({
        reason: "refused",
        message: "Factory could not read the base branch's latest commit to check main.",
      });
    case "worktree":
      return new FactoryError({
        reason: "unavailable",
        message: "Factory could not add a worktree to check main. Try again.",
      });
  }
};

/**
 * The wire error for one service error: Factory's fixed text and bounded attributes, never a
 * cause. Work's errors get fixed text too: their messages can carry what a tracker answered.
 */
export const toFactoryError = (error: FactoryServiceError): FactoryError => {
  switch (error._tag) {
    case "FactoryVerifyCommandMissingError":
      return new FactoryError({
        reason: "not_configured",
        message:
          "Set a verify command in the project's Factory settings before starting a delivery.",
      });
    case "FactoryModelMissingError":
      return new FactoryError({
        reason: "model_missing",
        message:
          error.turnedOff === undefined
            ? `No model is chosen for Factory's ${error.role}. Choose the ${error.role}'s model in the project's Factory settings, or set the project's default model, before starting a delivery.`
            : error.message,
      });
    case "FactoryDeliveryActive":
      return new FactoryError({
        reason: "conflict",
        message: "This Work item already has a Factory delivery that is not done or cancelled.",
        deliveryId: error.deliveryId,
      });
    case "FactoryDeliveryIdConflictError":
      return new FactoryError({
        reason: "conflict",
        message: "This Factory delivery id already names a delivery of something else.",
        deliveryId: error.deliveryId,
      });
    // No transport starts a reviewed delivery; this keeps the mapping exhaustive.
    case "FactoryReviewedExecutionInvalidError":
      return new FactoryError({ reason: "invalid_request", message: error.message });
    case "FactoryDeliveryNotFoundError":
      return new FactoryError({
        reason: "not_found",
        message: "This Factory delivery does not exist.",
        deliveryId: error.deliveryId,
      });
    case "FactoryStopRefusedError":
      return new FactoryError({
        reason: "refused",
        message: `Only a running delivery can stop after its step; this one is ${error.status}.`,
        deliveryId: error.deliveryId,
      });
    case "FactoryRunOnModelRefusedError":
      return new FactoryError({
        reason: error.reason === "not_waiting" ? "refused" : "unavailable",
        message:
          error.reason === "not_waiting"
            ? "Only a delivery waiting for its model's usage limit can run on another model."
            : "Factory could not continue this delivery's stage on that model. Try again.",
        deliveryId: error.deliveryId,
      });
    case "FactoryResumeRefusedError":
      return new FactoryError({
        reason: "refused",
        message: `Only a stopping, stopped or blocked delivery can resume; this one is ${error.status}.`,
        deliveryId: error.deliveryId,
      });
    case "FactoryPullRequestUnknownError":
      return new FactoryError({
        reason: "refused",
        message:
          "This delivery published a pull request that a server restart lost track of, so resuming could open a second one. Cancel the delivery to keep its work and start over.",
        deliveryId: error.deliveryId,
      });
    case "FactoryCancelRefusedError":
      return new FactoryError({
        reason: "refused",
        message: `This delivery is already ${error.status}, so it cannot be cancelled.`,
        deliveryId: error.deliveryId,
      });
    case "FactoryCloseItemOnMergeRefusedError":
      return new FactoryError({
        reason: "refused",
        message: `This delivery is ${error.status} or part of a larger one, so merging cannot mark its item done.`,
        deliveryId: error.deliveryId,
      });
    case "FactoryMergeRefusedError":
      return new FactoryError({
        reason: "refused",
        message: `This delivery is ${error.status} with no open pull request waiting, so Factory cannot merge it now.`,
        deliveryId: error.deliveryId,
      });
    case "FactoryPlanGateRefusedError":
      return new FactoryError({
        reason: "refused",
        message: `Only a delivery waiting at the plan gate can have its plan approved, edited, rejected or replanned; this one is ${error.status}.`,
        deliveryId: error.deliveryId,
      });
    case "FactoryChildItemUncreatableError":
      return new FactoryError({
        reason: "invalid_request",
        message:
          "Factory cannot approve this plan: the parent's Work source cannot hold a task's child item as written, because it is longer than a Work item holds or its title or text holds characters the source's files cannot store. Factory does not cut or change a task's text. Edit the plan, then approve it.",
        deliveryId: error.deliveryId,
        fields: error.taskIds.map((taskId) => ({ taskId })),
      });
    case "FactoryPlanEditInvalidError":
      return new FactoryError({
        reason: "invalid_request",
        message:
          "Factory refused the edited plan. An edited plan follows the planner's rules: nonblank text within its bounds, and a test plan entry for every criterion. An edit can change task titles, summaries, acceptance criteria and test plans, reorder tasks and remove some; it cannot add tasks, empty the plan, or change task ids, kinds, likely paths, risk or the planner's note.",
        deliveryId: error.deliveryId,
        // Where the problems are, never their descriptions: those quote the owner's text.
        ...(error.fields.length === 0 ? {} : { fields: error.fields }),
      });
    case "FactoryReplanNoteInvalidError":
      return new FactoryError({
        reason: "invalid_request",
        message: `Write a note of at most ${FACTORY_REPLAN_NOTE_MAX_LENGTH} characters telling the planner what to change.`,
        deliveryId: error.deliveryId,
      });
    case "FactoryParentRetiredError":
      return new FactoryError({
        reason: "unsupported_source",
        message: error.message,
      });
    case "FactoryProjectMissingError":
      return new FactoryError({
        reason: "not_found",
        message: "The item's project is not on this environment.",
      });
    // Each names the setting or the repository, from the project's folder, and no Git text.
    case "FactoryTooManyRepositoriesError":
    case "FactoryRepositoryUnreadyError":
      return new FactoryError({ reason: "refused", message: error.message });
    case "ThreadLaunchBaseRefError":
      return new FactoryError({
        reason: "refused",
        message: "The project's checkout has no commit to start the delivery's worktree from.",
      });
    // Factory picks a free branch name first, so this is a branch created since; a retry picks anew.
    case "ThreadLaunchBranchExistsError":
      return new FactoryError({
        reason: "refused",
        message: "The delivery's branch was created by something else meanwhile. Try again.",
      });
    case "FactoryRemoteMissingError":
      return new FactoryError({
        reason: "refused",
        message:
          "Nothing started: this project's repository has no Git remote, and Factory needs one to open the delivery's pull request. Add one with `git remote add origin <url>`, push the main branch, then deliver again.",
      });
    // Its message names the setting that chose the default branch, and none of Git's own text.
    case "ProjectStartBaseError":
    // Its message names the parent and its branch.
    case "ParentBranchError":
      return new FactoryError({ reason: "refused", message: error.message });
    case "ThreadLaunchBranchConflictError":
      return new FactoryError({
        reason: "refused",
        message:
          "The delivery's branch cannot be created: a branch that conflicts with its name exists.",
      });
    case "ThreadLaunchNotRepositoryError":
      return new FactoryError({
        reason: "refused",
        message: "The project's folder is not a Git repository, so a delivery cannot start.",
      });
    case "ThreadLaunchRepositoryUnusableError":
      return new FactoryError({
        reason: "refused",
        message:
          "Git cannot use the project's repository, so a delivery cannot start. Check its Git configuration, such as a core.worktree outside the project folder.",
      });
    // Core plans a multi-repository project's worktree before any row exists.
    case "TaskFolderError":
      return new FactoryError({
        reason: "refused",
        message: "The project's repositories cannot be laid out in a worktree for the delivery.",
      });
    case "FactoryBranchUnavailableError":
      return new FactoryError({
        reason: "refused",
        message: "Factory found no free branch name for a new delivery of this item.",
      });
    case "FactoryUnknownPipelineError":
      return new FactoryError({
        reason: "invalid_request",
        message: "This server does not have the selected Factory pipeline.",
      });
    case "FactoryBranchPatternInvalidError":
      return new FactoryError({ reason: "invalid_request", message: error.message });
    case "FactoryPipelineInvalidError":
      return new FactoryError({
        reason: "invalid_request",
        message:
          error.reason === "no_review"
            ? "A Factory pipeline needs the code review or at least one reviewer."
            : "Each reviewer in a Factory pipeline needs its own id.",
      });
    case "FactoryMainCheckError":
      return mainCheckFailure(error);
    case "FactoryVerifyShellRequiredError":
      return new FactoryError({
        reason: "refused",
        message:
          "Factory runs commands without a shell, but the main check resolves to a Windows batch script. Set it to the program itself.",
      });
    case "FactoryVerifyCommandError":
      return new FactoryError({
        reason: "refused",
        message: "Factory could not start the main check; check its executable.",
      });
    case "FactoryEvidenceError":
      return new FactoryError({ reason: "unavailable", message: STORAGE_FAILED });
    case "FactoryDeliveryIdError":
      return new FactoryError({
        reason: "unavailable",
        message: "Factory could not start the delivery. Try again.",
      });
    case "ServerRuntimeStartupError":
      return new FactoryError({
        reason: "unavailable",
        message: "The server failed to start, so Factory cannot run deliveries.",
      });
    case "FactoryStoreError":
    case "FactorySettingsStorageError":
    case "ProjectStoreV2Error":
    case "ProjectionStoreSetupError":
    case "ProjectionStoreApplyEventError":
    case "ProjectionStoreThreadNotFoundError":
    case "ProjectionStoreReadError":
      return new FactoryError({ reason: "unavailable", message: STORAGE_FAILED });
    case "WorkSourceNotFound":
      return new FactoryError({
        reason: "not_found",
        message: "The item's Work source does not exist on this environment.",
      });
    case "WorkItemNotFound":
      return new FactoryError({ reason: "not_found", message: "Work could not find this item." });
    case "WorkInvalid":
    case "WorkModelMissing":
      return new FactoryError({
        reason: "invalid_request",
        message: "The item's Work source refused the request for this item.",
      });
    case "WorkUnauthenticated":
      return new FactoryError({
        reason: "unavailable",
        message: "The item's Work source refused its credential. Reconnect the source in Work.",
      });
    case "WorkPermissionDenied":
    case "WorkForbidden":
      return new FactoryError({
        reason: "unavailable",
        message: "The item's Work source does not allow reading this item.",
      });
    case "WorkRateLimited":
      return new FactoryError({
        reason: "unavailable",
        message: "The item's Work source is limiting requests. Try again later.",
      });
    case "WorkStale":
    case "WorkSourceStale":
    case "WorkConflict":
    case "WorkUnsupported":
    case "WorkUnavailable":
      return new FactoryError({
        reason: "unavailable",
        message: "Work could not read this item right now. Try again.",
      });
  }
};
