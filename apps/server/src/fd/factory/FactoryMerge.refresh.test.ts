import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { type RunId } from "@t3tools/contracts/baseSchemas";
import { PullRequestOperationError } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { FactoryCommand, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as GitHubRequestPolicy from "@t3tools/source-control-github/server/GitHubRequestPolicy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as Factory from "./index.ts";
import * as FactoryStageRunStore from "./persistence/FactoryStageRunStore.ts";
import {
  authorCommits,
  drainFactory,
  git,
  type Services,
  stateOf,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import { awaitedRun, passingReview } from "./testkit/followThrough.ts";

/**
 * Factory's automatic merge on the server's real stack once its base moved: it brings the base
 * into the delivery's branch, verifies that merge commit, pushes it and merges it, with no new
 * review; a failing verify starts a fix round instead. Nothing polls or sleeps.
 */

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

const identity = ["-c", "user.name=Grace Hopper", "-c", "user.email=grace@example.com"];
const authorIdentity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];
const automatic = { merge: "automatic", closeOnMerge: false } as const;

/** A verify command that fails once `base.txt`, which only the moved base holds, is there. */
const failsOnBase: FactoryCommand = {
  executable: process.execPath,
  args: ["-e", "process.exit(require('node:fs').existsSync('base.txt') ? 3 : 0)"],
};

/**
 * A verify command that passes, and that, run on the first refresh (the worktree holds `base.txt`),
 * lands `later.txt` on the remote's main, as another merge would while verify runs.
 */
const movesBaseOnRefresh: FactoryCommand = {
  executable: "sh",
  args: [
    "-c",
    [
      "set -e",
      "[ -f base.txt ] || exit 0",
      "git fetch -q origin main",
      "git cat-file -e FETCH_HEAD:later.txt 2>/dev/null && exit 0",
      'export GIT_INDEX_FILE="$(git rev-parse --git-dir)/later-index"',
      "git read-tree FETCH_HEAD",
      "blob=$(echo 'landed later' | git hash-object -w --stdin)",
      'git update-index --add --cacheinfo "100644,$blob,later.txt"',
      'commit=$(GIT_AUTHOR_NAME=Grace GIT_AUTHOR_EMAIL=grace@example.com GIT_COMMITTER_NAME=Grace GIT_COMMITTER_EMAIL=grace@example.com git commit-tree "$(git write-tree)" -p FETCH_HEAD -m "feat: land a later change")',
      'rm -f "$GIT_INDEX_FILE"',
      'git push -q origin "$commit:refs/heads/main"',
    ].join("\n"),
  ],
};

/** Someone lands `file` on the remote's main while the delivery works; its new tip. */
const baseMoves = (root: string, file = "base.txt") =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.writeFileString(path.join(root, file), "landed meanwhile\n");
    yield* git(root, ["add", file]);
    yield* git(root, [...identity, "commit", "--no-verify", "-m", "feat: land the base change"]);
    yield* git(root, ["push", "origin", "main"]);
    return (yield* git(root, ["rev-parse", "HEAD"])).trim();
  });

/** The host's merge of `branch` into the remote's main, as a merge button makes it. */
const hostMergesInto = (root: string, branch: string) =>
  Effect.gen(function* () {
    yield* git(root, ["fetch", "origin", `refs/heads/${branch}`]);
    yield* git(root, [
      ...identity,
      "merge",
      "--no-ff",
      "-m",
      `feat: merge ${branch}`,
      "FETCH_HEAD",
    ]);
    yield* git(root, ["push", "origin", "main"]);
  }).pipe(Effect.orDie);

/** A commit and its parents, as the project's repository holds them. */
const parentsOf = (root: string, commit: string) =>
  git(root, ["rev-list", "--parents", "-n", "1", commit]).pipe(
    Effect.map((line) => line.trim().split(" ").slice(1)),
  );

const remoteHead = (root: string, branch: string) =>
  git(root, ["ls-remote", "origin", `refs/heads/${branch}`]).pipe(
    Effect.map((line) => line.trim().split(/\s+/)[0]),
  );

const attemptsOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryStageRunStore.FactoryStageRunStore, (runs) =>
    runs.listByDelivery(deliveryId),
  ).pipe(
    Effect.orDie,
    Effect.map((runs) => runs.map(({ stage, outcome }) => `${stage}:${outcome}`)),
  );

/** The author commits `file`, verify passes and the reviewer passes it. */
const deliver = (
  world: World,
  author: {
    readonly deliveryId: FactoryDeliveryId;
    readonly runId: RunId;
    readonly worktreePath: string;
  },
  file = "export.ts",
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.writeFileString(path.join(author.worktreePath, file), `// ${file}\n`);
    yield* git(author.worktreePath, ["add", "-A"]);
    yield* git(author.worktreePath, [
      ...authorIdentity,
      "commit",
      "--no-verify",
      "-m",
      `feat: add ${file}`,
    ]);
    yield* world.endRun(author.runId, "completed");
    const reviewer = yield* awaitedRun(author.deliveryId);
    const review = passingReview();
    yield* Effect.flatMap(Factory.FactoryService.FactoryService, (factory) =>
      factory.submitReview({
        threadId: reviewer.threadId,
        review: {
          ...review,
          acceptance: review.acceptance.map((criterion) => ({ ...criterion, paths: [file] })),
        },
      }),
    );
    yield* world.endRun(reviewer.runId, "completed");
  }).pipe(Effect.orDie);

/** The remote branch stays after the merge, so a test can read what was pushed to it. */
const keepsRemoteBranch = { ...automatic, cleanup: { deleteRemoteAfterMerge: false } };

