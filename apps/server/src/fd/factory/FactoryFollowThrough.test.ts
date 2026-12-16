import { assert, describe, it } from "@effect/vitest";
import { CommandId, type RunId, type ThreadId } from "@t3tools/contracts";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as Factory from "./index.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import * as FactoryStageRunStore from "./persistence/FactoryStageRunStore.ts";
import * as FactoryTaskStore from "./persistence/FactoryTaskStore.ts";
import { toFactoryDelivery } from "./snapshot.ts";
import {
  authorCommits,
  drainFactory,
  drainOrchestration,
  ended,
  fakePullRequest,
  git,
  runReached,
  stateOf,
  verifyCommands,
  withProject,
  type Services,
  type World,
  threadProjection,
} from "./testkit/deliveryHarness.ts";
import { appendingRemoteUrls } from "./testkit/gitProcesses.ts";
import {
  archiveThread,
  authorAndReview,
  awaitedRun,
  cancelledRuns,
  closedComment,
  itemStatus,
  linkOf,
  openSingle,
  passingReview,
  reviewPasses,
  settleThread,
  statusWrites,
  syncPullRequest,
  threadShell,
  unarchiveThread,
  type WakeReport,
  wakeThread,
  watchPullRequest,
} from "./testkit/followThrough.ts";

/**
 * Follow-through rounds on the real stack: a PR stage watches its pull request on the author thread,
 * and a wake core's watch queues there becomes a round Factory's reactor adopts from core's events,
 * then is settled, verified, reviewed, recorded and published through the fakes and the project's
 * verify command. Nothing polls or sleeps: each step drains.
 */

const service = Factory.FactoryService.FactoryService;

/** Waits until the run's provider turn has started, and the effects that started it ran. */
const started = (runId: RunId) =>
  Effect.gen(function* () {
    assert.strictEqual(yield* runReached(runId, ["starting", ...ended]), "starting");
    yield* drainOrchestration;
  });

/** A wake on the thread whose run has started, once Factory has handled what it committed. */
const wakeStarted = (
  threadId: ThreadId,
  number: number,
  url?: string,
  report: WakeReport = "checks-failed",
) =>
  Effect.gen(function* () {
    const runId = yield* wakeThread(threadId, yield* linkOf(threadId, number, url), report);
    yield* started(runId);
    yield* drainFactory;
    return runId;
  });

const attemptsOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryStageRunStore.FactoryStageRunStore, (runs) =>
    runs.listByDelivery(deliveryId),
  ).pipe(
    Effect.orDie,
    Effect.map((runs) => runs.map(({ stage, outcome }) => [stage, outcome])),
  );

/** The receipt core keeps of the command `commandId`, if it took one. */
const receiptOf = (commandId: string) =>
  Effect.flatMap(CommandReceiptStore.CommandReceiptStoreV2, (receipts) =>
    receipts.getByCommandId(CommandId.make(commandId)),
  ).pipe(Effect.orDie);

/** The block a push left once where it goes changed after the gate judged it. */
const CHANGED =
  "Factory could not open the pull request. Nothing was published beyond what was judged: where a push of its branch goes, its remote, upstream or push URLs, changed after what the push would add there was judged. Keep or restore the remote, upstream and push URLs its branch should publish to, then Resume, which judges that destination again before pushing.";

/** The block a push left where the Git that runs it cannot be held to the URLs the gate judged. */
const UNPINNABLE =
  "Factory could not open the pull request. Nothing was published: the Git that runs this project cannot hold a push to only the push URLs that were judged. Update Git on the environment that runs this project to 2.46 or later, then Resume, which judges the destination again before pushing.";

const commentsSince = (world: World, from: number) =>
  world.commentCalls.slice(from).map(({ input }) => input.body);

describe("Factory follow-through: watching the pull request", () => {
  it.live("watches its pull request on the author thread once, through replays", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, reviewer, state } = yield* openSingle(world);
        const link = yield* linkOf(author, fakePullRequest.number);
        const watch = link.watch ?? assert.fail("The PR stage started no watch.");
        assert.strictEqual(link.url, fakePullRequest.url);
        assert.strictEqual(link.source, "created");
        // Only the author thread watches it.
        const reviewerShell = yield* Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
          orchestrator.getThreadShell(reviewer),
        ).pipe(Effect.orDie);
        assert.isUndefined(reviewerShell?.pullRequests?.find(({ watch }) => watch !== undefined));

        // The watch's command id derives from the delivery and the PR effect, and the delivery
        // adopts only wakes committed after it.
        const commandId = CommandId.make(`factory-pr-watch:${deliveryId}:${state.effectsIssued}`);
        const receipt = yield* Effect.flatMap(CommandReceiptStore.CommandReceiptStoreV2, (store) =>
          store.getByCommandId(commandId),
        ).pipe(Effect.orDie, Effect.map(Option.getOrThrow));
        assert.strictEqual(receipt.commandType, "thread.pull-request.watch");
        assert.deepStrictEqual(state.followThrough, {
          watchedAfter: receipt.resultSequence,
          armedAt: receipt.resultSequence,
          // Its own command started the watch, so the watch is Factory's.
          watchStartedAt: watch.startedAt,
          heldUntil: null,
          runs: [],
          pending: [],
          watchEnded: false,
        });

        // The PR step taken again changes nothing.
        const worker = yield* Factory.FactoryWorker.FactoryWorker;
        yield* worker
          .step(deliveryId, {
            type: "pr.opened",
            effectId: state.effectsIssued,
            pullRequest: state.pullRequest ?? assert.fail("No pull request."),
            watch: {
              firstAt: receipt.resultSequence,
              at: receipt.resultSequence + 50,
              armed: true,
              held: watch.startedAt,
            },
          })
          .pipe(Effect.orDie);
        yield* drainFactory;
        assert.deepStrictEqual(yield* stateOf(deliveryId), state);

        // The effect carried out again replays its watch's receipt: no second watch starts.
        const replayed = yield* Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
          orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId,
            threadId: author,
            host: link.host,
            repository: link.repository,
            number: link.number,
            watching: true,
            link: { url: link.url, source: "created" },
          }),
        ).pipe(Effect.orDie);
        assert.strictEqual(replayed.sequence, receipt.resultSequence);
        const after = yield* Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
          orchestrator.getThreadShell(author),
        ).pipe(Effect.orDie);
        const links = after?.pullRequests?.filter(({ number }) => number === link.number) ?? [];
        assert.strictEqual(links.length, 1);
        assert.deepStrictEqual(links[0]?.watch, watch);
      }),
    ),
  );
});

describe("Factory follow-through: adopting a wake", () => {
  it.live("adopts only a wake of its own pull request on its author thread", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, reviewer, state } = yield* openSingle(world);
        const link = yield* linkOf(author, fakePullRequest.number);

        // The owner's own turn on the author thread is theirs.
        const owner = yield* world.ownerTurn(author, "Rename the export button.");
        yield* drainFactory;
        assert.deepStrictEqual(yield* stateOf(deliveryId), state);
        assert.strictEqual(yield* world.endRun(owner, "completed"), "completed");
        assert.deepStrictEqual(yield* stateOf(deliveryId), state);

        // A wake about another pull request on the author thread, and one about its pull request
        // on another thread.
        const other = { ...link, number: 8, url: "https://github.com/acme/alpha/pull/8" };
        yield* watchPullRequest(author, other);
        const otherWake = yield* wakeStarted(author, other.number, other.url);
        assert.deepStrictEqual(yield* stateOf(deliveryId), state);
        yield* world.endRun(otherWake, "completed");
        yield* watchPullRequest(reviewer, link);
        const reviewerWake = yield* wakeStarted(reviewer, link.number, link.url);
        assert.deepStrictEqual(yield* stateOf(deliveryId), state);
        yield* world.endRun(reviewerWake, "completed");
        assert.deepStrictEqual(yield* stateOf(deliveryId), state);

        // Its own pull request's wake on its author thread is a follow-through round.
        const wakeRun = yield* wakeStarted(author, link.number, link.url);
        const adopted = yield* stateOf(deliveryId);
        assert.strictEqual(adopted.status, "running");
        assert.strictEqual(adopted.stage, "follow_through");
        assert.deepStrictEqual(adopted.awaiting, { type: "run", threadId: author, runId: wakeRun });
        assert.deepStrictEqual(adopted.followThrough?.runs, [wakeRun]);
        assert.deepStrictEqual((yield* attemptsOf(deliveryId)).at(-1), ["follow_through", null]);

        // A wake that comes while the round runs is the delivery's, and waits: no second round.
        const during = yield* wakeThread(author, yield* linkOf(author, link.number));
        yield* drainOrchestration;
        yield* drainFactory;
        const kept = yield* stateOf(deliveryId);
        assert.deepStrictEqual(kept.awaiting, adopted.awaiting);
        assert.deepStrictEqual(kept.followThrough?.runs, [wakeRun, during]);
        assert.deepStrictEqual(kept.followThrough?.pending, [during]);
      }),
    ),
  );
});

