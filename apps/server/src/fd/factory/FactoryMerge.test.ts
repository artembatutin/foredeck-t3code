import { assert, describe, it } from "@effect/vitest";
import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import { PullRequestOperationError } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { PullRequestProviderError } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as GitHubRequestPolicy from "@t3tools/source-control-github/server/GitHubRequestPolicy";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { type WorkActor, WorkService } from "../work-management/index.ts";
import * as Factory from "./index.ts";
import * as FactoryStageRunStore from "./persistence/FactoryStageRunStore.ts";
import { type FactoryBlock, isTerminalRunStatus } from "./pipeline/state.ts";
import { unreadableBase } from "./testkit/gitProcesses.ts";
import {
  authorCommits,
  drainFactory,
  fakePullRequest,
  git,
  stateOf,
  type Services,
  threadProjection,
  verifyCommands,
  withProject,
  type World,
} from "./testkit/deliveryHarness.ts";
import {
  awaitedRun,
  itemStatus,
  linkOf,
  linkPullRequest,
  closedComment,
  editTaskFile,
  openParent,
  openSingle,
  passingReview,
  settleThread,
  statusWrites,
  syncPullRequest,
  threadShell,
} from "./testkit/followThrough.ts";

/**
 * Follow-through on the server's real stack: an open pull request merged or closed, as core's sync
 * stores it on the linked thread. The worker closes a merge out through Work's Markdown source and
 * Git, and a close cancels the delivery with one Work comment. Nothing polls or sleeps.
 */

const service = Factory.FactoryService.FactoryService;

const reader: WorkActor = { id: "session:owner", grants: [AuthWorkReadScope], label: "owner" };
const owner: WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope],
  label: "owner",
};

const attemptsOf = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(FactoryStageRunStore.FactoryStageRunStore, (runs) =>
    runs.listByDelivery(deliveryId),
  ).pipe(
    Effect.orDie,
    Effect.map((runs) => runs.map(({ stage, outcome }) => [stage, outcome])),
  );

/** The project's last main check, as Factory stored it. */
const lastMainCheck = (projectId: ProjectId) =>
  Effect.flatMap(Factory.FactorySettings.FactorySettings, (settings) =>
    settings.mainCheck(projectId),
  ).pipe(Effect.orDie);

const closedText = closedComment;

/** The result of the item that waits on its owner, as Work serves it; undefined when none does. */
const heldOf = (ref: WorkItemRef) =>
  Effect.flatMap(WorkService.WorkService, (work) => work.getItem(reader, { ref })).pipe(
    Effect.map(({ held }) =>
      held === undefined ? undefined : [held.ended, held.outcome, held.pullRequestNumber ?? null],
    ),
    Effect.orDie,
  );

const findComment = (ref: WorkItemRef, text: string) =>
  Effect.flatMap(WorkService.WorkService, (work) => work.findComment(reader, { ref, text })).pipe(
    Effect.orDie,
  );

/** The comments' bodies without the reference that ends each. */
const mergeComments = (calls: ReadonlyArray<{ readonly input: { readonly body: string } }>) =>
  calls.map(({ input }) => input.body.replace(/ Factory delivery [^ ]+, update \d+\.$/, ""));

