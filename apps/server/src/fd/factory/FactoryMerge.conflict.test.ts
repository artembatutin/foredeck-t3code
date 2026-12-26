import { assert, describe, it } from "@effect/vitest";
import { MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { PullRequestOperationError } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as GitHubRequestPolicy from "@t3tools/source-control-github/server/GitHubRequestPolicy";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as AutomaticTurnGate from "../../orchestration-v2/AutomaticTurnGate.ts";
import * as Factory from "./index.ts";
import {
  authorCommits,
  drainFactory,
  fakePullRequest,
  git,
  type Services,
  stateOf,
  threadProjection,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import {
  authorAndReview,
  awaitedRun,
  itemStatus,
  linkOf,
  passingReview,
  reviewPasses,
  statusWrites,
} from "./testkit/followThrough.ts";

/**
 * Factory's automatic merge on the server's real stack when the branch conflicts with its base:
 * the delivery runs a conflict round on its author thread rather than blocking on the refusal.
 */

/** GitHub's answer to merging a pull request that conflicts with its base, as fd-he4qwg got it. */
const conflictRefusal = new PullRequestOperationError({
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
      status: 200,
      githubErrors: ["Pull Request has merge conflicts"],
    }),
  }),
});

/** A refusal for any other reason: a required check has not passed. */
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

const automatic = (writes: ReturnType<typeof statusWrites>) =>
  ({ work: writes.work, closeOnMerge: false, autoStart: true, merge: "automatic" }) as const;

/** Someone lands a change to `export.ts` on the base while the delivery works; its new tip. */
const baseChangesExport = (root: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.writeFileString(path.join(root, "export.ts"), "export const x = 2;\n");
    yield* git(root, ["add", "-A"]);
    yield* git(root, [
      "-c",
      "user.name=Grace Hopper",
      "-c",
      "user.email=grace@example.com",
      "commit",
      "--no-verify",
      "-m",
      "feat: export two",
    ]);
    yield* git(root, ["push", "origin", "main"]);
    return (yield* git(root, ["rev-parse", "HEAD"])).trim();
  });

/** The author's conflict round: merges the base tip, keeps both sides, commits the merge. */
const authorResolves = (worktreePath: string, baseTip: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    // Exits 1 with the conflict left in the worktree.
    yield* git(worktreePath, [
      "-c",
      "user.name=Ada Lovelace",
      "-c",
      "user.email=ada@example.com",
      "merge",
      "--no-ff",
      "--no-commit",
      baseTip,
    ]).pipe(Effect.ignore);
    yield* fileSystem.writeFileString(
      path.join(worktreePath, "export.ts"),
      "export const x = 1;\nexport const y = 2;\n",
    );
    yield* git(worktreePath, ["add", "-A"]);
    yield* git(worktreePath, [
      "-c",
      "user.name=Ada Lovelace",
      "-c",
      "user.email=ada@example.com",
      "commit",
      "--no-verify",
      "-m",
      "chore(merge): bring main into the branch",
    ]);
    return (yield* git(worktreePath, ["rev-parse", "HEAD"])).trim();
  });

/** The last message Factory sent the thread. */
const lastTurnText = (threadId: ThreadId) =>
  threadProjection(threadId).pipe(
    Effect.orDie,
    Effect.map((thread) => thread.messages.findLast(({ role }) => role === "user")?.text ?? ""),
  );

/** A single item authored and reviewed on its base, published. */
const deliverOnBase = (world: Parameters<Parameters<typeof withProject>[1]>[0]) =>
  Effect.gen(function* () {
    const author = yield* world.start;
    yield* authorAndReview(
      world,
      author,
      author.worktreePath,
      "feat: add the export button",
      "export const x = 1;\n",
    );
    yield* drainFactory;
    return author;
  }).pipe(Effect.orDie);

/** A single item authored against a base that then changed the same file, reviewed, published. */
const deliverAgainstMovedBase = (world: Parameters<Parameters<typeof withProject>[1]>[0]) =>
  Effect.gen(function* () {
    const author = yield* world.start;
    const baseTip = yield* baseChangesExport(world.root);
    yield* authorAndReview(
      world,
      author,
      author.worktreePath,
      "feat: add the export button",
      "export const x = 1;\n",
    );
    yield* drainFactory;
    return { author, baseTip };
  }).pipe(Effect.orDie);

/** Presents the delivery's own watch wakes to the gate, as the watch reactor does. */
const presentWake = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const gate = yield* AutomaticTurnGate.AutomaticTurnGate;
    const link = yield* linkOf(threadId, fakePullRequest.number);
    const watch = link.watch ?? assert.fail("The delivery's pull request is not watched.");
    const ran: Array<string> = [];
    const handled = (changes: AutomaticTurnGate.PullRequestWakeTurn["changes"]) =>
      gate
        .admit(
          {
            kind: "pull_request_wake",
            threadId,
            messageId: MessageId.make(`message:pr-watch:${changes.join("-")}`),
            key: link.url,
            pullRequest: {
              host: link.host,
              repository: link.repository,
              number: link.number,
              url: link.url,
            },
            watchStartedAt: watch.startedAt,
            ending: null,
            changes,
          },
          Effect.sync(() => void ran.push(changes.join(","))),
        )
        .pipe(
          Effect.map((outcome) => outcome._tag === "NotNow" && outcome.reason === "handled"),
          Effect.orDie,
        );
    return { ran, handled };
  });