const STATIC_ANALYSIS = "- src/cart.ts:12 [typescript:S1854] Remove this useless assignment.";

describe("Factory follow-through: a round after its run", () => {
  it.live("verifies, reviews and records an unchanged HEAD afresh, then republishes it", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const opened = yield* openSingle(world);
          const { deliveryId, threadId: author, worktreePath, state } = opened;
          const approved = state.receipts.at(-1)?.headSha ?? assert.fail("No receipt.");
          const watch = (yield* linkOf(author, fakePullRequest.number)).watch;
          const comments = world.commentCalls.length;

          const wakeRun = yield* wakeStarted(author, fakePullRequest.number);
          const woke = (yield* linkOf(author, fakePullRequest.number)).watch;
          assert.strictEqual(woke?.startedAt, watch?.startedAt);
          // The author answers the wake without committing anything.
          yield* world.endRun(wakeRun, "completed");
          const reviewing = yield* stateOf(deliveryId);
          assert.strictEqual(reviewing.stage, "review");
          assert.strictEqual(reviewing.receipts.length, 2);
          assert.strictEqual(reviewing.receipts[1]?.headSha, approved);
          // The round's review starts on a fresh reviewer thread.
          assert.notStrictEqual(reviewing.threads.reviewer, opened.reviewer);
          // Only that review has a pull request, so only it reads what the checks flag on it.
          const openingOf = (threadId: ThreadId | null | undefined) =>
            threadId == null
              ? Effect.succeed("")
              : threadProjection(threadId).pipe(
                  Effect.orDie,
                  Effect.map((thread) => thread.messages.find(({ role }) => role === "user")?.text),
                );
          assert.include(
            yield* openingOf(reviewing.threads.reviewer),
            `Evidence from the pull request's checks:\n${STATIC_ANALYSIS}`,
          );
          assert.notInclude(yield* openingOf(opened.reviewer), STATIC_ANALYSIS);
          yield* reviewPasses(world, deliveryId);

          const reopened = yield* stateOf(deliveryId);
          assert.strictEqual(reopened.status, "pr_open");
          assert.strictEqual(reopened.stage, "pr");
          assert.isNull(reopened.awaiting);
          assert.deepStrictEqual(reopened.pullRequest, state.pullRequest);
          assert.strictEqual(reopened.reviews.length, 2);
          assert.deepStrictEqual(reopened.followThrough?.runs, [wakeRun]);
          // The republish's watch command is later; wakes still count from the first.
          assert.strictEqual(
            reopened.followThrough?.watchedAfter,
            state.followThrough?.watchedAfter,
          );
          assert.isAbove(
            reopened.followThrough?.armedAt ?? 0,
            state.followThrough?.armedAt ?? Number.POSITIVE_INFINITY,
          );
          assert.strictEqual(reopened.followThrough?.watchStartedAt, watch?.startedAt);
          // Published again by its id: a push to the pull request it opened, never a second one.
          assert.strictEqual(world.pullRequestCalls.length, 2);
          const [, republished] = world.pullRequestCalls;
          assert.strictEqual(republished?.input.action, "push");
          assert.strictEqual(republished?.input.expectedHeadSha, approved);
          assert.strictEqual(republished?.input.cwd, worktreePath);
          assert.strictEqual(yield* git(worktreePath, ["rev-parse", "@{upstream}"]), approved);
          // The watch it started goes on as the wake left it: the republish restarted none.
          assert.deepStrictEqual((yield* linkOf(author, fakePullRequest.number)).watch, woke);
          assert.deepStrictEqual((yield* attemptsOf(deliveryId)).slice(-5), [
            ["follow_through", "passed"],
            ["verify", "passed"],
            ["review", "passed"],
            ["record", "passed"],
            ["pr", "passed"],
          ]);
          assert.deepStrictEqual(commentsSince(world, comments), [
            `Factory approved commit ${approved.slice(0, 7)} for this item after verify and review and updated pull request #7 ${fakePullRequest.url}. Factory delivery ${deliveryId}, update 2.`,
          ]);
        }),
      {
        reviewEvidence: ({ number }) =>
          Effect.succeed(number === fakePullRequest.number ? STATIC_ANALYSIS : null),
      },
    ),
  );

  it.live("settles, verifies, reviews and records a fix, and publishes only that commit", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, worktreePath, state } = yield* openSingle(world);
        const approved = state.receipts.at(-1)?.headSha ?? assert.fail("No receipt.");

        const wakeRun = yield* wakeStarted(author, fakePullRequest.number);
        yield* authorCommits(worktreePath, "fix: write the header row", "export const x = 2;\n");
        const fixed = yield* git(worktreePath, ["rev-parse", "HEAD"]);
        assert.notStrictEqual(fixed, approved);
        yield* world.endRun(wakeRun, "completed");
        assert.strictEqual((yield* stateOf(deliveryId)).receipts.at(-1)?.headSha, fixed);
        yield* reviewPasses(world, deliveryId);

        const reopened = yield* stateOf(deliveryId);
        assert.strictEqual(reopened.status, "pr_open");
        assert.deepStrictEqual(reopened.pullRequest, state.pullRequest);
        const [task] = yield* Effect.flatMap(FactoryTaskStore.FactoryTaskStore, (tasks) =>
          tasks.listByDelivery(deliveryId),
        ).pipe(Effect.orDie);
        assert.strictEqual(task?.lastReviewedSha, fixed);
        const [, republished] = world.pullRequestCalls;
        assert.strictEqual(world.pullRequestCalls.length, 2);
        assert.strictEqual(republished?.input.action, "push");
        assert.strictEqual(republished?.input.expectedHeadSha, fixed);
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "@{upstream}"]), fixed);
      }),
    ),
  );

  it.live("blocks on a wake run that fails, publishing nothing", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, state } = yield* openSingle(world);
        const wakeRun = yield* wakeStarted(author, fakePullRequest.number);
        yield* world.endRun(wakeRun, "failed");

        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.deepStrictEqual(blocked.block, {
          reason: "run_ended",
          threadId: author,
          runId: wakeRun,
          runStatus: "failed",
        });
        assert.deepStrictEqual(blocked.receipts, state.receipts);
        assert.strictEqual(world.pullRequestCalls.length, 1);
      }),
    ),
  );
});