describe("Factory follow-through of a single item's pull request", () => {
  it.live("takes only its own pull request's merge on its author thread, and closes it out", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const {
            deliveryId,
            threadId: author,
            reviewer,
            worktreePath,
            state,
          } = yield* openSingle(world);
          const approved = state.receipts.at(-1)?.headSha ?? assert.fail("No receipt.");
          const link = yield* linkOf(author, fakePullRequest.number);
          assert.strictEqual(link.url, fakePullRequest.url);
          const comments = world.commentCalls.length;

          // The same pull request on the reviewer thread, another one on the author thread, and
          // one of another repository under the same number.
          const other = { ...link, number: 8, url: "https://github.com/acme/alpha/pull/8" };
          const elsewhere = {
            ...link,
            repository: "acme/beta",
            url: "https://github.com/acme/beta/pull/7",
          };
          yield* linkPullRequest(reviewer, link);
          yield* linkPullRequest(author, other);
          yield* linkPullRequest(author, elsewhere);
          for (const [threadId, key, snapshot] of [
            [author, link, "open"],
            [reviewer, link, "merged"],
            [reviewer, link, "closed"],
            [author, other, "merged"],
            [author, other, "closed"],
            [author, elsewhere, "merged"],
            [author, elsewhere, "closed"],
          ] as const) {
            yield* syncPullRequest(threadId, key, snapshot);
            assert.deepStrictEqual(yield* stateOf(deliveryId), state);
          }
          // Each landed on its link: none of them was the delivery's pull request on its thread.
          for (const [threadId, key, snapshot] of [
            [author, link, "open"],
            [reviewer, link, "closed"],
            [author, other, "closed"],
            [author, elsewhere, "closed"],
          ] as const) {
            const synced = yield* linkOf(threadId, key.number, key.url);
            assert.strictEqual(synced.snapshot?.state, snapshot);
          }
          assert.deepStrictEqual(writes.calls, []);
          assert.deepStrictEqual(world.worktreeRemovals, []);

          // Merged: the item is done through Work under Factory's actor, the clean worktree is
          // removed from the project's checkout, and the branch stays at the approved commit.
          yield* syncPullRequest(author, link, "merged");
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.strictEqual(done.stage, "follow_through");
          assert.isNull(done.awaiting);
          assert.deepStrictEqual(done.pullRequest, {
            ...fakePullRequest,
            headBranch: state.branch,
            outcome: "merged",
          });
          assert.deepStrictEqual(
            writes.calls.map(({ actor, input }) => [actor.id, input]),
            [[`factory:${deliveryId}`, { ref: world.itemRef, status: "done" }]],
          );
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          // Closed by the merge, so nothing is left waiting on the owner.
          assert.isUndefined(yield* heldOf(world.itemRef));
          assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
          assert.isFalse(yield* world.exists(worktreePath));
          assert.notInclude(yield* git(world.root, ["worktree", "list"]), worktreePath);
          assert.strictEqual(
            yield* git(world.root, ["rev-parse", `refs/heads/${state.branch}`]),
            approved,
          );
          // The merge is announced once its close-out is stored, and the follow-through attempt
          // passed.
          assert.deepStrictEqual(mergeComments(world.commentCalls.slice(comments)), [
            `Pull request #${link.number} ${link.url} for this item was merged, and Factory is done with it.`,
          ]);
          assert.deepStrictEqual((yield* attemptsOf(deliveryId)).slice(-2), [
            ["pr", "passed"],
            ["follow_through", "passed"],
          ]);

          // Synced again, the merge is inert: no second close-out.
          yield* syncPullRequest(author, link, "merged");
          yield* syncPullRequest(author, link, "closed");
          assert.deepStrictEqual(yield* stateOf(deliveryId), done);
          assert.strictEqual(writes.calls.length, 1);
          assert.strictEqual(world.worktreeRemovals.length, 1);
          assert.strictEqual(world.commentCalls.length, comments + 1);
          // Its verify command checked main, as the project saves no main check command.
          assert.isTrue(Option.getOrThrow(yield* lastMainCheck(world.projectId)).passed);
        }),
      { work: writes.work },
    );
  });

  it.live("checks main once a merge closes out, holding the next start while it fails", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const settings = yield* Factory.FactorySettings.FactorySettings;
        const current = yield* settings.get(world.projectId).pipe(Effect.orDie);
        yield* settings
          .set(world.projectId, {
            ...current,
            mainCheckCommand: {
              executable: process.execPath,
              args: ["-e", `console.error("main is red"); process.exit(1);`],
            },
          })
          .pipe(Effect.orDie);
        const { deliveryId, threadId: author } = yield* openSingle(world);
        // Nothing checks main before the merge.
        assert.isTrue(Option.isNone(yield* lastMainCheck(world.projectId)));

        yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        const checked = Option.getOrThrow(yield* lastMainCheck(world.projectId));
        assert.deepInclude(checked, {
          commit: yield* git(world.root, ["rev-parse", "HEAD"]),
          passed: false,
          code: 1,
        });
        const fileSystem = yield* FileSystem.FileSystem;
        assert.include(yield* fileSystem.readFileString(checked.logPath), "main is red");
        // Its worktree is gone; only the project's checkout is left.
        assert.lengthOf(
          (yield* git(world.root, ["worktree", "list", "--porcelain"]))
            .split("\n")
            .filter((line) => line.startsWith("worktree ")),
          1,
        );
        // The fix item the failed check wrote starts; nothing after it does.
        const fixItem = checked.fixItem;
        assert.isDefined(fixItem);
        const startNext = service.pipe(
          Effect.flatMap((factory) => factory.startNext({ projectId: world.projectId })),
          Effect.orDie,
        );
        const fixing = yield* startNext;
        assert.strictEqual(fixing.type, "started");
        if (fixing.type === "started") {
          assert.deepStrictEqual(fixing.delivery.itemRef, fixItem);
          yield* world.launched(fixing.delivery.deliveryId);
        }
        assert.deepStrictEqual(yield* startNext, {
          type: "main_failing",
          commit: checked.commit,
          logPath: checked.logPath,
        });
      }),
    ),
  );

  it.live("checks main with the verify command when no main check command is saved", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author } = yield* openSingle(world);
        // Main went red after the delivery verified: its verify command now fails there.
        const settings = yield* Factory.FactorySettings.FactorySettings;
        const current = yield* settings.get(world.projectId).pipe(Effect.orDie);
        assert.isNull(current.mainCheckCommand);
        yield* settings
          .set(world.projectId, { ...current, verifyCommand: verifyCommands.fails })
          .pipe(Effect.orDie);

        yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        const checked = Option.getOrThrow(yield* lastMainCheck(world.projectId));
        assert.deepInclude(checked, {
          commit: yield* git(world.root, ["rev-parse", "HEAD"]),
          passed: false,
          code: 3,
        });
        const fileSystem = yield* FileSystem.FileSystem;
        assert.include(yield* fileSystem.readFileString(checked.logPath), "one check failed");
        // The fix item the failed check wrote starts; nothing after it does.
        const fixItem = checked.fixItem;
        assert.isDefined(fixItem);
        const startNext = service.pipe(
          Effect.flatMap((factory) => factory.startNext({ projectId: world.projectId })),
          Effect.orDie,
        );
        const fixing = yield* startNext;
        assert.strictEqual(fixing.type, "started");
        if (fixing.type === "started") {
          assert.deepStrictEqual(fixing.delivery.itemRef, fixItem);
          yield* world.launched(fixing.delivery.deliveryId);
        }
        assert.deepStrictEqual(yield* startNext, {
          type: "main_failing",
          commit: checked.commit,
          logPath: checked.logPath,
        });
      }),
    ),
  );

  it.live("checks nothing on a merge in a project with neither command saved", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author } = yield* openSingle(world);
        const settings = yield* Factory.FactorySettings.FactorySettings;
        const current = yield* settings.get(world.projectId).pipe(Effect.orDie);
        yield* settings
          .set(world.projectId, { ...current, verifyCommand: null })
          .pipe(Effect.orDie);

        yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        assert.isTrue(Option.isNone(yield* lastMainCheck(world.projectId)));
      }),
    ),
  );

  it.live("holds the item for its owner on a merge when its source does not close on merge", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const factory = yield* service;
          const work = yield* WorkService.WorkService;
          const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);
          const link = yield* linkOf(author, fakePullRequest.number);

          yield* syncPullRequest(author, link, "merged");
          // The delivery is done with it all the same; only the item's status is the owner's.
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
          assert.deepStrictEqual(writes.calls, []);
          assert.strictEqual(yield* itemStatus(world.itemRef), "todo");
          assert.deepStrictEqual(yield* heldOf(world.itemRef), [
            "delivery",
            "finished",
            fakePullRequest.number,
          ]);

          // Held, it is not delivered again by itself; the owner's own Deliver again is their
          // answer and takes it.
          assert.deepStrictEqual(
            yield* factory.startNext({ projectId: world.projectId }).pipe(Effect.orDie),
            { type: "nothing_ready", incomplete: false },
          );
          const again = yield* factory.start({ itemRef: world.itemRef }).pipe(Effect.orDie);
          assert.notStrictEqual(again.deliveryId, deliveryId);
          assert.isUndefined(yield* heldOf(world.itemRef));
          // Cancelled by its owner, it waits on them again, as stopped.
          yield* factory.cancel(again.deliveryId).pipe(Effect.orDie);
          yield* drainFactory;
          assert.deepStrictEqual(yield* heldOf(world.itemRef), ["delivery", "stopped", null]);
          yield* work.dismissResult(owner, { ref: world.itemRef }).pipe(Effect.orDie);
          assert.isUndefined(yield* heldOf(world.itemRef));
        }),
      { work: writes.work, closeOnMerge: false },
    );
  });

  it.live("keeps a worktree with changes, and still ends done", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);
        const notes = path.join(worktreePath, "notes.txt");
        yield* fileSystem.writeFileString(notes, "left for later\n");

        yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        assert.strictEqual(yield* itemStatus(world.itemRef), "done");
        assert.deepStrictEqual(world.worktreeRemovals, []);
        assert.strictEqual(yield* fileSystem.readFileString(notes), "left for later\n");
      }),
    ),
  );

  it.live("blocks on a close-out whose item write fails, and a resume closes it out", () => {
    const writes = statusWrites();
    writes.fault.fails = () => true;
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const factory = yield* service;
          const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);
          const link = yield* linkOf(author, fakePullRequest.number);

          yield* syncPullRequest(author, link, "merged");
          const blocked = yield* stateOf(deliveryId);
          const detail =
            "Factory could not close out the merged pull request: The task file could not be written.";
          assert.strictEqual(blocked.status, "blocked");
          assert.deepStrictEqual(blocked.block, {
            reason: "effect_failed",
            effect: { id: blocked.effectsIssued, type: "close_out" },
            detail,
          });
          // Never done with its item unchanged; the worktree waits for the close-out too.
          assert.strictEqual(yield* itemStatus(world.itemRef), "todo");
          assert.isTrue(yield* world.exists(worktreePath));
          assert.deepStrictEqual(world.worktreeRemovals, []);
          assert.include(world.commentCalls.at(-1)?.input.body ?? "", detail);
          // Blocked, it takes the merge no more.
          yield* syncPullRequest(author, link, "merged");
          assert.deepStrictEqual(yield* stateOf(deliveryId), blocked);
          assert.strictEqual(writes.calls.length, 1);

          writes.fault.fails = () => false;
          yield* factory.resume(deliveryId).pipe(Effect.orDie);
          yield* drainFactory;
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.isNull(done.block);
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
          assert.deepStrictEqual((yield* attemptsOf(deliveryId)).slice(-2), [
            ["follow_through", "blocked"],
            ["follow_through", "passed"],
          ]);
        }),
      { work: writes.work },
    );
  });

  it.live("waits for a source that closes its own items, and never sets one done itself", () => {
    const writes = statusWrites();
    // The source takes no done from Work, as a SonarQube backlog: only its analysis closes an item.
    const source = { reads: 0, closedFrom: Number.POSITIVE_INFINITY };
    const closesItsOwn: typeof writes.work = (work) => {
      const wrapped = writes.work(work);
      return {
        ...wrapped,
        getItem: (actor, input) =>
          Effect.map(wrapped.getItem(actor, input), (item) => {
            source.reads += 1;
            return {
              ...item,
              status: source.reads >= source.closedFrom ? ("done" as const) : item.status,
              capabilities: { ...item.capabilities, statuses: ["todo", "cancelled"] as const },
            };
          }),
      };
    };
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const factory = yield* service;
          const { deliveryId, threadId: author } = yield* openSingle(world);

          // No analysis of the merge yet: the close-out reads twice more, then asks the owner.
          const before = source.reads;
          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.deepStrictEqual(blocked.block, {
            reason: "effect_failed",
            effect: { id: blocked.effectsIssued, type: "close_out" },
            detail: `Factory could not close out the merged pull request. Factory delivery ${deliveryId} is waiting for the source of item ${world.itemRef.itemId} to close it; resume once it has.`,
          });
          assert.strictEqual(source.reads - before, 3);

          // The analysis lands while the resumed close-out waits: it finishes, having written nothing.
          source.closedFrom = source.reads + 2;
          yield* factory.resume(deliveryId).pipe(Effect.orDie);
          yield* drainFactory;
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          assert.deepStrictEqual(writes.calls, []);
        }),
      { work: closesItsOwn, closeOutChecks: 2 },
    );
  });

  it.live("cancels on a close without merging, with one comment, keeping its work", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, worktreePath, state } = yield* openSingle(world);
        const link = yield* linkOf(author, fakePullRequest.number);
        const approved = state.receipts.at(-1)?.headSha ?? assert.fail("No receipt.");
        const before = world.commentCalls.length;

        yield* syncPullRequest(author, link, "closed");
        const cancelled = yield* stateOf(deliveryId);
        assert.strictEqual(cancelled.status, "cancelled");
        // Nothing merged, so nothing closes the item whatever its source is set to: it waits.
        assert.strictEqual(yield* itemStatus(world.itemRef), "todo");
        assert.deepStrictEqual(yield* heldOf(world.itemRef), ["delivery", "stopped", null]);
        assert.strictEqual(cancelled.stage, "follow_through");
        assert.isNull(cancelled.awaiting);
        assert.strictEqual(cancelled.pullRequest?.outcome, "closed");
        // The item is left as it was, and the branch and commits stay. The branch is on origin,
        // so the clean worktree goes.
        assert.strictEqual(yield* itemStatus(world.itemRef), "todo");
        assert.isFalse(yield* world.exists(worktreePath));
        assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
        assert.strictEqual(
          yield* git(world.root, ["rev-parse", `refs/heads/${state.branch}`]),
          approved,
        );

        // One comment, from the step that stored the cancel, ending with its reference.
        const reference = `Factory delivery ${deliveryId}, update 2.`;
        assert.deepStrictEqual(
          world.commentCalls.slice(before).map(({ actor, input }) => [actor.id, input]),
          [
            [
              `factory:${deliveryId}`,
              {
                ref: world.itemRef,
                body: `${closedText(fakePullRequest.url)} ${reference}`,
                clientRequestId: `factory:${deliveryId}:cancelled:2`,
              },
            ],
          ],
        );
        assert.isTrue(Option.isSome(yield* findComment(world.itemRef, reference)));
        assert.deepStrictEqual((yield* attemptsOf(deliveryId)).slice(-2), [
          ["pr", "passed"],
          ["follow_through", "cancelled"],
        ]);

        // Synced again, the close is inert.
        yield* syncPullRequest(author, link, "closed");
        yield* syncPullRequest(author, link, "merged");
        assert.deepStrictEqual(yield* stateOf(deliveryId), cancelled);
        assert.strictEqual(world.commentCalls.length, before + 1);
      }),
    ),
  );

  it.live("posts only the cancel when its owner cancels the open pull request's delivery", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* service;
        const { deliveryId, threadId: author } = yield* openSingle(world);
        const before = world.commentCalls.length;

        yield* factory.cancel(deliveryId).pipe(Effect.orDie);
        yield* drainFactory;
        const cancelled = yield* stateOf(deliveryId);
        assert.strictEqual(cancelled.status, "cancelled");
        assert.strictEqual(cancelled.stage, "pr");
        assert.isUndefined(cancelled.pullRequest?.outcome);
        assert.deepStrictEqual(
          world.commentCalls.slice(before).map(({ input }) => input.body),
          [`The delivery was cancelled. Factory delivery ${deliveryId}, update 2.`],
        );

        // A close reported afterwards finds it ended.
        yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "closed");
        assert.deepStrictEqual(yield* stateOf(deliveryId), cancelled);
        assert.strictEqual(world.commentCalls.length, before + 1);
      }),
    ),
  );
});