describe("Factory's automatic merge of a branch that conflicts with its base", () => {
  it.live("runs a conflict round on the author thread when the host refuses the merge", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          // The base takes a conflicting change after Factory read it, and the host refuses.
          let baseTip = "";
          const moveBaseThenRefuse = baseChangesExport(world.root).pipe(
            Effect.orDie,
            Effect.flatMap((tip) => {
              baseTip = tip;
              return Effect.fail(conflictRefusal);
            }),
          );
          world.hostMergeAnswers.push(
            Effect.provideContext(
              moveBaseThenRefuse,
              yield* Effect.context<Effect.Services<typeof moveBaseThenRefuse>>(),
            ),
          );
          const author = yield* deliverOnBase(world);

          assert.lengthOf(world.hostedMerges, 1);
          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.status, "running");
          assert.isNull(state.block);
          assert.strictEqual(state.stage, "follow_through");
          assert.strictEqual(state.followThrough?.rounds, 1);
          assert.strictEqual(
            state.awaiting?.type === "run" && state.awaiting.threadId,
            author.threadId,
          );
          // The branch's own commits are judged from the base it is asked to merge.
          assert.strictEqual(state.baseline, baseTip);
          const turn = yield* lastTurnText(author.threadId);
          assert.include(turn, `\`${baseTip}\``);
          assert.include(turn, "- `export.ts`");

          // The watch sees the conflict too. While the round merges the base only that is handled;
          // with other news, or once the round is over, the author is woken.
          const { ran, handled } = yield* presentWake(author.threadId);
          assert.deepStrictEqual(yield* handled(["conflicting"]), true);
          assert.deepStrictEqual(yield* handled(["no-checks"]), true);
          assert.deepStrictEqual(yield* handled(["conflicting", "checks-failed"]), false);
          assert.deepStrictEqual(ran, ["conflicting,checks-failed"]);

          // The round resolves, verify and review pass, and the PR stage merges again.
          const round = yield* awaitedRun(author.deliveryId);
          const resolved = yield* authorResolves(author.worktreePath, baseTip);
          yield* world.endRun(round.runId, "completed");
          yield* drainFactory;
          assert.deepStrictEqual(yield* handled(["conflicting"]), false);
          assert.deepStrictEqual(yield* handled(["no-checks"]), true);
          yield* reviewPasses(world, author.deliveryId);
          yield* drainFactory;

          assert.deepStrictEqual(
            world.hostedMerges.map(({ expectedHeadSha }) => expectedHeadSha),
            [world.hostedMerges[0]?.expectedHeadSha, resolved],
          );
          const done = yield* stateOf(author.deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(done.pullRequest?.outcome, "merged");
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
        }),
      { ...automatic(writes), automaticTurnGate: true },
    );
  });

  it.live("runs one without asking when the host reports the pull request as conflicting", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          world.setHostedMergeability(fakePullRequest.number, "conflicting");
          const { author } = yield* deliverAgainstMovedBase(world);

          assert.lengthOf(world.hostedMerges, 0);
          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.status, "running");
          assert.strictEqual(state.stage, "follow_through");
          assert.include(yield* lastTurnText(author.threadId), "- `export.ts`");
        }),
      automatic(writes),
    );
  });

  it.live("still blocks on a merge refused for another reason", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          world.hostMergeAnswers.push(Effect.fail(checksRefusal));
          const author = yield* deliverOnBase(world);

          const state = yield* stateOf(author.deliveryId);
          assert.strictEqual(state.status, "blocked");
          assert.strictEqual(state.block?.reason, "effect_failed");
          assert.include(
            state.block?.reason === "effect_failed" ? state.block.detail : "",
            "Required status check is expected",
          );
        }),
      automatic(writes),
    );
  });
});

/** Someone lands `export.ts`, or `file`, with `text` on the remote main at `root`; its new tip. */
const baseLands = (root: string, file: string, text: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.writeFileString(path.join(root, file), text);
    yield* git(root, ["add", "-A"]);
    yield* git(root, [
      "-c",
      "user.name=Grace Hopper",
      "-c",
      "user.email=grace@example.com",
      "commit",
      "--no-verify",
      "-m",
      `feat: land ${file}`,
    ]);
    yield* git(root, ["push", "origin", "main"]);
    return (yield* git(root, ["rev-parse", "HEAD"])).trim();
  }).pipe(Effect.orDie);

/** Reviews of a workspace cite a file by its repository. */
const workspaceReview = {
  ...passingReview(),
  acceptance: passingReview().acceptance.map((criterion) => ({
    ...criterion,
    paths: ["api/export.ts"],
  })),
};

/** A project of the repositories `api` and `web`, which merge in that order. */
const inWorkspace = <A, E>(
  writes: ReturnType<typeof statusWrites>,
  body: (world: World) => Effect.Effect<A, E, Services>,
  merge: "automatic" | "owner" = "automatic",
) =>
  withProject(verifyCommands.passes, body, {
    ...automatic(writes),
    merge,
    repositories: { names: ["api", "web"] },
  });