describe("Factory follow-through: what a round refuses", () => {
  it.live("pushes nothing once the saved title loses the item's key, until it has it back", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);
        const published = yield* git(worktreePath, ["rev-parse", "@{upstream}"]);
        const title = world.pullRequestCalls[0]?.input.prTitle ?? assert.fail("No title.");

        // Reworded on its host to a Conventional title about nothing in particular.
        world.rewordPullRequest(fakePullRequest.number, "feat: unrelated change");
        const wakeRun = yield* wakeStarted(author, fakePullRequest.number);
        yield* authorCommits(worktreePath, "fix: write the header row", "export const x = 2;\n");
        const fixed = yield* git(worktreePath, ["rev-parse", "HEAD"]);
        yield* world.endRun(wakeRun, "completed");
        yield* reviewPasses(world, deliveryId);

        const refusal = (effectId: number) => ({
          reason: "effect_failed",
          effect: { id: effectId, type: "open_pr" },
          detail:
            "Factory could not open the pull request. Nothing was published: its saved title is not one short Conventional line keeping the item's key. Correct the pull request on the host, then Resume.",
        });
        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.deepStrictEqual(blocked.block as unknown, refusal(blocked.effectsIssued));
        assert.deepStrictEqual(
          world.pullRequestCalls.map(({ input }) => input.action),
          ["create_pr"],
        );
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "@{upstream}"]), published);

        // A resume changes nothing about what the host holds, so it pushes nothing either.
        const factory = yield* service;
        yield* factory.resume(deliveryId).pipe(Effect.orDie);
        yield* drainFactory;
        const again = yield* stateOf(deliveryId);
        assert.strictEqual(again.status, "blocked");
        assert.deepStrictEqual(again.block as unknown, refusal(again.effectsIssued));
        assert.strictEqual(world.pullRequestCalls.length, 1);

        // Reworded back, the same approved commit goes out to the same pull request.
        world.rewordPullRequest(fakePullRequest.number, title);
        yield* factory.resume(deliveryId).pipe(Effect.orDie);
        yield* drainFactory;
        const open = yield* stateOf(deliveryId);
        assert.strictEqual(open.status, "pr_open");
        assert.deepStrictEqual(
          world.pullRequestCalls.map(({ input }) => input.action),
          ["create_pr", "push"],
        );
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "@{upstream}"]), fixed);
      }),
    ),
  );

  it.live("pushes nothing to a recorded legacy pull request on a disallowed branch", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, worktreePath, state } = yield* openSingle(world);
        const published = yield* git(worktreePath, ["rev-parse", "@{upstream}"]);
        const remote = yield* git(worktreePath, ["ls-remote", "origin"]);

        // As a server from before the gate stored it: the delivery and its pull request on the
        // branch that server named, the pull request already open on its host.
        const legacy = `work/${state.branch.slice("feature/".length)}`;
        yield* git(worktreePath, ["branch", "-m", state.branch, legacy]);
        yield* git(worktreePath, ["branch", "--set-upstream-to", `origin/${state.branch}`]);
        const recorded = state.pullRequest ?? assert.fail("No pull request.");
        yield* Effect.flatMap(FactoryDeliveryStore.FactoryDeliveryStore, (deliveries) =>
          deliveries.update(deliveryId, {
            ...state,
            branch: legacy,
            pullRequest: { ...recorded, headBranch: legacy },
          }),
        ).pipe(Effect.orDie);
        const linked = yield* linkOf(author, fakePullRequest.number);

        // A real round: its feedback, a fix, verify and review all still run.
        const wakeRun = yield* wakeStarted(author, fakePullRequest.number);
        yield* authorCommits(worktreePath, "fix: write the header row", "export const x = 2;\n");
        const fixed = yield* git(worktreePath, ["rev-parse", "HEAD"]);
        yield* world.endRun(wakeRun, "completed");
        yield* reviewPasses(world, deliveryId);

        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.strictEqual(blocked.stage, "pr");
        assert.deepStrictEqual(blocked.block, {
          reason: "effect_failed",
          effect: { id: blocked.effectsIssued, type: "open_pr" },
          detail: `Factory could not open the pull request. Nothing was published: its branch "${legacy}" has no feature/, bugfix/, chore/ or docs/ prefix. Cancel this delivery and deliver the item again, which publishes from a compliant branch; any branch, pull request and commits already published stay as they are.`,
        });

        // No push and no new pull request, and only the one from before the rename exists.
        assert.deepStrictEqual(
          world.pullRequestCalls.map(({ input }) => input.action),
          ["create_pr"],
        );
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "@{upstream}"]), published);
        assert.strictEqual(yield* git(worktreePath, ["ls-remote", "origin"]), remote);
        // Its branch, pull request, link and commits stay as they were: nothing renamed or rewritten.
        assert.strictEqual(blocked.branch, legacy);
        assert.deepStrictEqual(blocked.pullRequest, { ...recorded, headBranch: legacy });
        assert.strictEqual(yield* git(worktreePath, ["branch", "--show-current"]), legacy);
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "HEAD"]), fixed);
        const link = yield* linkOf(author, fakePullRequest.number);
        assert.strictEqual(link.url, linked.url);
        assert.strictEqual(link.source, linked.source);
        assert.deepStrictEqual((yield* attemptsOf(deliveryId)).at(-1), ["pr", "blocked"]);
      }),
    ),
  );

  it.live("pushes nothing once where its push goes changes after the gate, until restored", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, worktreePath, state } = yield* openSingle(world);
        const published = yield* git(worktreePath, ["rev-parse", "@{upstream}"]);
        const origin = yield* git(worktreePath, ["remote", "get-url", "origin"]);
        const elsewhere = `${origin.slice(0, -"origin.git".length)}elsewhere.git`;
        yield* git(worktreePath, ["init", "--bare", elsewhere]);
        const remote = yield* git(worktreePath, ["ls-remote", "origin"]);
        const linked = yield* linkOf(author, fakePullRequest.number);

        // The round's push goes through Git's own push, bound to what the gate judged. Inside its
        // action, after the gate read origin, the push URL moves: the remote and branch stay.
        world.publishing.throughDriver = true;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const fileSystem = yield* FileSystem.FileSystem;
        world.publishHooks.push(
          git(worktreePath, ["remote", "set-url", "--push", "origin", elsewhere]).pipe(
            Effect.provideService(GitVcsDriver.GitVcsDriver, driver),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.orDie,
            Effect.asVoid,
          ),
        );
        const wakeRun = yield* wakeStarted(author, fakePullRequest.number);
        yield* authorCommits(worktreePath, "fix: write the header row", "export const x = 2;\n");
        const fixed = yield* git(worktreePath, ["rev-parse", "HEAD"]);
        yield* world.endRun(wakeRun, "completed");
        yield* reviewPasses(world, deliveryId);

        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.strictEqual(blocked.stage, "pr");
        assert.deepStrictEqual(blocked.block, {
          reason: "effect_failed",
          effect: { id: blocked.effectsIssued, type: "open_pr" },
          detail: CHANGED,
        });
        assert.notInclude(JSON.stringify(blocked.block), elsewhere);
        // Nothing went out, there or to origin, and no new pull request was asked for.
        assert.deepStrictEqual(
          world.pullRequestCalls.map(({ input }) => input.action),
          ["create_pr", "push"],
        );
        assert.strictEqual(yield* git(worktreePath, ["ls-remote", elsewhere]), "");
        assert.strictEqual(yield* git(worktreePath, ["ls-remote", "origin"]), remote);
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "@{upstream}"]), published);
        // Its pull request, link, branch and commits stay as they were.
        assert.deepStrictEqual(blocked.pullRequest, state.pullRequest);
        assert.strictEqual(blocked.branch, state.branch);
        assert.strictEqual((yield* linkOf(author, fakePullRequest.number)).url, linked.url);
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "HEAD"]), fixed);
        assert.deepStrictEqual((yield* attemptsOf(deliveryId)).at(-1), ["pr", "blocked"]);

        // Restored, a resume judges origin again and pushes the approved commit to the same pull
        // request.
        yield* git(worktreePath, ["config", "--unset", "remote.origin.pushurl"]);
        const factory = yield* service;
        yield* factory.resume(deliveryId).pipe(Effect.orDie);
        yield* drainFactory;
        const open = yield* stateOf(deliveryId);
        assert.strictEqual(open.status, "pr_open");
        assert.deepStrictEqual(open.pullRequest, state.pullRequest);
        assert.deepStrictEqual(
          world.pullRequestCalls.map(({ input }) => input.action),
          ["create_pr", "push", "push"],
        );
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "@{upstream}"]), fixed);
        assert.strictEqual(yield* git(worktreePath, ["ls-remote", elsewhere]), "");
      }),
    ),
  );

  it.live("pushes nothing where Git cannot hold its push to the URLs judged, until it can", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, worktreePath, state } = yield* openSingle(world);
        const published = yield* git(worktreePath, ["rev-parse", "@{upstream}"]);
        const origin = yield* git(worktreePath, ["remote", "get-url", "origin"]);
        const before = yield* Effect.all([
          git(worktreePath, ["ls-remote", "origin"]),
          git(worktreePath, ["config", "--get-regexp", "^branch\\."]),
        ]);
        const linked = yield* linkOf(author, fakePullRequest.number);

        // The round's push goes through Git's own push, bound to what the gate judged, on a Git
        // that takes per-command settings, so the gate reads origin as ever, but cannot clear a
        // remote's URLs, so the push cannot be held to the ones the gate judged.
        world.publishing.throughDriver = true;
        world.gitProcesses.before = appendingRemoteUrls;
        const wakeRun = yield* wakeStarted(author, fakePullRequest.number);
        yield* authorCommits(worktreePath, "fix: write the header row", "export const x = 2;\n");
        const fixed = yield* git(worktreePath, ["rev-parse", "HEAD"]);
        yield* world.endRun(wakeRun, "completed");
        yield* reviewPasses(world, deliveryId);

        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.strictEqual(blocked.stage, "pr");
        assert.deepStrictEqual(blocked.block, {
          reason: "effect_failed",
          effect: { id: blocked.effectsIssued, type: "open_pr" },
          detail: UNPINNABLE,
        });
        // Only that fixed text: no Git output, URL or spelling the push was pinned with.
        const shown = JSON.stringify(blocked.block);
        for (const hidden of [origin, "fd-pinned-url", "fd-test-empty-remote-url", "GitCommand"]) {
          assert.notInclude(shown, hidden);
        }
        // Nothing went out, no new pull request was asked for, and no ref or upstream moved.
        assert.deepStrictEqual(
          world.pullRequestCalls.map(({ input }) => input.action),
          ["create_pr", "push"],
        );
        assert.deepStrictEqual(
          yield* Effect.all([
            git(worktreePath, ["ls-remote", "origin"]),
            git(worktreePath, ["config", "--get-regexp", "^branch\\."]),
          ]),
          before,
        );
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "@{upstream}"]), published);
        // Its pull request, link, branch and commits stay as they were.
        assert.deepStrictEqual(blocked.pullRequest, state.pullRequest);
        assert.strictEqual(blocked.branch, state.branch);
        assert.strictEqual((yield* linkOf(author, fakePullRequest.number)).url, linked.url);
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "HEAD"]), fixed);
        assert.deepStrictEqual((yield* attemptsOf(deliveryId)).at(-1), ["pr", "blocked"]);

        // On a Git that can, a resume judges origin again and pushes the approved commit to the
        // same pull request.
        world.gitProcesses.before = undefined;
        const factory = yield* service;
        yield* factory.resume(deliveryId).pipe(Effect.orDie);
        yield* drainFactory;
        const open = yield* stateOf(deliveryId);
        assert.strictEqual(open.status, "pr_open");
        assert.deepStrictEqual(open.pullRequest, state.pullRequest);
        assert.deepStrictEqual(
          world.pullRequestCalls.map(({ input }) => input.action),
          ["create_pr", "push", "push"],
        );
        assert.strictEqual(yield* git(worktreePath, ["rev-parse", "@{upstream}"]), fixed);
      }),
    ),
  );

  it.live("blocks on a commit made during the round's review", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);
        const wakeRun = yield* wakeStarted(author, fakePullRequest.number);
        yield* world.endRun(wakeRun, "completed");
        const reviewer = yield* awaitedRun(deliveryId);

        // A commit lands in the worktree while the reviewer reads it.
        yield* authorCommits(worktreePath, "fix: a late change", "export const x = 3;\n");
        yield* Effect.flatMap(service, (factory) =>
          factory.submitReview({ threadId: reviewer.threadId, review: passingReview() }),
        ).pipe(Effect.exit);
        yield* world.endRun(reviewer.runId, "completed");

        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.deepStrictEqual(blocked.block, {
          reason: "code_changed",
          changes: ["head_changed"],
        });
        assert.strictEqual(world.pullRequestCalls.length, 1);
      }),
    ),
  );

  it.live.each([
    { during: "the wake's run", reviewing: false },
    { during: "the round's review", reviewing: true },
  ])(
    "closes out a merge that lands during $during, opening no second pull request",
    ({ reviewing }) =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);
          const link = yield* linkOf(author, fakePullRequest.number);
          const wakeRun = yield* wakeStarted(author, fakePullRequest.number);
          if (reviewing) yield* world.endRun(wakeRun, "completed");
          // The run still working in the worktree when the merge lands.
          const live = reviewing ? (yield* awaitedRun(deliveryId)).runId : wakeRun;

          yield* syncPullRequest(author, link, "merged");
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(done.pullRequest?.outcome, "merged");
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          // That run keeps the worktree; the watch Factory started ended with the merge.
          assert.isTrue(yield* world.exists(worktreePath));
          assert.deepStrictEqual(world.worktreeRemovals, []);
          assert.isUndefined((yield* linkOf(author, fakePullRequest.number)).watch);
          // A review the merge cut short did not pass.
          assert.deepStrictEqual(
            (yield* attemptsOf(deliveryId)).slice(-2),
            reviewing
              ? [
                  ["review", "cancelled"],
                  ["follow_through", "passed"],
                ]
              : [
                  ["pr", "passed"],
                  ["follow_through", "passed"],
                ],
          );

          // The run ends later, and nothing comes of it.
          yield* world.endRun(live, "completed");
          assert.deepStrictEqual(yield* stateOf(deliveryId), done);
          assert.strictEqual(world.pullRequestCalls.length, 1);
        }),
      ),
  );
});