describe("Factory follow-through of a parent's pull request", () => {
  it.live("closes a merge on the last child's author thread out with every child item", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const parent = yield* openParent(world);
          const [first, last] = parent.children;
          if (first === undefined || last === undefined) return assert.fail("Two children.");
          const link = yield* linkOf(last.author, fakePullRequest.number);
          const comments = world.commentCalls.length;
          const approvedChildren = yield* Effect.forEach(parent.children, ({ deliveryId }) =>
            stateOf(deliveryId),
          );

          // The pull request is the last child's author's: the first child's link to it is not.
          yield* linkPullRequest(first.author, link);
          yield* syncPullRequest(first.author, link, "merged");
          assert.deepStrictEqual(yield* stateOf(parent.deliveryId), parent.state);
          assert.deepStrictEqual(writes.calls, []);

          yield* syncPullRequest(last.author, link, "merged");
          assert.strictEqual((yield* stateOf(parent.deliveryId)).status, "done");
          // Each child item in plan order, then the parent's, all done in the Markdown source.
          const items = [...parent.children.map(({ itemRef }) => itemRef), world.itemRef];
          assert.deepStrictEqual(
            writes.calls.map(({ input }) => input),
            items.map((ref) => ({ ref, status: "done" as const })),
          );
          for (const ref of items) assert.strictEqual(yield* itemStatus(ref), "done");
          // The approved children are done with their parent.
          for (const [index, { deliveryId }] of parent.children.entries()) {
            assert.deepStrictEqual(yield* stateOf(deliveryId), {
              ...approvedChildren[index],
              status: "done",
            });
          }
          // The shared worktree is removed; the one branch stays.
          assert.deepStrictEqual(world.worktreeRemovals, [
            { cwd: world.root, path: parent.worktreePath },
          ]);
          assert.strictEqual(
            yield* git(world.root, ["rev-parse", `refs/heads/${parent.state.branch}`]),
            parent.state.receipts.at(-1)?.headSha,
          );
          // The parent's item names the pull request; each child's says its work merged.
          assert.deepStrictEqual(mergeComments(world.commentCalls.slice(comments)).toSorted(), [
            `Pull request #${link.number} ${link.url} for this item was merged, and Factory is done with it.`,
            "The work for this item was merged, and Factory is done with it.",
            "The work for this item was merged, and Factory is done with it.",
          ]);
        }),
      { work: writes.work },
    );
  });

  it.live(
    "holds every child item with the parent's when their source does not close on merge",
    () => {
      const writes = statusWrites();
      return withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const parent = yield* openParent(world);
            const last = parent.children.at(-1) ?? assert.fail("Two children.");

            yield* syncPullRequest(
              last.author,
              yield* linkOf(last.author, fakePullRequest.number),
              "merged",
            );
            assert.strictEqual((yield* stateOf(parent.deliveryId)).status, "done");
            for (const { deliveryId } of parent.children) {
              assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
            }
            assert.deepStrictEqual(writes.calls, []);
            // Each child's item follows its own source's setting, as the parent's does.
            for (const ref of [...parent.children.map(({ itemRef }) => itemRef), world.itemRef]) {
              assert.strictEqual(yield* itemStatus(ref), "todo");
              assert.deepStrictEqual(yield* heldOf(ref), [
                "delivery",
                "finished",
                fakePullRequest.number,
              ]);
            }
          }),
        { work: writes.work, closeOnMerge: false },
      );
    },
  );

  it.live("cancels a closed parent with its approved children, keeping their approvals", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const parent = yield* openParent(world);
        const last = parent.children.at(-1) ?? assert.fail("Two children.");
        const approvedChildren = yield* Effect.forEach(parent.children, ({ deliveryId }) =>
          stateOf(deliveryId),
        );
        const before = world.commentCalls.length;

        yield* syncPullRequest(
          last.author,
          yield* linkOf(last.author, fakePullRequest.number),
          "closed",
        );
        assert.strictEqual((yield* stateOf(parent.deliveryId)).status, "cancelled");
        for (const [index, { deliveryId }] of parent.children.entries()) {
          assert.deepStrictEqual(yield* stateOf(deliveryId), {
            ...approvedChildren[index],
            status: "cancelled",
          });
        }
        // Every child's item waits on the owner with the parent's: the first is unblocked and to
        // do, and nothing may deliver it alone.
        for (const { itemRef } of [...parent.children, { itemRef: world.itemRef }]) {
          assert.strictEqual(yield* itemStatus(itemRef), "todo");
          assert.deepStrictEqual(yield* heldOf(itemRef), ["delivery", "stopped", null]);
        }
        // The close on the parent's item, and each child's cancel on its own item.
        assert.deepStrictEqual(
          world.commentCalls.slice(before).map(({ input }) => [input.ref, input.body]),
          [
            [
              world.itemRef,
              `${closedText(fakePullRequest.url)} Factory delivery ${parent.deliveryId}, update 3.`,
            ],
            ...parent.children.map(({ deliveryId, itemRef }) => [
              itemRef,
              `The delivery was cancelled. Factory delivery ${deliveryId}, update 2.`,
            ]),
          ],
        );
        // The worktree the children share goes once, with the parent's end.
        assert.isFalse(yield* world.exists(parent.worktreePath));
        assert.deepStrictEqual(world.worktreeRemovals, [
          { cwd: world.root, path: parent.worktreePath },
        ]);
      }),
    ),
  );
});

