import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GitCommandError } from "@t3tools/contracts/git";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  SourceControlProviderError,
  SourceControlProviderKind,
} from "@t3tools/contracts/sourceControl";
import { FactoryDeliveryId, FactoryTaskId } from "@t3tools/contracts/fd/factory";
import * as GitHubRequestPolicy from "@t3tools/source-control-github/server/GitHubRequestPolicy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { withGitFailureDiagnostics } from "../../vcs/GitVcsDriverCore.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { FactoryOwnershipReadError } from "./FactoryActivity.ts";
import { FactoryAdmissionReadError } from "./FactoryAdmission.ts";
import { FactoryChildLookupError } from "./FactoryChildren.ts";
import { FactoryMainCheckError } from "./FactoryMainCheck.ts";
import { FactoryFamilyDepthError } from "./FactoryOwnership.ts";
import * as FactoryPullRequest from "./FactoryPullRequest.ts";
import { FactoryRecordBasisMissingError, FactoryRecordTaskError } from "./FactoryRecord.ts";
import { FactoryReviewBasisMissingError } from "./FactoryReview.ts";
import {
  FactoryPipelineInvalidError,
  FactorySettingsStorageError,
  FactoryUnknownPipelineError,
  FactoryVerifyCommandMissingError,
} from "./FactorySettings.ts";
import * as FactoryThreadEffects from "./FactoryThreadEffects.ts";
import {
  FactoryChildStartError,
  FactoryLaunchWithdrawnError,
  FactoryStageCommandError,
} from "./FactoryWorker.ts";
import { failureSentence } from "./failureDetail.ts";
import { FactoryBranchReadError, FactoryWorktreeMissingError } from "./git/branchFacts.ts";
import { FactoryBranchStartError } from "./git/branchStart.ts";
import { FactoryBranchUnavailableError } from "./git/freshBranch.ts";
import { FactoryHostServerError } from "./git/hostRetry.ts";
import { FactoryRemoteMissingError } from "./git/remote.ts";
import { FactoryStoreError } from "./persistence/errors.ts";
import { FactoryPromptOverrideError } from "./prompts/overrides.ts";
import { FactoryEvidencePathError } from "./review/evidencePaths.ts";
import { FactoryReviewedExecutionRefusedError } from "./reviewedExecution.ts";
import { FactoryEvidenceError } from "./verify/FactoryEvidence.ts";
import {
  FactorySetupFailedError,
  FactoryVerifyCommandError,
  FactoryVerifyShellRequiredError,
} from "./verify/FactoryVerifyRunner.ts";

const deliveryId = FactoryDeliveryId.make("fd-aaaaaa");
const threadId = ThreadId.make("thread-1");
const projectId = ProjectId.make("project-1");
const instanceId = ProviderInstanceId.make("codex");
const github = SourceControlProviderKind.make("github");