describe("Factory's automatic merge of a delivery whose base moved", () => {
  it.live("pushes and merges a verified merge commit, with no new review", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          const baseTip = yield* baseMoves(world.root);
          yield* deliver(world, author);
          yield* drainFactory;

          const state = yield* stateOf(author.deliveryId);
          const [review, ...moreReviews] = state.reviews;
          const reviewed = review?.summary.headSha ?? assert.fail("No review.");
          assert.lengthOf(moreReviews, 0);
          assert.lengthOf(world.hostedMerges, 1);
          const mergedHead = world.hostedMerges[0]?.expectedHeadSha ?? assert.fail("No head.");
          // The host merged a commit on top of the reviewed one and the moved base.
          assert.deepStrictEqual(yield* parentsOf(world.root, mergedHead), [reviewed, baseTip]);
          assert.strictEqual(
            (yield* git(world.root, ["log", "-1", "--format=%s", mergedHead])).trim(),
            "chore: bring in main's latest changes",
          );
          assert.strictEqual(yield* remoteHead(world.root, state.branch), mergedHead);
          // That commit is the one verify passed on last.
          const receipt = state.receipts.at(-1);
          assert.strictEqual(receipt?.headSha, mergedHead);
          assert.strictEqual(receipt?.code, 0);
          assert.strictEqual(state.status, "done");
          assert.strictEqual(state.pullRequest?.outcome, "merged");
          const attempts = yield* attemptsOf(author.deliveryId);
          assert.include(attempts, "refresh:passed");
          assert.lengthOf(
            attempts.filter((attempt) => attempt.startsWith("review:")),
            1,
          );
        }),
      keepsRemoteBranch,
    ),
  );

  it.live("brings the base in again when it moved while the first refresh verified", () =>
    withProject(
      movesBaseOnRefresh,
      (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          const baseTip = yield* baseMoves(world.root);
          yield* deliver(world, author);
          yield* drainFactory;

          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.status, "done");
          assert.lengthOf(state.reviews, 1);
          const reviewed = state.reviews[0]?.summary.headSha ?? assert.fail("No review.");
          assert.lengthOf(world.hostedMerges, 1);
          const mergedHead = world.hostedMerges[0]?.expectedHeadSha ?? assert.fail("No head.");
          // The host merged the second refresh's commit, on top of the first one's.
          yield* git(world.root, ["fetch", "-q", "origin", "main"]);
          const laterTip = (yield* git(world.root, ["rev-parse", "FETCH_HEAD"])).trim();
          const [firstRefresh, mergedBase] = yield* parentsOf(world.root, mergedHead);
          assert.strictEqual(mergedBase, laterTip);
          assert.deepStrictEqual(yield* parentsOf(world.root, firstRefresh ?? ""), [
            reviewed,
            baseTip,
          ]);
          assert.strictEqual(state.receipts.at(-1)?.headSha, mergedHead);
          const attempts = yield* attemptsOf(author.deliveryId);
          assert.lengthOf(
            attempts.filter((attempt) => attempt === "refresh:passed"),
            2,
          );
          assert.lengthOf(
            attempts.filter((attempt) => attempt.startsWith("review:")),
            1,
          );
        }),
      automatic,
    ),
  );

  it.live("starts a fix round when verify fails on the merge commit, and merges nothing", () =>
    withProject(
      failsOnBase,
      (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          const baseTip = yield* baseMoves(world.root);
          yield* deliver(world, author);
          yield* drainFactory;

          assert.lengthOf(world.hostedMerges, 0);
          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.status, "running");
          assert.strictEqual(state.stage, "repair");
          assert.deepStrictEqual(state.rounds, { fix: 1, review: 0 });
          assert.strictEqual(
            state.awaiting?.type === "run" && state.awaiting.threadId,
            author.threadId,
          );
          const failed = state.receipts.at(-1) ?? assert.fail("No receipt.");
          assert.strictEqual(failed.code, 3);
          const reviewed = state.reviews.at(-1)?.summary.headSha;
          assert.deepStrictEqual(yield* parentsOf(world.root, failed.headSha), [reviewed, baseTip]);
          // Its commits are judged from the base it merged from here on.
          assert.strictEqual(state.baseline, baseTip);
          // The merge commit stays in the worktree for the fix; nothing was pushed.
          assert.notStrictEqual(yield* remoteHead(world.root, state.branch), failed.headSha);
          const attempts = yield* attemptsOf(author.deliveryId);
          assert.include(attempts, "refresh:failed");
        }),
      automatic,
    ),
  );

  it.live("merges the approved commit as it is when the base did not move", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const author = yield* world.start;
          yield* deliver(world, author);
          yield* drainFactory;

          const state = yield* stateOf(author.deliveryId);
          const reviewed = state.reviews.at(-1)?.summary.headSha ?? assert.fail("No review.");
          assert.deepStrictEqual(
            world.hostedMerges.map(({ expectedHeadSha }) => expectedHeadSha),
            [reviewed],
          );
          assert.strictEqual(yield* remoteHead(world.root, state.branch), reviewed);
          assert.lengthOf(state.receipts, 1);
          assert.strictEqual(state.status, "done");
          const attempts = yield* attemptsOf(author.deliveryId);
          assert.notInclude(
            attempts.map((attempt) => attempt.split(":")[0]),
            "refresh",
          );
        }),
      keepsRemoteBranch,
    ),
  );

  it.live("merges a second delivery of the project only after verifying it on the first", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          // A second item of the project, committed and on the remote before either starts.
          const work = yield* WorkService.WorkService;
          const other = yield* work
            .createItem(owner, { sourceId: world.itemRef.sourceId, title: "Add the import button" })
            .pipe(Effect.orDie);
          yield* git(world.root, ["add", "-A"]);
          yield* git(world.root, [
            ...identity,
            "commit",
            "--no-verify",
            "-m",
            "docs: add the import task",
          ]);
          yield* git(world.root, ["push", "origin", "main"]);

          const first = yield* world.start;
          const factory = yield* Factory.FactoryService.FactoryService;
          const started = yield* factory.start({ itemRef: other.ref }).pipe(Effect.orDie);
          const second = yield* world.launched(started.deliveryId);
          const firstBranch = (yield* stateOf(first.deliveryId)).branch;
          // The host lands the first merge on the remote's main, as a merge button does.
          const landFirst = hostMergesInto(world.root, firstBranch);
          world.hostMergeAnswers.push(
            Effect.provideContext(
              landFirst,
              yield* Effect.context<Effect.Services<typeof landFirst>>(),
            ),
          );

          yield* deliver(world, first, "export.ts");
          yield* deliver(world, second, "import.ts");
          yield* drainFactory;

          const done = yield* stateOf(first.deliveryId);
          const later = yield* stateOf(second.deliveryId);
          const firstHead = done.reviews.at(-1)?.summary.headSha ?? assert.fail("No review.");
          assert.strictEqual(done.status, "done");
          assert.strictEqual(later.status, "done");
          assert.lengthOf(world.hostedMerges, 2);
          const [firstMerge, secondMerge] = world.hostedMerges;
          assert.strictEqual(firstMerge?.expectedHeadSha, firstHead);
          const secondHead = secondMerge?.expectedHeadSha ?? assert.fail("No second head.");
          // The second merged a commit that holds the first, and verify passed on that commit.
          yield* git(world.root, ["merge-base", "--is-ancestor", firstHead, secondHead]);
          assert.strictEqual(later.receipts.at(-1)?.headSha, secondHead);
          assert.strictEqual(later.receipts.at(-1)?.code, 0);
          assert.lengthOf(later.reviews, 1);
        }),
      automatic,
    ),
  );
});

