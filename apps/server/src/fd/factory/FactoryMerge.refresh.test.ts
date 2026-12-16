import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope, type RunId } from "@t3tools/contracts";
import type { FactoryCommand, FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as Factory from "./index.ts";
import * as FactoryStageRunStore from "./persistence/FactoryStageRunStore.ts";
import {
  drainFactory,
  git,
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

/** Someone lands `base.txt` on the remote's main while the delivery works; its new tip. */
const baseMoves = (root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.writeFileString(path.join(root, "base.txt"), "landed meanwhile\n");
    yield* git(root, ["add", "base.txt"]);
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