/** One of every error class the worker's effects can fail with. */
const factoryErrors = [
  new FactoryStageCommandError({ stage: "review" }),
  new FactoryLaunchWithdrawnError({ deliveryId }),
  new FactoryChildStartError({ child: deliveryId, reason: "baseline_mismatch" }),
  new FactoryOwnershipReadError({ threadId, cause: new Error("db") }),
  new FactoryAdmissionReadError({ root: deliveryId, cause: new Error("db") }),
  new FactoryChildLookupError({
    deliveryId,
    taskId: FactoryTaskId.make("task-1"),
    reason: "ambiguous",
  }),
  new FactoryMainCheckError({ projectId, reason: "worktree" }),
  new FactoryFamilyDepthError({ threadId }),
  new FactoryPullRequest.FactoryPullRequestBasisMissingError({ deliveryId }),
  new FactoryPullRequest.FactoryPullRequestUnapprovedError({
    deliveryId,
    approvedSha: "a".repeat(40),
    headSha: "b".repeat(40),
    clean: false,
  }),
  new FactoryPullRequest.FactoryPublicationRefusedError({
    deliveryId,
    branch: "feature/x",
    problems: [{ target: "branch", rule: "wrong_branch" }],
  }),
  new FactoryPullRequest.FactoryPullRequestPublishedUnapprovedError({
    deliveryId,
    approvedSha: "a".repeat(40),
    publishedSha: null,
  }),
  new FactoryPullRequest.FactoryPullRequestNotOpenedError({ deliveryId, status: "created" }),
  new FactoryPullRequest.FactoryPullRequestUnwatchableError({ deliveryId }),
  new FactoryPullRequest.FactoryPullRequestThreadClosedError({
    deliveryId,
    state: "archived",
    author: true,
  }),
  new FactoryPullRequest.FactoryPullRequestMergeError({
    deliveryId,
    number: 7,
    cause: new Error("socket hang up"),
  }),
  new FactoryPullRequest.FactoryCloseOutChildMissingError({ deliveryId, childId: deliveryId }),
  new FactoryPullRequest.FactoryCloseOutAwaitingSourceError({ deliveryId, itemId: "fd-aaaaaa" }),
  new FactoryRecordBasisMissingError({ deliveryId }),
  new FactoryRecordTaskError({ deliveryId, tasks: 2 }),
  new FactoryReviewBasisMissingError({ deliveryId }),
  new FactorySettingsStorageError({ operation: "get", projectId, cause: new Error("db") }),
  new FactoryUnknownPipelineError({ projectId, pipelineId: "nope" }),
  new FactoryPipelineInvalidError({ projectId, reason: "no_review" }),
  new FactoryVerifyCommandMissingError({ projectId }),
  new FactoryThreadEffects.FactoryProjectMissingError({ projectId }),
  new FactoryThreadEffects.FactoryModelMissingError({ projectId, role: "author" }),
  new FactoryThreadEffects.FactoryRuntimeModeUnavailableError({
    role: "author",
    instanceId,
    runtimeMode: "full-access",
  }),
  new FactoryThreadEffects.FactoryBaselineError({ path: "/repo", ref: "main" }),
  new FactoryThreadEffects.FactoryLaunchRunMissingError({ deliveryId, threadId }),
  new FactoryThreadEffects.FactoryLaunchWatchEndedError({ threadId }),
  new FactoryThreadEffects.FactoryWorkspacePreparationError({ threadId }),
  new FactoryThreadEffects.FactoryTurnBasisMissingError({ deliveryId, turn: "fix-verify" }),
  new FactoryThreadEffects.FactoryMechanicalEffortUnavailableError({ threadId }),
  new FactoryBranchReadError({ operation: "log", path: "/repo" }),
  new FactoryWorktreeMissingError({ path: "/repo" }),
  new FactoryBranchStartError({ path: "/repo", branch: "feature/x" }),
  new FactoryBranchUnavailableError({ base: "feature/x" }),
  new FactoryHostServerError({ host: "GitHub", statuses: [502, 502] }),
  new FactoryRemoteMissingError({ workspaceRoot: "/repo" }),
  new FactoryStoreError({ operation: "deliveries.get", cause: new Error("db") }),
  new FactoryPromptOverrideError({ prompt: "author" }),
  new FactoryEvidencePathError({ path: "/repo/evidence", cause: new Error("fs") }),
  new FactoryReviewedExecutionRefusedError({ reason: "model" }),
  new FactoryEvidenceError({ operation: "write", path: "/evidence", cause: new Error("fs") }),
  new FactorySetupFailedError({ ending: "exited", code: 1 }),
  new FactoryVerifyCommandError({ path: "/repo" }),
  new FactoryVerifyShellRequiredError({ path: "/repo" }),
];

// Work's own errors are private to Work; this carries the same tag and message.
class WorkUnavailable extends Schema.TaggedError<WorkUnavailable>()("WorkUnavailable", {
  detail: Schema.String,
}) {
  override get message() {
    return this.detail;
  }
}

const encodeGitCommandError = Schema.encodeEffect(Schema.fromJsonString(GitCommandError));

const CLASS_TAIL = /\(\w*Error\)\.?$/;

const hostError = (cause: unknown) =>
  new SourceControlProviderError({
    provider: github,
    operation: "createChangeRequest",
    cwd: "/repo",
    detail: "GitHub request failed.",
    cause,
  });