describe("Factory follow-through: wakes that come during a round", () => {
  it.live("runs a wake queued behind the round's run before it verifies the branch", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, worktreePath, state } = yield* openSingle(world);
        const first = yield* wakeStarted(author, fakePullRequest.number);
        const second = yield* wakeThread(author, yield* linkOf(author, fakePullRequest.number));
        yield* drainOrchestration;
        yield* drainFactory;
        assert.deepStrictEqual((yield* stateOf(deliveryId)).followThrough?.pending, [second]);

        // The first answer commits a fix; the second wake's run starts after it, and the round
        // waits for it rather than judging the branch under it.
        yield* authorCommits(worktreePath, "fix: make the checks pass", "export const x = 2;\n");
        yield* world.endRun(first, "completed");
        yield* started(second);
        yield* drainFactory;
        const waiting = yield* stateOf(deliveryId);
        assert.deepStrictEqual(waiting.awaiting, { type: "run", threadId: author, runId: second });
        assert.strictEqual(waiting.stage, "follow_through");
        assert.strictEqual(waiting.receipts.length, state.receipts.length);
        assert.deepStrictEqual(waiting.followThrough?.pending, []);

        // One verify and review cover both answers.
        yield* world.endRun(second, "completed");
        assert.strictEqual((yield* stateOf(deliveryId)).receipts.length, state.receipts.length + 1);
        yield* reviewPasses(world, deliveryId);
        const reopened = yield* stateOf(deliveryId);
        assert.strictEqual(reopened.status, "pr_open");
        assert.deepStrictEqual(reopened.followThrough?.runs, [first, second]);
        assert.deepStrictEqual(reopened.followThrough?.pending, []);
        assert.strictEqual(world.pullRequestCalls.length, 2);
      }),
    ),
  );

  it.live("takes a wake that came during review as the next round once the PR is open again", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, state } = yield* openSingle(world);
        const first = yield* wakeStarted(author, fakePullRequest.number);
        yield* world.endRun(first, "completed");
        const reviewer = yield* awaitedRun(deliveryId);

        // The next wake starts at once on the idle author thread, while the review runs.
        const second = yield* wakeStarted(author, fakePullRequest.number);
        const kept = yield* stateOf(deliveryId);
        assert.deepStrictEqual(kept.awaiting, reviewer);
        assert.deepStrictEqual(kept.followThrough?.runs, [first, second]);
        assert.deepStrictEqual(kept.followThrough?.pending, [second]);
        // Its run ends before the round does, with nothing to hand it to yet.
        yield* world.endRun(second, "completed");
        assert.deepStrictEqual((yield* stateOf(deliveryId)).awaiting, reviewer);

        yield* Effect.flatMap(service, (factory) =>
          factory.submitReview({ threadId: reviewer.threadId, review: passingReview() }),
        );
        yield* world.endRun(reviewer.runId, "completed");
        // Published, then the wake that waited is the next round: its run has ended, so the
        // branch is settled and verified again at once, and reviewed on a fresh thread.
        const next = yield* stateOf(deliveryId);
        assert.strictEqual(world.pullRequestCalls.length, 2);
        assert.strictEqual(next.stage, "review");
        assert.strictEqual(next.receipts.length, state.receipts.length + 2);
        assert.notStrictEqual(next.threads.reviewer, reviewer.threadId);
        assert.deepStrictEqual(next.followThrough?.pending, []);
        yield* reviewPasses(world, deliveryId);

        const reopened = yield* stateOf(deliveryId);
        assert.strictEqual(reopened.status, "pr_open");
        assert.deepStrictEqual(reopened.followThrough?.runs, [first, second]);
        assert.strictEqual(world.pullRequestCalls.length, 3);
        assert.deepStrictEqual(
          world.pullRequestCalls.map(({ input }) => input.action),
          ["create_pr", "push", "push"],
        );
        const rounds = (yield* attemptsOf(deliveryId)).filter(
          ([stage]) => stage === "follow_through",
        );
        assert.deepStrictEqual(rounds, [
          ["follow_through", "passed"],
          ["follow_through", "passed"],
        ]);
      }),
    ),
  );
});