/** A host's refusal of one merge for a reason of its own: a required check has not passed. */
const checksRefusal = new PullRequestOperationError({
  operation: "runAction",
  detail: "GitHub could not merge the pull request.",
  cause: new PullRequestProviderError({
    provider: SourceControlProviderKind.make("github"),
    operation: "mergeChangeRequest",
    reason: "failed",
    detail: "GitHub could not merge the pull request.",
    cause: new GitHubRequestPolicy.GitHubApiResponseError({
      host: "github.com",
      operation: "mergePullRequest",
      status: 405,
      githubErrors: ["Required status check is expected"],
    }),
  }),
});

/** Reviews of a workspace cite a file by its repository. */
const workspaceReview = {
  ...passingReview(),
  acceptance: passingReview().acceptance.map((criterion) => ({
    ...criterion,
    paths: ["api/export.ts"],
  })),
};

/** A workspace's verify that fails while `web` holds its moved base without the author's fix. */
const failsOnWebBaseUntilFixed: FactoryCommand = {
  executable: "sh",
  args: ["-c", "[ -f web/base.txt ] && [ ! -f web/fixed.txt ] && exit 3; exit 0"],
};

/** A project of the repositories `api` and `web`, which merge in that order. */
const inWorkspace = <A, E>(
  command: FactoryCommand,
  body: (world: World) => Effect.Effect<A, E, Services>,
) =>
  withProject(command, body, {
    ...keepsRemoteBranch,
    repositories: { names: ["api", "web"] },
  });

/** Someone lands `file` on the remote main of the project's repository `name`; its new tip. */
const workspaceBaseMoves = (world: World, name: string, file = "base.txt") =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    return yield* baseMoves(path.join(world.root, name), file);
  }).pipe(Effect.orDie);

/** The author commits in `api` and `web` and the reviewer passes it, as the workspace started. */
const deliverWorkspace = (world: World) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const author = yield* world.start;
    const repository = (name: string) => path.join(author.worktreePath, name);
    for (const name of ["api", "web"]) {
      yield* authorCommits(repository(name), `feat: add the ${name} export`);
    }
    const reviewed = {
      api: (yield* git(repository("api"), ["rev-parse", "HEAD"])).trim(),
      web: (yield* git(repository("web"), ["rev-parse", "HEAD"])).trim(),
    };
    return { ...author, repository, reviewed };
  }).pipe(Effect.orDie);

