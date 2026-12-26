import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { PullRequestOperationError } from "@t3tools/contracts/pullRequest";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as Factory from "./index.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import * as FactoryStageRunStore from "./persistence/FactoryStageRunStore.ts";
import { advance } from "./pipeline/engine.ts";
import {
  authorCommits,
  drainFactory,
  fakePullRequest,
  git,
  stateOf,
  verifyCommands,
  withProject,
} from "./testkit/deliveryHarness.ts";
import {
  awaitedRun,
  closedComment,
  linkOf,
  openSingle,
  passingReview,
  statusWrites,
  syncPullRequest,
} from "./testkit/followThrough.ts";

/**
 * Follow-through across restarts, on the server's real stack. Factory's reactor runs only while a
 * server boots it (`manualReactor`), so a pull request core's sync stores merged or closed between
 * two boots reaches Factory only through the next boot sweep, which reads the link from the
 * projection. Nothing sleeps or polls: each boot drains.
 */

const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

const itemOf = (ref: WorkItemRef) =>
  Effect.flatMap(WorkService.WorkService, (work) => work.getItem(owner, { ref })).pipe(
    Effect.orDie,
  );

const attemptsOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryStageRunStore.FactoryStageRunStore, (runs) =>
    runs.listByDelivery(deliveryId),
  ).pipe(
    Effect.orDie,
    Effect.map((runs) => runs.map(({ stage, outcome }) => [stage, outcome])),
  );