describe("Factory follow-through: a stop with a wake pending", () => {
  it.live("keeps the owner's stop through a wake queued behind the round's run", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, state } = yield* openSingle(world);
        const first = yield* wakeStarted(author, fakePullRequest.number);
        const second = yield* wakeThread(author, yield* linkOf(author, fakePullRequest.number));
        yield* drainOrchestration;
        yield* drainFactory;
        yield* Effect.flatMap(service, (factory) => factory.stop(deliveryId)).pipe(Effect.orDie);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "stopping");

        // The round waits for the queued wake, still stopping.
        yield* world.endRun(first, "completed");
        yield* started(second);
        yield* drainFactory;
        const waiting = yield* stateOf(deliveryId);
        assert.strictEqual(waiting.status, "stopping");
        assert.deepStrictEqual(waiting.awaiting, { type: "run", threadId: author, runId: second });

        // Its end has the branch settled, and the delivery stops where verify would begin.
        yield* world.endRun(second, "completed");
        const stopped = yield* stateOf(deliveryId);
        assert.strictEqual(stopped.status, "stopped");
        assert.strictEqual(stopped.checkpoint, "verify");
        assert.isNull(stopped.awaiting);
        assert.deepStrictEqual(stopped.receipts, state.receipts);
        assert.strictEqual(world.pullRequestCalls.length, 1);
      }),
    ),
  );
});

describe("Factory follow-through: what a wake reports", () => {
  it.live("takes new comments as a round, and passing or absent checks as nothing to repair", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, state } = yield* openSingle(world);
        const passed = yield* wakeStarted(
          author,
          fakePullRequest.number,
          undefined,
          "checks-passed",
        );
        // Its run is the delivery's to cancel, and nothing else changes.
        const noticed = yield* stateOf(deliveryId);
        assert.deepStrictEqual(noticed, {
          ...state,
          followThrough: {
            ...(state.followThrough ?? assert.fail("Not watched.")),
            runs: [passed],
          },
        });
        yield* world.endRun(passed, "completed");
        assert.deepStrictEqual(yield* stateOf(deliveryId), noticed);

        // A repository without CI reports no checks: there is nothing to repair either.
        const none = yield* wakeStarted(author, fakePullRequest.number, undefined, "no-checks");
        yield* world.endRun(none, "completed");
        assert.deepStrictEqual(yield* stateOf(deliveryId), {
          ...noticed,
          followThrough: { ...noticed.followThrough!, runs: [passed, none] },
        });

        const remarks = yield* wakeStarted(author, fakePullRequest.number, undefined, "remarks");
        const adopted = yield* stateOf(deliveryId);
        assert.strictEqual(adopted.status, "running");
        assert.deepStrictEqual(adopted.awaiting, { type: "run", threadId: author, runId: remarks });
        assert.deepStrictEqual(adopted.followThrough?.runs, [passed, none, remarks]);
      }),
    ),
  );

  it.live(
    "past its follow-through limit, stops a check's or bot's wake and adopts a person's comment",
    () =>
      withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const { deliveryId, threadId: author } = yield* openSingle(world);
            const link = yield* linkOf(author, fakePullRequest.number);
            const failing = yield* wakeThread(author, link, "checks-failed");
            yield* drainFactory;
            const blocked = yield* stateOf(deliveryId);
            assert.strictEqual(blocked.status, "blocked");
            assert.deepStrictEqual(blocked.block, {
              reason: "follow_through_exhausted",
              rounds: 0,
              report: "checks failed",
            });
            // Its run is stopped: no round answers it.
            assert.include(yield* cancelledRuns(author, deliveryId), failing);

            const bots = yield* wakeThread(
              author,
              yield* linkOf(author, fakePullRequest.number),
              "bot-remarks",
            );
            yield* drainFactory;
            const stillBlocked = yield* stateOf(deliveryId);
            assert.strictEqual(stillBlocked.status, "blocked");
            assert.deepStrictEqual(stillBlocked.followThrough?.refused, [failing, bots]);
            assert.include(yield* cancelledRuns(author, deliveryId), bots);

            const person = yield* wakeStarted(author, fakePullRequest.number, undefined, "remarks");
            const adopted = yield* stateOf(deliveryId);
            assert.strictEqual(adopted.status, "running");
            assert.isNull(adopted.block);
            assert.deepStrictEqual(adopted.awaiting, {
              type: "run",
              threadId: author,
              runId: person,
            });
            assert.notInclude(yield* cancelledRuns(author, deliveryId), person);
          }),
        { limits: { maxFollowThroughRounds: 0 } },
      ),
  );

  it.live(
    "blocks when core stops watching an unreadable pull request; a resume watches again",
    () =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author, state } = yield* openSingle(world);
          const before = (yield* linkOf(author, fakePullRequest.number)).watch;
          const comments = world.commentCalls.length;

          const notice = yield* wakeStarted(
            author,
            fakePullRequest.number,
            undefined,
            "unreadable",
          );
          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.deepStrictEqual(blocked.block, { reason: "watch_ended" });
          // The notice's run is the delivery's to cancel; core's watch is gone with it, at the
          // sync that queued it.
          assert.deepStrictEqual(blocked.followThrough?.runs, [notice]);
          assert.deepStrictEqual(blocked.followThrough?.pending, []);
          assert.strictEqual(blocked.followThrough?.watchStartedAt, before?.startedAt);
          assert.isAbove(blocked.followThrough?.heldUntil ?? 0, state.followThrough?.armedAt ?? 0);
          assert.isUndefined((yield* linkOf(author, fakePullRequest.number)).watch);
          assert.deepStrictEqual(commentsSince(world, comments), [
            `Factory is blocked on this item and needs you. The pull request's watch ended, so Factory no longer follows its feedback. Resume or cancel the delivery in Foredeck. Factory delivery ${deliveryId}, update 2.`,
          ]);
          yield* world.endRun(notice, "completed");
          assert.deepStrictEqual(yield* stateOf(deliveryId), blocked);
          assert.strictEqual(world.pullRequestCalls.length, 1);

          // The owner's resume publishes the same commit again and starts a new watch.
          yield* Effect.flatMap(service, (factory) => factory.resume(deliveryId)).pipe(
            Effect.orDie,
          );
          yield* drainFactory;
          const reopened = yield* stateOf(deliveryId);
          assert.strictEqual(reopened.status, "pr_open");
          assert.isFalse(reopened.followThrough?.watchEnded);
          assert.deepStrictEqual(reopened.pullRequest, state.pullRequest);
          assert.deepStrictEqual(
            world.pullRequestCalls.map(({ input }) => input.action),
            ["create_pr", "push"],
          );
          const watch = (yield* linkOf(author, fakePullRequest.number)).watch;
          assert.isDefined(watch);
          assert.notStrictEqual(watch?.startedAt, before?.startedAt);
          assert.strictEqual(reopened.followThrough?.watchStartedAt, watch?.startedAt);
        }),
      ),
  );

  it.live("finishes a round when core stops watching during it, then blocks unwatched", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author } = yield* openSingle(world);
        const first = yield* wakeStarted(author, fakePullRequest.number);
        yield* world.endRun(first, "completed");
        const reviewer = yield* awaitedRun(deliveryId);

        // Core stops after too many comment-only updates while the round's review runs.
        const last = yield* wakeStarted(author, fakePullRequest.number, undefined, "exhausted");
        const flagged = yield* stateOf(deliveryId);
        assert.strictEqual(flagged.status, "running");
        assert.isTrue(flagged.followThrough?.watchEnded);
        assert.deepStrictEqual(flagged.followThrough?.runs, [first, last]);
        assert.deepStrictEqual(flagged.followThrough?.pending, []);
        yield* world.endRun(last, "completed");

        yield* Effect.flatMap(service, (factory) =>
          factory.submitReview({ threadId: reviewer.threadId, review: passingReview() }),
        );
        yield* world.endRun(reviewer.runId, "completed");
        // The round's commit is published, but core's ended watch is not started again.
        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.deepStrictEqual(blocked.block, { reason: "watch_ended" });
        assert.deepStrictEqual(
          world.pullRequestCalls.map(({ input }) => input.action),
          ["create_pr", "push"],
        );
        assert.isUndefined((yield* linkOf(author, fakePullRequest.number)).watch);
      }),
    ),
  );
});

