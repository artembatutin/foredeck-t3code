/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { assert, describe, it } from "@effect/vitest";
import { type ApplicationStoredEvent } from "@t3tools/contracts/applicationEvent";
import { EventId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import {
  isWorkNativeStatus,
  workItemHeld,
  WorkItemId,
  type WorkItemRef,
  workItemWaiting,
  type WorkSourceConfig,
} from "@t3tools/contracts/fd/work-management";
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
import { WorkConflict, WorkUnavailable } from "../errors.ts";
import {
  threadPullRequestComment,
  threadPullRequestReference,
  threadResultComment,
  threadResultReference,
} from "../model/threadResult.ts";
import * as WorkLinkStore from "../persistence/WorkLinkStore.ts";
import {
  agent,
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
  type: "thread.deleted" | "thread.settled" | "thread.unsettled",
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
    payload: { threadId, status, requestedAt: DateTime.makeUnsafe(when) },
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
const sentryConfig: WorkSourceConfig = {
  kind: "sentry",
  baseUrl: "https://sentry.io",
  organization: "acme",
  projects: ["web"],
  query: "is:unresolved",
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
  // Sentry issues are named by their upper-case short id.
  const sentry = fakeAdapter("sentry", { mintId: (n) => `WEB-${n}` });
  const sonar = fakeAdapter("code-quality", { postsThreadResults: false });
  const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
  const harness = makeHarness([
    markdown.adapter,
    github.adapter,
    sentry.adapter,
    sonar.adapter,
    jira.adapter,
  ]);
  /** Runs whose continuation has yet to start. */
  const continuing = new Set<RunId>();
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  const eventStore = Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
    eventLogId: "test-log",
    holdsCursor: () => true,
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
    sentry,
    sonar,
    jira,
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

  it.effect("deletes a deleted thread's proposal, live and when the deletion was missed", () =>
    Effect.gen(function* () {
      const { domainEvents, tailSubscribed, harness, layer } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const [deleted, missed, kept] = ["t-deleted", "t-missed", "t-kept"].map((id) =>
          ThreadId.make(id),
        );
        for (const threadId of [deleted!, missed!, kept!]) {
          harness.threads.set(threadId, threadShell(threadId, alpha));
          yield* work.proposeItems(owner, {
            threadId,
            sourceId: source.sourceId,
            items: [{ title: "Ship", body: "" }],
          });
        }
        const proposalOf = (threadId: ThreadId) =>
          work.readProposal(owner, { threadId }).pipe(Effect.map((read) => read.proposal));
        yield* reactor.start;
        yield* Deferred.await(tailSubscribed);

        const pull = yield* Stream.toPull(work.subscribeRefreshes);
        yield* pull;
        harness.threads.delete(deleted!);
        yield* PubSub.publish(domainEvents, threadEvent("thread.deleted", deleted!));
        while ((yield* proposalOf(deleted!)) !== null) yield* pull;
        yield* reactor.drain;
        assert.isNotNull(yield* proposalOf(missed!));

        // Deleted while nothing listened: the sweep finds it.
        harness.threads.set(missed!, {
          ...threadShell(missed!, alpha),
          deletedAt: DateTime.makeUnsafe(at),
        });
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.isNull(yield* proposalOf(missed!));
        assert.isNotNull(yield* proposalOf(kept!));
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

  it.effect("brings a settled thread's link back as it was once the thread is un-settled", () =>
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
        const thread = ThreadId.make("t-reopened");
        const deleted = ThreadId.make("t-deleted-while-settled");
        const runId = RunId.make("run-1");
        const ended = threadShell(thread, alpha, { latestRunId: runId });
        harness.threads.set(thread, ended);
        harness.threads.set(deleted, threadShell(deleted, alpha));
        harness.runs.set(thread, [
          {
            id: runId,
            status: "completed",
            completedAt: null,
            requestedAt: DateTime.makeUnsafe(at),
          },
        ]);
        yield* work.setLink(owner, { ref: item.ref, threadId: thread, action: "link" });
        yield* work.setLink(owner, { ref: item.ref, threadId: deleted, action: "link" });
        yield* reactor.start;
        yield* Deferred.await(tailSubscribed);
        const pull = yield* Stream.toPull(work.subscribeRefreshes);

        yield* PubSub.publish(domainEvents, runEnded(thread, "completed"));
        while ((yield* links.listByThread(thread))[0]?.run?.at !== at) yield* pull;
        yield* reactor.drain;
        assert.deepStrictEqual(
          markdown.comments.map((comment) => comment.body),
          [resultBody(thread)],
        );
        const before = yield* links.listByThread(thread);
        assert.isDefined(before[0]?.run?.result?.postedAt);

        // Both threads settle; the sweep finds them settled too.
        const settledAt = "2026-10-21T11:00:00.000Z";
        harness.threads.set(
          thread,
          threadShell(thread, alpha, {
            latestRunId: runId,
            settledAt: DateTime.makeUnsafe(settledAt),
          }),
        );
        harness.threads.set(
          deleted,
          threadShell(deleted, alpha, { settledAt: DateTime.makeUnsafe(settledAt) }),
        );
        yield* PubSub.publish(domainEvents, threadEvent("thread.settled", deleted, settledAt));
        yield* PubSub.publish(domainEvents, threadEvent("thread.settled", thread, settledAt));
        while ((yield* links.listByThread(thread)).length > 0) yield* pull;
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.deepStrictEqual(yield* links.listByItem(item.ref.sourceId, item.ref.itemId), []);

        // One is deleted while settled; then both are un-settled.
        yield* PubSub.publish(domainEvents, threadEvent("thread.deleted", deleted));
        harness.threads.set(thread, ended);
        harness.threads.set(
          deleted,
          threadShell(deleted, alpha, { deletedAt: DateTime.makeUnsafe(settledAt) }),
        );
        yield* PubSub.publish(domainEvents, threadEvent("thread.unsettled", deleted));
        yield* PubSub.publish(domainEvents, threadEvent("thread.unsettled", thread));
        while ((yield* links.listByThread(thread)).length === 0) yield* pull;
        yield* reactor.sweepLinks;
        yield* reactor.drain;

        // The same row: origin, run outcome, result record and snapshot.
        assert.deepStrictEqual(yield* links.listByThread(thread), before);
        assert.deepStrictEqual(yield* links.listByThread(deleted), []);
        assert.deepStrictEqual(
          (yield* links.listByItem(item.ref.sourceId, item.ref.itemId)).map(
            (link) => link.threadId,
          ),
          [thread],
        );
        assert.lengthOf(markdown.comments, 1);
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
          {
            id: runId,
            status: "completed",
            completedAt: DateTime.makeUnsafe(at),
            requestedAt: DateTime.makeUnsafe(at),
          },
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
            requestedAt: DateTime.makeUnsafe("1969-12-31T00:00:00.000Z"),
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
          harness.runs.set(thread, [
            {
              id: runId,
              status: "completed",
              completedAt: null,
              requestedAt: DateTime.makeUnsafe(at),
            },
          ]);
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

  it.effect(
    "posts no result for a Break down thread and holds its item for the proposal alone",
    () =>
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
          const epic = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Epic" });
          const task = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Task" });
          const breakdown = ThreadId.make("t-breakdown");
          const implement = ThreadId.make("t-implement");
          const started = (
            item: typeof epic,
            threadId: ThreadId,
            mode: "breakdown" | "implement",
          ) =>
            links.link({
              sourceId: item.ref.sourceId,
              itemId: item.ref.itemId,
              threadId,
              source: "started",
              snapshot: {
                key: item.key,
                title: item.title,
                status: item.status,
                url: null,
                revision: item.revision,
                mode,
                autoStarted: false,
              },
            });
          for (const [item, threadId, mode] of [
            [epic, breakdown, "breakdown"],
            [task, implement, "implement"],
          ] as const) {
            harness.threads.set(threadId, threadShell(threadId, alpha));
            yield* started(item, threadId, mode);
          }
          yield* reactor.start;
          yield* Deferred.await(tailSubscribed);
          const pull = yield* Stream.toPull(work.subscribeRefreshes);
          const turnEnds = Effect.fn(function* (threadId: ThreadId) {
            yield* PubSub.publish(domainEvents, runEnded(threadId, "completed", at));
            while ((yield* links.listByThread(threadId))[0]?.run?.at !== at) yield* pull;
            yield* reactor.drain;
          });
          const held = (item: typeof epic) =>
            work.getItem(owner, { ref: item.ref }).pipe(Effect.map((detail) => detail.held));

          yield* turnEnds(breakdown);
          yield* turnEnds(implement);
          // Only the Implement thread's result is posted; a sweep owes the other nothing either.
          yield* reactor.sweepLinks;
          yield* reactor.drain;
          assert.deepStrictEqual(
            markdown.comments.map((comment) => [comment.itemId, comment.body]),
            [[task.ref.itemId, resultBody(implement)]],
          );
          // The epic is held for its proposal, which names the thread to open and is no run
          // result a person marks done.
          assert.deepStrictEqual(yield* held(epic), {
            ended: "proposal",
            outcome: "finished",
            at,
            threadId: breakdown,
          });
          assert.deepInclude(yield* held(task), { ended: "thread", outcome: "finished" });
          assert.notProperty(yield* held(task), "threadId");
          assert.strictEqual((yield* work.getItem(owner, { ref: epic.ref })).status, "todo");

          // Closing the proposal is the owner's answer: the hold ends, the other item's stays.
          const { proposal } = yield* work.proposeItems(agent, {
            threadId: breakdown,
            sourceId: source.sourceId,
            parent: epic.ref.itemId,
            items: [{ title: "Child", body: "Acceptance: it works." }],
          });
          yield* work.closeProposal(owner, { proposalId: proposal.id });
          assert.isUndefined(yield* held(epic));
          assert.isDefined(yield* held(task));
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

/** The thread's pull request as core last read it from the host. */
const pullRequestIn = (
  state: "merged" | "closed" | "open",
  source: "agent" | "stack" = "agent",
  mergedAt = at,
) => ({
  ...pullRequest,
  source,
  snapshot: {
    state,
    title: "Fix",
    headBranch: "fix",
    baseBranch: "main",
    isDraft: false,
    updatedAt: at,
    syncedAt: at,
    mergedAt: state === "merged" ? mergedAt : null,
    closedAt: state === "open" ? null : at,
  },
});

/**
 * An item of a source whose linked plain thread just ended its run: the reactor is live and has
 * recorded the result that waits on the person.
 */
const endedRun = Effect.fn(function* (
  world: Effect.Success<typeof setup>,
  config: WorkSourceConfig,
  threadName = "t-ended",
  ranAt = at,
) {
  const work = yield* WorkService.WorkService;
  const reactor = yield* WorkSyncReactor.WorkSyncReactor;
  const source = yield* work.saveSource(owner, { projectId: alpha, label: config.kind, config });
  const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
  const thread = ThreadId.make(threadName);
  world.harness.threads.set(thread, threadShell(thread, alpha));
  yield* work.setLink(owner, { ref: item.ref, threadId: thread, action: "link" });
  yield* reactor.start;
  yield* Deferred.await(world.tailSubscribed);
  const pull = yield* Stream.toPull(work.subscribeRefreshes);
  const held = work.getItem(owner, { ref: item.ref }).pipe(Effect.map((detail) => detail.held));
  yield* PubSub.publish(world.domainEvents, runEnded(thread, "completed", ranAt));
  while ((yield* held) === undefined) yield* pull;
  yield* reactor.drain;
  /** The item as a list serves it, which is what a scheduled delivery reads. */
  const listed = work
    .listItems(owner, { sourceId: source.sourceId, limit: 50 })
    .pipe(
      Effect.map((result) => result.items.find((entry) => entry.ref.itemId === item.ref.itemId)!),
    );
  /** A pull request state reaches the thread; resolves once a sweep has judged it too. */
  const pullRequestBecomes = Effect.fn(function* (linked: ReturnType<typeof pullRequestIn>) {
    world.harness.threads.set(thread, threadShell(thread, alpha, { pullRequests: [linked] }));
    yield* PubSub.publish(world.domainEvents, pullRequestLinked(thread));
    yield* reactor.sweepLinks;
    yield* reactor.drain;
  });
  return { work, reactor, source, item, thread, pull, listed, pullRequestBecomes };
});

const closing = (config: WorkSourceConfig): WorkSourceConfig =>
  config.kind === "code-quality" ? config : { ...config, closeOnMerge: true };

describe("WorkSyncReactor held results", () => {
  const kinds = [
    { name: "GitHub", config: githubConfig, adapter: "github", takesDone: true, comments: 1 },
    { name: "Sentry", config: sentryConfig, adapter: "sentry", takesDone: true, comments: 1 },
    { name: "SonarQube", config: sonarConfig, adapter: "sonar", takesDone: false, comments: 0 },
  ] as const;

  it.effect.each(kinds)(
    "holds a $name item whose run ended after its thread settled and its link went",
    (kind) =>
      Effect.gen(function* () {
        const world = yield* setup;
        yield* Effect.gen(function* () {
          const links = yield* WorkLinkStore.WorkLinkStore;
          const { work, reactor, item, thread, pull, listed } = yield* endedRun(world, kind.config);
          // The kind's own path: it never moved off to do, and SonarQube takes no comment.
          assert.strictEqual((yield* listed).status, "todo");
          assert.lengthOf(world[kind.adapter].comments, kind.comments);

          world.harness.threads.set(
            thread,
            threadShell(thread, alpha, { settledAt: DateTime.makeUnsafe(at) }),
          );
          yield* PubSub.publish(world.domainEvents, threadEvent("thread.settled", thread));
          while ((yield* links.listByThread(thread)).length > 0) yield* pull;
          yield* reactor.drain;

          const waiting = yield* listed;
          assert.deepInclude(waiting.held, { ended: "thread", outcome: "finished" });
          assert.isTrue(workItemHeld(waiting));
          const detail = yield* work.getItem(owner, { ref: item.ref });
          // The settled thread's link is still listed on its item, marked as settled.
          assert.deepStrictEqual(
            detail.links.map((link) => [link.threadId, link.settledAt !== undefined]),
            [[thread, true]],
          );
          assert.strictEqual(
            workItemWaiting(detail, detail.links, () => "settled"),
            "finished",
          );

          // Only the person's own act ends the hold. Done is theirs to set where the source
          // takes it; a source that closes its own items leaves them Dismiss.
          assert.strictEqual(detail.capabilities.statuses.includes("done"), kind.takesDone);
          // Undo puts back the result the person's own act released.
          if (kind.takesDone) {
            yield* work.setStatus(owner, { ref: item.ref, status: "done", releaseId: "done-1" });
            assert.isFalse(workItemHeld(yield* listed));
            yield* work.setStatus(owner, {
              ref: item.ref,
              status: "todo",
              restoreRelease: "done-1",
            });
          } else {
            yield* Effect.flip(work.setStatus(owner, { ref: item.ref, status: "done" }));
            assert.isTrue(workItemHeld(yield* listed));
            yield* work.dismissResult(owner, { ref: item.ref, releaseId: "dismiss-1" });
            assert.isFalse(workItemHeld(yield* listed));
            yield* work.restoreResult(owner, { ref: item.ref, releaseId: "dismiss-1" });
          }
          const undone = yield* listed;
          assert.deepInclude(undone.held, { ended: "thread", outcome: "finished" });
          assert.isTrue(workItemHeld(undone));

          if (kind.takesDone) {
            yield* work.setStatus(owner, { ref: item.ref, status: "done" });
            yield* work.setStatus(owner, { ref: item.ref, status: "todo" });
          } else {
            yield* work.dismissResult(owner, { ref: item.ref });
          }
          const acted = yield* listed;
          assert.strictEqual(acted.status, "todo");
          assert.isFalse(workItemHeld(acted));
        }).pipe(Effect.scoped, Effect.provide(world.layer));
      }),
  );

  it.effect("holds an item whose run ended and whose thread settled while nothing listened", () =>
    Effect.gen(function* () {
      const world = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const links = yield* WorkLinkStore.WorkLinkStore;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Sentry",
          config: sentryConfig,
        });
        const open = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Ship" });
        const closed = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Shut" });
        const runId = RunId.make("run-1");
        const threadFor = Effect.fn(function* (ref: WorkItemRef, name: string) {
          const thread = ThreadId.make(name);
          world.harness.threads.set(thread, threadShell(thread, alpha));
          yield* work.setLink(owner, { ref, threadId: thread, action: "link" });
          world.harness.threads.set(
            thread,
            threadShell(thread, alpha, {
              latestRunId: runId,
              settledAt: DateTime.makeUnsafe(at),
            }),
          );
          world.harness.runs.set(thread, [
            {
              id: runId,
              status: "failed",
              completedAt: DateTime.makeUnsafe(at),
              requestedAt: DateTime.makeUnsafe(at),
            },
          ]);
          return thread;
        });
        const thread = yield* threadFor(open.ref, "t-down");
        // The thread's own agent closed this one before its run ended: nothing waits there.
        const other = yield* threadFor(closed.ref, "t-down-closed");
        yield* work.setStatus(agent, { ref: closed.ref, status: "done" });

        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.deepStrictEqual(yield* links.listByThread(thread), []);
        assert.deepStrictEqual(yield* links.listByThread(other), []);
        const { items } = yield* work.listItems(owner, { sourceId: source.sourceId, limit: 50 });
        assert.deepStrictEqual(
          items.map((item) => [item.title, item.held?.outcome]),
          [
            ["Ship", "failed"],
            ["Shut", undefined],
          ],
        );
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    }),
  );

  it.effect("drops a held result once its item reads closed, and keeps one it cannot read", () =>
    Effect.gen(function* () {
      const world = yield* setup;
      yield* Effect.gen(function* () {
        const { work, reactor, item, listed } = yield* endedRun(world, githubConfig);
        // Closed in the tracker, where Work never sees the person act; then reopened there.
        const closeElsewhere = world.github.adapter.setStatus;
        const runtime = (yield* work.resolveSource(item.ref.sourceId)).runtime;
        world.github.fail = new WorkUnavailable({ detail: "GitHub is down." });
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        world.github.fail = null;
        assert.isTrue(workItemHeld(yield* listed));

        yield* closeElsewhere(runtime, { ref: item.ref, status: "done" }, owner);
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        yield* closeElsewhere(runtime, { ref: item.ref, status: "todo" }, owner);
        yield* work.refresh(owner, { sourceId: item.ref.sourceId });
        const reopened = yield* listed;
        assert.strictEqual(reopened.status, "todo");
        assert.isFalse(workItemHeld(reopened));
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    }),
  );
});

describe("WorkSyncReactor Jira status moves", () => {
  it.effect("moves a started thread's issue when its pull request is linked open", () =>
    Effect.gen(function* () {
      const world = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const reactor = yield* WorkSyncReactor.WorkSyncReactor;
        const source = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Board",
          config: {
            kind: "jira",
            siteUrl: "https://acme.atlassian.net",
            projectKey: "PROJ",
            email: "me@acme.test",
            pullRequestStatus: "Under Review",
          },
          apiToken: "token",
        });
        const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Story" });
        world.jira.edit(item.ref.itemId, {
          nativeStatus: { id: "3", name: "In Progress" },
          transitions: [
            {
              id: "41",
              name: "Review",
              to: "in_progress",
              toName: "Under Review",
              requiresFields: false,
            },
          ],
        });
        const thread = ThreadId.make("t-story");
        yield* work.linkLaunch(
          { ref: item.ref, threadId: thread, origin: "factory" },
          Effect.sync(() => world.harness.threads.set(thread, threadShell(thread, alpha))),
        );
        yield* reactor.start;
        yield* Deferred.await(world.tailSubscribed);
        world.harness.threads.set(
          thread,
          threadShell(thread, alpha, { pullRequests: [pullRequestIn("open")] }),
        );
        yield* PubSub.publish(world.domainEvents, pullRequestLinked(thread));
        // Queued behind the event, as the other tests here wait for it; the sweep moves nothing.
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.strictEqual(world.jira.item(item.ref.itemId)?.nativeStatus?.name, "Under Review");
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    }),
  );
});

describe("WorkSyncReactor close on merge", () => {
  const cases = [
    { name: "closes once on a merged pull request", closed: true },
    { name: "leaves the item with the setting off", setting: false, closed: false },
    {
      name: "leaves the item on a pull request closed without merging",
      state: "closed",
      closed: false,
    },
    { name: "leaves the item on a merged stack member", linkedAs: "stack", closed: false },
    { name: "leaves the item once the person changed its status", act: "status", closed: false },
    { name: "leaves the item once the person dismissed the result", act: "dismiss", closed: false },
    { name: "closes once the person undid their status change", act: "undo", closed: true },
    { name: "closes once the person undid their dismissal", act: "undismiss", closed: true },
    {
      name: "leaves the item once the person undid their status change too late",
      act: "late-undo",
      closed: false,
    },
    {
      name: "leaves the item when a Dismiss is undone after another person answered it",
      act: "overtaken",
      closed: false,
    },
    {
      name: "leaves the item when an Undo released nothing after another person's Dismiss",
      act: "stale-undo",
      closed: false,
    },
    { name: "leaves the item once a new thread started on it", act: "start", closed: false },
    {
      name: "leaves the item on a pull request merged before the run was asked for",
      mergedAt: "2026-10-21T08:59:59.000Z",
      closed: false,
      held: true,
    },
    {
      name: "leaves the item once its status changed in its source",
      act: "elsewhere",
      closed: false,
      held: true,
    },
    {
      name: "leaves the item while a thread linked later is open on it",
      act: "newer",
      closed: false,
      held: true,
    },
    {
      name: "leaves an item already waiting when the setting is turned on",
      setting: false,
      act: "enable",
      ranAt: "1970-01-01T00:00:00.000Z",
      mergedAt: "1970-01-01T00:00:01.000Z",
      closed: false,
      held: true,
    },
  ] as ReadonlyArray<{
    readonly name: string;
    readonly setting?: boolean;
    readonly state?: "closed";
    readonly linkedAs?: "stack";
    readonly mergedAt?: string;
    readonly ranAt?: string;
    readonly act?:
      | "status"
      | "dismiss"
      | "undo"
      | "undismiss"
      | "late-undo"
      | "stale-undo"
      | "overtaken"
      | "start"
      | "elsewhere"
      | "newer"
      | "enable";
    readonly closed: boolean;
    readonly held?: boolean;
  }>;

  it.effect.each(cases)("$name", (row) =>
    Effect.gen(function* () {
      const world = yield* setup;
      yield* Effect.gen(function* () {
        const config = markdownConfig("tasks");
        const { work, source, item, listed, pullRequestBecomes } = yield* endedRun(
          world,
          row.setting === false ? config : closing(config),
          undefined,
          row.ranAt,
        );
        const merged = pullRequestIn(row.state ?? "merged", row.linkedAs, row.mergedAt);
        if (row.act === "status") {
          yield* work.setStatus(owner, { ref: item.ref, status: "in_progress" });
        }
        if (row.act === "overtaken") {
          yield* work.dismissResult(owner, { ref: item.ref, releaseId: "dismiss-1" });
          yield* work.setStatus(owner, { ref: item.ref, status: "in_progress", releaseId: "s-2" });
          yield* work.restoreResult(owner, { ref: item.ref, releaseId: "dismiss-1" });
        }
        if (row.act === "dismiss" || row.act === "undismiss" || row.act === "stale-undo") {
          yield* work.dismissResult(owner, { ref: item.ref, releaseId: "dismiss-1" });
        }
        if (row.act === "undismiss") {
          yield* work.restoreResult(owner, { ref: item.ref, releaseId: "dismiss-1" });
        }
        if (row.act === "undo" || row.act === "late-undo" || row.act === "stale-undo") {
          const left = (yield* listed).status;
          if (!isWorkNativeStatus(left)) return assert.fail(`${left} is not a status to set`);
          yield* work.setStatus(owner, { ref: item.ref, status: "in_progress", releaseId: "s-1" });
          if (row.act === "late-undo") yield* TestClock.adjust("16 minutes");
          const undo = work.setStatus(owner, {
            ref: item.ref,
            status: left,
            restoreRelease: "s-1",
          });
          if (row.act === "late-undo") {
            // Refused whole: the status stays as the person left it, not half undone.
            assert.strictEqual((yield* Effect.flip(undo))._tag, "WorkConflict");
            assert.strictEqual((yield* listed).status, "in_progress");
          } else yield* undo;
        }
        if (row.act === "start") yield* work.clearResult(item.ref);
        if (row.act === "elsewhere") {
          // Moved by hand in the task file: no session of Work wrote it, so the result stays.
          const { runtime } = yield* work.resolveSource(item.ref.sourceId);
          yield* world.markdown.adapter.setStatus(
            runtime,
            { ref: item.ref, status: "in_progress" },
            owner,
          );
        }
        if (row.act === "newer") {
          yield* TestClock.adjust("1 second");
          const newer = ThreadId.make("t-newer");
          world.harness.threads.set(newer, threadShell(newer, alpha));
          yield* work.setLink(owner, { ref: item.ref, threadId: newer, action: "link" });
        }
        if (row.act === "enable") {
          // Merged and seen with the setting off; the switch is about merges from then on.
          yield* pullRequestBecomes(merged);
          yield* TestClock.adjust("1 minute");
          yield* work.saveSource(owner, {
            sourceId: source.sourceId,
            projectId: alpha,
            label: source.label,
            config: closing(config),
          });
        }
        const writes = world.markdown.count("setStatus");

        yield* pullRequestBecomes(merged);
        // A second report of the same merge, and a sweep after it, find nothing left to do.
        yield* pullRequestBecomes(merged);

        const after = yield* listed;
        assert.strictEqual(world.markdown.count("setStatus") - writes, row.closed ? 1 : 0);
        assert.strictEqual(after.status === "done", row.closed);
        // With no close, what the person had not answered still waits on them.
        assert.strictEqual(workItemHeld(after), row.held ?? (!row.closed && row.act === undefined));
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    }),
  );

  it.effect("never closes again an item the person reopened, across a restart", () =>
    Effect.gen(function* () {
      const world = yield* setup;
      yield* Effect.gen(function* () {
        const { work, reactor, item, thread, listed, pullRequestBecomes } = yield* endedRun(
          world,
          closing(githubConfig),
        );
        yield* pullRequestBecomes(pullRequestIn("merged"));
        assert.strictEqual((yield* listed).status, "done");
        const writes = world.github.count("setStatus");

        yield* work.setStatus(owner, { ref: item.ref, status: "todo" });
        // What a restarted server finds: the merged pull request, the settled thread, no event.
        world.harness.threads.set(
          thread,
          threadShell(thread, alpha, {
            pullRequests: [pullRequestIn("merged")],
            settledAt: DateTime.makeUnsafe(at),
          }),
        );
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        const reopened = yield* listed;
        assert.strictEqual(reopened.status, "todo");
        assert.strictEqual(world.github.count("setStatus") - writes, 1);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    }),
  );

  it.effect("closes after a restart between the merge and the close, link or no link", () =>
    Effect.gen(function* () {
      const world = yield* setup;
      yield* Effect.gen(function* () {
        const { reactor, thread, listed } = yield* endedRun(world, closing(sentryConfig));
        // The merge settled the thread while no server ran: no event reaches this reactor.
        world.harness.threads.set(
          thread,
          threadShell(thread, alpha, {
            pullRequests: [pullRequestIn("merged")],
            settledAt: DateTime.makeUnsafe(at),
          }),
        );
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.strictEqual((yield* listed).status, "done");
        assert.strictEqual(world.sentry.count("setStatus"), 1);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    }),
  );

  it.effect("closes on a merge made after the thread settled", () =>
    Effect.gen(function* () {
      const world = yield* setup;
      yield* Effect.gen(function* () {
        const { reactor, thread, listed } = yield* endedRun(world, closing(githubConfig));
        const settled = (state: "open" | "merged") =>
          world.harness.threads.set(
            thread,
            threadShell(thread, alpha, {
              pullRequests: [pullRequestIn(state)],
              settledAt: DateTime.makeUnsafe(at),
            }),
          );
        // Core reads no settled thread's pull request unasked, so each sweep asks for this one.
        settled("open");
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.deepStrictEqual(world.harness.pullRequestRereads, [
          {
            host: pullRequest.host,
            repository: pullRequest.repository,
            number: pullRequest.number,
          },
        ]);
        assert.strictEqual((yield* listed).status, "todo");

        // The read it asked for reports the merge as a link update.
        settled("merged");
        yield* PubSub.publish(world.domainEvents, pullRequestLinked(thread));
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.strictEqual((yield* listed).status, "done");
        assert.strictEqual(world.harness.pullRequestRereads.length, 1);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    }),
  );

  it.effect.each([
    // Core already reads the pull request of a thread still open.
    { name: "a thread still open", config: closing(githubConfig), settled: false },
    { name: "a source that does not close on merge", config: githubConfig, settled: true },
  ])("asks for no pull request of $name", ({ config, settled }) =>
    Effect.gen(function* () {
      const world = yield* setup;
      yield* Effect.gen(function* () {
        const { reactor, thread } = yield* endedRun(world, config);
        world.harness.threads.set(
          thread,
          threadShell(thread, alpha, {
            pullRequests: [pullRequestIn("open")],
            ...(settled ? { settledAt: DateTime.makeUnsafe(at) } : {}),
          }),
        );
        yield* reactor.sweepLinks;
        yield* reactor.drain;
        assert.deepStrictEqual(world.harness.pullRequestRereads, []);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    }),
  );

  it.effect("keeps the result when the source fails the close, and stops asking a refusal", () =>
    Effect.gen(function* () {
      const world = yield* setup;
      yield* Effect.gen(function* () {
        const { listed, pullRequestBecomes } = yield* endedRun(world, closing(githubConfig));
        world.github.fail = new WorkUnavailable({ detail: "GitHub is down." });
        yield* pullRequestBecomes(pullRequestIn("merged"));
        world.github.fail = null;
        const down = yield* listed;
        assert.strictEqual(down.status, "todo");
        assert.isTrue(workItemHeld(down));

        // The next sweep tries again while the result and the merged pull request are there.
        yield* pullRequestBecomes(pullRequestIn("merged"));
        assert.strictEqual((yield* listed).status, "done");
      }).pipe(Effect.scoped, Effect.provide(world.layer));
      // A source that will not take the close as it stands (several Jira transitions) is asked once.
      const refusing = yield* setup;
      yield* Effect.gen(function* () {
        const { listed, pullRequestBecomes } = yield* endedRun(refusing, closing(githubConfig));
        refusing.github.fail = new WorkConflict({ detail: "Several transitions lead to Done." });
        yield* pullRequestBecomes(pullRequestIn("merged"));
        refusing.github.fail = null;
        const reads = refusing.github.calls.length;
        yield* pullRequestBecomes(pullRequestIn("merged"));
        const refused = yield* listed;
        assert.strictEqual(refused.status, "todo");
        assert.isTrue(workItemHeld(refused));
        assert.deepStrictEqual(
          refusing.github.calls.slice(reads).filter((call) => call.startsWith("get:")),
          [],
        );
      }).pipe(Effect.scoped, Effect.provide(refusing.layer));
    }),
  );

  it.effect("never closes a SonarQube item, whatever its stored settings say", () =>
    Effect.gen(function* () {
      const world = yield* setup;
      yield* Effect.gen(function* () {
        const { listed, pullRequestBecomes } = yield* endedRun(world, sonarConfig);
        yield* pullRequestBecomes(pullRequestIn("merged"));
        assert.isTrue(workItemHeld(yield* listed));
        assert.strictEqual(world.sonar.count("setStatus"), 0);
      }).pipe(Effect.scoped, Effect.provide(world.layer));
    }),
  );
});