describe("failureSentence", () => {
  it("shows every Factory error's own message, never its class name", () => {
    for (const error of factoryErrors) {
      const detail = failureSentence("open the pull request", error);
      assert.notMatch(detail, CLASS_TAIL, error._tag);
      assert.notInclude(detail, error._tag);
      assert.include(detail, error.message, error._tag);
    }
  });

  it("names Factory once when it could not open the pull request", () => {
    const refused = (
      problem: FactoryPullRequest.FactoryPublicationRefusedError["problems"][number],
    ) =>
      new FactoryPullRequest.FactoryPublicationRefusedError({
        deliveryId,
        branch: "feature/x",
        problems: [problem],
      });
    const errors = [
      new FactoryPullRequest.FactoryPullRequestBasisMissingError({ deliveryId }),
      new FactoryPullRequest.FactoryPullRequestUnapprovedError({
        deliveryId,
        approvedSha: "a".repeat(40),
        headSha: "b".repeat(40),
        clean: true,
      }),
      new FactoryPullRequest.FactoryPullRequestPublishedUnapprovedError({
        deliveryId,
        approvedSha: "a".repeat(40),
        publishedSha: "b".repeat(40),
      }),
      new FactoryPullRequest.FactoryPullRequestNotOpenedError({ deliveryId, status: "created" }),
      refused({ target: "branch", rule: "branch_prefix" }),
      refused({ target: "remote_branch", rule: "branch_prefix", remote: "origin", branch: "x" }),
      refused({ target: "commits", rule: "no_new_commit" }),
      refused({ target: "commit", rule: "ai_attribution", commit: "c".repeat(12) }),
      refused({ target: "ancestor", rule: "ai_attribution", commit: "c".repeat(12) }),
      refused({ target: "destination", rule: "unreadable" }),
      refused({ target: "destination", rule: "changed" }),
      refused({ target: "destination", rule: "unpinnable" }),
      refused({ target: "title", rule: "malformed_title" }),
      refused({ target: "saved_title", rule: "differs" }),
      refused({ target: "saved_head", rule: "differs" }),
      refused({ target: "saved_pull_request", rule: "unreadable" }),
      hostError(
        new GitHubRequestPolicy.GitHubApiResponseError({
          host: "github.com",
          operation: "createChangeRequest",
          status: 401,
        }),
      ),
    ];
    for (const error of errors) {
      const detail = failureSentence("open the pull request", error);
      assert.match(detail, /^Factory could not open the pull request[.:] /, detail);
      assert.strictEqual(detail.match(/\bFactory\b/g)?.length, 1, detail);
    }
  });

  it("says an unmapped error was unexpected, with its message but not its class", () => {
    class ThreadLaunchError extends Schema.TaggedError<ThreadLaunchError>()("ThreadLaunchError", {
      detail: Schema.String,
    }) {
      override get message() {
        return this.detail;
      }
    }
    const detail = failureSentence(
      "launch the author thread",
      new ThreadLaunchError({ detail: "the thread already exists" }),
    );
    assert.strictEqual(
      detail,
      "Factory hit an unexpected error while trying to launch the author thread: the thread already exists.",
    );
    assert.strictEqual(
      failureSentence("launch the author thread", undefined),
      "Factory hit an unexpected error while trying to launch the author thread.",
    );
  });

  it("names the git subcommand and git's first diagnostic line", () => {
    const detail = failureSentence(
      "open the pull request",
      withGitFailureDiagnostics(
        new GitCommandError({
          operation: "GitVcsDriver.pushCurrentBranch.pushWithUpstream",
          command: "git",
          cwd: "/repo",
          reason: "push_rejected_by_remote",
          detail: "The remote rejected the push.",
        }),
        {
          subcommand: "push",
          diagnostic: "! [remote rejected] feature/x -> feature/x (pre-receive hook declined)",
        },
      ),
    );
    assert.strictEqual(
      detail,
      "Factory could not open the pull request: git push failed: ! [remote rejected] feature/x -> feature/x (pre-receive hook declined).",
    );
  });

  it("never shows a token from a remote URL", () => {
    const detail = failureSentence(
      "open the pull request",
      withGitFailureDiagnostics(
        new GitCommandError({
          operation: "GitVcsDriver.pushCurrentBranch.pushWithUpstream",
          command: "git",
          cwd: "/repo",
          detail: "Git command exited with a non-zero status.",
        }),
        {
          subcommand: "push",
          diagnostic:
            "fatal: unable to access 'https://x-access-token:ghs_abcdefghijklmnop1234@github.com/o/r.git/': The requested URL returned error: 403",
        },
      ),
    );
    assert.notInclude(detail, "ghs_abcdefghijklmnop1234");
    assert.notInclude(detail, "x-access-token");
    assert.include(detail, "https://github.com/o/r.git/");
    assert.include(detail, "returned error: 403");

    const hosted = failureSentence(
      "open the pull request",
      new SourceControlProviderError({
        provider: github,
        operation: "createChangeRequest",
        cwd: "/repo",
        detail: "gh: could not push to https://ada:ghp_abcdefghijklmnop1234@github.com/o/r",
      }),
    );
    assert.notInclude(hosted, "ghp_abcdefghijklmnop1234");
    assert.notInclude(hosted, "ada:");
  });

  it("tells a server error, a refusal and a rate limit apart", () => {
    const serverError = failureSentence(
      "open the pull request",
      hostError(
        new GitHubRequestPolicy.GitHubApiResponseError({
          host: "github.com",
          operation: "createChangeRequest",
          status: 500,
        }),
      ),
    );
    const refused = failureSentence(
      "open the pull request",
      hostError(
        new GitHubRequestPolicy.GitHubApiResponseError({
          host: "github.com",
          operation: "createChangeRequest",
          status: 422,
          githubErrors: ["A pull request already exists for o:feature/x."],
        }),
      ),
    );
    const limited = failureSentence(
      "open the pull request",
      hostError(
        new GitHubRequestPolicy.GitHubApiRateLimitError({
          host: "github.com",
          operation: "createChangeRequest",
          retryAt: Date.UTC(2026, 11, 12, 14, 30),
        }),
      ),
    );
    const unreachable = failureSentence(
      "open the pull request",
      hostError(
        new GitHubRequestPolicy.GitHubApiRequestError({
          host: "github.com",
          operation: "createChangeRequest",
          cause: new Error("ECONNRESET"),
        }),
      ),
    );
    assert.strictEqual(
      serverError,
      "Factory could not open the pull request: GitHub answered with a server error (HTTP 500). Resume to try again.",
    );
    assert.strictEqual(
      refused,
      "Factory could not open the pull request: GitHub refused the request with HTTP 422: A pull request already exists for o:feature/x. Fix what it names, then Resume.",
    );
    assert.strictEqual(
      limited,
      "Factory could not open the pull request: GitHub is rate limiting requests; try again after 2026-12-12 14:30 UTC.",
    );
    assert.strictEqual(
      unreachable,
      "Factory could not open the pull request: GitHub could not be reached. Resume to try again.",
    );
  });

  it("mentions a merge conflict only when the host said so", () => {
    const merge = (cause: unknown) =>
      failureSentence(
        "merge the pull request",
        new FactoryPullRequest.FactoryPullRequestMergeError({ deliveryId, number: 7, cause }),
      );
    const dropped = merge(
      hostError(
        new GitHubRequestPolicy.GitHubApiRequestError({
          host: "github.com",
          operation: "merge",
          cause: new Error("ECONNRESET"),
        }),
      ),
    );
    const serverError = merge(
      hostError(
        new GitHubRequestPolicy.GitHubApiResponseError({
          host: "github.com",
          operation: "merge",
          status: 502,
        }),
      ),
    );
    const conflict = merge(
      hostError(
        new GitHubRequestPolicy.GitHubApiResponseError({
          host: "github.com",
          operation: "merge",
          status: 405,
          githubErrors: ["Pull Request is not mergeable: merge conflict"],
        }),
      ),
    );
    for (const detail of [dropped, serverError]) {
      assert.notMatch(detail, /conflict|required check/);
    }
    assert.include(dropped, "GitHub could not be reached");
    assert.include(serverError, "GitHub answered with a server error (HTTP 502)");
    assert.include(
      conflict,
      "GitHub refused the request with HTTP 405: Pull Request is not mergeable: merge conflict",
    );
  });

  it("shows what Work said", () => {
    assert.strictEqual(
      failureSentence(
        "close out the merged pull request",
        new WorkUnavailable({ detail: "Linear is down." }),
      ),
      "Factory could not close out the merged pull request: Linear is down.",
    );
  });
});

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "fd-factory-failure-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(NodeCrypto.layer),
  Layer.provideMerge(NodeServices.layer),
);