describe("Factory follow-through: a pull request whose watch could not start", () => {
  /** A single item whose PR stage published while its author thread was archived. */
  const unwatched = (world: World) =>
    Effect.gen(function* () {
      const author = yield* world.start;
      yield* authorCommits(author.worktreePath, "feat: add the export button");
      yield* world.endRun(author.runId, "completed");
      const reviewer = yield* awaitedRun(author.deliveryId);
      yield* Effect.flatMap(service, (factory) =>
        factory.submitReview({ threadId: reviewer.threadId, review: passingReview() }),
      );
      // The owner archives the author thread, which core then refuses to watch from.
      yield* archiveThread(author.threadId);
      yield* world.endRun(reviewer.runId, "completed");
      const state = yield* stateOf(author.deliveryId);
      return { ...author, state };
    }).pipe(Effect.orDie);

  it.live("records the published pull request and blocks", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { state, threadId } = yield* unwatched(world);
        assert.strictEqual(state.status, "blocked");
        assert.deepStrictEqual(state.pullRequest, {
          ...fakePullRequest,
          headBranch: state.branch,
        });
        assert.deepStrictEqual(state.block, {
          reason: "effect_failed",
          effect: { id: state.effectsIssued, type: "open_pr" },
          detail:
            "Factory opened pull request #7 but could not watch it for feedback: its author thread is archived. Bring the thread back from Settings → Archive, then Resume.",
        });
        assert.isUndefined(state.followThrough);
        assert.strictEqual(world.pullRequestCalls.length, 1);
        // Left archived: bringing it back is the owner's.
        assert.isNotNull((yield* threadShell(threadId)).archivedAt);
      }),
    ),
  );

  it.live.each([
    { change: "closed", status: "cancelled" },
    { change: "merged", status: "done" },
  ] as const)(
    "takes that pull request $change on the host, blocked as it is",
    ({ change, status }) =>
      withProject(verifyCommands.passes, (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author } = yield* unwatched(world);
          const comments = world.commentCalls.length;
          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), change);

          const after = yield* stateOf(deliveryId);
          assert.strictEqual(after.status, status);
          assert.strictEqual(after.pullRequest?.outcome, change);
          assert.strictEqual(world.pullRequestCalls.length, 1);
          if (change === "closed") {
            assert.deepStrictEqual(commentsSince(world, comments), [
              `${closedComment(fakePullRequest.url)} Factory delivery ${deliveryId}, update 2.`,
            ]);
            // Ended: no resume can publish it again.
            const refused = yield* Effect.flatMap(service, (factory) =>
              factory.resume(deliveryId),
            ).pipe(Effect.flip);
            assert.strictEqual(refused._tag, "FactoryResumeRefusedError");
          } else {
            assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          }
        }),
      ),
  );

  it.live("resumes into a push to the same pull request, never a second one", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, state } = yield* unwatched(world);
        yield* unarchiveThread(author);
        yield* Effect.flatMap(service, (factory) => factory.resume(deliveryId)).pipe(Effect.orDie);
        yield* drainFactory;

        const reopened = yield* stateOf(deliveryId);
        assert.strictEqual(reopened.status, "pr_open");
        assert.deepStrictEqual(reopened.pullRequest, state.pullRequest);
        assert.deepStrictEqual(
          world.pullRequestCalls.map(({ input }) => input.action),
          ["create_pr", "push"],
        );
        assert.isDefined((yield* linkOf(author, fakePullRequest.number)).watch);
        assert.isFalse(reopened.followThrough?.watchEnded);
      }),
    ),
  );

  it.live("resumes with its author thread settled: reopens it, then watches", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author } = yield* unwatched(world);
        // Back from the archive, the thread is settled while the delivery sits blocked.
        yield* unarchiveThread(author);
        yield* settleThread(author);
        assert.isNotNull((yield* threadShell(author)).settledAt);
        yield* Effect.flatMap(service, (factory) => factory.resume(deliveryId)).pipe(Effect.orDie);
        yield* drainFactory;

        const reopened = yield* stateOf(deliveryId);
        assert.strictEqual(reopened.status, "pr_open");
        assert.isNull(reopened.block);
        const shell = yield* threadShell(author);
        assert.isNull(shell.settledAt);
        assert.notStrictEqual(shell.settledOverride, "settled");
        assert.isDefined((yield* linkOf(author, fakePullRequest.number)).watch);
        // The unsettle went first, then the watch.
        const unsettle = Option.getOrThrow(
          yield* receiptOf(`factory-pr-unsettle:${deliveryId}:${reopened.effectsIssued}`),
        );
        const watch = Option.getOrThrow(
          yield* receiptOf(`factory-pr-watch:${deliveryId}:${reopened.effectsIssued}`),
        );
        assert.strictEqual(unsettle.status, "accepted");
        assert.strictEqual(watch.status, "accepted");
        assert.isBelow(unsettle.resultSequence, watch.resultSequence);
      }),
    ),
  );
});