/** The author commits `export.ts` in `api` and `web`; the reviewer passes it. */
const deliverWorkspace = (
  world: World,
  author: {
    readonly deliveryId: FactoryDeliveryId;
    readonly runId: Parameters<World["endRun"]>[0];
    readonly worktreePath: string;
  },
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    for (const name of ["api", "web"]) {
      yield* authorCommits(path.join(author.worktreePath, name), `feat: add the ${name} export`);
    }
    yield* world.endRun(author.runId, "completed");
    const reviewer = yield* awaitedRun(author.deliveryId);
    yield* Effect.flatMap(Factory.FactoryService.FactoryService, (factory) =>
      factory.submitReview({ threadId: reviewer.threadId, review: workspaceReview }),
    );
    yield* world.endRun(reviewer.runId, "completed");
    yield* drainFactory;
  }).pipe(Effect.orDie);

describe("Factory's automatic merge of a workspace whose base conflicts", () => {
  it.live("refreshes no repository and runs one conflict round naming repository and file", () => {
    const writes = statusWrites();
    return inWorkspace(writes, (world) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const author = yield* world.start;
        const repository = (name: string) => path.join(author.worktreePath, name);
        // `api`'s base moves cleanly; `web`'s changes the file its author changes too.
        const apiTip = yield* baseLands(path.join(world.root, "api"), "base.txt", "landed\n");
        const webTip = yield* baseLands(
          path.join(world.root, "web"),
          "export.ts",
          "export const x = 2;\n",
        );
        yield* deliverWorkspace(world, author);

        assert.lengthOf(world.hostedMerges, 0);
        const state = yield* stateOf(author.deliveryId);
        const reviewed = state.receipts.at(-1)?.repositories ?? assert.fail("No receipt.");
        const approvedIn = (name: string) =>
          reviewed.find(({ path }) => path === name)?.headSha ?? assert.fail(`No ${name}.`);
        // The first repository's branch is still at its approved commit, without `api`'s base.
        const apiHead = (yield* git(repository("api"), ["rev-parse", "HEAD"])).trim();
        assert.strictEqual(apiHead, approvedIn("api"));
        const holdsApiBase = yield* git(repository("api"), [
          "merge-base",
          "--is-ancestor",
          apiTip,
          "HEAD",
        ]).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        assert.isFalse(holdsApiBase);
        assert.strictEqual(
          (yield* git(repository("web"), ["rev-parse", "HEAD"])).trim(),
          approvedIn("web"),
        );
        // No refresh started; one conflict round runs on the author thread.
        assert.isUndefined(state.refresh);
        assert.strictEqual(state.status, "running");
        assert.strictEqual(state.stage, "follow_through");
        assert.strictEqual(state.followThrough?.rounds, 1);
        assert.strictEqual(
          state.awaiting?.type === "run" && state.awaiting.threadId,
          author.threadId,
        );
        const turn = yield* lastTurnText(author.threadId);
        assert.include(turn, `Repository \`web\`: merge commit \`${webTip}\``);
        assert.include(turn, "Merging it leaves these files conflicted:\n- `export.ts`");
        assert.notInclude(turn, "Repository `api`");
        // `web`'s own commits are judged from the base it is asked to merge.
        assert.strictEqual(
          state.repositories?.find(({ name }) => name === "web")?.baseline,
          webTip,
        );
      }),
    );
  });

  it.live("runs one conflict round when the host reports the second as conflicting", () => {
    const writes = statusWrites();
    return inWorkspace(
      writes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const author = yield* world.start;
          const webTip = yield* baseLands(
            path.join(world.root, "web"),
            "export.ts",
            "export const x = 2;\n",
          );
          yield* deliverWorkspace(world, author);
          const opened = yield* stateOf(author.deliveryId);
          assert.strictEqual(opened.status, "pr_open");
          const web =
            opened.repositories?.find(({ name }) => name === "web")?.pullRequest?.number ??
            assert.fail("No pull request in web.");
          // GitHub reports a pull request whose base moved in a conflicting way as conflicting.
          world.setHostedMergeability(web, "conflicting");

          // The owner's merge.
          const factory = yield* Factory.FactoryService.FactoryService;
          yield* factory.merge(author.deliveryId).pipe(Effect.orDie);
          yield* drainFactory;

          assert.lengthOf(world.hostedMerges, 0);
          const state = yield* stateOf(author.deliveryId);
          assert.isNull(state.block);
          assert.strictEqual(state.status, "running");
          assert.strictEqual(state.stage, "follow_through");
          assert.strictEqual(state.followThrough?.rounds, 1);
          assert.strictEqual(
            state.awaiting?.type === "run" && state.awaiting.threadId,
            author.threadId,
          );
          const turn = yield* lastTurnText(author.threadId);
          assert.include(turn, `Repository \`web\`: merge commit \`${webTip}\``);
          assert.include(turn, "Merging it leaves these files conflicted:\n- `export.ts`");
        }),
      "owner",
    );
  });
});