/** The last Factory comment posted on the item, as the tracker shows it. */
const lastCommentOn = (
  world: {
    readonly commentCalls: ReadonlyArray<{
      readonly input: { readonly ref: WorkItemRef; readonly body: string };
    }>;
  },
  ref: WorkItemRef,
) =>
  world.commentCalls
    .filter(({ input }) => input.ref.sourceId === ref.sourceId && input.ref.itemId === ref.itemId)
    .at(-1)?.input.body;

const cancelledComment = (deliveryId: FactoryDeliveryId) =>
  new RegExp(`^The delivery was cancelled\\. Factory delivery ${deliveryId}, update \\d+\\.$`);

describe("Factory's cancel of a parent and its children, on each item", () => {
  it.live("ends every item on its own cancel when its owner cancels the parent", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* Factory.FactoryService.FactoryService;
        const parent = yield* openParent(world);

        yield* factory.cancel(parent.deliveryId).pipe(Effect.orDie);
        yield* drainFactory;

        for (const { deliveryId, itemRef } of [
          { deliveryId: parent.deliveryId, itemRef: world.itemRef },
          ...parent.children,
        ]) {
          assert.strictEqual((yield* stateOf(deliveryId)).status, "cancelled");
          assert.match(lastCommentOn(world, itemRef) ?? "", cancelledComment(deliveryId));
        }
      }),
    ),
  );

  it.live("ends every item on its own cancel when its owner cancels one child", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const factory = yield* Factory.FactoryService.FactoryService;
        const parent = yield* openParent(world);
        const first = parent.children[0] ?? assert.fail("Two children.");

        yield* factory.cancel(first.deliveryId).pipe(Effect.orDie);
        yield* drainFactory;

        for (const { deliveryId, itemRef } of [
          { deliveryId: parent.deliveryId, itemRef: world.itemRef },
          ...parent.children,
        ]) {
          assert.strictEqual((yield* stateOf(deliveryId)).status, "cancelled");
          assert.match(lastCommentOn(world, itemRef) ?? "", cancelledComment(deliveryId));
        }
      }),
    ),
  );
});

