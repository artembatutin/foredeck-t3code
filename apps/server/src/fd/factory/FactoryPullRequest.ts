import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type GitManagerServiceError,
  type GitRunStackedActionResult,
} from "@t3tools/contracts/git";
import { type OrchestrationV2StoredEvent } from "@t3tools/contracts/orchestrationV2";
import { type ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { type WorkItemRef, workItemRefString } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import { createdPullRequestKey, linkCreatedPullRequest } from "../../git/linkCreatedPullRequest.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import * as SourceControlProviderRegistry from "../../sourceControl/SourceControlProviderRegistry.ts";
import { sourceControlDefinitions } from "../../sourceControl/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../../workspace/TaskFolders.ts";
import { readCheckoutThreads, resolvedPath, runsIn } from "../branch-hygiene/index.ts";
import { type WorkActor, type WorkDomainError, WorkService } from "../work-management/index.ts";
import { taskOfChild } from "./FactoryChildren.ts";
import {
  type FactoryPullRequestKey,
  type FactoryWakeEvent,
  runCreated,
  wakeOf,
  watchEndIn,
  watchStartedBy,
} from "./followThrough.ts";
import { readBranchApproval } from "./FactoryRecord.ts";
import * as FactorySettings from "./FactorySettings.ts";
import { launchThreadId } from "./FactoryThreadEffects.ts";
import {
  FactoryBranchReadError,
  type FactoryWorktreeMissingError,
  readBranchFacts,
  readOutgoingCommits,
  readPushTarget,
  readSubmoduleCommits,
  readSubmoduleWork,
} from "./git/branchFacts.ts";
import {
  evaluatePublication,
  evaluateSavedPullRequest,
  FactoryPublicationProblem,
} from "./git/settle.ts";
import {
  type FactoryDeliveryBaseConflict,
  type FactoryRepositoryBaseConflict,
  isBaseUnread,
  readBaseConflict,
  readBaseOrUnread,
} from "./git/baseConflict.ts";
import { describeHostFailure } from "./git/hostFailure.ts";
import {
  type FactoryHostServerError,
  retryingHostFailures,
  retryingHostRequest,
} from "./git/hostRetry.ts";
import { commitPins, readMergedPin } from "./git/submodulePins.ts";
import { readWorktreeState } from "./git/worktreeState.ts";
import { repositoryLabel } from "./git/workspaceState.ts";
import {
  makeDeliveryCheckouts,
  readDeliveryWorkspace,
  taskFolderCheckouts,
} from "./git/deliveryWorkspace.ts";
import { branchOfRef } from "./git/parentBranch.ts";
import { itemWorkBaseRef, parentBranchName, type ParentChainItem } from "./git/startBase.ts";
import { openParentPullRequest } from "./parentPullRequest.ts";
import type { FactoryStoreError } from "./persistence/errors.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import * as FactoryTaskStore from "./persistence/FactoryTaskStore.ts";
import {
  acceptedReview,
  deliveryPullRequests,
  otherPullRequests,
  leftCriteria,
  followedThread,
  MERGE_CONFLICT_TEXT,
  receiptFailed,
  workspaceMergeOrder,
} from "./pipeline/state.ts";
import type {
  FactoryBaseRefresh,
  FactoryDeliveryState,
  FactoryMovedPin,
  FactoryMovedRepositoryBase,
  FactoryEffect,
  FactoryEvent,
  FactoryOpenedPullRequest,
  FactoryPullRequestOutcome,
  FactoryWatchState,
} from "./pipeline/state.ts";
import {
  type FactoryPullRequestEvidence,
  missingPullRequestCriteria,
  renderPullRequestBody,
  withLinkedPullRequests,
  renderPullRequestTitle,
} from "./prompts/prBody.ts";
import { FactoryReviewedExecutionRefusedError } from "./reviewedExecution.ts";
import * as FactoryEvidence from "./verify/FactoryEvidence.ts";

/**
 * The delivery records nothing to open a pull request for: no worktree or author thread, no
 * passing last receipt and review, or no one task approved for the commit they cover. For a
 * parent: no approval of its branch for that commit, or a child that is not approved for its
 * own verified, reviewed commit, or a last child without an author thread.
 */
export class FactoryPullRequestBasisMissingError extends Schema.TaggedError<FactoryPullRequestBasisMissingError>()(
  "FactoryPullRequestBasisMissingError",
  { deliveryId: FactoryDeliveryId },
) {
  override get message(): string {
    return `Delivery ${this.deliveryId} records no approved commit to open a pull request for.`;
  }
}

/** The worktree no longer holds the approved commit on a clean tree; nothing was pushed. */
export class FactoryPullRequestUnapprovedError extends Schema.TaggedError<FactoryPullRequestUnapprovedError>()(
  "FactoryPullRequestUnapprovedError",
  {
    deliveryId: FactoryDeliveryId,
    approvedSha: Schema.String,
    headSha: Schema.String,
    clean: Schema.Boolean,
    /** In a workspace of several repositories, the one by its name there that is not approved. */
    repository: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    const worktree =
      this.repository === undefined
        ? "its worktree"
        : `its worktree of repository ${this.repository}`;
    return `Delivery ${this.deliveryId} was approved for ${this.approvedSha}, but ${worktree} holds ${this.headSha}${this.clean ? "" : " with uncommitted changes"}.`;
  }
}

const MAX_NAMED_PROBLEMS = 3;

const isChangedDestination = ({ target, rule }: FactoryPublicationProblem) =>
  target === "destination" && rule === "changed";

const quoteBranch = (branch: string) =>
  JSON.stringify(branch.length > 72 ? `${branch.slice(0, 72)}…` : branch);

const COMMIT_RULE_WORDS = {
  non_conventional_subject: "has a subject that is not a Conventional Commit",
  ai_name_in_subject: "names an AI agent, model or provider in its subject",
  ai_name_in_body: "names an AI agent, model or provider in its message",
  ai_attribution: "carries generated or assisted attribution",
  ai_identity: "has an author or committer identity naming an AI agent, model or provider",
} as const;

const REMOTE_BRANCH_RULE_WORDS = {
  branch_prefix: "has no feature/, bugfix/, chore/ or docs/ prefix",
  ai_name_in_branch: "names an AI agent, model or provider",
  ai_attribution_in_branch: "carries generated or assisted attribution",
} as const;

/** One problem in words: which part and which rule, never the text that broke it. */
const describeProblem = (problem: FactoryPublicationProblem, branch: string) => {
  const named = quoteBranch(branch);
  switch (problem.target) {
    case "branch":
      return {
        wrong_branch: `its worktree is not on its branch ${named}`,
        branch_prefix: `its branch ${named} has no feature/, bugfix/, chore/ or docs/ prefix`,
        ai_name_in_branch: `its branch ${named} names an AI agent, model or provider`,
        ai_attribution_in_branch: `its branch ${named} carries generated or assisted attribution`,
      }[problem.rule];
    case "commits":
      return {
        baseline_missing: "the delivery records no commit its branch started from",
        baseline_not_ancestor: "the commit its branch started from is no longer in its history",
        no_new_commit: "its branch holds no commit of its own",
      }[problem.rule];
    case "commit":
      return `commit ${problem.commit} ${COMMIT_RULE_WORDS[problem.rule]}`;
    case "ancestor":
      return `commit ${problem.commit}, from before this delivery and not yet on its remote, ${COMMIT_RULE_WORDS[problem.rule]}`;
    case "remote_branch":
      return `a push of its branch would land on ${quoteBranch(problem.remote)}'s branch ${quoteBranch(problem.branch)}, which ${REMOTE_BRANCH_RULE_WORDS[problem.rule]}`;
    case "destination":
      return {
        unreadable:
          "what its remote holds could not be read, so which commits a push would add is unknown",
        changed:
          "where a push of its branch goes, its remote, upstream or push URLs, changed after what the push would add there was judged",
        unpinnable:
          "the Git that runs this project cannot hold a push to only the push URLs that were judged",
      }[problem.rule];
    case "saved_head":
      return "its head branch on the host is not the remote branch its pushes land on";
    case "saved_pull_request":
      return "its saved title, body and head branch could not be read from the host";
    case "submodule":
      return problem.rule === "no_remote"
        ? `submodule ${JSON.stringify(problem.path)} holds commits to publish but has no remote Factory can push them to`
        : `its commits move submodule ${JSON.stringify(problem.path)} to a commit made inside it, which Factory cannot publish yet`;
    default: {
      if (problem.rule === "criterion_missing") {
        return `its body does not hold criterion ${problem.criterion}, which review left to the pull request`;
      }
      const part = problem.target.replace("_", " ");
      return {
        malformed_title: `its ${part} is not one short Conventional line keeping the item's key`,
        ai_name: `its ${part} names an AI agent, model or provider`,
        ai_attribution: `its ${part} carries generated or assisted attribution`,
        differs: `its ${part} is not what was sent`,
      }[problem.rule];
    }
  }
};

const describeProblems = (problems: ReadonlyArray<FactoryPublicationProblem>, branch: string) => {
  const named = problems.slice(0, MAX_NAMED_PROBLEMS).map((p) => describeProblem(p, branch));
  const more = problems.length - named.length;
  return `${named.join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
};

/**
 * What the owner can do about what stopped a publication, the hardest first. Factory renames,
 * rewrites and edits nothing, so a branch that cannot publish takes a new delivery, which starts on
 * a compliant one.
 */
const nextAction = (problems: ReadonlyArray<FactoryPublicationProblem>) => {
  const has = (...targets: ReadonlyArray<FactoryPublicationProblem["target"]>) =>
    problems.some(({ target, rule }) => targets.includes(target) && rule !== "wrong_branch");
  if (problems.some(({ target, rule }) => target === "submodule" && rule === "no_remote")) {
    return "Give the submodule a remote its commits can be pushed to, then Resume; or take its change and its new pin off the branch, then Resume; or cancel this delivery.";
  }
  if (has("submodule")) {
    return "Push the submodule's commit from its own repository and point the branch at it there, or take the submodule's change off the branch, then Resume; or cancel this delivery.";
  }
  if (has("branch")) {
    return "Cancel this delivery and deliver the item again, which publishes from a compliant branch; any branch, pull request and commits already published stay as they are.";
  }
  if (has("ancestor")) {
    return "Correct it on the branch this delivery started from, or put the project's checkout on a commit its remote already holds, then cancel this delivery and deliver the item again.";
  }
  if (has("commit", "commits")) {
    return "Correct them on the branch, then Resume, or cancel this delivery and deliver the item again.";
  }
  if (has("remote_branch")) {
    return "Set up the repository so a push of its branch lands on a branch of the same name, such as by renaming a remote whose name starts the branch's or removing an upstream that renames it, then Resume.";
  }
  if (problems.some(isChangedDestination)) {
    return "Keep or restore the remote, upstream and push URLs its branch should publish to, then Resume, which judges that destination again before pushing.";
  }
  if (problems.some(({ target, rule }) => target === "destination" && rule === "unpinnable")) {
    return "Update Git on the environment that runs this project to 2.46 or later, then Resume, which judges the destination again before pushing.";
  }
  if (has("destination")) {
    return "Check that its branch has a remote that can be reached, then Resume.";
  }
  if (has("saved_title", "saved_body", "saved_head")) {
    return "Correct the pull request on the host, then Resume.";
  }
  if (has("saved_pull_request")) {
    return "Check its title, body and head branch on the host and that the host can be reached, then Resume to read it again.";
  }
  if (problems.some(({ target, rule }) => target === "title" && rule === "malformed_title")) {
    return "Change the item so its key and the first word of its title fit on one short line, then Resume; a title is cut only between words.";
  }
  if (problems.some(({ rule }) => rule === "criterion_missing")) {
    return "Shorten the item so the pull request body keeps every criterion left to it, then Resume.";
  }
  if (has("title", "body")) return "Change the item or the verify command, then Resume.";
  return "Put the worktree back on its branch, then Resume.";
};

/**
 * The publication gate refused: nothing was published, but for a changed destination, whose push
 * may have reached where the gate judged and nowhere else before it stopped. Its message is fixed
 * text naming what broke which rule and what to do next, safe to show, since it quotes no text but
 * the branch.
 */
export class FactoryPublicationRefusedError extends Schema.TaggedError<FactoryPublicationRefusedError>()(
  "FactoryPublicationRefusedError",
  {
    deliveryId: FactoryDeliveryId,
    branch: Schema.String,
    problems: Schema.Array(FactoryPublicationProblem),
    /** In a workspace of several repositories, the one by its name there that broke them. */
    repository: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    const published = this.problems.some(isChangedDestination)
      ? "Nothing was published beyond what was judged"
      : "Nothing was published";
    const where = this.repository === undefined ? "" : `in repository ${this.repository}, `;
    return `${published}: ${where}${describeProblems(this.problems, this.branch)}. ${nextAction(this.problems)}`;
  }
}

export const isFactoryPublicationRefusedError = Schema.is(FactoryPublicationRefusedError);

/**
 * In a workspace of several repositories, a child's pull request in `repository` targets its
 * parent's branch there, and that branch could not be fetched, made or pushed. Nothing was
 * published; it never falls back to the default branch.
 */
export class FactoryParentBranchUnpublishedError extends Schema.TaggedError<FactoryParentBranchUnpublishedError>()(
  "FactoryParentBranchUnpublishedError",
  {
    deliveryId: FactoryDeliveryId,
    repository: Schema.String,
    reason: Schema.Literals([
      "unreadable",
      "cycle",
      "too_deep",
      "fetch_failed",
      "create_failed",
      "push_failed",
      "start_base",
    ]),
    parent: Schema.String,
    branch: Schema.String,
    remote: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    const remote = this.remote === undefined ? "" : ` on remote ${this.remote}`;
    const problem = (() => {
      switch (this.reason) {
        case "unreadable":
          return `parent ${this.parent} could not be read`;
        case "cycle":
          return `its parents loop back to ${this.parent}`;
        case "too_deep":
          return `it has too many levels of parents (the climb stopped at ${this.parent})`;
        case "fetch_failed":
          return `parent ${this.parent}'s branch ${this.branch} could not be fetched${remote}`;
        case "create_failed":
          return `parent ${this.parent}'s branch ${this.branch} could not be made`;
        case "push_failed":
          return `parent ${this.parent}'s new branch ${this.branch} could not be pushed${remote}`;
        case "start_base":
          return `where parent ${this.parent}'s branch ${this.branch} would be made from could not be found or fetched`;
      }
    })();
    return `Nothing was published: in repository ${repositoryLabel(this.repository)}, the item's pull request targets its parent's branch, and ${problem}. It never falls back to the default branch. Fix the remote, then Resume.`;
  }
}

/**
 * The branch the stacked action published does not hold the approved commit (or Factory could
 * not read it), so the pull request it opened carries code no approval covers.
 */
export class FactoryPullRequestPublishedUnapprovedError extends Schema.TaggedError<FactoryPullRequestPublishedUnapprovedError>()(
  "FactoryPullRequestPublishedUnapprovedError",
  {
    deliveryId: FactoryDeliveryId,
    approvedSha: Schema.String,
    publishedSha: Schema.NullOr(Schema.String),
  },
) {
  override get message(): string {
    return `The pull request for delivery ${this.deliveryId} was published from ${this.publishedSha ?? "an unreadable commit"}, not the approved ${this.approvedSha}.`;
  }
}

/** The stacked action ended without reporting a pull request Factory can record. */
export class FactoryPullRequestNotOpenedError extends Schema.TaggedError<FactoryPullRequestNotOpenedError>()(
  "FactoryPullRequestNotOpenedError",
  {
    deliveryId: FactoryDeliveryId,
    status: Schema.Literals(["created", "opened_existing", "skipped_not_requested"]),
  },
) {
  override get message(): string {
    return `The pull request step for delivery ${this.deliveryId} ended ${this.status} without a number and URL.`;
  }
}

/**
 * Factory cannot tell which repository the delivery's pull request belongs to, from its URL or the
 * project of the thread it is linked to, so it cannot watch it there.
 */
export class FactoryPullRequestUnwatchableError extends Schema.TaggedError<FactoryPullRequestUnwatchableError>()(
  "FactoryPullRequestUnwatchableError",
  { deliveryId: FactoryDeliveryId },
) {
  override get message(): string {
    return `Factory cannot tell which repository the pull request of delivery ${this.deliveryId} belongs to, so it cannot watch it.`;
  }
}

/**
 * The thread the pull request is watched on cannot watch it: archived, which Factory leaves to the
 * owner, or settled again after Factory reopened it. Its message is fixed text, safe to show.
 */
export class FactoryPullRequestThreadClosedError extends Schema.TaggedError<FactoryPullRequestThreadClosedError>()(
  "FactoryPullRequestThreadClosedError",
  {
    deliveryId: FactoryDeliveryId,
    state: Schema.Literals(["settled", "archived"]),
    author: Schema.Boolean,
  },
) {
  override get message(): string {
    const thread = this.author ? "its author thread" : "its thread";
    return this.state === "archived"
      ? `${thread} is archived. Bring the thread back from Settings → Archive, then Resume.`
      : `${thread} is settled; resume to reopen it.`;
  }
}

/**
 * The host refused to merge, or could not be asked to. Its message says which, with the host's
 * own reason cut to a line and stripped of credentials.
 */
export class FactoryPullRequestMergeError extends Schema.TaggedError<FactoryPullRequestMergeError>()(
  "FactoryPullRequestMergeError",
  { deliveryId: FactoryDeliveryId, number: Schema.Number, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Pull request #${this.number} was not merged: ${describeHostFailure(this.cause)}. Merge it yourself, or Resume to try again.`;
  }
}