const ada = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];

describe("a push the remote rejects", () => {
  it.effect("reads as git's own rejection line", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const git = yield* GitVcsDriver.GitVcsDriver;
      const run = (cwd: string, args: ReadonlyArray<string>) =>
        git.execute({ operation: "test.git", cwd, args, timeoutMs: 10_000 });
      const remote = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-remote-" });
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-local-" });
      yield* run(remote, ["init", "--bare", "-b", "main"]);
      const hook = path.join(remote, "hooks", "pre-receive");
      yield* fileSystem.writeFileString(hook, "#!/bin/sh\necho 'branch is frozen' >&2\nexit 1\n");
      yield* fileSystem.chmod(hook, 0o755);
      yield* run(cwd, ["init", "-b", "main"]);
      yield* run(cwd, [
        ...ada,
        "commit",
        "--no-verify",
        "--no-gpg-sign",
        "--allow-empty",
        "-m",
        "root",
      ]);
      yield* run(cwd, ["remote", "add", "origin", remote]);

      const error = yield* run(cwd, ["push", "origin", "main"]).pipe(Effect.flip);

      const detail = failureSentence("open the pull request", error);
      // Git's line is the server's alone: the error as clients receive it carries none of it.
      const encoded = yield* encodeGitCommandError(error);
      assert.notInclude(encoded, "[remote rejected]");
      assert.notInclude(encoded, "pre-receive");
      assert.strictEqual(
        detail,
        "Factory could not open the pull request: git push failed: ! [remote rejected] main -> main (pre-receive hook declined).",
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