describe("Factory's boot sweep of open pull requests", () => {
  it.live("steps a merge stored while Factory was down as the tail would, and only once", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          // Server 1 opens the pull request, then stops.
          const opened = yield* world.boot(openSingle(world));
          const { deliveryId, threadId: author, worktreePath } = opened;
          const link = yield* linkOf(author, fakePullRequest.number);
          const comments = world.commentCalls.length;

          // While no server runs Factory, core's sync stores the merge.
          yield* syncPullRequest(author, link, "merged", { drain: false });
          assert.deepStrictEqual(yield* stateOf(deliveryId), opened.state);

          // Server 2's boot sweep reads it from the link and closes the delivery out.
          yield* world.boot(Effect.void);
          const done = yield* stateOf(deliveryId);
          assert.deepStrictEqual(
            done,
            advance(
              advance(opened.state, { type: "pr.merged", number: link.number, url: link.url })
                .delivery,
              {
                type: "closed_out",
                effectId: opened.state.effectsIssued + 1,
              },
            ).delivery,
          );
          assert.strictEqual(done.status, "done");
          const item = yield* itemOf(world.itemRef);
          assert.strictEqual(item.status, "done");
          assert.strictEqual(writes.calls.length, 1);
          assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
          // The merge is announced once.
          assert.strictEqual(world.commentCalls.length, comments + 1);
          assert.include(
            world.commentCalls.at(-1)?.input.body ?? "",
            `Pull request #${link.number} ${link.url} for this item was merged,`,
          );

          // Server 3 finds nothing to do: no second close-out, comment or item write.
          yield* world.boot(Effect.void);
          assert.deepStrictEqual(yield* stateOf(deliveryId), done);
          assert.deepStrictEqual(yield* itemOf(world.itemRef), item);
          assert.strictEqual(writes.calls.length, 1);
          assert.strictEqual(world.worktreeRemovals.length, 1);
          assert.strictEqual(world.commentCalls.length, comments + 1);
        }),
      { manualReactor: true, work: writes.work },
    );
  });

  it.live("steps a close stored while Factory was down, posting its one comment once", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const opened = yield* world.boot(openSingle(world));
          const { deliveryId, threadId: author, worktreePath } = opened;
          const link = yield* linkOf(author, fakePullRequest.number);
          const comments = world.commentCalls.length;
          yield* syncPullRequest(author, link, "closed", { drain: false });

          yield* world.boot(Effect.void);
          const cancelled = yield* stateOf(deliveryId);
          // Cancelled, then the watch its PR stage started is released where it ended.
          const closed = advance(opened.state, {
            type: "pr.closed",
            number: link.number,
            url: link.url,
          }).delivery;
          assert.isTrue(closed.releaseWatch);
          const { releaseWatch: _, ...rest } = closed;
          const heldUntil = cancelled.followThrough?.heldUntil ?? assert.fail("Not released.");
          assert.isAbove(heldUntil, opened.state.followThrough?.armedAt ?? Infinity);
          assert.deepStrictEqual(cancelled, {
            ...rest,
            followThrough: {
              ...(closed.followThrough ?? assert.fail("Not watched.")),
              heldUntil,
              heldPullRequest: { number: link.number, url: link.url },
            },
          });
          assert.isUndefined((yield* linkOf(author, fakePullRequest.number)).watch);
          assert.strictEqual(cancelled.status, "cancelled");
          assert.deepStrictEqual(
            world.commentCalls.slice(comments).map(({ input }) => input.body),
            [`${closedComment(fakePullRequest.url)} Factory delivery ${deliveryId}, update 2.`],
          );
          const item = yield* itemOf(world.itemRef);
          assert.strictEqual(item.status, "todo");
          // Its branch on origin and its threads idle, the clean worktree goes, once.
          const removed = [{ cwd: world.root, path: worktreePath }];
          assert.deepStrictEqual(world.worktreeRemovals, removed);
          assert.isFalse(yield* world.exists(worktreePath));

          yield* world.boot(Effect.void);
          assert.deepStrictEqual(yield* stateOf(deliveryId), cancelled);
          assert.strictEqual(world.commentCalls.length, comments + 1);
          assert.deepStrictEqual(yield* itemOf(world.itemRef), item);
          assert.deepStrictEqual(world.worktreeRemovals, removed);
        }),
      { manualReactor: true },
    ),
  );

  it.live.each([
    { when: "before its item write", written: false },
    { when: "after its item write", written: true },
  ])("blocks a close-out a restart lost $when, and a resume closes it out once", ({ written }) => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
          const opened = yield* world.boot(openSingle(world));

          // A delivery of another item that took its merge in a server that stopped before
          // running the close-out: stored awaiting it, with its follow-through attempt open.
          const other = yield* work
            .createItem(owner, { sourceId: world.itemRef.sourceId, title: "Add the import button" })
            .pipe(Effect.orDie);
          // The stopped process may have set the item done before it stopped.
          if (written) {
            yield* work.setStatus(owner, { ref: other.ref, status: "done" }).pipe(Effect.orDie);
          }
          const before = writes.written.length;
          const merged = advance(
            { ...opened.state, worktreePath: null },
            { type: "pr.merged", number: fakePullRequest.number, url: fakePullRequest.url },
          );
          assert.deepStrictEqual(merged.effects, [
            { id: opened.state.effectsIssued + 1, type: "close_out" },
          ]);
          const deliveryId = FactoryDeliveryId.make("delivery-lost-close-out");
          yield* deliveries
            .insert({
              deliveryId,
              projectId: world.projectId,
              itemRef: other.ref,
              state: merged.delivery,
            })
            .pipe(Effect.orDie);
          yield* Effect.flatMap(FactoryStageRunStore.FactoryStageRunStore, (runs) =>
            runs.append({ deliveryId, stage: "follow_through" }),
          ).pipe(Effect.orDie);

          // The next boot finds it awaiting an effect no process runs: it blocks, never done
          // with its item unchanged.
          yield* world.boot(Effect.void);
          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.deepStrictEqual(blocked.block, {
            reason: "effect_failed",
            effect: merged.effects[0] ?? assert.fail("No close-out."),
            detail:
              "Factory could not close out the merged pull request: a server restart interrupted it.",
          });
          assert.strictEqual(writes.written.length, before);
          assert.strictEqual((yield* itemOf(other.ref)).status, written ? "done" : "todo");

          // A resume closes it out.
          yield* world.boot(
            Effect.flatMap(Factory.FactoryService.FactoryService, (factory) =>
              factory.resume(deliveryId),
            ).pipe(Effect.orDie, Effect.andThen(drainFactory)),
          );
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          // Set once, by whichever process got to it; a done item is never set done again.
          assert.deepStrictEqual(
            writes.written.map(({ ref }) => ref),
            [other.ref],
          );
          assert.strictEqual((yield* itemOf(other.ref)).status, "done");
          assert.deepStrictEqual(yield* attemptsOf(deliveryId), [
            ["follow_through", "blocked"],
            ["follow_through", "passed"],
          ]);
          // The first delivery's pull request is still open, and it is untouched.
          assert.deepStrictEqual(yield* stateOf(opened.deliveryId), opened.state);
        }),
      { manualReactor: true, work: writes.work },
    );
  });

  /**
   * One repository's merge a restart cut short: stored awaiting it with nothing recorded, as a
   * process leaves it that stopped while the merge waited for the project's lock or ran.
   */
  const mergingSingle = (world: Parameters<typeof openSingle>[0]) =>
    Effect.gen(function* () {
      const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
      // The merge is verified on its base, which it reads from origin.
      yield* git(world.root, ["push", "origin", "HEAD:main"]);
      const opened = yield* world.boot(openSingle(world));
      const approvedSha = yield* git(opened.worktreePath, ["rev-parse", "HEAD"]);
      const merging = advance(opened.state, { type: "merge.requested" });
      assert.deepStrictEqual(merging.effects, [
        { id: opened.state.effectsIssued + 1, type: "merge_pr" },
      ]);
      yield* deliveries.update(opened.deliveryId, merging.delivery).pipe(Effect.orDie);
      return { ...opened, approvedSha, merging: merging.delivery };
    });

  it.live("merges one repository's pull request once after a restart while it waited", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, approvedSha, state } = yield* mergingSingle(world);

          // Server 2 issues the same merge again, and the host merges it at the approved head.
          yield* world.boot(Effect.void);
          assert.deepStrictEqual(world.hostedMerges, [
            { number: fakePullRequest.number, expectedHeadSha: approvedSha },
          ]);
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(done.pullRequest?.outcome, "merged");
          assert.strictEqual(done.effectsIssued, state.effectsIssued + 2);
        }),
      { manualReactor: true },
    ),
  );

  it.live("takes a merge the host made before a restart as merged, asking for none", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, state } = yield* mergingSingle(world);
          // The stopped process's merge request, the only one, landed before it stored anything.
          world.setHostedPullRequestState(fakePullRequest.number, "merged");

          yield* world.boot(Effect.void);
          assert.deepStrictEqual(world.hostedMerges, []);
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(done.pullRequest?.outcome, "merged");
          // Issued again as the same effect: it counts once, then the close-out.
          assert.strictEqual(done.effectsIssued, state.effectsIssued + 2);
        }),
      { manualReactor: true },
    ),
  );

  it.live("blocks a merge after a restart when the host refuses a head that changed", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, approvedSha, merging } = yield* mergingSingle(world);
          // Pushed while no server ran: the host refuses a merge pinned to the approved head.
          const detail = `The head is now 0123456, not ${approvedSha}. Review the new commits first.`;
          world.hostMergeAnswers.push(
            Effect.fail(new PullRequestOperationError({ operation: "runAction", detail })),
          );

          yield* world.boot(Effect.void);
          assert.deepStrictEqual(world.hostedMerges, [
            { number: fakePullRequest.number, expectedHeadSha: approvedSha },
          ]);
          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.strictEqual(blocked.pullRequest?.outcome, undefined);
          const block = blocked.block;
          assert.strictEqual(block?.reason, "effect_failed");
          if (block?.reason !== "effect_failed") return;
          assert.deepStrictEqual(
            block.effect,
            merging.awaiting?.type === "effect" ? merging.awaiting.effect : undefined,
          );
          assert.include(block.detail, `Pull request #${fakePullRequest.number} was not merged`);
          assert.include(block.detail, "The head is now 0123456");
          assert.notInclude(block.detail, "a server restart interrupted it");
        }),
      { manualReactor: true },
    ),
  );

  it.live("goes on after a restart between two of a workspace's merges, with only the rest", () =>
    withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const settings = yield* Factory.FactorySettings.FactorySettings;
          const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
          const current = yield* settings.get(world.projectId).pipe(Effect.orDie);
          yield* settings
            .set(world.projectId, { ...current, repositoryMergeOrder: ["web", "api"] })
            .pipe(Effect.orDie);

          // Server 1 opens a pull request in each of the three repositories.
          const opened = yield* world.boot(
            Effect.gen(function* () {
              const factory = yield* Factory.FactoryService.FactoryService;
              const author = yield* world.start;
              for (const name of ["api", "docs", "web"]) {
                yield* authorCommits(
                  path.join(author.worktreePath, name),
                  `feat: add the ${name} export`,
                  `export const ${name[0]} = 1;\n`,
                );
              }
              yield* world.endRun(author.runId, "completed");
              yield* drainFactory;
              const reviewer = yield* awaitedRun(author.deliveryId);
              yield* factory.submitReview({
                threadId: reviewer.threadId,
                review: {
                  ...passingReview(),
                  acceptance: passingReview().acceptance.map((criterion) => ({
                    ...criterion,
                    paths: ["api/export.ts"],
                  })),
                },
              });
              yield* world.endRun(reviewer.runId, "completed");
              yield* drainFactory;
              return author;
            }).pipe(Effect.orDie),
          );
          const state = yield* stateOf(opened.deliveryId);
          assert.strictEqual(state.status, "pr_open");
          const numberOf = (name: string) =>
            state.repositories?.find((each) => each.name === name)?.pullRequest?.number ??
            assert.fail(`No pull request in ${name}.`);
          // Read now: once every one merged, the workspace is removed.
          const heads = {
            api: yield* git(path.join(opened.worktreePath, "api"), ["rev-parse", "HEAD"]),
            docs: yield* git(path.join(opened.worktreePath, "docs"), ["rev-parse", "HEAD"]),
          };

          // It began the merge and stopped once the host merged `web`, the first, before it
          // stored anything.
          const merging = advance(state, { type: "merge.requested" });
          assert.deepStrictEqual(merging.effects, [
            { id: state.effectsIssued + 1, type: "merge_pr" },
          ]);
          yield* deliveries.update(opened.deliveryId, merging.delivery).pipe(Effect.orDie);
          world.setHostedPullRequestState(numberOf("web"), "merged");

          // Server 2 reads each first and merges only `api`, then `docs`.
          yield* world.boot(Effect.void);
          assert.deepStrictEqual(world.hostedMerges, [
            { number: numberOf("api"), expectedHeadSha: heads.api },
            { number: numberOf("docs"), expectedHeadSha: heads.docs },
          ]);
          const done = yield* stateOf(opened.deliveryId);
          assert.strictEqual(done.status, "done");
          assert.deepStrictEqual(
            done.repositories?.map(({ name, pullRequest }) => [name, pullRequest?.outcome]),
            [
              ["api", "merged"],
              ["docs", "merged"],
              ["web", "merged"],
            ],
          );
        }),
      { manualReactor: true, repositories: { names: ["api", "docs", "web"] } },
    ),
  );
});