describe("Factory's close-out keeps what it must and is safe to run again", () => {
  it.live("removes the worktree once when its owner cancels while its item is set done", () =>
    Effect.gen(function* () {
      const writing = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const writes = statusWrites();
      return yield* withProject(
        verifyCommands.passes,
        (world) =>
          Effect.gen(function* () {
            const factory = yield* service;
            const { deliveryId, threadId: author, worktreePath, state } = yield* openSingle(world);
            const approved = state.receipts.at(-1)?.headSha ?? assert.fail("No receipt.");

            // The merge's close-out waits in its item write.
            yield* syncPullRequest(
              author,
              yield* linkOf(author, fakePullRequest.number),
              "merged",
              {
                drain: false,
              },
            );
            yield* Deferred.await(writing);
            const closing = yield* stateOf(deliveryId);
            assert.strictEqual(closing.status, "pr_open");
            assert.strictEqual(closing.awaiting?.type, "effect");

            // The owner's cancel is accepted meanwhile, then the write finishes.
            const cancelled = yield* factory.cancel(deliveryId).pipe(Effect.orDie);
            assert.strictEqual(cancelled.state.status, "cancelled");
            yield* Deferred.succeed(release, undefined);
            yield* drainFactory;

            // The close-out's result changes nothing; the cancel removes the worktree, once.
            assert.deepStrictEqual(yield* stateOf(deliveryId), cancelled.state);
            assert.isFalse(yield* world.exists(worktreePath));
            assert.deepStrictEqual(world.worktreeRemovals, [
              { cwd: world.root, path: worktreePath },
            ]);
            assert.strictEqual(
              yield* git(world.root, ["rev-parse", `refs/heads/${state.branch}`]),
              approved,
            );
            // The write under way when the cancel came landed, as other effects' writes do.
            assert.deepStrictEqual(writes.written, [{ ref: world.itemRef, status: "done" }]);
          }),
        {
          work: (work) => {
            const recorded = writes.work(work);
            return {
              ...recorded,
              setStatus: (actor, input) =>
                Deferred.succeed(writing, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.andThen(recorded.setStatus(actor, input)),
                ),
            };
          },
        },
      );
    }),
  );

  it.live("keeps a clean worktree a thread is working in, and leaves that run alone", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);

        // The owner asks the author thread for more before the pull request merges; its turn
        // runs in the delivery's worktree and has written nothing yet.
        const own = yield* world.ownerTurn(author, "Rename the export button to Download.");
        assert.isTrue(world.provider.started.some(({ runId }) => runId === own));
        assert.strictEqual(
          yield* git(worktreePath, ["status", "--porcelain=v1", "--untracked-files=all"]),
          "",
        );

        yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
        const done = yield* stateOf(deliveryId);
        assert.strictEqual(done.status, "done");
        assert.strictEqual(yield* itemStatus(world.itemRef), "done");
        // The worktree stays under the owner's turn, which runs on uninterrupted.
        assert.deepStrictEqual(world.worktreeRemovals, []);
        assert.isTrue(yield* world.exists(worktreePath));
        assert.deepStrictEqual(world.provider.interrupted, []);
        const running = (yield* threadProjection(author)).runs.find(({ id }) => id === own);
        assert.isFalse(running === undefined || isTerminalRunStatus(running.status));

        // The turn ends as its owner's: the delivery stays as it is, and the worktree, clean and
        // on origin with nothing working in it any more, goes.
        assert.strictEqual(yield* world.endRun(own, "completed"), "completed");
        assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
        assert.isFalse(yield* world.exists(worktreePath));
        assert.deepStrictEqual(yield* stateOf(deliveryId), done);
      }),
    ),
  );

  it.live("leaves an item already done as it is, where setting it done again is refused", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);
          // Someone finished the item before the pull request merged.
          yield* Effect.flatMap(WorkService.WorkService, (work) =>
            work.setStatus(owner, { ref: world.itemRef, status: "done" }),
          ).pipe(Effect.orDie);
          const before = writes.calls.length;

          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          assert.strictEqual(writes.calls.length, before);
          assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
        }),
      { work: writes.work },
    );
  });

  it.live("closes out though its worktree cannot be removed, and keeps it", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author, worktreePath, state } = yield* openSingle(world);
          const approved = state.receipts.at(-1)?.headSha ?? assert.fail("No receipt.");
          // Git refuses to remove a locked worktree.
          yield* git(world.root, ["worktree", "lock", "--reason", "kept by a test", worktreePath]);

          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          // The removal was tried and failed; the close-out went on.
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.isNull(done.block);
          assert.deepStrictEqual(writes.written, [{ ref: world.itemRef, status: "done" }]);
          assert.strictEqual(world.worktreeRemovals.length, 1);
          assert.isTrue(yield* world.exists(worktreePath));
          assert.strictEqual(
            yield* git(world.root, ["rev-parse", `refs/heads/${state.branch}`]),
            approved,
          );
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          assert.isTrue(
            yield* fileSystem.exists(
              path.join(world.evidenceDir(deliveryId), "approval-item.json"),
            ),
          );
        }),
      { work: writes.work },
    );
  });

  it.live("resumes a parent's close-out that failed partway, setting each item done once", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const factory = yield* service;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const parent = yield* openParent(world);
          const [first, last] = parent.children;
          if (first === undefined || last === undefined) return assert.fail("Two children.");
          const approvedChildren = yield* Effect.forEach(parent.children, ({ deliveryId }) =>
            stateOf(deliveryId),
          );
          // The last child's item cannot be written the first time.
          writes.fault.fails = (input) => input.ref.itemId === last.itemRef.itemId;

          yield* syncPullRequest(
            last.author,
            yield* linkOf(last.author, fakePullRequest.number),
            "merged",
          );
          const blocked = yield* stateOf(parent.deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.strictEqual(blocked.block?.reason, "effect_failed");
          assert.strictEqual(yield* itemStatus(first.itemRef), "done");
          assert.strictEqual(yield* itemStatus(last.itemRef), "todo");
          assert.strictEqual(yield* itemStatus(world.itemRef), "todo");
          // Its children stay approved, and its worktree, branch and approval stay.
          for (const [index, { deliveryId }] of parent.children.entries()) {
            assert.deepStrictEqual(yield* stateOf(deliveryId), approvedChildren[index]);
          }
          assert.isTrue(yield* world.exists(parent.worktreePath));
          assert.deepStrictEqual(world.worktreeRemovals, []);
          assert.isTrue(
            yield* fileSystem.exists(
              path.join(world.evidenceDir(parent.deliveryId), "approval.json"),
            ),
          );

          writes.fault.fails = () => false;
          yield* factory.resume(parent.deliveryId).pipe(Effect.orDie);
          yield* drainFactory;
          assert.strictEqual((yield* stateOf(parent.deliveryId)).status, "done");
          // The first child's item is read done and left; the others are set once each.
          assert.deepStrictEqual(
            writes.calls.map(({ input }) => input.ref),
            [first.itemRef, last.itemRef, last.itemRef, world.itemRef],
          );
          assert.deepStrictEqual(
            writes.written.map(({ ref }) => ref),
            [first.itemRef, last.itemRef, world.itemRef],
          );
          for (const { deliveryId } of parent.children) {
            assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          }
          assert.deepStrictEqual(world.worktreeRemovals, [
            { cwd: world.root, path: parent.worktreePath },
          ]);
        }),
      { work: writes.work },
    );
  });
});

