import { assert, describe, it } from "@effect/vitest";
import {
  type ApplicationStoredEvent,
  EventId,
  type OrchestrationV2DomainEvent,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { WorkItemId, type WorkSourceConfig } from "@t3tools/contracts/fd/work-management";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as OrchestrationEventStore from "../../../persistence/OrchestrationEventStore.ts";
import { WorkUnavailable } from "../errors.ts";
import {
  threadPullRequestComment,
  threadPullRequestReference,
  threadResultComment,
  threadResultReference,
} from "../model/threadResult.ts";
import * as WorkLinkStore from "../persistence/WorkLinkStore.ts";
import {
  at,
  fakeAdapter,
  makeHarness,
  markdownConfig,
  owner,
  projectRow,
  threadShell,
} from "../testkit/fakes.ts";
import * as WorkService from "../WorkService.ts";
import * as WorkSyncReactor from "./WorkSyncReactor.ts";

const alpha = ProjectId.make("project-alpha");
const beta = ProjectId.make("project-beta");

const projectDeleted = (projectId: ProjectId, sequence: number): ApplicationStoredEvent => ({
  sequence,
  eventId: EventId.make(`event-${sequence}`),
  aggregateKind: "project",
  aggregateId: projectId,
  occurredAt: at,
  commandId: null,
  causationEventId: null,
  correlationId: null,
  metadata: {},
  type: "project.deleted",
  payload: { projectId, deletedAt: at },
});

/** A thread lifecycle event with only the fields the reactor reads. */
const threadEvent = (
  type: "thread.deleted" | "thread.settled",
  threadId: ThreadId,
  when = at,
): OrchestrationV2DomainEvent =>
  ({
    type,
    threadId,
    occurredAt: DateTime.makeUnsafe(when),
    payload: {
      id: threadId,
      settledAt: type === "thread.settled" ? DateTime.makeUnsafe(when) : null,
    },
  }) as unknown as OrchestrationV2DomainEvent;
const runEnded = (threadId: ThreadId, status: string, when = at): OrchestrationV2DomainEvent =>
  ({
    type: "run.updated",
    threadId,
    occurredAt: DateTime.makeUnsafe(when),
    payload: { threadId, status },
  }) as unknown as OrchestrationV2DomainEvent;

const pullRequestLinked = (threadId: ThreadId): OrchestrationV2DomainEvent =>
  ({
    type: "thread.pull-request-link-updated",
    threadId,
    occurredAt: DateTime.makeUnsafe(at),
    payload: {},
  }) as unknown as OrchestrationV2DomainEvent;

const pullRequest = {
  host: "github.com",
  repository: "acme/alpha",
  number: 12,
  url: "https://github.com/acme/alpha/pull/12",
  source: "agent" as const,
  linkedAt: at,
  snapshot: null,
  stack: null,
};

/** The comment for a completed run of a thread with the fakes' title; its words are the model's. */
const resultBody = (threadId: ThreadId, linked: typeof pullRequest | null = null) =>
  threadResultComment({
    threadId,
    title: "Thread",
    status: "completed",
    pullRequest: linked,
    errorClass: null,
  });
const pullRequestBody = (threadId: ThreadId) =>
  threadPullRequestComment({ threadId, title: "Thread" }, pullRequest);

const githubConfig: WorkSourceConfig = {
  kind: "github",
  host: "github.com",
  owner: "acme",
  name: "alpha",
};
const sonarConfig: WorkSourceConfig = {
  kind: "code-quality",
  severities: [],
  softwareQualities: [],
  ruleKeys: [],
};

/**
 * The reactor over the service harness; source changes and project events come from queues.
 * Thread events come from a live tail like the orchestrator's: an event published before the
 * reactor subscribes is never delivered. `tailSubscribed` resolves once it has subscribed.
 */
const setup = Effect.gen(function* () {
  const changes = yield* Queue.unbounded<void, Cause.Done>();
  const events = yield* Queue.unbounded<ApplicationStoredEvent>();
  const domainEvents = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const tailSubscribed = yield* Deferred.make<void>();
  const watchEnded = yield* Deferred.make<void>();
  const markdown = fakeAdapter("markdown", {
    watch: changes,
    onWatchEnd: Deferred.succeed(watchEnded, undefined),
  });
  const github = fakeAdapter("github");
  const sonar = fakeAdapter("code-quality", { postsThreadResults: false });
  const harness = makeHarness([markdown.adapter, github.adapter, sonar.adapter]);
  /** Runs whose continuation has yet to start. */
  const continuing = new Set<RunId>();
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  const eventStore = Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
    latestApplicationSequence: Effect.succeed(0),
    streamProjectedApplicationEvents: (input) =>
      Stream.fromQueue(events).pipe(Stream.map((event) => input.project(event))),
  });
  const threads = Layer.mock(Orchestrator.OrchestratorV2)({
    streamDomainEvents: Stream.unwrap(
      PubSub.subscribe(domainEvents).pipe(
        Effect.tap(() => Deferred.succeed(tailSubscribed, undefined)),
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      ),
    ),
    restartContinuationPending: (run) => Effect.sync(() => continuing.has(run.id)),
  });
  const layer = WorkSyncReactor.layer.pipe(
    Layer.provideMerge(harness.layer),
    Layer.provide(eventStore),
    Layer.provide(threads),
  );
  return {
    changes,
    events,
    domainEvents,
    tailSubscribed,
    watchEnded,
    markdown,
    github,
    sonar,
    continuing,
    harness,
    layer,
  };
});