describe("Factory follow-through: a pull request on a thread the owner settled", () => {
  it.live("reopens the author thread and watches the pull request, with no resume", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const author = yield* world.start;
        yield* authorCommits(author.worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");
        const reviewer = yield* awaitedRun(author.deliveryId);
        yield* Effect.flatMap(service, (factory) =>
          factory.submitReview({ threadId: reviewer.threadId, review: passingReview() }),
        );
        yield* settleThread(author.threadId);
        yield* world.endRun(reviewer.runId, "completed");

        const state = yield* stateOf(author.deliveryId);
        assert.strictEqual(state.status, "pr_open");
        assert.isNull(state.block);
        assert.isNull((yield* threadShell(author.threadId)).settledAt);
        assert.isDefined((yield* linkOf(author.threadId, fakePullRequest.number)).watch);
        assert.strictEqual(state.followThrough?.watchEnded, false);
      }),
    ),
  );
});

describe("Factory follow-through: a watch the owner started first", () => {
  it.live("keeps the owner's watch Factory found on, through a resume and a cancel", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        // Published while its author thread was archived, so Factory started no watch.
        const author = yield* world.start;
        yield* authorCommits(author.worktreePath, "feat: add the export button");
        yield* world.endRun(author.runId, "completed");
        const reviewer = yield* awaitedRun(author.deliveryId);
        yield* Effect.flatMap(service, (factory) =>
          factory.submitReview({ threadId: reviewer.threadId, review: passingReview() }),
        );
        yield* archiveThread(author.threadId);
        yield* world.endRun(reviewer.runId, "completed");
        assert.strictEqual((yield* stateOf(author.deliveryId)).status, "blocked");

        // The owner brings the thread back and watches the pull request before resuming.
        yield* unarchiveThread(author.threadId);
        const link = yield* linkOf(author.threadId, fakePullRequest.number);
        yield* watchPullRequest(author.threadId, link);
        const owners = (yield* linkOf(author.threadId, fakePullRequest.number)).watch;
        assert.isDefined(owners);
        yield* Effect.flatMap(service, (factory) => factory.resume(author.deliveryId)).pipe(
          Effect.orDie,
        );
        yield* drainFactory;
        const reopened = yield* stateOf(author.deliveryId);
        assert.strictEqual(reopened.status, "pr_open");
        // Core kept the owner's watch, which Factory follows but does not hold.
        assert.deepStrictEqual(
          (yield* linkOf(author.threadId, fakePullRequest.number)).watch,
          owners,
        );
        assert.isNull(reopened.followThrough?.watchStartedAt);

        yield* Effect.flatMap(service, (factory) => factory.cancel(author.deliveryId)).pipe(
          Effect.orDie,
        );
        yield* drainFactory;
        assert.deepStrictEqual(
          (yield* linkOf(author.threadId, fakePullRequest.number)).watch,
          owners,
        );
      }),
    ),
  );
});

describe("Factory merging a pull request by itself", () => {
  it.live("merges the reviewed commit once its pull request opens, then closes the item out", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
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
          const done = yield* stateOf(author.deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(done.pullRequest?.outcome, "merged");
          const reviewedHead = done.reviews.at(-1)?.summary.headSha;
          assert.isDefined(reviewedHead);
          assert.deepStrictEqual(world.hostedMerges, [
            { number: fakePullRequest.number, expectedHeadSha: reviewedHead },
          ]);
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          assert.deepStrictEqual((yield* attemptsOf(author.deliveryId)).slice(-2), [
            ["pr", "passed"],
            ["follow_through", "passed"],
          ]);
        }),
      { merge: "automatic" },
    ),
  );
});

/** Reviews of a workspace cite a file by its repository. */
const workspaceReview = {
  ...passingReview(),
  acceptance: passingReview().acceptance.map((criterion) => ({
    ...criterion,
    paths: ["api/export.ts"],
  })),
};

/**
 * A delivery across `api`, `web` and `docs` run to its open pull requests: the author commits in
 * `api` and `web`, so each has one, and `docs` none.
 */
const openWorkspace = (world: World) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const factory = yield* service;
    const author = yield* world.start;
    const repository = (name: string) => path.join(author.worktreePath, name);
    yield* authorCommits(
      repository("api"),
      "feat: add the export endpoint",
      "export const a = 1;\n",
    );
    yield* authorCommits(repository("web"), "feat: add the export page", "export const w = 1;\n");
    yield* world.endRun(author.runId, "completed");
    const reviewer = yield* awaitedRun(author.deliveryId);
    yield* factory.submitReview({ threadId: reviewer.threadId, review: workspaceReview });
    yield* world.endRun(reviewer.runId, "completed");
    const state = yield* stateOf(author.deliveryId);
    assert.strictEqual(state.status, "pr_open");
    const pullRequestOf = (name: string) =>
      state.repositories?.find((each) => each.name === name)?.pullRequest ??
      assert.fail(`No pull request in ${name}.`);
    return { ...author, repository, state, api: pullRequestOf("api"), web: pullRequestOf("web") };
  }).pipe(Effect.orDie);

/** The workspace's reviewer the delivery awaits passes it. */
const reviewPassesIn = (world: World, deliveryId: FactoryDeliveryId) =>
  Effect.gen(function* () {
    const reviewer = yield* awaitedRun(deliveryId);
    yield* Effect.flatMap(service, (factory) =>
      factory.submitReview({ threadId: reviewer.threadId, review: workspaceReview }),
    );
    yield* world.endRun(reviewer.runId, "completed");
  }).pipe(Effect.orDie);

const inWorkspace = <A, E>(
  body: (world: World) => Effect.Effect<A, E, Services>,
  options: Omit<NonNullable<Parameters<typeof withProject>[2]>, "repositories"> = {},
) =>
  withProject(verifyCommands.passes, body, {
    ...options,
    repositories: { names: ["api", "docs", "web"] },
  }).pipe(Effect.provideService(Factory.FactoryService.SeveralRepositoryStartsForTests, true));