/** The author's run ends and the reviewer passes the workspace. */
const authorEndsAndReviewPasses = (
  world: World,
  author: { readonly deliveryId: FactoryDeliveryId; readonly runId: RunId },
) =>
  Effect.gen(function* () {
    yield* world.endRun(author.runId, "completed");
    const reviewer = yield* awaitedRun(author.deliveryId);
    yield* Effect.flatMap(Factory.FactoryService.FactoryService, (factory) =>
      factory.submitReview({ threadId: reviewer.threadId, review: workspaceReview }),
    );
    yield* world.endRun(reviewer.runId, "completed");
    yield* drainFactory;
  }).pipe(Effect.orDie);

const pullRequestIn = (
  state: {
    readonly repositories?: ReadonlyArray<{
      readonly name?: string;
      readonly pullRequest?: { readonly number: number };
    }>;
  },
  name: string,
) =>
  state.repositories?.find((each) => each.name === name)?.pullRequest?.number ??
  assert.fail(`No pull request in ${name}.`);

describe("Factory's automatic merge of a workspace whose bases moved", () => {
  it.live("brings in the second repository's moved base, verifies once, then merges both", () =>
    inWorkspace(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* deliverWorkspace(world);
        const webTip = yield* workspaceBaseMoves(world, "web");
        yield* authorEndsAndReviewPasses(world, author);

        const state = yield* stateOf(author.deliveryId);
        assert.strictEqual(state.status, "done");
        assert.lengthOf(state.reviews, 1);
        const api = pullRequestIn(state, "api");
        const web = pullRequestIn(state, "web");
        // `api` merged its reviewed commit; `web` a merge of its reviewed commit and its base.
        const [apiMerge, webMerge, ...more] = world.hostedMerges;
        assert.lengthOf(more, 0);
        assert.deepStrictEqual(apiMerge, { number: api, expectedHeadSha: author.reviewed.api });
        assert.strictEqual(webMerge?.number, web);
        const webHead = webMerge?.expectedHeadSha ?? assert.fail("No head.");
        // The ended delivery's workspace is gone; its commits stay in the project's repository.
        assert.isFalse(yield* (yield* FileSystem.FileSystem).exists(author.repository("web")));
        const webRoot = (yield* Path.Path).join(world.root, "web");
        assert.deepStrictEqual(yield* parentsOf(webRoot, webHead), [author.reviewed.web, webTip]);
        assert.strictEqual(
          (yield* git(webRoot, ["log", "-1", "--format=%s", webHead])).trim(),
          "chore: bring in main's latest changes",
        );
        assert.strictEqual(yield* remoteHead(webRoot, state.branch), webHead);
        // `web`'s own commits are judged from the base it merged from here on.
        assert.strictEqual(
          state.repositories?.find(({ name }) => name === "web")?.baseline,
          webTip,
        );
        // One verify of the workspace before the review, and one of the refresh.
        assert.lengthOf(state.receipts, 2);
        assert.deepStrictEqual(
          state.receipts.at(-1)?.repositories?.map(({ path, headSha }) => [path, headSha]),
          [
            ["api", author.reviewed.api],
            ["web", webHead],
          ],
        );
        const attempts = yield* attemptsOf(author.deliveryId);
        assert.lengthOf(
          attempts.filter((attempt) => attempt.startsWith("refresh:")),
          1,
        );
        assert.include(attempts, "refresh:passed");
      }),
    ),
  );

  it.live("puts every repository back at its approved commit when one base cannot merge", () =>
    inWorkspace(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const author = yield* deliverWorkspace(world);
        yield* workspaceBaseMoves(world, "api");
        yield* workspaceBaseMoves(world, "web");
        // `web` refuses every merge commit, after `api`'s base merged.
        const hook = path.join(world.root, "web", ".git", "hooks", "pre-merge-commit");
        yield* fileSystem.writeFileString(hook, "#!/bin/sh\nexit 1\n");
        yield* fileSystem.chmod(hook, 0o755);
        yield* authorEndsAndReviewPasses(world, author);

        assert.lengthOf(world.hostedMerges, 0);
        const blocked = yield* stateOf(author.deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.strictEqual(
          blocked.block?.reason === "effect_failed" ? blocked.block.effect.type : undefined,
          "refresh_base",
        );
        assert.include(
          blocked.block?.reason === "effect_failed" ? blocked.block.detail : "",
          "repository web",
        );
        for (const name of ["api", "web"] as const) {
          assert.strictEqual(
            (yield* git(author.repository(name), ["rev-parse", "HEAD"])).trim(),
            author.reviewed[name],
          );
          assert.strictEqual(
            (yield* git(author.repository(name), ["status", "--porcelain"])).trim(),
            "",
          );
        }
      }),
    ),
  );

  it.live("reviews again the author's fix when verify fails on the refresh", () =>
    inWorkspace(failsOnWebBaseUntilFixed, (world) =>
      Effect.gen(function* () {
        const author = yield* deliverWorkspace(world);
        yield* workspaceBaseMoves(world, "web");
        yield* authorEndsAndReviewPasses(world, author);

        assert.lengthOf(world.hostedMerges, 0);
        const failed = yield* stateOf(author.deliveryId);
        assert.strictEqual(failed.stage, "repair");
        assert.isUndefined(failed.refresh);
        assert.strictEqual(failed.receipts.at(-1)?.code, 3);

        // The author's fix is a change of its own: verified, then reviewed again before merging.
        const fixRound = yield* awaitedRun(author.deliveryId);
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        yield* fileSystem.writeFileString(path.join(author.repository("web"), "fixed.txt"), "ok\n");
        yield* git(author.repository("web"), ["add", "-A"]);
        yield* git(author.repository("web"), [
          ...authorIdentity,
          "commit",
          "--no-verify",
          "-m",
          "fix: keep the export working on the base",
        ]);
        const fixed = (yield* git(author.repository("web"), ["rev-parse", "HEAD"])).trim();
        yield* authorEndsAndReviewPasses(world, { ...author, runId: fixRound.runId });

        const done = yield* stateOf(author.deliveryId);
        assert.strictEqual(done.status, "done");
        assert.lengthOf(done.reviews, 2);
        assert.deepStrictEqual(
          world.hostedMerges.map(({ expectedHeadSha }) => expectedHeadSha),
          [author.reviewed.api, fixed],
        );
      }),
    ),
  );

  it.live("merges the second without another verify once the first merged", () =>
    inWorkspace(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* deliverWorkspace(world);
        // The host merges `api`, landing it on its base, while `web`'s base moves too; it
        // refuses `web` for a check of its own.
        const landApi = Effect.gen(function* () {
          const path = yield* Path.Path;
          const branch = (yield* stateOf(author.deliveryId)).branch;
          yield* hostMergesInto(path.join(world.root, "api"), branch);
          yield* workspaceBaseMoves(world, "web");
        }).pipe(Effect.orDie);
        world.hostMergeAnswers.push(
          Effect.provideContext(landApi, yield* Effect.context<Effect.Services<typeof landApi>>()),
          Effect.fail(checksRefusal),
        );
        yield* authorEndsAndReviewPasses(world, author);

        const blocked = yield* stateOf(author.deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.lengthOf(blocked.receipts, 1);

        // A resume takes the pipeline on to its merge again.
        const factory = yield* Factory.FactoryService.FactoryService;
        yield* factory.resume(author.deliveryId).pipe(Effect.orDie);
        yield* drainFactory;

        const done = yield* stateOf(author.deliveryId);
        assert.strictEqual(done.status, "done");
        const web = pullRequestIn(done, "web");
        assert.lengthOf(world.hostedMerges, 3);
        assert.deepStrictEqual(world.hostedMerges.at(-1), {
          number: web,
          expectedHeadSha: author.reviewed.web,
        });
        // No refresh and no verify after the first merge.
        assert.lengthOf(done.receipts, 1);
        assert.notInclude(
          (yield* attemptsOf(author.deliveryId)).map((attempt) => attempt.split(":")[0]),
          "refresh",
        );
      }),
    ),
  );
});