describe("Factory's close-out reads what is there now", () => {
  it.live("keeps a clean worktree a settled thread's background command still runs in", () =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);
        // The owner has the author thread start a dev server; its turn ends with the server
        // running, and the owner settles the thread before its provider is stopped.
        const own = yield* world.ownerTurn(author, "Start the dev server.");
        const turn =
          world.provider.started.find(({ runId }) => runId === own) ?? assert.fail("No turn.");
        yield* world.provider.startCommand(turn, "vp dev");
        assert.strictEqual(yield* world.endRun(own, "completed"), "completed");
        yield* settleThread(author);
        const settled = yield* threadShell(author);
        assert.isNotNull(settled.settledAt);
        assert.strictEqual(settled.activeRunId, null);
        assert.deepStrictEqual(
          settled.pendingBackgroundTasks?.map(({ kind }) => kind),
          ["command"],
        );
        assert.strictEqual(
          yield* git(worktreePath, ["status", "--porcelain=v1", "--untracked-files=all"]),
          "",
        );

        yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        assert.strictEqual(yield* itemStatus(world.itemRef), "done");
        assert.deepStrictEqual(world.worktreeRemovals, []);
        assert.isTrue(yield* world.exists(worktreePath));
        assert.deepStrictEqual(world.provider.interrupted, []);
      }),
    ),
  );

  it.live.each([
    { where: "at", inside: "" },
    { where: "inside", inside: "packages" },
  ])("keeps a clean worktree a thread of a project rooted $where it is working in", ({ inside }) =>
    withProject(verifyCommands.passes, (world) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);
        const root = inside === "" ? worktreePath : path.join(worktreePath, inside);
        // An empty folder is nothing Git reports: the worktree stays clean.
        if (inside !== "") yield* fileSystem.makeDirectory(root);
        const owner = yield* world.ownerThreadAt(root, "Look around this package.");
        // Its thread has no worktree or bound repository: its turns run in its project's root.
        const shell = yield* threadShell(owner.threadId);
        assert.isNull(shell.worktreePath);
        assert.isUndefined(shell.workspaceBinding);
        assert.strictEqual(
          yield* git(worktreePath, ["status", "--porcelain=v1", "--untracked-files=all"]),
          "",
        );

        yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
        assert.deepStrictEqual(world.worktreeRemovals, []);
        assert.isTrue(yield* world.exists(root));
        assert.deepStrictEqual(world.provider.interrupted, []);
        const running = (yield* threadProjection(owner.threadId)).runs.find(
          ({ id }) => id === owner.runId,
        );
        assert.isFalse(running === undefined || isTerminalRunStatus(running.status));
      }),
    ),
  );

  it.live("sets an item done that its tracker reopened after Work read it done", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, threadId: author } = yield* openSingle(world);
          // Work reads the item done, then the tracker reopens it behind Work's back: Work's
          // read still says done.
          yield* Effect.flatMap(WorkService.WorkService, (work) =>
            work.setStatus(owner, { ref: world.itemRef, status: "done" }),
          ).pipe(Effect.orDie);
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          yield* editTaskFile(world, world.itemRef, (text) =>
            text.replace(/^status: done$/m, "status: todo"),
          );
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          const before = writes.written.length;

          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          // The close-out read the item as it is now and set it done again.
          assert.deepStrictEqual(writes.written.slice(before), [
            { ref: world.itemRef, status: "done" },
          ]);
          // Work's own write moved its reads on: the source holds the item done.
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
        }),
      { work: writes.work },
    );
  });

  it.live("blocks on an item Work read done that its source can no longer read in full", () => {
    const writes = statusWrites();
    return withProject(
      verifyCommands.passes,
      (world) =>
        Effect.gen(function* () {
          const factory = yield* service;
          const { deliveryId, threadId: author, worktreePath } = yield* openSingle(world);
          yield* Effect.flatMap(WorkService.WorkService, (work) =>
            work.setStatus(owner, { ref: world.itemRef, status: "done" }),
          ).pipe(Effect.orDie);
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
          // A merge conflict lands in the task file: its source can list it but not trust it.
          const marker = "<<<<<<< ours";
          yield* editTaskFile(world, world.itemRef, (text) => `${text}\n${marker}\n`);
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");

          yield* syncPullRequest(author, yield* linkOf(author, fakePullRequest.number), "merged");
          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          assert.deepStrictEqual(blocked.block, {
            reason: "effect_failed",
            effect: { id: blocked.effectsIssued, type: "close_out" },
            detail:
              "Factory could not close out the merged pull request: No Jira transition reaches that status from here.",
          });
          assert.deepStrictEqual(world.worktreeRemovals, []);
          assert.isTrue(yield* world.exists(worktreePath));

          // The conflict resolved, a resume reads the item done and leaves it as it is.
          yield* editTaskFile(world, world.itemRef, (text) => text.replace(`\n${marker}\n`, ""));
          const written = writes.written.length;
          yield* factory.resume(deliveryId).pipe(Effect.orDie);
          yield* drainFactory;
          assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
          assert.strictEqual(writes.written.length, written);
          assert.deepStrictEqual(world.worktreeRemovals, [{ cwd: world.root, path: worktreePath }]);
        }),
      { work: writes.work },
    );
  });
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