describe("Factory follow-through across several repositories", () => {
  it.live("watches each pull request, and a comment on the second wakes a round", () =>
    inWorkspace((world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, state, api, web } = yield* openWorkspace(world);
        assert.notStrictEqual(api.url, web.url);
        assert.isUndefined(state.repositories?.find(({ name }) => name === "docs")?.pullRequest);
        // Both are watched on the author's thread.
        assert.isDefined((yield* linkOf(author, api.number, api.url)).watch);
        assert.isDefined((yield* linkOf(author, web.number, web.url)).watch);

        const wakeRun = yield* wakeThread(
          author,
          yield* linkOf(author, web.number, web.url),
          "remarks",
        );
        yield* started(wakeRun);
        yield* drainFactory;
        const adopted = yield* stateOf(deliveryId);
        assert.strictEqual(adopted.status, "running");
        assert.strictEqual(adopted.stage, "follow_through");
        assert.deepStrictEqual(adopted.awaiting, { type: "run", threadId: author, runId: wakeRun });
        assert.deepStrictEqual(adopted.followThrough?.runs, [wakeRun]);
      }),
    ),
  );

  it.live(
    "takes comments on two at once as one round, which pushes the moved one and opens a third",
    () =>
      inWorkspace((world) =>
        Effect.gen(function* () {
          const opened = yield* openWorkspace(world);
          const { deliveryId, threadId: author, repository, api, web } = opened;
          const calls = world.pullRequestCalls.length;
          const apiHead = yield* git(repository("api"), ["rev-parse", "HEAD"]);

          // Comments on both come together: the second waits behind the first's run.
          const first = yield* wakeThread(
            author,
            yield* linkOf(author, api.number, api.url),
            "remarks",
          );
          const second = yield* wakeThread(
            author,
            yield* linkOf(author, web.number, web.url),
            "remarks",
          );
          yield* started(first);
          yield* drainFactory;
          const waiting = yield* stateOf(deliveryId);
          assert.deepStrictEqual(waiting.awaiting, { type: "run", threadId: author, runId: first });
          assert.deepStrictEqual(waiting.followThrough?.pending, [second]);

          // The author answers them in `web` and, for the first time, `docs`.
          yield* authorCommits(
            repository("web"),
            "fix: label the export page",
            "export const w = 2;\n",
          );
          yield* authorCommits(
            repository("docs"),
            "docs: describe the export",
            "export const d = 1;\n",
          );
          yield* world.endRun(first, "completed");
          yield* started(second);
          yield* drainFactory;
          assert.deepStrictEqual((yield* stateOf(deliveryId)).awaiting, {
            type: "run",
            threadId: author,
            runId: second,
          });
          yield* world.endRun(second, "completed");

          // One verify and one review of the whole workspace for both.
          const reviewing = yield* stateOf(deliveryId);
          assert.strictEqual(reviewing.stage, "review");
          assert.strictEqual(reviewing.receipts.length, opened.state.receipts.length + 1);
          const reviewer = yield* awaitedRun(deliveryId);
          yield* Effect.flatMap(service, (factory) =>
            factory.submitReview({ threadId: reviewer.threadId, review: workspaceReview }),
          );
          yield* world.endRun(reviewer.runId, "completed");

          const reopened = yield* stateOf(deliveryId);
          assert.strictEqual(reopened.status, "pr_open");
          assert.strictEqual(reopened.reviews.length, opened.state.reviews.length + 1);
          // `web` moved and is pushed to its pull request; `api` did not and is left alone;
          // `docs` gets its pull request now.
          const published = world.pullRequestCalls.slice(calls);
          assert.deepStrictEqual(
            published.map(({ input }) => [input.action, input.cwd]),
            [
              ["push", repository("web")],
              ["create_pr", repository("docs")],
            ],
          );
          assert.strictEqual(
            yield* git(repository("web"), ["rev-parse", "@{upstream}"]),
            yield* git(repository("web"), ["rev-parse", "HEAD"]),
          );
          assert.strictEqual(yield* git(repository("api"), ["rev-parse", "@{upstream}"]), apiHead);
          const docs =
            reopened.repositories?.find(({ name }) => name === "docs")?.pullRequest ??
            assert.fail("No pull request in docs.");
          assert.deepStrictEqual(
            reopened.repositories?.map(({ name, pullRequest }) => [name, pullRequest?.number]),
            [
              ["api", api.number],
              ["docs", docs.number],
              ["web", web.number],
            ],
          );
          // Each now lists the other two, the new one included, and it is watched too.
          for (const [own, others] of [
            [api, [docs, web]],
            [docs, [api, web]],
            [web, [api, docs]],
          ] as const) {
            const body = world.hostedPullRequestBody(own.number);
            for (const other of others) assert.include(body, other.url);
          }
          assert.isDefined((yield* linkOf(author, docs.number, docs.url)).watch);
        }),
      ),
  );

  it.live("leaves the item open while one of two is merged, and closes it once both are", () => {
    const statuses = statusWrites();
    return inWorkspace(
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author, api, web } = yield* openWorkspace(world);
          const factory = yield* service;
          const doneWrites = () =>
            statuses.written.filter(
              ({ ref, status }) => status === "done" && ref.itemId === world.itemRef.itemId,
            );

          yield* syncPullRequest(author, yield* linkOf(author, web.number, web.url), "merged");
          const one = yield* stateOf(deliveryId);
          assert.strictEqual(one.status, "pr_open");
          assert.notStrictEqual(yield* itemStatus(world.itemRef), "done");
          assert.deepStrictEqual(doneWrites(), []);
          // The owner sees which merged and which is still open.
          const shown = toFactoryDelivery(Option.getOrThrow(yield* factory.get(deliveryId)));
          assert.deepStrictEqual(
            shown.repositories?.map(({ path, pullRequest }) => [
              path,
              pullRequest?.outcome ?? null,
            ]),
            [
              ["api", null],
              ["docs", null],
              ["web", "merged"],
            ],
          );
          // The other is still followed: a comment on it starts a round.
          assert.isDefined((yield* linkOf(author, api.number, api.url)).watch);

          yield* syncPullRequest(author, yield* linkOf(author, api.number, api.url), "merged");
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          assert.strictEqual(doneWrites().length, 1);
          // Their watches ended with the merges.
          assert.isUndefined((yield* linkOf(author, api.number, api.url)).watch);
          assert.isUndefined((yield* linkOf(author, web.number, web.url)).watch);
        }),
      { work: statuses.work },
    );
  });

  it.live("shows the one still open, not a finished delivery, once the first opened merges", () =>
    inWorkspace((world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, state, api, web } = yield* openWorkspace(world);
        const factory = yield* service;
        // `api` is the one the delivery recorded first.
        assert.strictEqual(state.pullRequest?.number, api.number);
        yield* syncPullRequest(author, yield* linkOf(author, api.number, api.url), "merged");

        assert.strictEqual((yield* stateOf(deliveryId)).status, "pr_open");
        const shown = toFactoryDelivery(Option.getOrThrow(yield* factory.get(deliveryId)));
        assert.strictEqual(shown.status, "pr_open");
        assert.strictEqual(shown.pullRequest?.number, web.number);
        assert.strictEqual(shown.pullRequest?.url, web.url);
        assert.isUndefined(shown.pullRequest?.outcome);
        assert.deepStrictEqual(
          shown.repositories?.map(({ path, pullRequest }) => [path, pullRequest?.outcome ?? null]),
          [
            ["api", "merged"],
            ["docs", null],
            ["web", null],
          ],
        );
      }),
    ),
  );

  it.live("cancels when one closes with none merged, and blocks naming both once one merged", () =>
    inWorkspace((world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, api, web } = yield* openWorkspace(world);
        const factory = yield* service;
        world.setHostedPullRequestState(api.number, "merged");
        yield* syncPullRequest(author, yield* linkOf(author, api.number, api.url), "merged");
        world.setHostedPullRequestState(web.number, "closed");
        yield* syncPullRequest(author, yield* linkOf(author, web.number, web.url), "closed");
        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.deepStrictEqual(blocked.block, {
          reason: "pull_request_closed",
          merged: [{ repository: "api", number: api.number }],
          closed: [{ repository: "web", number: web.number }],
        });
        assert.strictEqual(
          toFactoryDelivery(Option.getOrThrow(yield* factory.get(deliveryId))).needsYou,
          `Pull request #${web.number} in repository web was closed without merging, but #${api.number} in repository api merged, so the work is only part landed.`,
        );
        assert.notStrictEqual(yield* itemStatus(world.itemRef), "done");

        // Resume verifies and reviews again, then opens a new pull request in `web` only.
        yield* factory.resume(deliveryId);
        yield* drainFactory;
        yield* reviewPassesIn(world, deliveryId);
        const reopened = yield* stateOf(deliveryId);
        assert.strictEqual(reopened.status, "pr_open");
        const again = reopened.repositories?.find(({ name }) => name === "web")?.pullRequest;
        assert.isDefined(again);
        assert.notStrictEqual(again?.number, web.number);
        assert.isUndefined(again?.outcome);
        assert.deepStrictEqual(
          reopened.repositories?.find(({ name }) => name === "api")?.pullRequest,
          { ...api, outcome: "merged" },
        );
      }),
    ).pipe(
      Effect.andThen(
        inWorkspace((world) =>
          Effect.gen(function* () {
            const { deliveryId, threadId: author, api, web } = yield* openWorkspace(world);
            yield* syncPullRequest(author, yield* linkOf(author, web.number, web.url), "closed");
            const cancelled = yield* stateOf(deliveryId);
            assert.strictEqual(cancelled.status, "cancelled");
            // The other's watch Factory started is released with it.
            assert.isUndefined((yield* linkOf(author, api.number, api.url)).watch);
          }),
        ),
      ),
    ),
  );
});
