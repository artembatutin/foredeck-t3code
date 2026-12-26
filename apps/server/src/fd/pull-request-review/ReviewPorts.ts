import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  type PullRequestRef,
  type PullRequestReviewThread,
  type PullRequestSubmitReviewInput,
} from "@t3tools/contracts/pullRequest";
import { AgentReviewError, type AgentReviewSettings } from "@t3tools/contracts/fd/agent-review";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as GitManager from "../../git/GitManager.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as PullRequestService from "../../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { firstProjectSelection } from "../project-providers/index.ts";

export interface ReviewProject {
  readonly workspaceRoot: string;
  readonly settings: AgentReviewSettings;
  /** The Agent review model, else the project's default; undefined when neither may run. */
  readonly modelSelection: ModelSelection | undefined;
  readonly runtimeMode: RuntimeMode;
}

export interface ReviewCheckout {
  readonly worktreePath: string;
  readonly branch: string;
  readonly title: string;
  readonly url: string;
  readonly headBranch: string;
  readonly baseBranch: string;
}

export interface ReviewLaunch {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly worktreePath: string;
  readonly branch: string;
  readonly text: string;
}

/**
 * Everything a review reaches outside its own store: the project, the checkout, the host, thread
 * launches and the review's worktree. Tests replace it whole.
 */
export class ReviewPorts extends Context.Service<
  ReviewPorts,
  {
    readonly environmentId: Effect.Effect<EnvironmentId>;
    readonly project: (projectId: ProjectId) => Effect.Effect<ReviewProject, AgentReviewError>;
    /** Checks the pull request out in a worktree of its own, as Check out → In a separate worktree. */
    readonly checkout: (input: {
      readonly workspaceRoot: string;
      readonly number: number;
      readonly threadId: ThreadId;
    }) => Effect.Effect<ReviewCheckout, AgentReviewError>;
    /** The pull request's head commit, when the host reports it, and its host kind. */
    readonly head: (
      ref: PullRequestRef,
    ) => Effect.Effect<
      { readonly headSha: string | null; readonly provider: string },
      AgentReviewError
    >;
    /** The pull request's commits, oldest first. */
    readonly commits: (
      ref: PullRequestRef,
    ) => Effect.Effect<ReadonlyArray<string>, AgentReviewError>;
    /** One page of the pull request's diff, or of one commit's diff. */
    readonly diff: (
      ref: PullRequestRef,
      page: { readonly cursor?: string | undefined; readonly commit?: string | undefined },
    ) => Effect.Effect<
      { readonly patch: string; readonly nextCursor: string | null },
      AgentReviewError
    >;
    readonly submitReview: (
      input: PullRequestSubmitReviewInput,
    ) => Effect.Effect<void, AgentReviewError>;
    readonly reviewThreads: (
      ref: PullRequestRef,
    ) => Effect.Effect<ReadonlyArray<PullRequestReviewThread>, AgentReviewError>;
    readonly launch: (input: ReviewLaunch) => Effect.Effect<ThreadId, AgentReviewError>;
    /** The commit a worktree is on, or null when it cannot be read. */
    readonly headCommit: (worktreePath: string) => Effect.Effect<string | null>;
    /** Whether a thread exists and is neither settled, archived nor deleted. */
    /**
     * The threads, of any feature, still open (not settled, archived or deleted) in this worktree,
     * or null when the projections cannot be read.
     */
    readonly openThreadsOnWorktree: (
      worktreePath: string,
    ) => Effect.Effect<ReadonlyArray<ThreadId> | null>;
    readonly settle: (threadId: ThreadId) => Effect.Effect<void>;
    readonly removeWorktree: (input: {
      readonly workspaceRoot: string;
      readonly worktreePath: string;
    }) => Effect.Effect<void>;
  }
>()("t3/fd/pull-request-review/ReviewPorts") {}

const unavailable = (what: string) => (cause: { readonly message: string }) =>
  new AgentReviewError({ reason: "unavailable", message: `${what}: ${cause.message}` });
const hostFailed = (what: string) => (cause: { readonly message: string }) =>
  new AgentReviewError({ reason: "host_failed", message: `${what}: ${cause.message}` });