/** A workspace's pull request, by its repository's name there. */
const WorkspacePullRequest = Schema.Struct({ repository: Schema.String, number: Schema.Number });

const listed = (pullRequests: ReadonlyArray<typeof WorkspacePullRequest.Type>) =>
  pullRequests.length === 0
    ? "none"
    : pullRequests
        .map(({ repository, number }) => `#${number} in repository ${repository}`)
        .join(", ");

/**
 * Before any merge, a workspace's open pull requests did not all read as able to merge at their
 * approved commits, so none was asked for. `merged` are those that had merged before.
 */
export class FactoryWorkspaceMergeRefusedError extends Schema.TaggedError<FactoryWorkspaceMergeRefusedError>()(
  "FactoryWorkspaceMergeRefusedError",
  {
    deliveryId: FactoryDeliveryId,
    unmergeable: Schema.Array(
      Schema.Struct({ ...WorkspacePullRequest.fields, why: Schema.String }),
    ),
    merged: Schema.Array(WorkspacePullRequest),
  },
) {
  override get message(): string {
    const each = this.unmergeable
      .map(({ repository, number, why }) => `#${number} in repository ${repository} ${why}`)
      .join("; ");
    const before = this.merged.length === 0 ? "" : ` Merged before: ${listed(this.merged)}.`;
    return `No pull request was merged, as not every one can merge at its reviewed commit: ${each}.${before} Resume once each can.`;
  }
}

/**
 * The host refused one of a workspace's merges, or could not be asked, after `merged` merged:
 * the merges stopped there, and `untried` were not asked for.
 */
export class FactoryWorkspaceMergeStoppedError extends Schema.TaggedError<FactoryWorkspaceMergeStoppedError>()(
  "FactoryWorkspaceMergeStoppedError",
  {
    deliveryId: FactoryDeliveryId,
    failed: WorkspacePullRequest,
    cause: Schema.Defect(),
    merged: Schema.Array(WorkspacePullRequest),
    untried: Schema.Array(WorkspacePullRequest),
  },
) {
  override get message(): string {
    return `${listed([this.failed])} was not merged: ${describeHostFailure(this.cause)}. Merged: ${listed(this.merged)}. Not tried: ${listed(this.untried)}. Merge the rest yourself, or Resume to try again.`;
  }
}

/**
 * The host refused to merge because the branch conflicts with its base, or reported the pull
 * request as not mergeable, so Factory did not ask. `files` are the conflicted paths it could read.
 */
export class FactoryPullRequestConflictError extends Schema.TaggedError<FactoryPullRequestConflictError>()(
  "FactoryPullRequestConflictError",
  {
    deliveryId: FactoryDeliveryId,
    number: Schema.Number,
    files: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `Pull request #${this.number} conflicts with its base branch.`;
  }
}

/** Factory could not fetch or read the base branch the delivery's pull request merges into. */
export class FactoryPullRequestBaseUnreadableError extends Schema.TaggedError<FactoryPullRequestBaseUnreadableError>()(
  "FactoryPullRequestBaseUnreadableError",
  {
    deliveryId: FactoryDeliveryId,
    number: Schema.Number,
    /** Which step of the read failed, in one short sentence. */
    reason: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    const message = `Factory could not read the base branch of pull request #${this.number}. Check that its worktree can fetch from its remote, then Resume.`;
    return this.reason === undefined ? message : `${message} ${this.reason}`;
  }
}

const HOST_UNREAD =
  "The pull request could not be read from its host, so its base was not fetched.";

/**
 * Factory could not merge the base into the delivery's branch, or found the merge conflicting;
 * the merge was aborted, so the worktree holds the approved commit as before.
 */
export class FactoryPullRequestBaseMergeError extends Schema.TaggedError<FactoryPullRequestBaseMergeError>()(
  "FactoryPullRequestBaseMergeError",
  {
    deliveryId: FactoryDeliveryId,
    baseBranch: Schema.String,
    conflicted: Schema.Boolean,
    /** The repository of a workspace whose base it was; every other one was put back too. */
    repository: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    const branch =
      this.repository === undefined
        ? "the branch"
        : `the branch in repository ${repositoryLabel(this.repository)}`;
    return this.conflicted
      ? `Bringing ${this.baseBranch}'s latest changes into ${branch} conflicts. Resume to try again.`
      : `Factory could not bring ${this.baseBranch}'s latest changes into ${branch}. Resume to try again.`;
  }
}

/**
 * Factory could not commit a merged submodule's new pin in the repository that pins it; every
 * repository of the round was put back at its approved commit.
 */
export class FactoryPullRequestPinError extends Schema.TaggedError<FactoryPullRequestPinError>()(
  "FactoryPullRequestPinError",
  {
    deliveryId: FactoryDeliveryId,
    repository: Schema.String,
    submodules: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return `Factory could not pin ${this.submodules.map((name) => `submodule ${name}`).join(", ")} to its merged commit in repository ${repositoryLabel(this.repository)}; every repository is back at its approved commit. Resume to try again.`;
  }
}

/**
 * Every pull request of a delivery across several repositories is open, but Factory could not read
 * or rewrite the list of the others in one of them. Nothing else was changed.
 */
export class FactoryPullRequestCrossLinkError extends Schema.TaggedError<FactoryPullRequestCrossLinkError>()(
  "FactoryPullRequestCrossLinkError",
  {
    deliveryId: FactoryDeliveryId,
    number: Schema.Number,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Factory opened every pull request of delivery ${this.deliveryId}, but could not list the others in pull request #${this.number}. Resume to try again.`;
  }
}