describe("WorkSyncReactor", () => {
  it.effect("retires sources whose project vanished while the server was down", () =>
    Effect.gen(function* () {
      const { harness, layer } = yield* setup;
      harness.projects.set(beta, projectRow(beta, "/projects/beta"));
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const kept = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const lost = yield* work.saveSource(owner, {
          projectId: beta,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        harness.projects.delete(beta);

        yield* reactor.start;
        yield* reactor.drain;

        const sources = (yield* work.listSources(owner, { includeDisconnected: true })).sources;
        const stateOf = (sourceId: typeof kept.sourceId) =>
          sources.find((source) => source.sourceId === sourceId)?.state;
        assert.strictEqual(stateOf(kept.sourceId), "active");
        assert.strictEqual(stateOf(lost.sourceId), "disconnected");
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );

  it.effect("watches sources that report changes and follows their moves", () =>
    Effect.gen(function* () {
      const { changes, markdown, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        yield* reactor.start;
        yield* reactor.drain;
        assert.deepStrictEqual(markdown.watchers, { started: 1, stopped: 0 });

        // A change report moves the epoch, so cached reads are dropped.
        const pull = yield* Stream.toPull(work.subscribeRefreshes);
        const [before] = yield* pull;
        yield* Queue.offer(changes, undefined);
        const moved = yield* pull;
        assert.isAbove(moved[moved.length - 1]!, before);

        // A moved directory is a different watch.
        yield* work.saveSource(owner, {
          sourceId: source.sourceId,
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks-v2"),
        });
        yield* reactor.reconcileWatchers;
        yield* reactor.drain;
        assert.deepStrictEqual(markdown.watchers, { started: 2, stopped: 1 });

        // A disconnected source is no longer watched.
        yield* work.disconnectSource(owner, { sourceId: source.sourceId });
        yield* reactor.reconcileWatchers;
        yield* reactor.drain;
        assert.deepStrictEqual(markdown.watchers, { started: 2, stopped: 2 });
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );

  it.effect("starts a watcher again after its stream ended", () =>
    Effect.gen(function* () {
      const { changes, watchEnded, markdown, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        yield* reactor.start;
        yield* reactor.drain;
        assert.strictEqual(markdown.watchers.started, 1);

        // The directory vanished: the source's stream ends on its own.
        yield* Queue.end(changes);
        yield* Deferred.await(watchEnded);
        yield* Effect.yieldNow;
        yield* reactor.reconcileWatchers;
        yield* reactor.drain;
        assert.strictEqual(markdown.watchers.started, 2);
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );

  it.effect("retires a project's sources when its deletion event arrives", () =>
    Effect.gen(function* () {
      const { events, markdown, harness, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        yield* reactor.start;
        yield* reactor.drain;

        const pull = yield* Stream.toPull(work.subscribeRefreshes);
        yield* pull;
        // Other projects' deletions are not this project's business.
        yield* Queue.offer(events, projectDeleted(beta, 1));
        harness.projects.delete(alpha);
        yield* Queue.offer(events, projectDeleted(alpha, 2));
        yield* pull;

        const sources = (yield* work.listSources(owner, { includeDisconnected: true })).sources;
        assert.deepStrictEqual(
          sources.map((entry) => [entry.sourceId, entry.state]),
          [[source.sourceId, "disconnected"]],
        );
        yield* reactor.reconcileWatchers;
        yield* reactor.drain;
        assert.deepStrictEqual(markdown.watchers, { started: 1, stopped: 1 });
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );

  it.effect("drops the links of deleted and settled threads and records run outcomes", () =>
    Effect.gen(function* () {
      const { domainEvents, tailSubscribed, markdown, harness, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
        const [running, deleted, settled] = ["t-running", "t-deleted", "t-settled"].map((id) =>
          ThreadId.make(id),
        );
        for (const threadId of [running!, deleted!, settled!]) {
          harness.threads.set(threadId, threadShell(threadId, alpha));
          yield* work.setLink(owner, { ref: item.ref, threadId, action: "link" });
        }
        const started = (yield* links.listByThread(running!))[0]!.snapshot;
        const baseline = started.revision;
        yield* reactor.start;
        yield* Deferred.await(tailSubscribed);

        // The item moved on while the thread ran; its run outcome refreshes the snapshot.
        yield* work.setStatus(owner, { ref: item.ref, status: "done" });
        const pull = yield* Stream.toPull(work.subscribeRefreshes);
        yield* pull;
        // Non-terminal runs are not outcomes.
        yield* PubSub.publish(domainEvents, runEnded(running!, "running"));
        yield* PubSub.publish(domainEvents, threadEvent("thread.deleted", deleted!));
        yield* PubSub.publish(domainEvents, threadEvent("thread.settled", settled!));
        yield* PubSub.publish(domainEvents, runEnded(running!, "failed"));
        // Every handled event moves the epoch; wait for the last one's effect.
        const current = links.listByItem(item.ref.sourceId, item.ref.itemId);
        while ((yield* current).some((link) => link.run === null || link.threadId !== running)) {
          yield* pull;
        }
        yield* reactor.drain;

        const remaining = yield* current;
        assert.deepStrictEqual(
          remaining.map((link) => link.threadId),
          [running],
        );
        assert.deepInclude(remaining[0]!.run, { status: "failed", at });
        assert.strictEqual(remaining[0]!.snapshot.status, "done");
        // The displayed fields follow the item; the revision and the scope stay the ones the
        // thread started from, so an edit since then still shows as one.
        assert.strictEqual(remaining[0]!.snapshot.revision, baseline);
        assert.isDefined(started.scopeFingerprint);
        assert.strictEqual(remaining[0]!.snapshot.scopeFingerprint, started.scopeFingerprint);
        assert.isAtLeast(markdown.count("snapshots"), 1);

        // Repeating the deletion and settlement changes nothing.
        yield* PubSub.publish(domainEvents, threadEvent("thread.deleted", deleted!));
        yield* PubSub.publish(domainEvents, threadEvent("thread.settled", settled!));
        yield* PubSub.publish(
          domainEvents,
          runEnded(running!, "completed", "2026-10-21T08:00:00.000Z"),
        );
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        const again = yield* current;
        assert.deepStrictEqual(
          again.map((link) => [link.threadId, link.run?.status, link.run?.at]),
          [[running!, "failed", at]],
        );
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );

  it.effect("keeps a link made on purpose after its thread settled", () =>
    Effect.gen(function* () {
      const { domainEvents, tailSubscribed, harness, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
        const thread = ThreadId.make("t-settled-earlier");
        // Settled long before the owner linked it (links are written at the test clock's now).
        const settledAt = "1969-12-31T00:00:00.000Z";
        harness.threads.set(
          thread,
          threadShell(thread, alpha, { settledAt: DateTime.makeUnsafe(settledAt) }),
        );
        yield* work.setLink(owner, { ref: item.ref, threadId: thread, action: "link" });
        yield* reactor.start;
        yield* Deferred.await(tailSubscribed);

        yield* PubSub.publish(domainEvents, threadEvent("thread.settled", thread, settledAt));
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.deepStrictEqual(
          (yield* links.listByThread(thread)).map((link) => link.threadId),
          [thread],
        );
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );

  it.effect("recovers a run outcome that ended while the reactor was not listening", () =>
    Effect.gen(function* () {
      const { domainEvents, markdown, harness, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
        const thread = ThreadId.make("t-before-restart");
        const earlier = ThreadId.make("t-earlier-run");
        const legacy = ThreadId.make("t-before-results");
        const runId = RunId.make("run-1");
        for (const threadId of [thread, earlier, legacy]) {
          harness.threads.set(threadId, threadShell(threadId, alpha));
          yield* work.setLink(owner, { ref: item.ref, threadId, action: "link" });
        }
        // A link stored before results existed: its run is recorded and nothing was posted.
        yield* links.updateRun(item.ref.sourceId, item.ref.itemId, legacy, {
          status: "completed",
          at,
        });

        // The run completed and its event committed before this reactor started: the live
        // tail is not subscribed yet, so the event is never delivered.
        harness.threads.set(
          thread,
          threadShell(thread, alpha, {
            activeRunId: null,
            latestRunId: runId,
            pullRequests: [pullRequest],
          }),
        );
        harness.runs.set(thread, [
          { id: runId, status: "completed", completedAt: DateTime.makeUnsafe(at) },
        ]);
        yield* PubSub.publish(domainEvents, runEnded(thread, "completed"));
        // A run that ended before its thread was linked is not this link's outcome.
        const oldRun = RunId.make("run-old");
        harness.threads.set(
          earlier,
          threadShell(earlier, alpha, { activeRunId: null, latestRunId: oldRun }),
        );
        harness.runs.set(earlier, [
          {
            id: oldRun,
            status: "failed",
            completedAt: DateTime.makeUnsafe("1969-12-31T00:00:00.000Z"),
          },
        ]);

        const pull = yield* Stream.toPull(work.subscribeRefreshes);
        yield* pull;
        yield* reactor.start;
        // The boot sweep moves the epoch once it recorded the outcome.
        while ((yield* links.listByThread(thread))[0]?.run === null) yield* pull;
        yield* reactor.drain;

        const recovered = (yield* links.listByThread(thread))[0]?.run;
        assert.deepInclude(recovered, { status: "completed", at });
        assert.isNull((yield* links.listByThread(earlier))[0]?.run);
        // The recovered outcome is posted as a live one would be, and names the pull request
        // the thread already has, which then needs no comment of its own. The run that is not
        // this link's posts nothing, and neither does one recorded before results existed.
        assert.strictEqual(recovered?.result?.pullRequestNumber, 12);
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.deepStrictEqual(
          markdown.comments.map((comment) => comment.body),
          [resultBody(thread, pullRequest)],
        );
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );

  it.effect("never sweeps a reserved launch, however long it runs", () =>
    Effect.gen(function* () {
      const { harness, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
        const kept = ThreadId.make("t-kept");
        const gone = ThreadId.make("t-gone");
        harness.threads.set(kept, threadShell(kept, alpha));
        harness.threads.set(gone, threadShell(gone, alpha));
        for (const threadId of [kept, gone]) {
          yield* work.setLink(owner, { ref: item.ref, threadId, action: "link" });
        }
        const linkFor = (threadId: ThreadId) =>
          links.link({
            sourceId: item.ref.sourceId,
            itemId: WorkItemId.make(item.ref.itemId),
            threadId,
            source: "started",
            snapshot: {
              key: "k",
              title: "t",
              status: "todo",
              url: null,
              revision: "r",
              autoStarted: false,
            },
          });
        // A launch still running holds its reservation; one that died with the process does not.
        const starting = ThreadId.make("t-starting");
        const crashed = ThreadId.make("t-crashed");
        const launch = yield* Scope.make();
        yield* work.reserveLaunch(starting).pipe(Scope.provide(launch));
        yield* linkFor(starting);
        yield* linkFor(crashed);
        harness.threads.set(gone, threadShell(gone, alpha, { deletedAt: DateTime.makeUnsafe(at) }));
        // Long past any grace period.
        yield* TestClock.adjust("10 minutes");

        yield* reactor.sweepLinks;
        yield* reactor.drain;
        const remaining = () =>
          links
            .listByItem(item.ref.sourceId, item.ref.itemId)
            .pipe(Effect.map((rows) => rows.map((link) => link.threadId).sort()));
        assert.deepStrictEqual(yield* remaining(), [kept, starting].sort());

        // Once the launch ended without its thread, the link is a dead reservation.
        yield* Scope.close(launch, Exit.void);
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.deepStrictEqual(yield* remaining(), [kept]);
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );

  it.effect("refreshes displayed fields without undoing a concurrent automatic start", () =>
    Effect.gen(function* () {
      const { markdown, harness, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
        const thread = ThreadId.make("t-auto");
        harness.threads.set(thread, threadShell(thread, alpha));
        yield* work.setLink(owner, { ref: item.ref, threadId: thread, action: "link" });
        // The item's title changes, so the sweep has a display refresh to write.
        yield* work.updateItem(owner, {
          ref: item.ref,
          title: "Ship it",
          expectedRevision: item.revision,
        });

        markdown.snapshotsGate = {
          entered: yield* Deferred.make<void>(),
          release: yield* Deferred.make<void>(),
        };
        const sweep = yield* Effect.forkChild(Effect.andThen(reactor.sweepLinks, reactor.drain));
        yield* Deferred.await(markdown.snapshotsGate.entered);
        // Between the sweep's read and its write, the automatic start stores its revision and
        // mark on the link.
        const [before] = yield* links.listByThread(thread);
        yield* links.updateSnapshot(item.ref.sourceId, item.ref.itemId, thread, {
          ...before!.snapshot,
          revision: "auto-revision",
          status: "in_progress",
          autoStarted: true,
        });
        yield* Deferred.succeed(markdown.snapshotsGate.release, undefined);
        yield* Fiber.join(sweep);

        const [after] = yield* links.listByThread(thread);
        assert.strictEqual(after?.snapshot.title, "Ship it");
        assert.strictEqual(after?.snapshot.revision, "auto-revision");
        assert.isTrue(after?.snapshot.autoStarted);
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );
  it.effect(
    "posts a thread's result once however many turns end, and once more for a pull request",
    () =>
      Effect.gen(function* () {
        const { domainEvents, tailSubscribed, markdown, continuing, harness, layer } = yield* setup;
        yield* Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          const links = yield* WorkLinkStore.WorkLinkStore;
          const reactor = yield* WorkSyncReactor.WorkSyncReactor;
          const source = yield* work.saveSource(owner, {
            projectId: alpha,
            label: "Tasks",
            config: markdownConfig("tasks"),
          });
          const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
          const thread = ThreadId.make("t-plain");
          const runId = RunId.make("run-1");
          harness.threads.set(thread, threadShell(thread, alpha, { activeRunId: runId }));
          yield* work.setLink(owner, { ref: item.ref, threadId: thread, action: "link" });
          yield* reactor.start;
          yield* Deferred.await(tailSubscribed);
          const pull = yield* Stream.toPull(work.subscribeRefreshes);
          /** A turn of the thread ends at `when`; resolves once the reactor handled it. */
          const turnEnds = Effect.fn(function* (when: string, status = "completed") {
            yield* PubSub.publish(domainEvents, runEnded(thread, status, when));
            while ((yield* links.listByThread(thread))[0]?.run?.at !== when) yield* pull;
            yield* reactor.drain;
          });

          // A turn ended, but the thread is already running the next one.
          yield* turnEnds("2026-10-21T10:00:00.000Z");
          assert.lengthOf(markdown.comments, 0);
          // The run ended and its continuation has yet to start.
          harness.threads.set(thread, threadShell(thread, alpha, { latestRunId: runId }));
          harness.runs.set(thread, [{ id: runId, status: "completed", completedAt: null }]);
          continuing.add(runId);
          yield* turnEnds("2026-10-21T10:01:00.000Z");
          assert.lengthOf(markdown.comments, 0);

          continuing.clear();
          yield* turnEnds("2026-10-21T10:02:00.000Z");
          assert.deepStrictEqual(markdown.comments, [
            {
              itemId: item.ref.itemId,
              body: resultBody(thread),
              actorId: "work:thread-result",
            },
          ]);
          const stored = links
            .listByThread(thread)
            .pipe(Effect.map((rows) => rows[0]?.run?.result));
          const result = yield* stored;
          assert.isDefined(result?.postedAt);

          // Later turns, whatever their outcome, add nothing: the link's own record says it is
          // posted, which a claim made again at this later time would not equal.
          yield* TestClock.adjust("1 minute");
          yield* turnEnds("2026-10-21T10:03:00.000Z", "failed");
          yield* turnEnds("2026-10-21T10:04:00.000Z");
          assert.lengthOf(markdown.comments, 1);
          assert.deepStrictEqual(yield* stored, result);

          // The thread gets a pull request after its result was posted.
          harness.threads.set(
            thread,
            threadShell(thread, alpha, {
              pullRequests: [pullRequest],
            }),
          );
          yield* PubSub.publish(domainEvents, pullRequestLinked(thread));
          while (markdown.comments.length < 2) yield* pull;
          assert.strictEqual(markdown.comments[1]?.body, pullRequestBody(thread));
          yield* reactor.drain;
          const followed = yield* stored;
          assert.isDefined(followed?.pullRequestComment?.postedAt);

          // Its later updates and turns add nothing more.
          yield* TestClock.adjust("1 minute");
          yield* PubSub.publish(domainEvents, pullRequestLinked(thread));
          yield* turnEnds("2026-10-21T10:05:00.000Z");
          yield* reactor.sweepLinks;
          yield* reactor.drain;
          assert.lengthOf(markdown.comments, 2);
          assert.deepStrictEqual(yield* stored, followed);
          assert.strictEqual(markdown.count("findComment"), 0);
        }).pipe(Effect.scoped, Effect.provide(layer));
      }),
  );

  it.effect(
    "posts no result for a Factory link or a SonarQube item, and outlives a failing source",
    () =>
      Effect.gen(function* () {
        const { domainEvents, tailSubscribed, markdown, github, sonar, harness, layer } =
          yield* setup;
        yield* Effect.gen(function* () {
          const work = yield* WorkService.WorkService;
          const links = yield* WorkLinkStore.WorkLinkStore;
          const reactor = yield* WorkSyncReactor.WorkSyncReactor;
          const itemIn = Effect.fn(function* (label: string, config: WorkSourceConfig) {
            const source = yield* work.saveSource(owner, { projectId: alpha, label, config });
            return yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
          });
          const task = yield* itemIn("Tasks", markdownConfig("tasks"));
          const issue = yield* itemIn("Issues", githubConfig);
          const finding = yield* itemIn("SonarQube", sonarConfig);
          const [delivery, failing, grouped, plain, archived] = [
            "t-factory",
            "t-failing",
            "t-sonar",
            "t-plain",
            "t-archived",
          ].map((id) => ThreadId.make(id));
          for (const threadId of [delivery!, failing!, grouped!, plain!]) {
            harness.threads.set(threadId, threadShell(threadId, alpha));
          }
          // An archived thread whose result was claimed and never posted.
          harness.threads.set(
            archived!,
            threadShell(archived!, alpha, { archivedAt: DateTime.makeUnsafe(at) }),
          );
          yield* work.setLink(owner, { ref: task.ref, threadId: archived!, action: "link" });
          yield* links.updateRun(task.ref.sourceId, task.ref.itemId, archived!, {
            status: "completed",
            at,
            result: { claimedAt: at },
          });
          yield* links.link({
            sourceId: task.ref.sourceId,
            itemId: task.ref.itemId,
            threadId: delivery!,
            source: "started",
            origin: "factory",
            snapshot: {
              key: task.key,
              title: task.title,
              status: task.status,
              url: null,
              revision: task.revision,
              autoStarted: false,
            },
          });
          yield* work.setLink(owner, { ref: issue.ref, threadId: failing!, action: "link" });
          yield* work.setLink(owner, { ref: finding.ref, threadId: grouped!, action: "link" });
          yield* work.setLink(owner, { ref: task.ref, threadId: plain!, action: "link" });
          yield* reactor.start;
          yield* Deferred.await(tailSubscribed);
          const pull = yield* Stream.toPull(work.subscribeRefreshes);
          const turnEnds = Effect.fn(function* (threadId: ThreadId, when: string) {
            yield* PubSub.publish(domainEvents, runEnded(threadId, "completed", when));
            while ((yield* links.listByThread(threadId))[0]?.run?.at !== when) yield* pull;
            yield* reactor.drain;
          });

          github.fail = new WorkUnavailable({ detail: "GitHub is down." });
          yield* turnEnds(delivery!, at);
          yield* turnEnds(grouped!, at);
          yield* turnEnds(failing!, at);
          // A pull request event on the archived thread posts nothing, as the sweep posts nothing.
          yield* PubSub.publish(domainEvents, pullRequestLinked(archived!));
          // The failed post stopped nothing: the next thread's result is posted.
          yield* turnEnds(plain!, at);
          assert.deepStrictEqual(
            markdown.comments.map((comment) => comment.body),
            [resultBody(plain!)],
          );
          assert.strictEqual(sonar.count("comment"), 0);
          assert.strictEqual(github.count("comment"), 1);
          assert.lengthOf(github.comments, 0);

          // A sweep right after leaves the failed post alone; one after the wait tries it again,
          // after looking for a comment the failed attempt may have left.
          github.fail = null;
          yield* reactor.sweepLinks;
          yield* reactor.drain;
          assert.strictEqual(github.count("comment"), 1);
          yield* TestClock.adjust("4 minutes");
          yield* reactor.sweepLinks;
          yield* reactor.drain;
          assert.strictEqual(github.count("findComment"), 1);
          assert.deepStrictEqual(
            github.comments.map((comment) => comment.body),
            [resultBody(failing!)],
          );
        }).pipe(Effect.scoped, Effect.provide(layer));
      }),
  );

  it.effect("finishes a result a restart left claimed without posting it twice", () =>
    Effect.gen(function* () {
      const { markdown, harness, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
        const posted = ThreadId.make("t-posted");
        const unposted = ThreadId.make("t-unposted");
        // Both results were claimed by a process that stopped before recording them.
        for (const threadId of [posted, unposted]) {
          harness.threads.set(threadId, threadShell(threadId, alpha));
          yield* work.setLink(owner, { ref: item.ref, threadId, action: "link" });
          yield* links.updateRun(item.ref.sourceId, item.ref.itemId, threadId, {
            status: "completed",
            at,
            result: { claimedAt: at },
          });
        }
        // The same for the later pull request comment of two threads whose result is recorded.
        const followed = ThreadId.make("t-followed");
        const unfollowed = ThreadId.make("t-unfollowed");
        for (const threadId of [followed, unfollowed]) {
          harness.threads.set(
            threadId,
            threadShell(threadId, alpha, { pullRequests: [pullRequest] }),
          );
          yield* work.setLink(owner, { ref: item.ref, threadId, action: "link" });
          yield* links.updateRun(item.ref.sourceId, item.ref.itemId, threadId, {
            status: "completed",
            at,
            result: {
              claimedAt: at,
              postedAt: at,
              pullRequestComment: { claimedAt: at, pullRequestNumber: 12 },
            },
          });
        }
        // Only one of each pair of comments had reached the item.
        const reached = [
          `A linked thread finished its run. ${threadResultReference(posted)}`,
          `A linked thread now has a pull request. ${threadPullRequestReference(followed, 12)}`,
        ];
        for (const body of reached) yield* work.addComment(owner, { ref: item.ref, body });

        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.sameDeepMembers(
          markdown.comments.map((comment) => [comment.actorId, comment.body]),
          [
            ...reached.map((body) => [owner.id, body]),
            ["work:thread-result", resultBody(unposted)],
            ["work:thread-result", pullRequestBody(unfollowed)],
          ],
        );
        for (const threadId of [posted, unposted]) {
          assert.isDefined((yield* links.listByThread(threadId))[0]?.run?.result?.postedAt);
        }
        for (const threadId of [followed, unfollowed]) {
          assert.isDefined(
            (yield* links.listByThread(threadId))[0]?.run?.result?.pullRequestComment?.postedAt,
          );
        }

        // Recorded now, so nothing is looked up or posted again.
        const calls = markdown.calls.length;
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.deepStrictEqual(
          markdown.calls.slice(calls).filter((call) => call !== "snapshots"),
          [],
        );
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  );
});