/** The project's merge order, saved before its delivery starts. */
const saveMergeOrder = (projectId: ProjectId, repositoryMergeOrder: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const settings = yield* Factory.FactorySettings.FactorySettings;
    const current = yield* settings.get(projectId);
    yield* settings.set(projectId, { ...current, repositoryMergeOrder });
  }).pipe(Effect.orDie);

/** The delivery's reviewer passes the round it awaits. */
const workspaceReviewPasses = (world: World, deliveryId: FactoryDeliveryId) =>
  Effect.gen(function* () {
    const reviewer = yield* awaitedRun(deliveryId);
    yield* Effect.flatMap(service, (factory) =>
      factory.submitReview({ threadId: reviewer.threadId, review: workspaceReview }),
    );
    yield* world.endRun(reviewer.runId, "completed");
    yield* drainFactory;
  }).pipe(Effect.orDie);

/**
 * A delivery across `api`, `docs` and `web`, with the merge order `web` then `api` saved as it
 * starts and changed after, run until its three pull requests are open and, with a pipeline that
 * merges by itself, past its merge.
 */
const deliverWorkspace = (world: World) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    yield* saveMergeOrder(world.projectId, ["web", "api"]);
    const author = yield* world.start;
    // The delivery keeps the order it started with.
    yield* saveMergeOrder(world.projectId, ["docs"]);
    const repository = (name: string) => path.join(author.worktreePath, name);
    for (const name of ["api", "docs", "web"]) {
      yield* authorCommits(
        repository(name),
        `feat: add the ${name} export`,
        `export const ${name[0]} = 1;\n`,
      );
    }
    yield* world.endRun(author.runId, "completed");
    yield* drainFactory;
    yield* workspaceReviewPasses(world, author.deliveryId);
    const state = yield* stateOf(author.deliveryId);
    const pullRequestOf = (name: string) =>
      state.repositories?.find((each) => each.name === name)?.pullRequest ??
      assert.fail(`No pull request in ${name}.`);
    // As verified: with a pipeline that merges by itself the workspace is gone by now.
    const headOf = (name: string) =>
      Effect.succeed(
        state.receipts.at(-1)?.repositories?.find((each) => each.path === name)?.headSha ??
          assert.fail(`No verified head in ${name}.`),
      );
    return {
      ...author,
      state,
      api: pullRequestOf("api"),
      docs: pullRequestOf("docs"),
      web: pullRequestOf("web"),
      heads: { api: yield* headOf("api"), docs: yield* headOf("docs"), web: yield* headOf("web") },
    };
  }).pipe(Effect.orDie);