/** A parent's child delivery is not stored, so its Work item is unknown; no item was set done. */
export class FactoryCloseOutChildMissingError extends Schema.TaggedError<FactoryCloseOutChildMissingError>()(
  "FactoryCloseOutChildMissingError",
  { deliveryId: FactoryDeliveryId, childId: FactoryDeliveryId },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} cannot find its child delivery ${this.childId} to finish its item.`;
  }
}

/**
 * The item's source closes its items itself and has not closed this one: a SonarQube item is done
 * only once an analysis of the merged fix no longer finds its issues. Nothing was written.
 */
export class FactoryCloseOutAwaitingSourceError extends Schema.TaggedError<FactoryCloseOutAwaitingSourceError>()(
  "FactoryCloseOutAwaitingSourceError",
  { deliveryId: FactoryDeliveryId, itemId: Schema.String },
) {
  override get message(): string {
    return `Factory delivery ${this.deliveryId} is waiting for the source of item ${this.itemId} to close it; resume once it has.`;
  }
}

export type FactoryCloseOutItemsError =
  | FactoryCloseOutChildMissingError
  | FactoryCloseOutAwaitingSourceError
  | FactoryStoreError
  | WorkDomainError;

/**
 * How long a close-out waits for a source that closes its own items: it reads the item again
 * every `interval`, `checks` times, before it blocks for the owner to resume. An analysis of a
 * merge usually lands within minutes.
 */
export class FactoryCloseOutPatience extends Context.Reference<{
  readonly interval: Duration.Input;
  readonly checks: number;
}>("t3/fd/factory/FactoryPullRequest/FactoryCloseOutPatience", {
  defaultValue: () => ({ interval: "2 minutes", checks: 15 }),
}) {}

export type FactoryPullRequestWatchError =
  | FactoryPullRequestUnwatchableError
  | FactoryPullRequestThreadClosedError
  | Orchestrator.OrchestratorV2Error
  | CommandReceiptStore.CommandReceiptStoreV2Error
  | EventStore.EventStoreV2Error
  | PlatformError.PlatformError
  | ProjectService.ProjectOperationError;

/**
 * What `recover` found of a PR stage whose result a restart lost: nothing proves it published,
 * it published a pull request the records cannot name, or what it published, with its thread,
 * watch, the wakes since the first watch command and how it left `open` if it did.
 */
export type FactoryPullRequestRecovery =
  | { readonly type: "none" }
  | { readonly type: "unknown" }
  | {
      readonly type: "recovered";
      readonly pullRequest: FactoryOpenedPullRequest;
      readonly threadId: ThreadId;
      readonly watch: FactoryWatchState;
      readonly wakes: ReadonlyArray<FactoryWakeEvent>;
      readonly outcome?: FactoryPullRequestOutcome;
    };

export type FactoryPullRequestError =
  | FactoryPullRequestBasisMissingError
  | FactoryPullRequestMergeError
  | FactoryWorkspaceMergeRefusedError
  | FactoryWorkspaceMergeStoppedError
  | FactoryPullRequestConflictError
  | FactoryPullRequestBaseUnreadableError
  | FactoryPullRequestBaseMergeError
  | FactoryPullRequestPinError
  | FactoryPullRequestUnwatchableError
  | FactoryPullRequestUnapprovedError
  | FactoryPullRequestNotOpenedError
  | FactoryPullRequestCrossLinkError
  | FactoryPublicationRefusedError
  | FactoryReviewedExecutionRefusedError
  | FactoryParentBranchUnpublishedError
  | FactorySettings.FactorySettingsStorageError
  | FactoryPullRequestPublishedUnapprovedError
  | FactoryWorktreeMissingError
  | FactoryBranchReadError
  | FactoryHostServerError
  | FactoryEvidence.FactoryEvidenceError
  | FactoryStoreError
  | WorkDomainError
  | GitManagerServiceError;

/** A file of a workspace's repository, by its path from the workspace's project folder. */
const inRepository = (repository: string, file: string) =>
  repository === "" ? file : `${repository}/${file}`;

/**
 * What a merge came to: the host merged the pull request, or took the merge in (`merged` false),
 * or, asked to verify on its base first, Factory found the base `branch` moved to `base`, which the
 * approved commit does not hold and which merges into it cleanly, and asked the host for nothing.
 */
export type FactoryMergeResult =
  | { readonly type: "merged"; readonly merged: boolean }
  | ({ readonly type: "base_moved" } & FactoryBaseRefresh);

/**
 * The delivery's published pull request and the thread core's watch wakes (a parent's last
 * child's author thread). `publicationFailure`, safe to show, says why what the host saved is not
 * compliant: the pull request is still recorded, but the delivery blocks rather than watch it.
 */
interface FactoryPublishedPullRequest {
  readonly pullRequest: FactoryOpenedPullRequest;
  readonly threadId: ThreadId;
  readonly publicationFailure?: string;
}

/**
 * The PR stages' work: opens (or, in a follow-through round, pushes to) the delivery's pull
 * request via `create_pr`, watches it on its linked thread, and closes the delivery out once
 * merged. Every push first passes `evaluatePublication` and pushes the exact approved commit from a
 * clean tree; nothing here renames or rewrites. A child opens none.
 */
export class FactoryPullRequest extends Context.Service<
  FactoryPullRequest,
  {
    readonly open: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "open_pr" }>,
      /**
       * Stores what a workspace of several repositories' stage has done so far (see the
       * `pr.repositories` event) before it goes on; none for one repository.
       */
      record?: (
        repositories: FactoryRepositoryProgress,
      ) => Effect.Effect<unknown, FactoryStoreError>,
    ) => Effect.Effect<FactoryPublishedPullRequest, FactoryPullRequestError>;
    /**
     * Has core watch the pull request on `threadId` and reports the watch with the wakes since the
     * first watch command, for the worker to step. Starts one only when none is on and no untaken
     * wake ended one, so a watch core ended never restarts; command ids derive from the delivery
     * and effect, so a retry starts no second watch. None for a child.
     */
    readonly watch: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "open_pr" }>,
      pullRequest: FactoryOpenedPullRequest,
      threadId: ThreadId,
    ) => Effect.Effect<
      Option.Option<{
        readonly watch: FactoryWatchState;
        readonly wakes: ReadonlyArray<FactoryWakeEvent>;
      }>,
      FactoryPullRequestWatchError
    >;
    /**
     * Reads what a PR stage whose result a restart lost did, from its watch command's records (see
     * `FactoryPullRequestRecovery`): an accepted command proves it published and linked. The pull
     * request is found from the event that command committed (see `publishedLink`); a watch the
     * command kept is someone else's. Reads only.
     */
    readonly recover: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "open_pr" }>,
    ) => Effect.Effect<FactoryPullRequestRecovery, FactoryPullRequestWatchError>;
    /**
     * Ends Factory's watch (see `isFactorys`) for a cancel, only while core still sees that very
     * watch, so one the owner started stays. Reports it with where it ended and the wakes since,
     * for the worker to step. None when Factory holds no watch; fails only when it is still on and
     * could not be ended.
     */
    /**
     * How the delivery's open pull request left `open`, as its host holds it now. Core's sync stops
     * reading a settled thread's links, so this is how Factory hears of that merge. None while it
     * is open, or when it cannot be read.
     */
    readonly readOutcome: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
      threadId: ThreadId,
      /** One of a workspace's pull requests; the delivery's recorded one when absent. */
      pullRequest?: FactoryOpenedPullRequest,
    ) => Effect.Effect<FactoryPullRequestOutcome | undefined>;
    /**
     * Merges the open pull request only at the approved commit; `merged` is false when a merge
     * queue only took it in. With `verifiesOnBase`, a fetched base the approved commit does not
     * hold is reported moved, or fails as a conflict, instead of merged.
     */
    readonly merge: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
      options: { readonly verifiesOnBase: boolean },
    ) => Effect.Effect<FactoryMergeResult, FactoryPullRequestError>;
    /**
     * Merges each base tip the effect names into its approved commit with a merge commit under
     * that commit's committer, and returns the new head. Rewrites nothing: a merge that fails is
     * aborted, and in a workspace every repository is put back at its approved commit.
     */
    readonly refreshBase: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
      effect: Extract<FactoryEffect, { readonly type: "refresh_base" }>,
    ) => Effect.Effect<string, FactoryPullRequestError>;
    /**
     * The base branch the delivery's open pull request merges into, fetched now into its worktree,
     * with the paths a merge of its tip would leave conflicted, for a conflict round to resolve.
     * In a workspace, each open pull request's base that conflicts, or when none does each that
     * moved.
     */
    readonly readBase: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    ) => Effect.Effect<FactoryDeliveryBaseConflict, FactoryPullRequestError>;
    readonly release: (delivery: FactoryDeliveryStore.StoredFactoryDelivery) => Effect.Effect<
      Option.Option<{
        readonly threadId: ThreadId;
        readonly startedAt: string;
        readonly pullRequest: FactoryPullRequestKey;
        readonly at: number | null;
        readonly firstAt: number;
        readonly wakes: ReadonlyArray<FactoryWakeEvent>;
      }>,
      FactoryPullRequestWatchError
    >;
    /**
     * After the merge, sets a parent's child items then the delivery's own item done through Work.
     * Items the source (freshly read) already shows done are skipped, since Jira refuses done to
     * done; one it cannot read in full is never taken as done. A failed read or write fails it.
     */
    readonly closeOutItems: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    ) => Effect.Effect<void, FactoryCloseOutItemsError>;
    /**
     * Tells Work a cancelled delivery's item waits on the owner, so nothing delivers it again by
     * itself until they act, and moves the item back to `todo` when this delivery auto-started it
     * and it is still in progress. Never fails: a hold or move that could not be written is logged.
     */
    readonly holdCancelledItem: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    ) => Effect.Effect<void>;
    /**
     * Pushes the commits of an ended delivery's branch that its remote lacks, through the PR stage's
     * gate, never forced and without a pull request; for a cancelled workspace, in each repository
     * whose branch holds commits of its own. Not for a child, whose branch is its parent's,
     * nor a cancelled delivery unless the settings push one. Never fails: a refusal is logged.
     */
    readonly pushEnded: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    ) => Effect.Effect<void>;
    /**
     * Removes an ended delivery's worktree, never forced, as the cleanup settings say, when clean,
     * unused by threads, not the project's checkout, and its head is on a branch. A workspace goes
     * whole or stays, and nothing pushes it, so each head must be on its remote. Not for a child.
     * Never fails: what it keeps is logged with the repository and reason.
     */
    readonly removeEndedWorktree: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    ) => Effect.Effect<void>;
    /**
     * After the merge, ends the PR stage's watch (it counts as background work that keeps the
     * worktree), pushes the branch (see `pushEnded`) when it holds more than what merged, then
     * removes the worktree by `removeEndedWorktree`'s rule. Never fails.
     */
    readonly closeOutWorktree: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    ) => Effect.Effect<void>;
    /**
     * The head its host merged; null when its pull request did not merge, or that cannot be read.
     */
    readonly mergedHead: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    ) => Effect.Effect<string | null>;
    /**
     * `mergedHead` of each repository whose pull request merged: by the owner's checkout of it in
     * a workspace of several, by '' for a single repository. One that cannot be read is left out.
     */
    readonly mergedHeads: (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    ) => Effect.Effect<ReadonlyMap<string, string>>;
  }
>()("t3/fd/factory/FactoryPullRequest") {}

/** What a workspace's PR stage reports of its repositories as it goes. */
export type FactoryRepositoryProgress = Extract<
  FactoryEvent,
  { readonly type: "pr.repositories" }
>["repositories"];

/** Factory reads its delivery's item and writes nothing to Work under this actor. */
const itemReader = (deliveryId: FactoryDeliveryId): WorkActor => ({
  id: `factory:${deliveryId}`,
  grants: [AuthWorkReadScope],
  label: "Factory",
});

/** Factory sets its delivery's items done under this actor; it is not an agent's. */
const itemWriter = (deliveryId: FactoryDeliveryId): WorkActor => ({
  id: `factory:${deliveryId}`,
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "Factory",
});

/** The pull request a stacked action's result reports, when it has one Factory can record. */
// Work's errors carry their reason as `detail`.
const markDoneFailureText = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    if ("detail" in error && typeof error.detail === "string") return error.detail;
    if ("message" in error && typeof error.message === "string" && error.message.length > 0) {
      return error.message;
    }
  }
  return "The request failed.";
};

const openedPullRequest = ({ pr }: GitRunStackedActionResult) =>
  (pr.status === "created" || pr.status === "opened_existing") &&
  pr.number !== undefined &&
  pr.url !== undefined &&
  pr.url.length > 0 &&
  pr.headBranch !== undefined
    ? ({ number: pr.number, url: pr.url, headBranch: pr.headBranch } as const)
    : undefined;

/**
 * A delivery's last receipt and the review accepted in its current round, when that receipt passed
 * and that review does not block; record checked that it judged the receipt's commit.
 */
const passingEvidence = (state: FactoryDeliveryState) => {
  const receipt = state.receipts.at(-1);
  const review = acceptedReview(state);
  return receipt === undefined ||
    receiptFailed(receipt) ||
    review === undefined ||
    review.summary.blocking
    ? undefined
    : ({
        receipt,
        review: { round: review.round, summary: review.summary, left: leftCriteria(state) },
      } satisfies FactoryPullRequestEvidence);
};

/**
 * Whether the watch that started at `startedAt` on the pull request is Factory's: one its watch
 * commands started (see `watchCommands`), or the one the delivery holds, judged so when those
 * commands' events were read, which compaction may since have dropped.
 */
const isFactorys = (
  state: FactoryDeliveryState,
  started: ReadonlyArray<{ readonly startedAt: string; readonly link: ThreadPullRequestLink }>,
  pullRequest: FactoryPullRequestKey,
  startedAt: string | null,
) =>
  startedAt !== null &&
  (startedAt === state.followThrough?.watchStartedAt ||
    started.some(
      (watch) =>
        watch.startedAt === startedAt &&
        watch.link.number === pullRequest.number &&
        watch.link.url === pullRequest.url,
    ));

/** The watch command a PR stage's effect sends; derived, so its record can be found again. */
const watchCommandId = (deliveryId: FactoryDeliveryId, effectId: number, position?: number) =>
  CommandId.make(
    `factory-pr-watch:${deliveryId}:${effectId}${position === undefined ? "" : `:${position}`}`,
  );

/** The command a PR stage's effect reopens a settled thread with; derived, like `watchCommandId`. */
const unsettleCommandId = (deliveryId: FactoryDeliveryId, effectId: number) =>
  CommandId.make(`factory-pr-unsettle:${deliveryId}:${effectId}`);

/** The command a PR stage's effect links its pull request with; derived, like `watchCommandId`. */
const linkCommandId = (deliveryId: FactoryDeliveryId, effectId: number) =>
  CommandId.make(`factory-pr-link:${deliveryId}:${effectId}`);

const make = Effect.gen(function* () {
  const gitWorkflow = yield* GitWorkflow.GitWorkflowService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const events = yield* EventStore.EventStoreV2;
  const crypto = yield* SecureRandom.SecureRandom;
  const projectService = yield* ProjectService.ProjectService;
  const identities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const pullRequestDetails = yield* PullRequestService.PullRequestService;
  const work = yield* WorkService.WorkService;
  const settings = yield* FactorySettings.FactorySettings;
  const patience = yield* FactoryCloseOutPatience;
  const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
  const tasks = yield* FactoryTaskStore.FactoryTaskStore;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const path = yield* Path.Path;
  const context = yield* Effect.context<
    | FileSystem.FileSystem
    | Path.Path
    | ProjectionStore.ProjectionStoreV2
    | ProjectStore.ProjectStoreV2
    | GitVcsDriver.GitVcsDriver
    | Orchestrator.OrchestratorV2
    | ProjectService.ProjectService
    | RepositoryIdentityResolver.RepositoryIdentityResolver
    | FactoryEvidence.FactoryEvidence
  >();
  // Where a parent's pull request opens: the host the project's checkout names, if any is set up.
  const hosts = yield* Effect.serviceOption(
    SourceControlProviderRegistry.SourceControlProviderRegistry,
  );
  const checkoutsOf = yield* makeDeliveryCheckouts;
  const taskFolders = Option.getOrUndefined(yield* Effect.serviceOption(TaskFolders.TaskFolders));

  /** A single item's approved task and what its approval rests on. */
  const basisOf = Effect.fn("FactoryPullRequest.basis")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
  ) {
    const { deliveryId, state } = delivery;
    const evidence = passingEvidence(state);
    const stored = yield* tasks.listByDelivery(deliveryId);
    const [task] = stored;
    if (
      state.kind !== "single" ||
      state.worktreePath === null ||
      state.threads.author === undefined ||
      evidence === undefined ||
      task === undefined ||
      stored.length > 1 ||
      task.lastReviewedSha !== evidence.receipt.headSha
    ) {
      return yield* new FactoryPullRequestBasisMissingError({ deliveryId });
    }
    return {
      type: "single" as const,
      worktreePath: state.worktreePath,
      author: state.threads.author,
      approvedSha: task.lastReviewedSha,
      task: { title: task.plan?.title, ...evidence },
    };
  });

  /**
   * A parent's approved branch and what its approval rests on: its `approval.json` for the commit
   * its last receipt verified and its integrate review passed, and each child, in plan order,
   * approved for the commit its own last receipt verified and its review passed.
   */
  const parentBasisOf = Effect.fn("FactoryPullRequest.parentBasis")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
  ) {
    const { deliveryId, state } = delivery;
    const missing = new FactoryPullRequestBasisMissingError({ deliveryId });
    const branch = passingEvidence(state);
    if (state.worktreePath === null || branch === undefined || state.children.length === 0) {
      return yield* missing;
    }
    const approval = Option.getOrUndefined(
      yield* readBranchApproval(deliveryId).pipe(Effect.provideContext(context)),
    );
    if (approval?.headSha !== branch.receipt.headSha || approval.tree !== branch.receipt.tree) {
      return yield* missing;
    }
    const stored = yield* tasks.listByDelivery(deliveryId);
    const children = yield* Effect.forEach(state.children, (childId) =>
      Effect.gen(function* () {
        const child = Option.getOrUndefined(yield* deliveries.get(childId));
        const task = taskOfChild(deliveryId, stored, childId);
        const evidence = child === undefined ? undefined : passingEvidence(child.state);
        if (
          child?.parentId !== deliveryId ||
          child.state.status !== "approved" ||
          evidence === undefined ||
          task === undefined ||
          task.childItemId === null ||
          task.lastReviewedSha !== evidence.receipt.headSha
        ) {
          return yield* missing;
        }
        const ref: WorkItemRef = { sourceId: delivery.itemRef.sourceId, itemId: task.childItemId };
        return { ref, author: child.state.threads.author, ...evidence };
      }),
    );
    const author = children.at(-1)?.author;
    if (author === undefined) return yield* missing;
    return {
      type: "parent" as const,
      worktreePath: state.worktreePath,
      author,
      approvedSha: approval.headSha,
      branch,
      children,
    };
  });

  /**
   * The commit the branch's upstream holds: every stacked action that opens a pull request leaves
   * the branch tracking the ref it published, and pushing updates that tracking ref. Null when the
   * branch tracks nothing.
   */
  const publishedCommit = (worktreePath: string) =>
    git
      .execute({
        operation: "FactoryPullRequest.published",
        cwd: worktreePath,
        args: ["rev-parse", "--verify", "--quiet", "@{upstream}^{commit}"],
        allowNonZeroExit: true,
        timeoutMs: 30_000,
      })
      .pipe(
        Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)),
        Effect.catchTags({
          GitCommandError: (cause) =>
            Effect.fail(
              new FactoryBranchReadError({ operation: "upstream", path: worktreePath, cause }),
            ),
        }),
      );

  /**
   * Fails unless the worktree holds the approved commit on a clean tree. Record checked it, but a
   * commit or edit could land since, so this is read last, right before an action that publishes.
   */
  const requireApproved = Effect.fn("FactoryPullRequest.requireApproved")(function* (
    deliveryId: FactoryDeliveryId,
    basis: { readonly worktreePath: string; readonly approvedSha: string },
    repository?: string,
  ) {
    const current = yield* readWorktreeState(basis.worktreePath).pipe(
      Effect.provideContext(context),
    );
    if (current.headSha !== basis.approvedSha || !current.clean) {
      return yield* new FactoryPullRequestUnapprovedError({
        deliveryId,
        approvedSha: basis.approvedSha,
        headSha: current.headSha,
        clean: current.clean,
        ...(repository === undefined ? {} : { repository }),
      });
    }
  });

  /** Fails unless the branch's upstream holds the approved commit after the action. */
  const requirePublished = Effect.fn("FactoryPullRequest.requirePublished")(function* (
    deliveryId: FactoryDeliveryId,
    basis: { readonly worktreePath: string; readonly approvedSha: string },
  ) {
    const publishedSha = yield* publishedCommit(basis.worktreePath);
    if (publishedSha !== basis.approvedSha) {
      return yield* new FactoryPullRequestPublishedUnapprovedError({
        deliveryId,
        approvedSha: basis.approvedSha,
        publishedSha,
      });
    }
  });

  /**
   * The branch, its push target, and, read now by commit id, the delivery's commits up to the
   * approved one plus every other commit the push would newly publish. The gate reads both sets:
   * the range alone misses an unpushed base, the outgoing alone skips already-pushed own commits.
   */
  const publicationFacts = Effect.fn("FactoryPullRequest.publicationFacts")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    basis: {
      readonly worktreePath: string;
      readonly approvedSha: string;
      /** A workspace repository's own; the delivery's when absent. */
      readonly baseline?: string | null;
      /** Its submodules the delivery publishes first, by path here, with their commits. */
      readonly publishing?: ReadonlyMap<string, string>;
    },
  ) {
    const { deliveryId, state } = delivery;
    const baseline = basis.baseline === undefined ? state.baseline : basis.baseline;
    if (baseline === null) {
      return yield* new FactoryPublicationRefusedError({
        deliveryId,
        branch: state.branch,
        problems: [{ target: "commits", rule: "baseline_missing" }],
      });
    }
    const facts = yield* readBranchFacts({
      worktreePath: basis.worktreePath,
      baselineSha: baseline,
      headSha: basis.approvedSha,
    }).pipe(Effect.provideContext(context));
    const target = yield* readPushTarget({
      worktreePath: basis.worktreePath,
      branch: state.branch,
    }).pipe(Effect.provideContext(context));
    const outgoing =
      target === null
        ? null
        : yield* readOutgoingCommits({
            worktreePath: basis.worktreePath,
            target,
            headSha: basis.approvedSha,
          }).pipe(Effect.provideContext(context));
    const own = new Set(facts.commits.map(({ sha }) => sha));
    const submodules = yield* readSubmoduleCommits({
      worktreePath: basis.worktreePath,
      baselineSha: baseline,
      headSha: basis.approvedSha,
      ...(basis.publishing === undefined ? {} : { publishing: basis.publishing }),
    }).pipe(Effect.provideContext(context));
    return {
      ...facts,
      submodules,
      target,
      outgoing,
      ancestry: outgoing === null ? null : outgoing.filter(({ sha }) => !own.has(sha)),
    };
  });

  /**
   * The remote branch and push URLs the gate judged, which the action's push is bound to: it goes to
   * those URLs alone, so a remote, upstream, push URL or URL rewrite changed after the gate cannot
   * send it elsewhere. The gate refuses a push that names none, as a destination it cannot read.
   */
  const checkedTarget = (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    facts: { readonly target: GitVcsDriver.GitCheckedPushTarget | null },
  ) =>
    facts.target === null
      ? Effect.fail(
          new FactoryPublicationRefusedError({
            deliveryId: delivery.deliveryId,
            branch: delivery.state.branch,
            problems: [{ target: "destination", rule: "unreadable" }],
          }),
        )
      : Effect.succeed(facts.target);

  /**
   * Maps a push that would leave the target the gate judged, or a Git that cannot be held to its
   * URLs, to a gate-style refusal with fixed, showable text. Any other Git failure stays one whose
   * text is never shown.
   */
  const refusedOffTarget = <A, R>(
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    action: Effect.Effect<A, GitManagerServiceError, R>,
  ) =>
    action.pipe(
      Effect.catchTags({
        GitCommandError: (error) => {
          const rule =
            error.reason === "push_target_changed"
              ? "changed"
              : error.reason === "push_target_unpinnable"
                ? "unpinnable"
                : null;
          return Effect.fail(
            rule === null
              ? error
              : new FactoryPublicationRefusedError({
                  deliveryId: delivery.deliveryId,
                  branch: delivery.state.branch,
                  problems: [{ target: "destination", rule }],
                }),
          );
        },
      }),
    );

  /** Fails unless the gate found nothing wrong. */
  const requirePublishable = (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    problems: ReadonlyArray<FactoryPublicationProblem>,
  ) =>
    problems.length === 0
      ? Effect.void
      : Effect.fail(
          new FactoryPublicationRefusedError({
            deliveryId: delivery.deliveryId,
            branch: delivery.state.branch,
            problems,
          }),
        );

  const unreadAsNull = (cause: Cause.Cause<unknown>) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning("factory could not read a saved pull request", cause).pipe(
          Effect.as(null),
        );

  /** One read of the pull request as its host holds it now, past the client's cache. */
  const readSavedOnce = Effect.fn("FactoryPullRequest.readSavedOnce")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    pullRequest: FactoryOpenedPullRequest,
    threadId: ThreadId,
    cwd?: string,
  ) {
    const key = yield* pullRequestKey(threadId, pullRequest, cwd);
    if (key === null) return null;
    const reference = {
      projectId: delivery.projectId,
      host: key.host,
      repository: key.repository,
      number: pullRequest.number,
    };
    yield* pullRequestDetails.invalidate({ reference });
    return yield* pullRequestDetails.detail(reference);
  });

  /**
   * The pull request as its host holds it now, read again after a server error or silence as
   * opening it is. Null when it cannot be read, whatever the reason: a host Factory cannot read, or
   * a pull request that cannot be named, has not been shown to comply.
   */
  const readSaved = Effect.fn("FactoryPullRequest.readSaved")(
    (
      delivery: FactoryDeliveryStore.StoredFactoryDelivery,
      pullRequest: FactoryOpenedPullRequest,
      threadId: ThreadId,
      cwd?: string,
    ) => retryingHostRequest(readSavedOnce(delivery, pullRequest, threadId, cwd)),
    Effect.catchCause(unreadAsNull),
  );

  /**
   * Runs `createPr` and reports the pull request it opened, and whether Factory sent it rather than
   * found it open. When the host created it but core's lookup of its number failed or found nothing
   * yet, it is asked again, and `create_pr` returns the pull request now open on the branch; a
   * second ask that fails leaves the first answer, which fails as not opened.
   */
  const createdBy = Effect.fn("FactoryPullRequest.createdBy")(function* <E>(
    deliveryId: FactoryDeliveryId,
    createPr: Effect.Effect<GitRunStackedActionResult, E>,
  ) {
    const first = yield* createPr;
    const sentByFactory = first.pr.status === "created";
    const result =
      sentByFactory && openedPullRequest(first) === undefined
        ? yield* createPr.pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "factory could not look up the pull request it created",
                    cause,
                  ).pipe(Effect.as(first)),
            ),
          )
        : first;
    const opened = openedPullRequest(result);
    if (opened === undefined) {
      return yield* new FactoryPullRequestNotOpenedError({ deliveryId, status: result.pr.status });
    }
    return { result, opened, sentByFactory };
  });

  /** The commit the checkout's upstream names now; null when it has none or it cannot be read. */
  const upstreamOf = (worktreePath: string) =>
    git
      .execute({
        operation: "FactoryPullRequest.upstream",
        cwd: worktreePath,
        args: ["rev-parse", "--verify", "--quiet", "@{upstream}"],
        allowNonZeroExit: true,
        timeoutMs: 30_000,
      })
      .pipe(
        Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout.trim() : null)),
        Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
      );

  /**
   * A child's pull request in each repository targets its parent's branch there. A repository
   * that started from another base, as one does where the branch did not exist yet, has it made
   * and pushed now, from where an item with no parent starts, and its branch's recorded base and
   * stored `baseRef` moved onto it; only `repositories`, those this child changed, are touched.
   */
  const onParentBranches = Effect.fn("FactoryPullRequest.onParentBranches")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    item: ParentChainItem,
    repositories: ReadonlyArray<{
      readonly path: string;
      readonly name: string;
      readonly repository: string;
      readonly position: number;
    }>,
    report: (progress: FactoryRepositoryProgress) => Effect.Effect<void, FactoryStoreError>,
  ) {
    if (repositories.length === 0 || !item.parent) return;
    const { deliveryId, projectId, state } = delivery;
    const reader = itemReader(deliveryId);
    const read = (ref: WorkItemRef) => work.getItem(reader, { ref });
    const { branches } = yield* settings.get(projectId);
    const parent = yield* read({ sourceId: delivery.itemRef.sourceId, itemId: item.parent });
    const parentBranch = parentBranchName(branches.parentBranchPattern, parent);
    const moved: Array<FactoryRepositoryProgress[number]> = [];
    for (const repository of repositories) {
      const unpublished = (
        detail: Pick<FactoryParentBranchUnpublishedError, "reason" | "parent" | "branch"> & {
          readonly remote?: string | undefined;
        },
      ) =>
        new FactoryParentBranchUnpublishedError({
          deliveryId,
          repository: repository.name,
          reason: detail.reason,
          parent: detail.parent,
          branch: detail.branch,
          ...(detail.remote === undefined ? {} : { remote: detail.remote }),
        });
      const base = yield* itemWorkBaseRef({
        cwd: repository.repository,
        branches,
        item,
        read,
      }).pipe(
        withHosts,
        Effect.provideService(GitVcsDriver.GitVcsDriver, git),
        Effect.catchTags({
          ParentBranchError: (error) => Effect.fail(unpublished(error)),
          ProjectStartBaseError: () =>
            Effect.fail(
              unpublished({ reason: "start_base", parent: parent.key, branch: parentBranch }),
            ),
        }),
      );
      if (base === state.repositories?.[repository.position]?.baseRef) continue;
      // Read by core's `create_pr` for the pull request's base, as a new worktree's branch records it.
      const record = (key: string, value: string) =>
        git
          .execute({
            operation: "FactoryPullRequest.parentBase",
            cwd: repository.path,
            args: ["config", `branch.${state.branch}.${key}`, value],
            allowNonZeroExit: true,
            timeoutMs: 30_000,
          })
          .pipe(
            Effect.catchTags({ GitCommandError: () => Effect.succeed({ exitCode: 1 }) }),
            Effect.flatMap(({ exitCode }) =>
              exitCode === 0
                ? Effect.void
                : Effect.fail(
                    unpublished({
                      reason: "create_failed",
                      parent: parent.key,
                      branch: parentBranch,
                    }),
                  ),
            ),
          );
      yield* record("t3-merge-base", branchOfRef(base));
      yield* record("t3-merge-base-ref", base);
      moved.push({ path: repository.repository, name: repository.name, baseRef: base });
    }
    if (moved.length > 0) yield* report(moved);
  });

  const withHosts = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Option.isSome(hosts)
      ? Effect.provideService(
          effect,
          SourceControlProviderRegistry.SourceControlProviderRegistry,
          hosts.value,
        )
      : effect;

  /**
   * One open pull request in each repository a workspace's commits changed, gated before any push
   * and recorded as each opens; a round pushes those whose branch lacks the approved commit, and
   * opens one where none is open yet. A merged one is left alone. Each body lists the others.
   */
  const openWorkspace = Effect.fn("FactoryPullRequest.openWorkspace")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    effect: Extract<FactoryEffect, { readonly type: "open_pr" }>,
    basis: Effect.Success<ReturnType<typeof basisOf>>,
    record:
      | ((repositories: FactoryRepositoryProgress) => Effect.Effect<unknown, FactoryStoreError>)
      | undefined,
  ) {
    const { deliveryId, projectId, state } = delivery;
    const missing = new FactoryPullRequestBasisMissingError({ deliveryId });
    const checkouts = yield* checkoutsOf(state);
    const stored = state.repositories ?? [];
    if (checkouts === null) return yield* missing;
    const { receipt } = basis.task;
    // A submodule comes after every repository (see `makeDeliveryCheckouts`), recorded by name.
    const repositories = yield* Effect.forEach(checkouts, (checkout, position) => {
      const approvedSha = receipt.repositories?.find(({ path }) => path === checkout.name)?.headSha;
      if (checkout.submoduleOf !== undefined) {
        const recorded = state.submodules?.find(({ name }) => name === checkout.name)?.pullRequest;
        return approvedSha === undefined || checkout.baseline === null
          ? Effect.fail(missing)
          : Effect.succeed({
              ...checkout,
              position,
              repository: checkout.path,
              recorded: recorded?.outcome === "closed" ? undefined : recorded,
              approvedSha,
            });
      }
      const repository = stored[position];
      return repository === undefined || approvedSha === undefined
        ? Effect.fail(missing)
        : Effect.succeed({
            ...checkout,
            position,
            repository: repository.path,
            recorded:
              repository.pullRequest?.outcome === "closed" ? undefined : repository.pullRequest,
            approvedSha,
          });
    });
    const report = (progress: FactoryRepositoryProgress) =>
      record === undefined ? Effect.void : Effect.asVoid(record(progress));
    yield* report(
      repositories.flatMap(({ repository, name, submoduleOf }) =>
        submoduleOf === undefined ? [{ path: repository, name }] : [],
      ),
    );
    // A submodule is published only with work of the delivery its remote lacks; one at its pin,
    // or moved to a commit its remote holds, is left as it is.
    const changed = yield* Effect.filter(repositories, (repository) => {
      if (repository.recorded?.outcome === "merged") return Effect.succeed(false);
      if (repository.baseline === repository.approvedSha) return Effect.succeed(false);
      if (repository.submoduleOf === undefined || repository.recorded !== undefined) {
        return Effect.succeed(true);
      }
      return readSubmoduleWork({
        worktreePath: repository.path,
        baselineSha: repository.baseline ?? "",
        branch: state.branch,
        headSha: repository.approvedSha,
      }).pipe(Effect.provideContext(context));
    });
    if (changed.length === 0) return yield* missing;
    // A review lists the project's repositories only, so where a submodule publishes was never
    // reviewed: a reviewed delivery publishes nothing once it changed one.
    const unreviewed =
      state.reviewedExecution === undefined
        ? undefined
        : changed.find(({ submoduleOf }) => submoduleOf !== undefined);
    if (unreviewed !== undefined) {
      return yield* new FactoryReviewedExecutionRefusedError({
        reason: "submodule",
        repository: unreviewed.name,
      });
    }
    // What each repository's published submodules hold, by their paths in it: its pins to them
    // are published by them first, not judged as commits made only here.
    const publishingIn = (owner: string) =>
      new Map(
        changed.flatMap(({ name, submoduleOf, approvedSha }) =>
          submoduleOf !== owner
            ? []
            : [[owner === "" ? name : name.slice(owner.length + 1), approvedSha] as const],
        ),
      );
    // Each submodule before the repository that pins it, so no pin published names a commit its
    // remote lacks.
    const depth = (name: string): number => {
      const owner = changed.find((each) => each.name === name)?.submoduleOf;
      return owner === undefined ? 0 : 1 + depth(owner);
    };
    const named =
      (name: string) =>
      <A, E, R>(action: Effect.Effect<A, E | FactoryPublicationRefusedError, R>) =>
        action.pipe(
          Effect.catchIf(isFactoryPublicationRefusedError, (refused) =>
            Effect.fail(
              new FactoryPublicationRefusedError({
                deliveryId: refused.deliveryId,
                branch: refused.branch,
                problems: refused.problems,
                repository: name,
              }),
            ),
          ),
        );

    const item = yield* work.getItem(itemReader(deliveryId), { ref: delivery.itemRef });
    const expectedBranch = state.branch;
    // A submodule is no repository the delivery started, so its pull request keeps its own base.
    if (item.parent) {
      yield* onParentBranches(
        delivery,
        item,
        changed.filter(
          ({ recorded, submoduleOf }) => recorded === undefined && submoduleOf === undefined,
        ),
        report,
      );
    }
    const prBody = renderPullRequestBody({
      item,
      tasks: [{ ...basis.task, title: basis.task.title ?? item.title }],
    });
    const missingCriteria = missingPullRequestCriteria(prBody, [basis.task]);
    // Every one still to publish is judged before any is pushed.
    const pending = yield* Effect.forEach(
      changed.filter(({ recorded }) => recorded === undefined),
      (repository) =>
        Effect.gen(function* () {
          const facts = yield* publicationFacts(delivery, {
            worktreePath: repository.path,
            approvedSha: repository.approvedSha,
            baseline: repository.baseline,
            publishing: publishingIn(repository.name),
          });
          const prTitle = renderPullRequestTitle(item, facts.commits);
          yield* requirePublishable(delivery, [
            // A submodule's own remote: without one there is nowhere to publish its commit.
            ...(repository.submoduleOf !== undefined && facts.target === null
              ? [
                  {
                    target: "submodule" as const,
                    rule: "no_remote" as const,
                    path: repository.name,
                  },
                ]
              : []),
            ...evaluatePublication({
              facts,
              expectedBranch,
              text: { title: prTitle, body: prBody, key: item.key },
            }),
            ...missingCriteria.map((criterion) => ({
              target: "body" as const,
              rule: "criterion_missing" as const,
              criterion,
            })),
          ]);
          return { ...repository, prTitle, target: yield* checkedTarget(delivery, facts) };
        }).pipe(named(repository.name)),
    );
    // Those already open whose branch lacks the approved commit, judged as a single item's round
    // judges its push, before any push.
    const moved = yield* Effect.forEach(
      changed.filter(({ recorded }) => recorded !== undefined),
      (repository) =>
        Effect.gen(function* () {
          if ((yield* upstreamOf(repository.path)) === repository.approvedSha) return [];
          const facts = yield* publicationFacts(delivery, {
            worktreePath: repository.path,
            approvedSha: repository.approvedSha,
            baseline: repository.baseline,
            publishing: publishingIn(repository.name),
          });
          yield* requirePublishable(delivery, evaluatePublication({ facts, expectedBranch }));
          return [{ ...repository, target: yield* checkedTarget(delivery, facts) }];
        }).pipe(named(repository.name)),
    ).pipe(Effect.map((each) => each.flat()));
    yield* Effect.forEach(
      [...pending, ...moved],
      ({ path, approvedSha, name }) =>
        requireApproved(deliveryId, { worktreePath: path, approvedSha }, name),
      { discard: true },
    );
    const sent = new Map<number, { readonly title: string; readonly body: string }>();
    const opened = new Map<number, FactoryOpenedPullRequest>();
    const pushTo = Effect.fnUntraced(function* (repository: (typeof moved)[number]) {
      const actionId = `factory-pr:${deliveryId}:${effect.id}:${repository.position}`;
      yield* refusedOffTarget(
        delivery,
        gitWorkflow.runStackedAction(
          {
            actionId,
            cwd: repository.path,
            action: "push",
            threadId: basis.author,
            projectId,
            expectedHeadSha: repository.approvedSha,
          },
          { actionId, expectedPushTarget: repository.target },
        ),
      ).pipe(named(repository.name));
      yield* requirePublished(deliveryId, {
        worktreePath: repository.path,
        approvedSha: repository.approvedSha,
      });
    });
    const createIn = Effect.fnUntraced(function* (repository: (typeof pending)[number]) {
      const actionId = `factory-pr:${deliveryId}:${effect.id}:${repository.position}`;
      const createPr = retryingHostFailures(
        refusedOffTarget(
          delivery,
          gitWorkflow.runStackedAction(
            {
              actionId,
              cwd: repository.path,
              action: "create_pr",
              threadId: basis.author,
              projectId,
              prTitle: repository.prTitle,
              prBody,
              expectedHeadSha: repository.approvedSha,
            },
            { actionId, expectedPushTarget: repository.target },
          ),
        ),
      ).pipe(named(repository.name));
      const created = yield* createdBy(deliveryId, createPr);
      yield* linkCreatedPullRequest({
        threadId: basis.author,
        cwd: repository.path,
        result: created.result,
        commandId: Effect.succeed(
          CommandId.make(`${linkCommandId(deliveryId, effect.id)}:${repository.position}`),
        ),
      }).pipe(Effect.provideContext(context));
      yield* requirePublished(deliveryId, {
        worktreePath: repository.path,
        approvedSha: repository.approvedSha,
      });
      yield* report([
        {
          path: repository.repository,
          name: repository.name,
          pullRequest: created.opened,
          ...(repository.submoduleOf === undefined
            ? {}
            : {
                submoduleOf: repository.submoduleOf,
                ...(created.result.pr.baseBranch === undefined
                  ? {}
                  : { baseBranch: created.result.pr.baseBranch }),
              }),
        },
      ]);
      opened.set(repository.position, created.opened);
      if (created.sentByFactory) {
        sent.set(repository.position, { title: repository.prTitle, body: prBody });
      }
    });
    const actions = [
      ...moved.map((repository) => ({ type: "push" as const, repository })),
      ...pending.map((repository) => ({ type: "create" as const, repository })),
    ].toSorted((a, b) => depth(b.repository.name) - depth(a.repository.name));
    for (const action of actions) {
      if (action.type === "create") yield* createIn(action.repository);
      else yield* pushTo(action.repository);
    }

    // What each host saved, as for one repository; a problem blocks before any body is rewritten.
    const published = yield* Effect.forEach(changed, (repository) =>
      Effect.gen(function* () {
        const pullRequest = repository.recorded ?? opened.get(repository.position);
        if (pullRequest === undefined) return yield* missing;
        const target = yield* readPushTarget({
          worktreePath: repository.path,
          branch: expectedBranch,
        }).pipe(Effect.provideContext(context));
        const saved = yield* readSaved(delivery, pullRequest, basis.author, repository.path);
        const written = sent.get(repository.position);
        const problems: ReadonlyArray<FactoryPublicationProblem> =
          saved === null
            ? [{ target: "saved_pull_request", rule: "unreadable" }]
            : evaluateSavedPullRequest({
                saved,
                expectedHead: target?.branch ?? expectedBranch,
                key: item.key,
                ...(written === undefined ? {} : { sent: written }),
              });
        return { ...repository, pullRequest, saved, problems };
      }),
    );
    const [first] = published;
    if (first === undefined) return yield* missing;
    const failing = published.filter(({ problems }) => problems.length > 0);
    if (failing.length > 0) {
      const each = failing.map(
        ({ name, pullRequest, problems }) =>
          `Factory opened pull request #${pullRequest.number} in repository ${name}, but ${describeProblems(problems, expectedBranch)}.`,
      );
      return {
        pullRequest: first.pullRequest,
        threadId: basis.author,
        publicationFailure: `${each.join(" ")} ${nextAction(failing.flatMap(({ problems }) => problems))}`,
      };
    }

    if (published.length > 1) {
      for (const repository of published) {
        const { number } = repository.pullRequest;
        const body = repository.saved?.body ?? "";
        const linked = withLinkedPullRequests(
          body,
          published
            .filter((other) => other !== repository)
            .map(({ name, pullRequest }) => ({ name, url: pullRequest.url })),
        );
        if (linked === body) continue;
        yield* Effect.gen(function* () {
          const key = yield* pullRequestKey(basis.author, repository.pullRequest, repository.path);
          if (key === null) return yield* Effect.fail(null);
          yield* retryingHostRequest(
            pullRequestDetails.update({
              projectId,
              host: key.host,
              repository: key.repository,
              number,
              body: linked,
            }),
          );
        }).pipe(
          Effect.mapError(
            (cause) =>
              new FactoryPullRequestCrossLinkError({
                deliveryId,
                number,
                ...(cause === null ? {} : { cause }),
              }),
          ),
        );
      }
    }
    return { pullRequest: first.pullRequest, threadId: basis.author };
  });

  const open: FactoryPullRequest["Service"]["open"] = Effect.fn("FactoryPullRequest.open")(
    function* (delivery, effect, record) {
      const { deliveryId, projectId, state } = delivery;
      const reader = itemReader(deliveryId);
      const basis =
        state.kind === "parent" ? yield* parentBasisOf(delivery) : yield* basisOf(delivery);
      if (basis.type === "single" && state.repositories !== undefined) {
        return yield* openWorkspace(delivery, effect, basis, record);
      }
      // Derived from the effect, so progress and the thread link name this attempt.
      const actionId = `factory-pr:${deliveryId}:${effect.id}`;
      const expectedBranch = state.branch;

      // A follow-through round only pushes the approved commit by id: asking for a pull request
      // again could open a second one if the first merged before core's sync stored it. The gate
      // judges the host's saved pull request, its head held to the push target. Local checks run
      // before the slow tracker and host reads, then again after them.
      const recorded = state.pullRequest;
      if (recorded !== null && recorded.outcome === undefined) {
        const requireLocal = publicationFacts(delivery, basis).pipe(
          Effect.tap((facts) =>
            requirePublishable(delivery, evaluatePublication({ facts, expectedBranch })),
          ),
          Effect.flatMap((facts) => checkedTarget(delivery, facts)),
        );
        yield* requireLocal;
        const { key } = yield* work.getItem(reader, { ref: delivery.itemRef });
        const saved = yield* readSaved(delivery, recorded, basis.author);
        const target = yield* requireLocal;
        yield* requirePublishable(
          delivery,
          saved === null
            ? [{ target: "saved_pull_request", rule: "unreadable" }]
            : evaluateSavedPullRequest({ saved, expectedHead: target.branch, key }),
        );
        yield* requireApproved(deliveryId, basis);
        yield* refusedOffTarget(
          delivery,
          gitWorkflow.runStackedAction(
            {
              actionId,
              cwd: basis.worktreePath,
              action: "push",
              threadId: basis.author,
              projectId,
              expectedHeadSha: basis.approvedSha,
            },
            { actionId, expectedPushTarget: target },
          ),
        );
        yield* requirePublished(deliveryId, basis);
        return {
          pullRequest: {
            number: recorded.number,
            url: recorded.url,
            headBranch: recorded.headBranch,
          },
          threadId: basis.author,
        };
      }

      const item = yield* work.getItem(reader, { ref: delivery.itemRef });
      // Each child as its item reads now, under its key, as the parent's title is.
      const children =
        basis.type === "parent"
          ? yield* Effect.forEach(basis.children, ({ ref, receipt, review }) =>
              work.getItem(reader, { ref }).pipe(
                Effect.map((child) => ({
                  title: `${child.key}: ${child.title}`,
                  receipt,
                  review,
                })),
              ),
            )
          : [];
      // After the item reads, which can take long: these are what the action publishes.
      const facts = yield* publicationFacts(delivery, basis);
      const prTitle = renderPullRequestTitle(item, facts.commits);
      const prBody =
        basis.type === "single"
          ? renderPullRequestBody({
              item,
              tasks: [{ ...basis.task, title: basis.task.title ?? item.title }],
            })
          : renderPullRequestBody({ item, branch: basis.branch, tasks: children });
      // The criteria review left to the pull request are checked here, against the body written.
      const missingCriteria = missingPullRequestCriteria(
        prBody,
        basis.type === "single" ? [basis.task] : [basis.branch, ...children],
      );
      yield* requirePublishable(delivery, [
        ...evaluatePublication({
          facts,
          expectedBranch,
          text: { title: prTitle, body: prBody, key: item.key },
        }),
        ...missingCriteria.map((criterion) => ({
          target: "body" as const,
          rule: "criterion_missing" as const,
          criterion,
        })),
      ]);
      const target = yield* checkedTarget(delivery, facts);

      // Read last, so an action that would fail on a moved HEAD never starts.
      yield* requireApproved(deliveryId, basis);

      // A host's server error or dropped request is tried again; `create_pr` takes a pull request
      // already open for the branch first, so one the host did open is not asked for twice.
      const createPr = retryingHostFailures(
        refusedOffTarget(
          delivery,
          gitWorkflow.runStackedAction(
            {
              actionId,
              cwd: basis.worktreePath,
              action: "create_pr",
              threadId: basis.author,
              projectId,
              prTitle,
              prBody,
              // Pushed by its id, whatever HEAD becomes while the action runs.
              expectedHeadSha: basis.approvedSha,
            },
            // And only to the remote branch and URLs the gate judged.
            { actionId, expectedPushTarget: target },
          ),
        ),
      );
      const { result, opened, sentByFactory } = yield* createdBy(deliveryId, createPr);
      // As the stacked action's RPC does for its caller's thread; a link that cannot be made is
      // logged and dropped. The pull request is open either way, and linked even if it were to
      // hold another commit, so the owner finds it.
      yield* linkCreatedPullRequest({
        threadId: basis.author,
        cwd: basis.worktreePath,
        result,
        commandId: Effect.succeed(linkCommandId(deliveryId, effect.id)),
      }).pipe(Effect.provideContext(context));
      // The action published the approved commit; read back, so a pull request on any other
      // commit is never recorded as the delivery's.
      yield* requirePublished(deliveryId, basis);

      // What the host saved, not what it was asked to save: a host or its automation can change
      // it, and one already open was written by someone else. Published either way, so a problem
      // here is reported with the pull request, which the delivery records as it blocks. Nothing
      // is edited: only the owner decides what a pull request says.
      const saved = yield* readSaved(delivery, opened, basis.author);
      const problems: ReadonlyArray<FactoryPublicationProblem> =
        saved === null
          ? [{ target: "saved_pull_request", rule: "unreadable" }]
          : evaluateSavedPullRequest({
              saved,
              expectedHead: target.branch,
              key: item.key,
              ...(sentByFactory ? { sent: { title: prTitle, body: prBody } } : {}),
            });
      return {
        pullRequest: opened,
        threadId: basis.author,
        ...(problems.length === 0
          ? {}
          : {
              publicationFailure: `Factory opened pull request #${opened.number}, but ${describeProblems(problems, expectedBranch)}. ${nextAction(problems)}`,
            }),
      };
    },
  );

  /**
   * The identity the pull request is linked under on the thread: from its URL, or the repository
   * of the thread's checkout for one its URL cannot name, as `linkCreatedPullRequest` reads it.
   * Null when neither names it.
   */
  const pullRequestKey = Effect.fn("FactoryPullRequest.pullRequestKey")(function* (
    threadId: ThreadId,
    pullRequest: FactoryOpenedPullRequest,
    /** The checkout it was opened from, in a workspace of several repositories. */
    checkout?: string,
  ) {
    const thread = yield* orchestrator.getThreadShell(threadId);
    const project =
      thread === null
        ? undefined
        : Option.getOrUndefined(yield* projectService.getShell(thread.projectId));
    const cwd = checkout ?? thread?.worktreePath ?? project?.workspaceRoot;
    const resolved =
      cwd === undefined
        ? null
        : yield* identities.resolve(cwd).pipe(Effect.orElseSucceed(() => null));
    // As core links it: the primary of several repositories cannot stand in for the checkout's.
    const fallback =
      (thread?.workspaceBinding?.repositories?.length ?? 0) > 1
        ? undefined
        : project?.repositoryIdentity;
    return createdPullRequestKey(
      { pr: { status: "opened_existing", number: pullRequest.number, url: pullRequest.url } },
      resolved ?? fallback,
    );
  });

  /** The thread's link to the pull request as the projection has it; none when unlinked. */
  const linkOf = (threadId: ThreadId, pullRequest: FactoryPullRequestKey) =>
    orchestrator
      .getThreadShell(threadId)
      .pipe(
        Effect.map((shell) =>
          shell?.pullRequests?.find(
            (candidate) =>
              candidate.source !== "stack-dismissed" &&
              candidate.number === pullRequest.number &&
              candidate.url === pullRequest.url,
          ),
        ),
      );

  /** The thread's stored events after `after`, through its latest: a finite read of the log. */
  const threadEvents = Effect.fn("FactoryPullRequest.threadEvents")(function* (
    threadId: ThreadId,
    after: number,
  ) {
    const through = yield* events.latestSequence({ threadId });
    if (through <= after) return [];
    return Array.from(
      yield* events
        .read({ threadId, afterSequence: after, throughSequence: through })
        .pipe(Stream.runCollect),
    );
  });

  /**
   * The wakes among the thread's events, in order: each run whose command was a watch's sync
   * that stored it as the wake, as `wakeOf` judges it. Of the pull request only.
   */
  const wakesIn = Effect.fn("FactoryPullRequest.wakesIn")(function* (
    log: ReadonlyArray<OrchestrationV2StoredEvent>,
    pullRequest: FactoryPullRequestKey,
  ) {
    const wakes: Array<FactoryWakeEvent> = [];
    for (const stored of log) {
      const run = runCreated(stored);
      if (run === undefined) continue;
      const receipt = Option.getOrUndefined(yield* receipts.getByCommandId(run.commandId));
      const wake =
        receipt?.status === "accepted" ? wakeOf(run, receipt.commandType, log) : undefined;
      if (wake?.number === pullRequest.number && wake.url === pullRequest.url) wakes.push(wake);
    }
    return wakes;
  });

  /**
   * The delivery's own watch commands on the thread, from their records (so an unstored result
   * still counts), oldest first, with the watches they started (see `watchStartedBy`). Only a
   * `thread.pull-request-synced` event starts a watch, which tells started from kept. A command
   * whose event the log no longer holds counts as starting none.
   */
  const watchCommands = Effect.fn("FactoryPullRequest.watchCommands")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    threadId: ThreadId,
    /** The workspace repository whose own watch commands to read; the delivery's first's when none. */
    position?: number,
  ) {
    const positions: Array<number> = [];
    for (let effectId = 1; effectId <= delivery.state.effectsIssued; effectId += 1) {
      const receipt = Option.getOrUndefined(
        yield* receipts.getByCommandId(watchCommandId(delivery.deliveryId, effectId, position)),
      );
      if (receipt?.status === "accepted" && receipt.threadId === threadId) {
        positions.push(receipt.resultSequence);
      }
    }
    positions.sort((a, b) => a - b);
    const last = positions.at(-1);
    if (last === undefined) return { positions, started: [] };
    const synced = Array.from(
      yield* events
        .read({
          threadId,
          throughSequence: last,
          eventType: "thread.pull-request-synced",
        })
        .pipe(Stream.runCollect),
    );
    const started: Array<{
      readonly at: number;
      readonly startedAt: string;
      readonly link: ThreadPullRequestLink;
    }> = [];
    for (const at of positions) {
      const index = synced.findIndex((stored) => stored.sequence === at);
      const event = synced[index];
      const watch = event === undefined ? undefined : watchStartedBy(event, synced.slice(0, index));
      if (watch !== undefined) started.push({ at, ...watch });
    }
    return { positions, started };
  });

  /**
   * The thread the delivery's watch commands watched its pull request on, from the first one core
   * accepted; none when core accepted none. Every PR stage of a delivery links its pull request to
   * the same thread, so this is where a PR stage whose result was lost linked it.
   */
  const watchedThread = Effect.fn("FactoryPullRequest.watchedThread")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
  ) {
    for (let effectId = 1; effectId <= delivery.state.effectsIssued; effectId += 1) {
      const receipt = Option.getOrUndefined(
        yield* receipts.getByCommandId(watchCommandId(delivery.deliveryId, effectId)),
      );
      if (receipt?.status === "accepted") return receipt.threadId;
    }
    return undefined;
  });

  /**
   * The pull request's watch on the thread now, read only: its link, its start (null when off),
   * whether it is Factory's (`held`), the first watch command's position, the log's end, the wakes
   * since that command, and whether an untaken watch end is among them.
   */
  const readWatch = Effect.fn("FactoryPullRequest.readWatch")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    pullRequest: FactoryPullRequestKey,
    threadId: ThreadId,
    position?: number,
  ) {
    const { state } = delivery;
    const { followThrough } = state;
    // The watch on the pull request first: core can only end one that is on.
    const link = yield* linkOf(threadId, pullRequest);
    const current = link?.watch?.startedAt ?? null;
    const commands = yield* watchCommands(delivery, threadId, position);
    const from = followThrough?.watchedAfter ?? commands.positions[0];
    const latest = yield* events.latestSequence({ threadId });
    const wakes =
      from === undefined ? [] : yield* wakesIn(yield* threadEvents(threadId, from), pullRequest);
    const taken = followThrough?.runs ?? [];
    const ended =
      followThrough?.watchEnded === true ||
      wakes.some((wake) => wake.kind === "ended" && !taken.includes(wake.runId));
    const held = isFactorys(state, commands.started, pullRequest, current) ? current : null;
    return { link, current, from, latest, wakes, ended, held };
  });

  /**
   * `watch` for one pull request. A workspace repository's other than the delivery's first is
   * watched by commands of its own, under its `position`.
   */
  const watchOne = Effect.fn("FactoryPullRequest.watchOne")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    effect: Extract<FactoryEffect, { readonly type: "open_pr" }>,
    pullRequest: FactoryOpenedPullRequest,
    threadId: ThreadId,
    position?: number,
  ) {
    const { deliveryId, state } = delivery;
    const key = yield* pullRequestKey(threadId, pullRequest);
    if (key === null) return yield* new FactoryPullRequestUnwatchableError({ deliveryId });
    const { current, from, latest, wakes, ended, held } = yield* readWatch(
      delivery,
      pullRequest,
      threadId,
      position,
    );
    if (ended || current !== null) {
      return Option.some({
        watch: { firstAt: from ?? latest, at: latest, armed: false, held },
        wakes,
      });
    }
    const closed = (closedState: "settled" | "archived") =>
      new FactoryPullRequestThreadClosedError({
        deliveryId,
        state: closedState,
        author: state.threads.author === threadId,
      });
    // Core refuses a watch on a settled thread: the delivery's own thread is reopened for it,
    // and one archived is left for the owner to bring back.
    const shell = yield* orchestrator.getThreadShell(threadId);
    if (shell != null && shell.deletedAt == null) {
      if (shell.archivedAt != null) return yield* closed("archived");
      if (shell.settledAt != null || shell.settledOverride === "settled") {
        yield* orchestrator.dispatch({
          type: "thread.unsettle",
          commandId: unsettleCommandId(deliveryId, effect.id),
          threadId,
          reason: "user",
        });
      }
    }
    const { url, ...identity } = key;
    const armed = yield* orchestrator
      .dispatch({
        type: "thread.pull-request.watch",
        commandId: watchCommandId(deliveryId, effect.id, position),
        threadId,
        ...identity,
        watching: true,
        link: { url, source: "created" },
      })
      .pipe(
        Effect.catchTags({
          OrchestratorDispatchError: Effect.fn("FactoryPullRequest.watchRefused")(
            function* (error) {
              // Closed again between the read and the watch: say so in words, not the tag.
              const now = yield* orchestrator.getThreadShell(threadId);
              if (now != null && now.deletedAt == null) {
                if (now.archivedAt != null) return yield* closed("archived");
                if (now.settledAt != null || now.settledOverride === "settled") {
                  return yield* closed("settled");
                }
              }
              return yield* error;
            },
          ),
        }),
      );
    const now = (yield* linkOf(threadId, pullRequest))?.watch?.startedAt ?? null;
    return Option.some({
      watch: {
        firstAt: from ?? armed.sequence,
        at: armed.sequence,
        armed: true,
        held: isFactorys(
          state,
          (yield* watchCommands(delivery, threadId, position)).started,
          pullRequest,
          now,
        )
          ? now
          : null,
      },
      wakes,
    });
  });

  const watch: FactoryPullRequest["Service"]["watch"] = Effect.fn("FactoryPullRequest.watch")(
    function* (delivery, effect, pullRequest, threadId) {
      if (delivery.state.kind === "child") return Option.none();
      const first = yield* watchOne(delivery, effect, pullRequest, threadId);
      if (Option.isNone(first)) return first;
      // In a workspace of several repositories, every other pull request still open too: the
      // stage reports the first's watch, from the earliest command to the latest, and every wake.
      const watches = [first.value.watch];
      const wakes = [...first.value.wakes];
      for (const { position, pullRequest: other } of otherPullRequests(delivery.state)) {
        if (
          other.outcome !== undefined ||
          (other.number === pullRequest.number && other.url === pullRequest.url)
        ) {
          continue;
        }
        const each = yield* watchOne(delivery, effect, other, threadId, position);
        if (Option.isNone(each)) continue;
        watches.push(each.value.watch);
        for (const wake of each.value.wakes) {
          if (!wakes.some(({ runId }) => runId === wake.runId)) wakes.push(wake);
        }
      }
      const watched = {
        ...first.value.watch,
        firstAt: Math.min(...watches.map(({ firstAt }) => firstAt)),
        at: Math.max(...watches.map(({ at }) => at)),
        armed: watches.some(({ armed }) => armed),
      };
      return Option.some({
        watch: watched,
        wakes: wakes.sort((left, right) => left.sequence - right.sequence),
      });
    },
  );

  /** The thread's visible links as the `thread.pull-request-synced` event at `sequence` has. */
  const linksAt = (threadId: ThreadId, sequence: number) =>
    events
      .read({
        threadId,
        afterSequence: sequence - 1,
        throughSequence: sequence,
        eventType: "thread.pull-request-synced",
      })
      .pipe(
        Stream.runCollect,
        Effect.map((read) => {
          const [stored] = Array.from(read);
          return stored?.event.type === "thread.pull-request-synced"
            ? (stored.event.payload.pullRequests ?? []).filter(
                (link) => link.source !== "stack-dismissed",
              )
            : undefined;
        }),
      );

  /**
   * The link a PR stage published, from the event its watch command committed at `at`: the one
   * link watched then, or, when several are, the one the stage's own link command added. None
   * when neither tells, or compaction dropped the events.
   */
  const publishedLink = Effect.fn("FactoryPullRequest.publishedLink")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    effect: Extract<FactoryEffect, { readonly type: "open_pr" }>,
    threadId: ThreadId,
    at: number,
  ) {
    const watched = ((yield* linksAt(threadId, at)) ?? []).filter(
      (link) => link.watch !== undefined,
    );
    if (watched.length <= 1) return watched[0];
    const linked = Option.getOrUndefined(
      yield* receipts.getByCommandId(linkCommandId(delivery.deliveryId, effect.id)),
    );
    if (linked?.status !== "accepted" || linked.threadId !== threadId) return undefined;
    const after = (yield* linksAt(threadId, linked.resultSequence)) ?? [];
    const previous = Array.from(
      yield* events
        .read({
          threadId,
          throughSequence: linked.resultSequence - 1,
          eventType: "thread.pull-request-synced",
        })
        .pipe(Stream.runCollect),
    ).at(-1)?.event;
    const before =
      previous?.type === "thread.pull-request-synced" ? (previous.payload.pullRequests ?? []) : [];
    const same = (a: ThreadPullRequestLink) => (b: ThreadPullRequestLink) =>
      a.host === b.host && a.repository === b.repository && a.number === b.number;
    const added = after.filter((link) => !before.some(same(link)));
    const picked = watched.filter((link) => added.some(same(link)));
    return picked.length === 1 ? picked[0] : undefined;
  });

  const recover: FactoryPullRequest["Service"]["recover"] = Effect.fn("FactoryPullRequest.recover")(
    function* (delivery, effect) {
      const receipt = Option.getOrUndefined(
        yield* receipts.getByCommandId(watchCommandId(delivery.deliveryId, effect.id)),
      );
      if (receipt?.status !== "accepted") return { type: "none" };
      const { threadId } = receipt;
      const { started } = yield* watchCommands(delivery, threadId);
      const link =
        started.find(({ at }) => at === receipt.resultSequence)?.link ??
        (yield* publishedLink(delivery, effect, threadId, receipt.resultSequence));
      if (link === undefined) return { type: "unknown" };
      const pullRequest = {
        number: link.number,
        url: link.url,
        // As the host names it once synced; `create_pr` publishes the delivery's branch by name.
        headBranch: link.snapshot?.headBranch ?? delivery.state.branch,
      };
      const now = yield* readWatch(delivery, pullRequest, threadId);
      const state = now.link?.snapshot?.state;
      return {
        type: "recovered",
        pullRequest,
        threadId,
        watch: {
          firstAt: now.from ?? receipt.resultSequence,
          at: now.latest,
          armed: false,
          held: now.held,
        },
        wakes: now.wakes,
        ...(state === "merged" || state === "closed" ? { outcome: state } : {}),
      };
    },
  );

  /**
   * Ends the watch that started at `startedAt` only if it is still the pull request's watch:
   * core's watch sync without a wake removes the watch under the thread's lock, and refuses one
   * that started at any other time. Returns the position of that removal; null when the watch
   * was already gone or replaced. Fails when it is still on and the command failed.
   */
  const endWatchStartedAt = Effect.fn("FactoryPullRequest.endWatchStartedAt")(function* (
    threadId: ThreadId,
    link: Pick<ThreadPullRequestLink, "host" | "repository" | "number" | "url">,
    startedAt: string,
  ) {
    const id = yield* crypto.uuidV4();
    const ended = yield* Effect.exit(
      orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        // Each attempt is a command of its own: a refused one stays refused.
        commandId: CommandId.make(`factory-pr-unwatch:${id}`),
        threadId,
        host: link.host,
        repository: link.repository,
        number: link.number,
        startedAt,
        watch: null,
      }),
    );
    if (Exit.isSuccess(ended)) return ended.value.sequence;
    if (Cause.hasInterruptsOnly(ended.cause)) return yield* Effect.interrupt;
    // Refused because that watch is no longer on, or the command failed; only the first is done.
    const still = (yield* linkOf(threadId, link))?.watch?.startedAt === startedAt;
    return still ? yield* Effect.failCause(ended.cause) : null;
  });

  /**
   * Ends the watches Factory started on a workspace's other pull requests (see `watchOne`), each
   * only while core still sees that very watch on it.
   */
  const releaseOthers = Effect.fn("FactoryPullRequest.releaseOthers")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    threadId: ThreadId,
  ) {
    for (const { position, pullRequest } of otherPullRequests(delivery.state)) {
      const { started } = yield* watchCommands(delivery, threadId, position);
      const link = yield* linkOf(threadId, pullRequest);
      const current = link?.watch?.startedAt;
      const ours = started.some(
        (watch) =>
          watch.startedAt === current &&
          watch.link.number === pullRequest.number &&
          watch.link.url === pullRequest.url,
      );
      if (link !== undefined && current !== undefined && ours) {
        yield* endWatchStartedAt(threadId, link, current);
      }
    }
  });

  const release: FactoryPullRequest["Service"]["release"] = Effect.fn("FactoryPullRequest.release")(
    function* (delivery) {
      const { state } = delivery;
      const threadId = followedThread(state) ?? (yield* watchedThread(delivery));
      if (threadId === undefined) return Option.none();
      yield* releaseOthers(delivery, threadId);
      const { followThrough } = state;
      const { positions, started } = yield* watchCommands(delivery, threadId);
      const latest = started.at(-1);
      const held = followThrough?.watchStartedAt ?? null;
      // The pull request Factory's latest watch command started a watch on, else the one recorded.
      const recorded = latest?.link ?? state.pullRequest;
      const first = followThrough?.watchedAfter ?? positions[0];
      if (recorded === null || recorded === undefined || first === undefined) return Option.none();
      const pullRequest = { number: recorded.number, url: recorded.url };
      const link = yield* linkOf(threadId, pullRequest);
      const current = link?.watch?.startedAt ?? null;
      // A link has one watch: Factory's while it is on, else the latest one Factory started.
      const startedAt = isFactorys(state, started, pullRequest, current)
        ? current
        : (latest?.startedAt ?? held);
      if (startedAt === null) return Option.none();
      const ended =
        (held === startedAt ? (followThrough?.heldUntil ?? null) : null) ??
        (link !== undefined && current === startedAt
          ? yield* endWatchStartedAt(threadId, link, startedAt)
          : null);
      // Read after the end, so the log holds it: every wake core committed since the delivery's
      // first watch command, and where that watch stopped being the pull request's.
      const read = yield* threadEvents(threadId, first);
      const startedHere = latest?.startedAt === startedAt ? latest.at : undefined;
      const at =
        ended ??
        watchEndIn(
          read.filter((stored) => stored.sequence > (startedHere ?? first)),
          pullRequest,
          startedAt,
          startedHere !== undefined,
        ) ??
        null;
      return Option.some({
        threadId,
        startedAt,
        pullRequest,
        at,
        firstAt: Math.min(first, positions[0] ?? first),
        wakes: yield* wakesIn(read, pullRequest),
      });
    },
  );

  /**
   * Ends the watch on a merged pull request, as core's watch would on its next pass, only while
   * it is the watch read here: a watch counts as a thread's background work, which keeps the
   * worktree. A failure is logged, and the worktree stays.
   */
  const endMergedWatch = Effect.fn("FactoryPullRequest.endMergedWatch")(
    function* (delivery: FactoryDeliveryStore.StoredFactoryDelivery) {
      const threadId = followedThread(delivery.state);
      const { followThrough } = delivery.state;
      if (followThrough === undefined || threadId === undefined) return;
      // Every one a workspace of several repositories opened, each merged by now.
      for (const pullRequest of deliveryPullRequests(delivery.state)) {
        const link = yield* linkOf(threadId, pullRequest);
        if (link?.watch === undefined) continue;
        yield* endWatchStartedAt(threadId, link, link.watch.startedAt);
      }
    },
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("factory could not end a merged pull request's watch", cause),
    ),
  );

  /** A merged delivery's items: a parent's children in plan order, then the delivery's own. */
  const finishedItems = (delivery: FactoryDeliveryStore.StoredFactoryDelivery) =>
    Effect.forEach(delivery.state.children, (childId) =>
      deliveries.get(childId).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new FactoryCloseOutChildMissingError({
                  deliveryId: delivery.deliveryId,
                  childId,
                }),
              ),
            onSome: (child) => Effect.succeed(child.itemRef),
          }),
        ),
      ),
    ).pipe(Effect.map((children) => [...children, delivery.itemRef]));

  /**
   * Whether a thread works in the checkout at `root` (resolved) or inside it. Core checks this only
   * for shared checkouts, so Factory checks its own worktree here.
   */
  const inUse = Effect.fn("FactoryPullRequest.inUse")(function* (root: string) {
    const threads = yield* readCheckoutThreads().pipe(Effect.provideContext(context));
    return threads.some((thread) => thread.working && runsIn(path, thread, root));
  });

  const removeEndedWorktree: FactoryPullRequest["Service"]["removeEndedWorktree"] = Effect.fn(
    "FactoryPullRequest.removeEndedWorktree",
  )(
    function* (delivery) {
      const { worktreePath } = delivery.state;
      if (delivery.parentId !== null || worktreePath === null) return;
      if (!(yield* settings.get(delivery.projectId)).cleanup.removeWorktree) return;
      if (delivery.state.repositories !== undefined) {
        return yield* removeEndedWorkspace(worktreePath);
      }
      const kept = (reason: string) =>
        Effect.logInfo(`factory kept an ended delivery's worktree: ${reason}`);
      const project = Option.getOrUndefined(
        yield* projects.get(delivery.projectId, { includeDeleted: true }),
      );
      if (project === undefined) return yield* kept("its project is not stored");
      const current = yield* readWorktreeState(worktreePath).pipe(
        Effect.asSome,
        Effect.catchTags({ FactoryWorktreeMissingError: () => Effect.succeedNone }),
        Effect.provideContext(context),
      );
      if (Option.isNone(current)) return;
      const root = yield* resolvedPath(worktreePath).pipe(Effect.provideContext(context));
      const projectRoot = yield* resolvedPath(project.workspaceRoot).pipe(
        Effect.provideContext(context),
      );
      if (root === projectRoot) return;
      if (!current.value.clean) return yield* kept("it has changes");
      // A thread that has not written anything yet still works there: its run is left alone.
      if (yield* inUse(root)) return yield* kept("a thread is working in it");
      // Nothing was made in it, so nothing in it is missing from anywhere else.
      if (delivery.state.baseline !== null && delivery.state.baseline === current.value.headSha) {
        yield* gitWorkflow.removeWorktree({ cwd: project.workspaceRoot, path: worktreePath });
        return yield* Effect.logInfo(
          "factory removed an ended delivery's worktree: nothing was committed in it",
        );
      }
      const holders = yield* git.execute({
        operation: "FactoryPullRequest.branchesHolding",
        cwd: worktreePath,
        args: [
          "for-each-ref",
          "--count=1",
          `--contains=${current.value.headSha}`,
          "refs/heads/",
          "refs/remotes/",
        ],
        timeoutMs: 30_000,
      });
      if (holders.stdout.trim() === "") return yield* kept("no branch holds its head");
      // Not forced: Git refuses a worktree that changed since it was read.
      yield* gitWorkflow.removeWorktree({ cwd: project.workspaceRoot, path: worktreePath });
      yield* Effect.logInfo("factory removed an ended delivery's worktree");
    },
    (effect, delivery) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("factory could not remove an ended delivery's worktree", cause),
        ),
        Effect.annotateLogs({ deliveryId: delivery.deliveryId }),
      ),
  );

  /** Why a repository's worktree in an ended workspace stays; null when it may go. */
  const workspaceCheckoutHeld = Effect.fn("FactoryPullRequest.workspaceCheckoutHeld")(function* (
    worktreePath: string,
  ) {
    const current = yield* readWorktreeState(worktreePath).pipe(
      Effect.asSome,
      Effect.catchTags({ FactoryWorktreeMissingError: () => Effect.succeedNone }),
      Effect.provideContext(context),
    );
    if (Option.isNone(current)) return null;
    if (!current.value.clean) return "it has changes";
    const root = yield* resolvedPath(worktreePath).pipe(Effect.provideContext(context));
    if (yield* inUse(root)) return "a thread is working in it";
    const { headSha } = current.value;
    const outside = yield* git.execute({
      operation: "FactoryPullRequest.workspaceCommitsOutside",
      cwd: worktreePath,
      args: ["rev-list", "--max-count=1", headSha, "--not", "--remotes"],
      timeoutMs: 30_000,
    });
    return outside.stdout.trim() === "" ? null : "its remote lacks commits made in it";
  });

  /** See `removeEndedWorktree`: the task folder `worktreePath` is in, whole or not at all. */
  const removeEndedWorkspace = Effect.fn("FactoryPullRequest.removeEndedWorkspace")(function* (
    worktreePath: string,
  ) {
    if (taskFolders === undefined) {
      return yield* Effect.logInfo("factory kept an ended delivery's workspace: no task folders");
    }
    const folder = yield* taskFolders.find(worktreePath);
    if (folder === null) return;
    const keptIn = (name: string, reason: string) =>
      Effect.logInfo(
        `factory kept an ended delivery's workspace: repository ${name}: ${reason}`,
      ).pipe(Effect.annotateLogs({ repository: name, reason }));
    for (const checkout of taskFolderCheckouts(folder)) {
      const reason = yield* workspaceCheckoutHeld(checkout.worktreePath);
      if (reason !== null) return yield* keptIn(checkout.name, reason);
    }
    // One that started at the workspace's root works in no repository of it, yet in it.
    const root = yield* resolvedPath(folder.root).pipe(Effect.provideContext(context));
    if (yield* inUse(root)) {
      return yield* Effect.logInfo(
        "factory kept an ended delivery's workspace: a thread is working in it",
      );
    }
    const { removed, kept } = yield* taskFolders.remove({
      root: folder.root,
      force: false,
      forget: true,
      // Unattended: the project's own teardown command is not run for it.
      projectCommands: "request-not-permitted",
      // Judged again as each goes: one that gained work meanwhile stays, unforced.
      inspect: (checkout) =>
        workspaceCheckoutHeld(checkout.worktreePath).pipe(
          Effect.orElseSucceed(() => "it could not be read"),
          Effect.map((keep) => ({ keep, force: false })),
        ),
    });
    if (kept.length > 0) {
      return yield* Effect.logWarning(
        "factory removed only part of an ended delivery's workspace",
        {
          removed,
          kept,
        },
      );
    }
    yield* Effect.logInfo("factory removed an ended delivery's workspace");
  });

  const mergedHeads: FactoryPullRequest["Service"]["mergedHeads"] = Effect.fn(
    "FactoryPullRequest.mergedHeads",
  )(function* (delivery) {
    const { repositories } = delivery.state;
    if (repositories === undefined) {
      const head = yield* mergedHead(delivery);
      return new Map(head === null ? [] : [["", head] as const]);
    }
    const threadId = followedThread(delivery.state);
    if (threadId === undefined) return new Map<string, string>();
    const heads = yield* Effect.forEach(repositories, ({ path, pullRequest }) =>
      pullRequest === undefined
        ? Effect.succeed([])
        : // Read through the owner's checkout: the workspace's worktree may be gone by now.
          readSavedOnce(delivery, pullRequest, threadId, path).pipe(
            Effect.map((saved) =>
              saved?.state === "merged" && saved.headSha !== undefined
                ? [[path, saved.headSha] as const]
                : [],
            ),
            Effect.catchCause(unreadAsNull),
            Effect.map((found) => found ?? []),
          ),
    );
    return new Map(heads.flat());
  });

  const mergedHead: FactoryPullRequest["Service"]["mergedHead"] = Effect.fn(
    "FactoryPullRequest.mergedHead",
  )(function* (delivery) {
    const { pullRequest } = delivery.state;
    const threadId = followedThread(delivery.state);
    if (pullRequest === null || threadId === undefined) return null;
    const saved = yield* readSavedOnce(delivery, pullRequest, threadId);
    return saved?.state === "merged" ? (saved.headSha ?? null) : null;
  }, Effect.catchCause(unreadAsNull));

  const closeOutWorktree: FactoryPullRequest["Service"]["closeOutWorktree"] = Effect.fn(
    "FactoryPullRequest.closeOutWorktree",
  )(function* (delivery) {
    yield* endMergedWatch(delivery);
    // Before the worktree goes: a commit made since the merge reaches the remote. With none, a push
    // would only bring back a branch the host deleted as it merged.
    const merged = yield* mergedHead(delivery);
    const { worktreePath } = delivery.state;
    const head =
      merged === null || worktreePath === null
        ? null
        : yield* readWorktreeState(worktreePath).pipe(
            Effect.map(({ headSha }) => headSha),
            Effect.orElseSucceed(() => null),
            Effect.provideContext(context),
          );
    if (merged === null || head !== merged) yield* pushEnded(delivery);
    yield* removeEndedWorktree(delivery);
  });

  const awaitClosedBySource = Effect.fn("FactoryPullRequest.awaitClosedBySource")(function* (
    deliveryId: FactoryDeliveryId,
    writer: WorkActor,
    ref: WorkItemRef,
  ) {
    for (let check = 0; check < patience.checks; check += 1) {
      yield* Effect.sleep(patience.interval);
      yield* work.refresh(writer, { sourceId: ref.sourceId });
      const item = yield* work.getItem(writer, { ref });
      if (item.status === "done" && item.invalid === null) return;
    }
    return yield* new FactoryCloseOutAwaitingSourceError({ deliveryId, itemId: ref.itemId });
  });

  /** Null once the item is set done; otherwise why it could not be, for its owner to see. */
  const markDoneFailure = (writer: WorkActor, ref: WorkItemRef) =>
    work.setStatus(writer, { ref, status: "done" }).pipe(
      Effect.as(null),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("factory could not mark a merged delivery's item done", cause).pipe(
              Effect.as(markDoneFailureText(Cause.squash(cause))),
            ),
      ),
    );

  const closeOutItems: FactoryPullRequest["Service"]["closeOutItems"] = Effect.fn(
    "FactoryPullRequest.closeOutItems",
  )(function* (delivery) {
    const writer = itemWriter(delivery.deliveryId);
    // Every item is found before any is set, so a missing child sets none.
    const items = yield* finishedItems(delivery);
    // Work keeps what it read for a while, and a tracker's own changes do not reach that: the
    // item read below must be the source's now, or a done one reopened since would stay open.
    yield* work.refresh(writer, { sourceId: delivery.itemRef.sourceId });
    const { pullRequest } = delivery.state;
    const threadId = followedThread(delivery.state);
    for (const ref of items) {
      // An item it cannot read in full is not taken as closed.
      const item = yield* work.getItem(writer, { ref });
      if (item.invalid === null && (item.status === "done" || item.status === "cancelled")) {
        continue;
      }
      // A source that takes no done from Work closes its items itself; Factory never says for it
      // that a fix worked.
      if (!item.capabilities.statuses.includes("done")) {
        yield* awaitClosedBySource(delivery.deliveryId, writer, ref);
        continue;
      }
      // The owner merged from the item and asked for it done, so nothing is held for them to
      // mark; a set that fails holds the item as below, saying why.
      const markDoneFailed =
        delivery.state.closeItemOnMerge === true &&
        workItemRefString(ref) === workItemRefString(delivery.itemRef)
          ? yield* markDoneFailure(writer, ref)
          : undefined;
      if (markDoneFailed === null) continue;
      // Work decides per item, a child's included: the item is held for the owner to mark done
      // or dismiss, and set done here only where its source is set to close on merge; done drops
      // the hold. Not conditional on a revision: the delivery's own comments move a Markdown
      // item's while this runs.
      const { close } = yield* work.deliveryEnded({
        ref,
        outcome: "done",
        itemStatus: item.invalid === null ? item.status : "unknown",
        markDoneFailed,
        ...(pullRequest === null ? {} : { pullRequest: { number: pullRequest.number, threadId } }),
      });
      if (close) {
        yield* work.setStatus(writer, { ref, status: "done" });
      }
    }
    yield* closeOutParent(delivery);
  });

  /**
   * The parent's pull request, once the delivery's item was its last child to be done (see
   * `openParentPullRequest`). Never fails: the child's own close-out has already merged.
   */
  const closeOutParent = Effect.fn("FactoryPullRequest.closeOutParent")(
    function* (delivery: FactoryDeliveryStore.StoredFactoryDelivery) {
      const project = Option.getOrUndefined(yield* projectService.getShell(delivery.projectId));
      if (project === undefined) return;
      const { branches } = yield* settings.get(delivery.projectId);
      const identity = yield* identities
        .resolve(project.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => null));
      const outcome = yield* openParentPullRequest({
        cwd: project.workspaceRoot,
        // Every repository of the workspace: another child may have changed one this one did not.
        ...(delivery.state.repositories === undefined
          ? {}
          : {
              repositories: delivery.state.repositories.map((repository) => ({
                cwd: repository.path,
                name: repository.name ?? path.basename(repository.path),
              })),
            }),
        child: delivery.itemRef,
        childPullRequestUrl: delivery.state.pullRequest?.url ?? null,
        projectRepository: sourceControlDefinitions.repositorySelector(
          identity ?? project.repositoryIdentity,
        ),
        branches,
        work,
        actor: itemWriter(delivery.deliveryId),
        noteKey: `factory:${delivery.deliveryId}`,
        pullRequestOf: (ref, repository) =>
          deliveries.listByItem(ref).pipe(
            Effect.map((stored) => {
              const merged =
                repository === undefined
                  ? stored.findLast(
                      ({ state }) => state.status === "done" && state.pullRequest !== null,
                    )?.state.pullRequest
                  : stored
                      .filter(({ state }) => state.status === "done")
                      .flatMap(({ state }) => state.repositories ?? [])
                      .findLast(
                        (each) => each.path === repository && each.pullRequest !== undefined,
                      )?.pullRequest;
              return merged == null ? undefined : { number: merged.number, url: merged.url };
            }),
            Effect.orElseSucceed(() => undefined),
          ),
      });
      yield* Effect.logDebug("factory looked at a closed-out item's parent", outcome);
    },
    (effect, delivery) =>
      effect.pipe(
        (inner) =>
          Option.isSome(hosts)
            ? Effect.provideService(
                inner,
                SourceControlProviderRegistry.SourceControlProviderRegistry,
                hosts.value,
              )
            : inner,
        Effect.provideContext(context),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("factory could not look at a closed-out item's parent", cause),
        ),
        Effect.annotateLogs({ deliveryId: delivery.deliveryId }),
      ),
  );

  const holdCancelledItem: FactoryPullRequest["Service"]["holdCancelledItem"] = Effect.fn(
    "FactoryPullRequest.holdCancelledItem",
  )(
    function* (delivery) {
      yield* work
        .deliveryEnded({ ref: delivery.itemRef, outcome: "cancelled" })
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("factory could not hold a cancelled delivery's item", cause),
          ),
        );
      // Only the status this delivery set: Work leaves an item someone moved or works on since.
      // Every thread its launches made, one still launching included: the state names a thread
      // only once its launch returns.
      const threadIds = [
        ...Object.values(delivery.state.threads),
        followedThread(delivery.state),
        ...Array.from({ length: delivery.state.effectsIssued }, (_, index) =>
          launchThreadId(delivery.deliveryId, index + 1),
        ),
      ].filter((threadId) => threadId !== undefined);
      yield* work.undoAutoStart({ ref: delivery.itemRef, threadIds });
    },
    (effect, delivery) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("factory could not hold a cancelled delivery's item", cause),
        ),
        Effect.annotateLogs({ deliveryId: delivery.deliveryId }),
      ),
  );

  const endedPushFailed = (cause: Cause.Cause<unknown>) => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
    const error = Cause.squash(cause);
    return isFactoryPublicationRefusedError(error)
      ? Effect.logWarning(`factory did not push an ended delivery's branch: ${error.message}`)
      : Effect.logWarning("factory could not push an ended delivery's branch", cause);
  };

  /**
   * Pushes what one checkout of an ended delivery holds past `baseline` that its remote lacks,
   * through the PR stage's gate. A checkout with nothing of its own pushes nothing.
   */
  const pushEndedCheckout = Effect.fn("FactoryPullRequest.pushEndedCheckout")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    checkout: { readonly path: string; readonly baseline: string | null },
    actionKey: string,
  ) {
    const { deliveryId, projectId, state } = delivery;
    const { headSha } = yield* readWorktreeState(checkout.path).pipe(
      Effect.provideContext(context),
    );
    if (headSha === checkout.baseline) return;
    const facts = yield* publicationFacts(delivery, {
      worktreePath: checkout.path,
      approvedSha: headSha,
      baseline: checkout.baseline,
    });
    if (facts.commits.length === 0 || facts.outgoing?.length === 0) return;
    yield* requirePublishable(
      delivery,
      evaluatePublication({ facts, expectedBranch: state.branch }),
    );
    const target = yield* checkedTarget(delivery, facts);
    const actionId = `factory-end-push:${deliveryId}:${actionKey}${headSha}`;
    yield* refusedOffTarget(
      delivery,
      gitWorkflow.runStackedAction(
        {
          actionId,
          cwd: checkout.path,
          action: "push",
          ...(state.threads.author === undefined ? {} : { threadId: state.threads.author }),
          projectId,
          expectedHeadSha: headSha,
        },
        { actionId, expectedPushTarget: target },
      ),
    );
    yield* Effect.logInfo("factory pushed an ended delivery's branch");
  });

  const pushEnded: FactoryPullRequest["Service"]["pushEnded"] = Effect.fn(
    "FactoryPullRequest.pushEnded",
  )(
    function* (delivery) {
      const { projectId, state } = delivery;
      const { worktreePath } = state;
      if (delivery.parentId !== null || worktreePath === null) return;
      if (state.repositories === undefined && state.baseline === null) return;
      if (
        state.status === "cancelled" &&
        (yield* settings.get(projectId)).cleanup.onCancel !== "push"
      ) {
        return;
      }
      const checkouts = yield* checkoutsOf(state);
      if (checkouts === null) {
        yield* pushEndedCheckout(delivery, { path: worktreePath, baseline: state.baseline }, "");
        return;
      }
      // Only a cancel pushes a workspace; an ended one keeps what its remotes lack instead (see
      // `removeEndedWorktree`). Each repository it changed on its own: a refusal stops no other.
      if (state.status !== "cancelled") return;
      yield* Effect.forEach(
        checkouts,
        (checkout, position) =>
          checkout.baseline === null
            ? Effect.void
            : pushEndedCheckout(delivery, checkout, `${position}:`).pipe(
                Effect.catchCause((cause) => endedPushFailed(cause)),
                Effect.annotateLogs({ repository: checkout.name }),
              ),
        { discard: true },
      );
    },
    (effect, delivery) =>
      effect.pipe(
        Effect.catchCause((cause) => endedPushFailed(cause)),
        Effect.annotateLogs({ deliveryId: delivery.deliveryId }),
      ),
  );

  const readOutcome: FactoryPullRequest["Service"]["readOutcome"] = Effect.fn(
    "FactoryPullRequest.readOutcome",
  )(function* (delivery, threadId, which) {
    const pullRequest = which ?? delivery.state.pullRequest;
    if (pullRequest === null || pullRequest.outcome !== undefined) return undefined;
    // One attempt: the reactor's serial sweep runs this and is its retry, so a pause here would
    // hold every other Factory job behind it.
    const state = (yield* readSavedOnce(delivery, pullRequest, threadId).pipe(
      Effect.catchCause(unreadAsNull),
    ))?.state;
    return state === "merged" || state === "closed" ? state : undefined;
  });

  /**
   * Whether the approved commit holds `base`: exit 0 says it does, 1 that it does not. Null when
   * that cannot be read.
   */
  const holdsCommit = (worktreePath: string, commit: string, base: string) =>
    git
      .execute({
        operation: "FactoryPullRequest.holdsBase",
        cwd: worktreePath,
        args: ["merge-base", "--is-ancestor", base, commit],
        allowNonZeroExit: true,
        timeoutMs: 30_000,
      })
      .pipe(
        Effect.map(({ exitCode }) => (exitCode === 0 ? true : exitCode === 1 ? false : null)),
        Effect.catchTags({ GitCommandError: () => Effect.succeed(null) }),
      );

  /**
   * The base `saved` merges into, fetched in `cwd`, and whether `commit` holds its tip; or why
   * either cannot be read. A pull request its host did not answer has no base to fetch.
   */
  const readHeldBase = Effect.fnUntraced(function* (
    cwd: string,
    branch: string,
    saved: { readonly baseBranch: string } | null,
    commit: string,
  ) {
    if (saved === null) return { unread: HOST_UNREAD };
    const base = yield* readBaseOrUnread({
      worktreePath: cwd,
      branch,
      baseBranch: saved.baseBranch,
    }).pipe(Effect.provideContext(context));
    if (isBaseUnread(base)) return base;
    const held = yield* holdsCommit(cwd, commit, base.sha);
    if (held === null) {
      return { unread: `Whether the branch holds the tip of ${base.branch} could not be read.` };
    }
    return { base, held };
  });

  /**
   * Merges a workspace's open pull requests at their approved commits, submodules innermost first
   * then `workspaceMergeOrder`, after reading each: none unless all can, a refusal stops there. A
   * repository whose merged submodule's base lacks its pin is not merged; its pins are reported.
   */
  const mergeWorkspace = Effect.fn("FactoryPullRequest.mergeWorkspace")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    options: { readonly verifiesOnBase: boolean },
  ) {
    const { deliveryId, state } = delivery;
    const missing = new FactoryPullRequestBasisMissingError({ deliveryId });
    const basis = yield* basisOf(delivery);
    const checkouts = yield* checkoutsOf(state);
    if (checkouts === null) return yield* missing;
    const { receipt } = basis.task;
    const depth = (name: string): number => {
      const owner = checkouts.find((checkout) => checkout.name === name)?.submoduleOf;
      return owner === undefined ? 0 : 1 + depth(owner);
    };
    const submodules = (state.submodules ?? [])
      .flatMap(({ name, pullRequest }) =>
        pullRequest === undefined || pullRequest.outcome === "closed"
          ? []
          : [{ checkout: checkouts.find((checkout) => checkout.name === name), pullRequest }],
      )
      .toSorted((a, b) => depth(b.checkout?.name ?? "") - depth(a.checkout?.name ?? ""));
    const ordered = yield* Effect.forEach(
      [
        ...submodules,
        ...workspaceMergeOrder(state).flatMap(({ position, pullRequest }) =>
          pullRequest === undefined || pullRequest.outcome === "closed"
            ? []
            : [{ checkout: checkouts[position], pullRequest }],
        ),
      ],
      ({ checkout, pullRequest }) => {
        const approvedSha = receipt.repositories?.find(
          ({ path }) => path === checkout?.name,
        )?.headSha;
        return checkout === undefined || approvedSha === undefined
          ? Effect.fail(missing)
          : Effect.succeed({
              repository: checkout.name,
              cwd: checkout.path,
              submoduleOf: checkout.submoduleOf,
              pullRequest,
              approvedSha,
            });
      },
    );
    const named = ({ repository, pullRequest }: (typeof ordered)[number]) => ({
      repository,
      number: pullRequest.number,
    });
    // Every one is read first: a merge a restart cut short is found merged and left alone.
    const read = yield* Effect.forEach(ordered, (each) =>
      readSaved(delivery, each.pullRequest, basis.author, each.cwd).pipe(
        Effect.map((saved) => ({ ...each, saved })),
      ),
    );
    const merged = read.filter(({ saved }) => saved?.state === "merged");
    const rest = read.filter(({ saved }) => saved?.state !== "merged");
    const unmergeable = rest.flatMap(({ saved, approvedSha, ...each }) => {
      const why =
        saved === null
          ? "could not be read from its host"
          : saved.state !== "open"
            ? "is closed"
            : saved.headSha !== undefined && saved.headSha !== approvedSha
              ? "no longer holds the reviewed commit"
              : undefined;
      return why === undefined ? [] : [{ ...named({ ...each, approvedSha }), why }];
    });
    if (unmergeable.length > 0) {
      return yield* new FactoryWorkspaceMergeRefusedError({
        deliveryId,
        unmergeable,
        merged: merged.map(named),
      });
    }
    // The host would refuse them: each branch has to take in its base first, in one round.
    const hostConflicting = rest.filter(({ saved }) => saved?.mergeability === "conflicting");
    const [firstConflicting] = hostConflicting;
    if (firstConflicting !== undefined) {
      const files = yield* Effect.forEach(hostConflicting, ({ repository, cwd, saved }) =>
        saved === null
          ? Effect.succeed([])
          : readBaseConflict({
              worktreePath: cwd,
              branch: state.branch,
              baseBranch: saved.baseBranch,
            }).pipe(
              Effect.provideContext(context),
              Effect.map((base) =>
                (base?.files ?? []).map((file) => inRepository(repository, file)),
              ),
            ),
      );
      return yield* new FactoryPullRequestConflictError({
        deliveryId,
        number: firstConflicting.pullRequest.number,
        files: files.flat(),
      });
    }
    // Verified as a whole, the workspace merges only on top of everything each base holds. Once
    // one of its repositories merged, a base that moved since holds the delivery's own work. A
    // submodule's base is brought in by its merge, and its repository's new pin is verified then,
    // so a merged submodule leaves every repository's base to check.
    if (options.verifiesOnBase && merged.every(({ submoduleOf }) => submoduleOf !== undefined)) {
      const bases = yield* Effect.forEach(
        rest.filter(({ submoduleOf }) => submoduleOf === undefined),
        (each) =>
          Effect.gen(function* () {
            const read = yield* readHeldBase(each.cwd, state.branch, each.saved, each.approvedSha);
            if ("unread" in read) {
              return yield* new FactoryPullRequestBaseUnreadableError({
                deliveryId,
                number: each.pullRequest.number,
                reason: read.unread,
              });
            }
            return { ...each, ...read };
          }),
      );
      const moved = bases.filter(({ held }) => !held);
      const [conflicting] = moved.filter(({ base }) => base.files.length > 0);
      if (conflicting !== undefined) {
        return yield* new FactoryPullRequestConflictError({
          deliveryId,
          number: conflicting.pullRequest.number,
          files: moved.flatMap(({ repository, base }) =>
            base.files.map((file) => inRepository(repository, file)),
          ),
        });
      }
      if (moved.length > 0) {
        return {
          type: "base_moved",
          repositories: moved.map(({ repository, base }) => ({
            name: repository,
            base: base.sha,
            branch: base.branch,
          })),
        } as const;
      }
    }
    // Each merged submodule's base, as its host reported it, with the commit that merged it.
    const mergedSubmodules = new Map(
      merged.flatMap(({ repository, saved }) => (saved === null ? [] : [[repository, saved]])),
    );
    /** The pins of `owner` to move to a commit its merged submodules' bases hold. */
    const pinsOf = Effect.fnUntraced(function* (owner: (typeof rest)[number]) {
      const pins: Array<FactoryMovedPin> = [];
      for (const submodule of ordered) {
        const saved = mergedSubmodules.get(submodule.repository);
        if (submodule.submoduleOf !== owner.repository || saved === undefined) continue;
        const pin = yield* readMergedPin({
          ownerPath: owner.cwd,
          ownerCommit: owner.approvedSha,
          relative:
            owner.repository === ""
              ? submodule.repository
              : submodule.repository.slice(owner.repository.length + 1),
          submodulePath: submodule.cwd,
          branch: state.branch,
          baseBranch: saved.baseBranch,
          mergeCommit: saved.mergeCommitSha,
          approvedSha: submodule.approvedSha,
        }).pipe(Effect.provideContext(context));
        if (pin === null) {
          return yield* new FactoryPullRequestBaseUnreadableError({
            deliveryId,
            number: submodule.pullRequest.number,
          });
        }
        if (pin.type === "moved") {
          pins.push({
            name: owner.repository,
            submodule: submodule.repository,
            commit: pin.commit,
            reviewed: pin.reviewed,
          });
        }
      }
      return pins;
    });
    let allMerged = true;
    for (const [at, each] of rest.entries()) {
      // A repository merges only once it pins its merged submodules where their bases hold them,
      // so its pins never name a commit only the delivery's branch held.
      const pins = yield* pinsOf(each);
      if (pins.length > 0) {
        const later = yield* Effect.forEach(rest.slice(at + 1), pinsOf);
        return { type: "base_moved", pins: [...pins, ...later.flat()] } as const;
      }
      const stopped = (cause: unknown) =>
        new FactoryWorkspaceMergeStoppedError({
          deliveryId,
          failed: named(each),
          cause,
          merged: [...merged, ...rest.slice(0, at)].map(named),
          untried: rest.slice(at + 1).map(named),
        });
      const key = yield* pullRequestKey(basis.author, each.pullRequest, each.cwd).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (key === null) {
        return yield* stopped(new FactoryPullRequestUnwatchableError({ deliveryId }));
      }
      // Asked again only once a read shows it did not merge, as a single pull request's merge.
      const mergedAlready = readSavedOnce(delivery, each.pullRequest, basis.author, each.cwd).pipe(
        Effect.flatMap((saved) =>
          saved === null
            ? Effect.fail(new FactoryPullRequestUnwatchableError({ deliveryId }))
            : Effect.succeed(saved.state === "merged" ? Option.some(undefined) : Option.none()),
        ),
      );
      yield* retryingHostRequest(
        pullRequestDetails.runAction({
          projectId: delivery.projectId,
          host: key.host,
          repository: key.repository,
          number: each.pullRequest.number,
          action: "merge",
          expectedHeadSha: each.approvedSha,
        }),
        mergedAlready,
      ).pipe(Effect.mapError(stopped));
      const saved = yield* readSaved(delivery, each.pullRequest, basis.author, each.cwd);
      if (saved?.state === "merged" && each.submoduleOf !== undefined) {
        mergedSubmodules.set(each.repository, saved);
      } else if (saved?.state !== "merged") {
        // Its repository waits for it: a pin is moved only once the commit it merged is known.
        if (each.submoduleOf !== undefined) return { type: "merged", merged: false } as const;
        allMerged = false;
      }
    }
    return { type: "merged", merged: allMerged } as const;
  });

  const merge: FactoryPullRequest["Service"]["merge"] = Effect.fn("FactoryPullRequest.merge")(
    function* (delivery, options) {
      const { deliveryId, state } = delivery;
      const { pullRequest } = state;
      if (pullRequest === null)
        return yield* new FactoryPullRequestBasisMissingError({ deliveryId });
      if (state.repositories !== undefined) return yield* mergeWorkspace(delivery, options);
      const basis =
        state.kind === "parent" ? yield* parentBasisOf(delivery) : yield* basisOf(delivery);
      // A merge a restart cut short before its result was stored is not asked for again.
      const saved = yield* readSaved(delivery, pullRequest, basis.author);
      if (saved?.state === "merged") return { type: "merged", merged: true } as const;
      const conflicted: Effect.Effect<never, FactoryPullRequestConflictError> = Effect.gen(
        function* () {
          const base =
            saved === null
              ? null
              : yield* readBaseConflict({
                  worktreePath: basis.worktreePath,
                  branch: state.branch,
                  baseBranch: saved.baseBranch,
                }).pipe(Effect.provideContext(context));
          return yield* new FactoryPullRequestConflictError({
            deliveryId,
            number: pullRequest.number,
            files: [...(base?.files ?? [])],
          });
        },
      );
      // The host would refuse it: the branch has to take in its base first.
      if (saved?.mergeability === "conflicting") return yield* conflicted;
      // Verified alone, the approved commit is merged only on top of everything the base holds.
      if (options.verifiesOnBase) {
        const read = yield* readHeldBase(
          basis.worktreePath,
          state.branch,
          saved,
          basis.approvedSha,
        );
        if ("unread" in read) {
          return yield* new FactoryPullRequestBaseUnreadableError({
            deliveryId,
            number: pullRequest.number,
            reason: read.unread,
          });
        }
        const { base, held } = read;
        if (!held) {
          if (base.files.length > 0) {
            return yield* new FactoryPullRequestConflictError({
              deliveryId,
              number: pullRequest.number,
              files: [...base.files],
            });
          }
          return { type: "base_moved", base: base.sha, branch: base.branch } as const;
        }
      }
      const key = yield* pullRequestKey(basis.author, pullRequest).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (key === null) return yield* new FactoryPullRequestUnwatchableError({ deliveryId });
      // Asked again only once a read shows it did not merge, so a merge whose answer was lost
      // is not sent twice; a read that fails ends the retries.
      const mergedAlready = readSavedOnce(delivery, pullRequest, basis.author).pipe(
        Effect.flatMap((saved) =>
          saved === null
            ? Effect.fail(new FactoryPullRequestUnwatchableError({ deliveryId }))
            : Effect.succeed(saved.state === "merged" ? Option.some(undefined) : Option.none()),
        ),
      );
      yield* retryingHostRequest(
        pullRequestDetails.runAction({
          projectId: delivery.projectId,
          host: key.host,
          repository: key.repository,
          number: pullRequest.number,
          action: "merge",
          expectedHeadSha: basis.approvedSha,
        }),
        mergedAlready,
      ).pipe(
        Effect.catch(
          (
            cause,
          ): Effect.Effect<never, FactoryPullRequestConflictError | FactoryPullRequestMergeError> =>
            MERGE_CONFLICT_TEXT.test(describeHostFailure(cause))
              ? conflicted
              : Effect.fail(
                  new FactoryPullRequestMergeError({
                    deliveryId,
                    number: pullRequest.number,
                    cause,
                  }),
                ),
        ),
      );
      const merged = (yield* readSaved(delivery, pullRequest, basis.author))?.state === "merged";
      return { type: "merged", merged } as const;
    },
  );

  /**
   * Merges the base tip `moved.base` into HEAD at `cwd` with a merge commit under the identity
   * that committed HEAD. A merge that fails is aborted, leaving HEAD as it was.
   */
  const mergeBaseInto = Effect.fn("FactoryPullRequest.mergeBaseInto")(function* (
    cwd: string,
    moved: { readonly base: string; readonly branch: string },
  ) {
    const run = (operation: string, args: ReadonlyArray<string>) =>
      git.execute({
        operation: `FactoryPullRequest.refreshBase.${operation}`,
        cwd,
        args,
        allowNonZeroExit: true,
        timeoutMs: 300_000,
        maxOutputBytes: 1_000_000,
      });
    const failed = (conflicted: boolean) => ({ type: "failed", conflicted }) as const;
    // The approved commit's committer makes the merge, as the branch's commits are made.
    const committer = (yield* run("committer", ["log", "-1", "--format=%cn%x00%ce", "HEAD"])).stdout
      .trim()
      .split("\0");
    const [name, email] = committer;
    if (committer.length !== 2 || !name || !email) return failed(false);
    const merged = yield* run("merge", [
      "-c",
      `user.name=${name}`,
      "-c",
      `user.email=${email}`,
      "merge",
      "--no-ff",
      "--no-edit",
      "-m",
      `chore: bring in ${moved.branch}'s latest changes`,
      moved.base,
    ]);
    if (merged.exitCode !== 0) {
      const unmerged = yield* run("unmerged", ["diff", "--name-only", "--diff-filter=U"]);
      yield* run("abort", ["merge", "--abort"]);
      return failed(unmerged.stdout.trim().length > 0);
    }
    const head = (yield* run("head", ["rev-parse", "--verify", "HEAD^{commit}"])).stdout.trim();
    if (head.length === 0) return failed(false);
    return { type: "merged", head } as const;
  });

  /**
   * A workspace's refresh: each moved base into its repository, every one checked at its approved
   * commit first. When one cannot merge, those merged before it are put back at their approved
   * commits, so no repository keeps part of the round.
   */
  const refreshWorkspace = Effect.fn("FactoryPullRequest.refreshWorkspace")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    repositories: ReadonlyArray<FactoryMovedRepositoryBase>,
  ) {
    const { deliveryId, state } = delivery;
    const missing = new FactoryPullRequestBasisMissingError({ deliveryId });
    const basis = yield* basisOf(delivery);
    const checkouts = yield* checkoutsOf(state);
    if (checkouts === null) return yield* missing;
    const targets = yield* Effect.forEach(repositories, (moved) => {
      const checkout = checkouts.find(({ name }) => name === moved.name);
      const approvedSha = basis.task.receipt.repositories?.find(
        ({ path }) => path === moved.name,
      )?.headSha;
      return checkout === undefined || approvedSha === undefined
        ? Effect.fail(missing)
        : Effect.succeed({ ...moved, cwd: checkout.path, approvedSha });
    });
    for (const target of targets) {
      yield* requireApproved(
        deliveryId,
        { worktreePath: target.cwd, approvedSha: target.approvedSha },
        target.name,
      );
    }
    for (const [at, target] of targets.entries()) {
      const result = yield* mergeBaseInto(target.cwd, target);
      if (result.type === "merged") continue;
      // Each merged before it held its approved commit on a clean tree, checked above.
      for (const done of targets.slice(0, at)) {
        yield* git.execute({
          operation: "FactoryPullRequest.refreshBase.putBack",
          cwd: done.cwd,
          args: ["reset", "--hard", "--quiet", done.approvedSha],
          timeoutMs: 30_000,
        });
      }
      return yield* new FactoryPullRequestBaseMergeError({
        deliveryId,
        baseBranch: target.branch,
        conflicted: result.conflicted,
        repository: target.name,
      });
    }
    const current = yield* readDeliveryWorkspace(basis.worktreePath, checkouts).pipe(
      Effect.provideContext(context),
    );
    yield* Effect.logInfo("Brought in each repository's moved base; verifying again", {
      deliveryId,
      repositories: repositories.map(({ name }) => name),
      headSha: current.headSha,
    });
    return current.headSha;
  });

  /**
   * A round of pins: each merged submodule checked out at its new commit and committed in the
   * repository that pins it, then each such repository's new commit in the one that pins it in
   * turn, innermost first, one commit in each, every one checked at its approved commit first.
   * When one cannot commit, every repository and submodule of the round is put back.
   */
  const refreshPins = Effect.fn("FactoryPullRequest.refreshPins")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
    pins: ReadonlyArray<FactoryMovedPin>,
  ) {
    const { deliveryId, state } = delivery;
    const missing = new FactoryPullRequestBasisMissingError({ deliveryId });
    const basis = yield* basisOf(delivery);
    const checkouts = yield* checkoutsOf(state);
    if (checkouts === null) return yield* missing;
    const approvedOf = (name: string) =>
      basis.task.receipt.repositories?.find(({ path }) => path === name)?.headSha;
    const relativeIn = (owner: string, name: string) =>
      owner === "" ? name : name.slice(owner.length + 1);
    const depth = (name: string): number => {
      const owner = checkouts.find((checkout) => checkout.name === name)?.submoduleOf;
      return owner === undefined ? 0 : 1 + depth(owner);
    };
    // Each repository pinning a merged submodule, and each pinning one of those in turn.
    const owners = new Set<string>();
    const addOwner = (name: string) => {
      owners.add(name);
      const owner = checkouts.find((checkout) => checkout.name === name)?.submoduleOf;
      if (owner !== undefined) addOwner(owner);
    };
    for (const pin of pins) addOwner(pin.name);
    const located = <A extends { readonly name: string }>(each: A, name = each.name) => {
      const checkout = checkouts.find((at) => at.name === name);
      const approvedSha = approvedOf(name);
      return checkout === undefined || approvedSha === undefined
        ? Effect.fail(missing)
        : Effect.succeed({
            ...each,
            path: checkout.path,
            approvedSha,
            submoduleOf: checkout.submoduleOf,
          });
    };
    const targets = (yield* Effect.forEach([...owners], (name) => located({ name }))).toSorted(
      (a, b) => depth(b.name) - depth(a.name),
    );
    const moved = yield* Effect.forEach(pins, (pin) => located(pin, pin.submodule));
    for (const target of targets) {
      yield* requireApproved(
        deliveryId,
        { worktreePath: target.path, approvedSha: target.approvedSha },
        target.name,
      );
    }
    const putBack = Effect.forEach(
      [
        ...targets.map(({ path, approvedSha }) => ({
          path,
          args: ["reset", "--hard", "--quiet", approvedSha],
        })),
        ...moved.map(({ path, approvedSha }) => ({
          path,
          args: ["checkout", "--quiet", "--detach", approvedSha],
        })),
      ],
      ({ path, args }) =>
        git.execute({
          operation: "FactoryPullRequest.refreshPins.putBack",
          cwd: path,
          args,
          allowNonZeroExit: true,
          timeoutMs: 30_000,
        }),
      { discard: true },
    );
    for (const [at, target] of targets.entries()) {
      const moving = moved.filter((pin) => pin.name === target.name);
      const children = targets
        .slice(0, at)
        .filter(({ submoduleOf }) => submoduleOf === target.name);
      const committed = yield* commitPins({
        ownerPath: target.path,
        moving: moving.map(({ path, commit }) => ({ submodulePath: path, commit })),
        relatives: [
          ...moving.map(({ submodule }) => submodule),
          ...children.map(({ name }) => name),
        ].map((name) => relativeIn(target.name, name)),
      }).pipe(
        Effect.provideContext(context),
        Effect.catchTags({ GitCommandError: () => Effect.succeed(false) }),
      );
      if (committed) continue;
      yield* putBack;
      return yield* new FactoryPullRequestPinError({
        deliveryId,
        repository: target.name,
        submodules: moving.map(({ submodule }) => submodule),
      });
    }
    const current = yield* readDeliveryWorkspace(basis.worktreePath, checkouts).pipe(
      Effect.provideContext(context),
    );
    yield* Effect.logInfo("Pinned each merged submodule to its merged commit; verifying again", {
      deliveryId,
      submodules: pins.map(({ submodule }) => submodule),
      headSha: current.headSha,
    });
    return current.headSha;
  });

  const refreshBase: FactoryPullRequest["Service"]["refreshBase"] = Effect.fn(
    "FactoryPullRequest.refreshBase",
  )(
    function* (delivery, effect) {
      if ("pins" in effect) return yield* refreshPins(delivery, effect.pins);
      if ("repositories" in effect) {
        return yield* refreshWorkspace(delivery, effect.repositories);
      }
      const { deliveryId, state } = delivery;
      const basis =
        state.kind === "parent" ? yield* parentBasisOf(delivery) : yield* basisOf(delivery);
      yield* requireApproved(deliveryId, basis);
      const result = yield* mergeBaseInto(basis.worktreePath, effect);
      if (result.type === "failed") {
        return yield* new FactoryPullRequestBaseMergeError({
          deliveryId,
          baseBranch: effect.branch,
          conflicted: result.conflicted,
        });
      }
      yield* Effect.logInfo("Brought in the base branch's latest changes; verifying again", {
        deliveryId,
        baseBranch: effect.branch,
        base: effect.base,
        headSha: result.head,
      });
      return result.head;
    },
    (self, delivery, effect) =>
      self.pipe(
        Effect.catchTags({
          GitCommandError: () =>
            Effect.fail(
              new FactoryPullRequestBaseMergeError({
                deliveryId: delivery.deliveryId,
                baseBranch:
                  "pins" in effect
                    ? ""
                    : "repositories" in effect
                      ? (effect.repositories[0]?.branch ?? "")
                      : effect.branch,
                conflicted: false,
              }),
            ),
        }),
      ),
  );

  /**
   * Each open pull request's base in a workspace, fetched now, that a conflict round merges: those
   * that conflict, or when none does, each its repository's HEAD does not hold.
   */
  const readWorkspaceBase = Effect.fn("FactoryPullRequest.readWorkspaceBase")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
  ) {
    const { deliveryId, state } = delivery;
    const missing = new FactoryPullRequestBasisMissingError({ deliveryId });
    const basis = yield* basisOf(delivery);
    const checkouts = yield* checkoutsOf(state);
    if (checkouts === null) return yield* missing;
    const read = yield* Effect.forEach(
      workspaceMergeOrder(state).flatMap(({ position, pullRequest }) =>
        pullRequest === undefined || pullRequest.outcome !== undefined
          ? []
          : [{ position, pullRequest }],
      ),
      ({ position, pullRequest }) =>
        Effect.gen(function* () {
          const checkout = checkouts[position];
          if (checkout === undefined) return yield* missing;
          const saved = yield* readSaved(delivery, pullRequest, basis.author, checkout.path);
          const read = yield* readHeldBase(checkout.path, state.branch, saved, "HEAD");
          if ("unread" in read) {
            return yield* new FactoryPullRequestBaseUnreadableError({
              deliveryId,
              number: pullRequest.number,
              reason: read.unread,
            });
          }
          return { ...read.base, repository: checkout.name, held: read.held };
        }),
    );
    const moved = read.filter(({ held }) => !held);
    const conflicting = moved.filter(({ files }) => files.length > 0);
    return {
      repositories: (conflicting.length > 0 ? conflicting : moved).map(
        ({ held: _, ...base }): FactoryRepositoryBaseConflict => base,
      ),
    };
  });

  const readBase: FactoryPullRequest["Service"]["readBase"] = Effect.fn(
    "FactoryPullRequest.readBase",
  )(function* (delivery) {
    const { deliveryId, state } = delivery;
    const { pullRequest } = state;
    if (pullRequest === null) return yield* new FactoryPullRequestBasisMissingError({ deliveryId });
    if (state.repositories !== undefined) return yield* readWorkspaceBase(delivery);
    const basis =
      state.kind === "parent" ? yield* parentBasisOf(delivery) : yield* basisOf(delivery);
    const saved = yield* readSaved(delivery, pullRequest, basis.author);
    const base =
      saved === null
        ? { unread: HOST_UNREAD }
        : basis.worktreePath === null
          ? { unread: "The delivery has no worktree to fetch its base in." }
          : yield* readBaseOrUnread({
              worktreePath: basis.worktreePath,
              branch: state.branch,
              baseBranch: saved.baseBranch,
            }).pipe(Effect.provideContext(context));
    if (isBaseUnread(base)) {
      return yield* new FactoryPullRequestBaseUnreadableError({
        deliveryId,
        number: pullRequest.number,
        reason: base.unread,
      });
    }
    return base;
  });

  return FactoryPullRequest.of({
    open,
    merge,
    refreshBase,
    readBase,
    readOutcome,
    watch,
    recover,
    release,
    closeOutItems,
    holdCancelledItem,
    pushEnded,
    removeEndedWorktree,
    closeOutWorktree,
    mergedHead,
    mergedHeads,
  });
});

/**
 * The PR stages' work, reading command records and stored events from the database every
 * orchestration store shares, to find the watches Factory's own commands started and the wakes
 * core committed.
 */
export const layer = Layer.effect(FactoryPullRequest, make).pipe(
  Layer.provide(Layer.mergeAll(CommandReceiptStore.layer, EventStore.layer)),
);