const make = Effect.gen(function* () {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const git = yield* GitManager.GitManager;
  const gitDriver = yield* GitVcsDriver.GitVcsDriver;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  return ReviewPorts.of({
    environmentId: environment.getEnvironmentId,
    project: Effect.fn("ReviewPorts.project")(function* (projectId) {
      const project = Option.getOrUndefined(
        yield* projects.get(projectId).pipe(Effect.mapError(unavailable("Reading the project"))),
      );
      if (project === undefined) {
        return yield* new AgentReviewError({
          reason: "not_found",
          message: "The project is not available on this environment.",
        });
      }
      const resolved = resolveProjectSettings(
        yield* settings.getSettings.pipe(Effect.mapError(unavailable("Reading settings"))),
        project.projectId,
        project,
      ).settings;
      return {
        workspaceRoot: project.workspaceRoot,
        settings: resolved.agentReview,
        modelSelection: firstProjectSelection(
          resolved,
          project.projectId,
          resolved.agentReview.modelSelection,
          resolved.defaultModelSelection,
        ),
        runtimeMode: resolved.defaultRuntimeMode,
      };
    }),
    checkout: Effect.fn("ReviewPorts.checkout")(({ workspaceRoot, number, threadId }) =>
      git
        .preparePullRequestThread({
          cwd: workspaceRoot,
          reference: String(number),
          mode: "worktree",
          threadId,
        })
        .pipe(
          Effect.mapError(hostFailed("Checking out the pull request")),
          Effect.flatMap((prepared) =>
            prepared.worktreePath === null
              ? Effect.fail(
                  new AgentReviewError({
                    reason: "host_failed",
                    message: "The pull request could not be checked out in a worktree.",
                  }),
                )
              : Effect.succeed({
                  worktreePath: prepared.worktreePath,
                  branch: prepared.branch,
                  title: prepared.pullRequest.title,
                  url: prepared.pullRequest.url,
                  headBranch: prepared.pullRequest.headBranch,
                  baseBranch: prepared.pullRequest.baseBranch,
                }),
          ),
        ),
    ),
    head: Effect.fn("ReviewPorts.head")((ref) =>
      pullRequests.summary(ref, { bypassCache: true }).pipe(
        Effect.map((summary) => ({ headSha: summary.headSha ?? null, provider: summary.provider })),
        Effect.mapError(hostFailed("Reading the pull request")),
      ),
    ),
    commits: Effect.fn("ReviewPorts.commits")((ref) =>
      pullRequests.activity(ref).pipe(
        Effect.map((activity) => activity.commits.map((commit) => commit.oid)),
        Effect.mapError(hostFailed("Reading the pull request's commits")),
      ),
    ),
    diff: Effect.fn("ReviewPorts.diff")((ref, page) =>
      pullRequests
        .diff({
          ...ref,
          ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
          ...(page.commit === undefined ? {} : { commit: page.commit }),
        })
        .pipe(
          Effect.map((diff) => ({ patch: diff.patch, nextCursor: diff.nextCursor })),
          Effect.mapError(hostFailed("Reading the diff")),
        ),
    ),
    submitReview: Effect.fn("ReviewPorts.submitReview")((input) =>
      pullRequests.submitReview(input).pipe(Effect.mapError(hostFailed("Posting the review"))),
    ),
    reviewThreads: Effect.fn("ReviewPorts.reviewThreads")((ref) =>
      pullRequests.activity(ref).pipe(
        Effect.map((activity) => activity.reviewThreads),
        Effect.mapError(hostFailed("Reading the review threads")),
      ),
    ),
    launch: Effect.fn("ReviewPorts.launch")((input) =>
      launches
        .launch({
          commandId: CommandId.make(`pull-request-review:${input.threadId}`),
          threadId: input.threadId,
          projectId: input.projectId,
          title: input.title,
          modelSelection: input.modelSelection,
          runtimeMode: input.runtimeMode,
          interactionMode: "default",
          workspaceStrategy: {
            type: "existing_worktree",
            worktreePath: input.worktreePath,
            branch: input.branch,
          },
          createdBy: "user",
          creationSource: "server",
          initialMessage: {
            messageId: MessageId.make(`pull-request-review-message:${input.threadId}`),
            text: input.text,
            attachments: [],
          },
        })
        .pipe(
          Effect.map((launched) => launched.threadId),
          Effect.mapError(unavailable("Starting the thread")),
        ),
    ),
    headCommit: Effect.fn("ReviewPorts.headCommit")((worktreePath) =>
      gitDriver
        .execute({
          operation: "PullRequestReview.headCommit",
          cwd: worktreePath,
          args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
          allowNonZeroExit: true,
          timeoutMs: 30_000,
        })
        .pipe(
          Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() || null : null)),
          Effect.orElseSucceed(() => null),
        ),
    ),
    openThreadsOnWorktree: Effect.fn("ReviewPorts.openThreadsOnWorktree")((worktreePath) =>
      projections.getShellSnapshot({ location: "active", worktreePath }).pipe(
        Effect.map((snapshot) =>
          snapshot.threads
            .filter(
              (shell) =>
                shell.deletedAt === null && shell.settledAt === null && shell.archivedAt === null,
            )
            .map((shell) => shell.id),
        ),
        Effect.orElseSucceed(() => null),
      ),
    ),
    settle: Effect.fn("ReviewPorts.settle")((threadId) =>
      threads
        .closeThread({
          action: "settle",
          threadId,
          commandId: CommandId.make(`pull-request-review-settle:${threadId}`),
          byOwnAgent: false,
        })
        .pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Effect.logWarning("pull request review could not settle its thread", cause),
          ),
        ),
    ),
    removeWorktree: Effect.fn("ReviewPorts.removeWorktree")(({ workspaceRoot, worktreePath }) =>
      gitDriver
        .execute({
          operation: "PullRequestReview.removeWorktree",
          cwd: workspaceRoot,
          args: ["worktree", "remove", "--force", worktreePath],
          timeoutMs: 60_000,
        })
        .pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Effect.logWarning("pull request review could not remove its worktree", cause),
          ),
        ),
    ),
  });
});

export const layer = Layer.effect(ReviewPorts, make);