const inWorkspace = <A, E>(
  body: (world: World) => Effect.Effect<A, E, Services>,
  options: Omit<NonNullable<Parameters<typeof withProject>[2]>, "repositories"> = {},
) =>
  withProject(verifyCommands.passes, body, {
    ...options,
    repositories: { names: ["api", "docs", "web"] },
  });

const detailOf = (state: { readonly block?: FactoryBlock | null }) =>
  state.block?.reason === "effect_failed" ? state.block.detail : assert.fail("No failed effect.");

describe("Factory merging a delivery's pull requests across several repositories", () => {
  it.live("merges each at its reviewed commit in the order the delivery started with", () =>
    inWorkspace(
      (world) =>
        Effect.gen(function* () {
          const { deliveryId, api, docs, web, heads } = yield* deliverWorkspace(world);
          // `web` and `api` as saved, then `docs`, which the order does not name.
          assert.deepStrictEqual(world.hostedMerges, [
            { number: web.number, expectedHeadSha: heads.web },
            { number: api.number, expectedHeadSha: heads.api },
            { number: docs.number, expectedHeadSha: heads.docs },
          ]);
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.deepStrictEqual(
            done.repositories?.map(({ name, pullRequest }) => [name, pullRequest?.outcome]),
            [
              ["api", "merged"],
              ["docs", "merged"],
              ["web", "merged"],
            ],
          );
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
        }),
      { merge: "automatic" },
    ),
  );

  it.effect("tries the merge again by itself when one repository's base could not be read", () =>
    inWorkspace(
      (world) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const base = unreadableBase((cwd) => path.basename(cwd) === "api");
          world.gitProcesses.before = base.before;
          const { deliveryId } = yield* deliverWorkspace(world);
          const blocked = yield* stateOf(deliveryId);
          assert.strictEqual(blocked.status, "blocked");
          const block = blocked.block?.reason === "effect_failed" ? blocked.block : undefined;
          assert.strictEqual(block?.effect.type, "merge_pr");
          assert.strictEqual(block?.baseUnreadable?.tries, 0);
          assert.isAbove(base.failedReads, 0);
          base.unreadable = false;

          yield* TestClock.adjust("5 minutes");
          yield* drainFactory;
          const done = yield* stateOf(deliveryId);
          assert.strictEqual(done.status, "done");
          assert.deepStrictEqual(
            done.repositories?.map(({ name, pullRequest }) => [name, pullRequest?.outcome]),
            [
              ["api", "merged"],
              ["docs", "merged"],
              ["web", "merged"],
            ],
          );
          assert.strictEqual(yield* itemStatus(world.itemRef), "done");
        }),
      { merge: "automatic" },
    ),
  );

  it.live("merges none when the second cannot merge at the start, and says which and why", () =>
    inWorkspace((world) =>
      Effect.gen(function* () {
        const factory = yield* service;
        const { deliveryId, api } = yield* deliverWorkspace(world);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "pr_open");
        // Closed on the host, which no round can answer.
        world.setHostedPullRequestState(api.number, "closed");

        // The owner's merge.
        yield* factory.merge(deliveryId).pipe(Effect.orDie);
        yield* drainFactory;
        assert.deepStrictEqual(world.hostedMerges, []);
        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        assert.strictEqual(
          detailOf(blocked),
          `Factory could not merge the pull request. No pull request was merged, as not every one can merge at its reviewed commit: #${api.number} in repository api is closed. Resume once each can.`,
        );
      }),
    ),
  );

  it.live("stops when the host refuses the second, leaving the third open, and goes on after", () =>
    inWorkspace((world) =>
      Effect.gen(function* () {
        const factory = yield* service;
        const { deliveryId, api, docs, web, heads } = yield* deliverWorkspace(world);
        world.hostMergeAnswers.push(Effect.void, Effect.fail(checksRefusal));

        yield* factory.merge(deliveryId).pipe(Effect.orDie);
        yield* drainFactory;
        assert.deepStrictEqual(
          world.hostedMerges.map(({ number }) => number),
          [web.number, api.number],
        );
        const blocked = yield* stateOf(deliveryId);
        assert.strictEqual(blocked.status, "blocked");
        const detail = detailOf(blocked);
        assert.include(detail, `#${api.number} in repository api was not merged:`);
        assert.include(detail, "Required status check is expected");
        assert.include(detail, `Merged: #${web.number} in repository web.`);
        assert.include(detail, `Not tried: #${docs.number} in repository docs.`);
        assert.notStrictEqual(yield* itemStatus(world.itemRef), "done");

        // After a resume, the merge reads each first and asks only for those not merged yet.
        yield* factory.resume(deliveryId).pipe(Effect.orDie);
        yield* drainFactory;
        const resumed = yield* stateOf(deliveryId);
        assert.strictEqual(resumed.status, "pr_open");
        yield* factory.merge(deliveryId).pipe(Effect.orDie);
        yield* drainFactory;
        assert.deepStrictEqual(world.hostedMerges.slice(2), [
          { number: api.number, expectedHeadSha: heads.api },
          { number: docs.number, expectedHeadSha: heads.docs },
        ]);
        assert.strictEqual((yield* stateOf(deliveryId)).status, "done");
      }),
    ),
  );
});
