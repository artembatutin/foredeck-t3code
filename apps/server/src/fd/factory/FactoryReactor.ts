import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { type DrainableWorker, makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TxRef from "effect/TxRef";

import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../../serverActivation.ts";
import * as FactoryActivity from "./FactoryActivity.ts";
import * as FactoryChanges from "./FactoryChanges.ts";
import * as FactoryOwnership from "./FactoryOwnership.ts";
import * as FactoryService from "./FactoryService.ts";
import { isPendingApproval, launchDeliveryId } from "./FactoryThreadEffects.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import { type RunCreated, runCreated, wakeOf } from "./followThrough.ts";
import { limitWaitOverdue, usageLimitOf } from "./usageLimit.ts";
import type { FactoryStoreError } from "./persistence/errors.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import {
  type FactoryEvent,
  type FactoryThreadEvent,
  deliveryPullRequests,
  followedThread,
  isTerminal,
  isTerminalRunStatus,
  waitsOnLimit,
} from "./pipeline/state.ts";

/**
 * Feeds Factory thread events into deliveries: run ends, thread deletions, pull request ends and
 * wakes (see `takeWake`), and owner replies (see `FactoryService.answerInThread`). A boot sweep
 * catches up what happened while no server ran; the tail starts at the log position read before it.
 */
export class FactoryReactor extends Context.Service<
  FactoryReactor,
  {
    readonly start: Effect.Effect<void, never, Scope.Scope>;
    /**
     * Resolves once the boot sweep and every thread event committed before the call have been
     * handled, including the steps they fed; the effects those steps queued are
     * `FactoryWorker.drain`'s. Waits for `start` to read its log position. Tests await this
     * instead of sleeping.
     */
    readonly drain: Effect.Effect<void>;
  }
>()("t3/fd/factory/FactoryReactor") {}

/** A run going live on a thread a Factory launch made; see `FactoryWorker.stopCancelledRun`. */
interface LiveRun {
  readonly type: "run.live";
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

/**
 * A run on a thread a Factory launch made ended without completing; see `takeRunEnd`. Also the
 * check of such an end again once its held restart continuation settled.
 */
interface RunEnded {
  readonly type: "run.ended";
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

/** A pull request event for the deliveries whose pull request is linked to the thread. */
interface PullRequestEnded {
  readonly type: "pr.ended";
  readonly threadId: ThreadId;
  readonly event: Extract<FactoryEvent, { readonly type: "pr.merged" | "pr.closed" }>;
}

/** A run created by a command on a thread a Factory launch made, which may be a watch's wake. */
type Job =
  | "boot"
  | "settled-pull-requests"
  | "base-retries"
  | "archive-ended"
  | FactoryThreadEvent
  | LiveRun
  | RunEnded
  | PullRequestEnded
  | RunCreated
  | RequestChanged;

/** How often Factory asks the host about open pull requests whose thread core no longer syncs. */
const SETTLED_PULL_REQUEST_INTERVAL = "5 minutes";

/**
 * How often Factory looks for merges blocked on an unreadable base whose wait is over: each such
 * try runs within this of its time.
 */
const BASE_RETRY_INTERVAL = "1 minute";

/** How often Factory archives the settled threads of deliveries that ended a while ago. */
const ARCHIVE_ENDED_INTERVAL = "1 day";

/** The wait before the tail subscribes again after a failure, doubling while none gets through. */
const TAIL_RETRY_FIRST = Duration.seconds(1);
const TAIL_RETRY_MAX = Duration.minutes(1);

/** A runtime request opened or closed on a thread, which a delivery's listing may show. */
interface RequestChanged {
  readonly type: "request.changed";
  readonly threadId: ThreadId;
}

/**
 * The event a link's stored snapshot makes: its pull request merged or closed, by number and URL.
 * None while it is open, or before its first sync.
 */
const pullRequestEnded = (link: ThreadPullRequestLink): PullRequestEnded["event"] | undefined => {
  const state = link.snapshot?.state;
  if (state !== "merged" && state !== "closed") return undefined;
  return {
    type: state === "merged" ? "pr.merged" : "pr.closed",
    number: link.number,
    url: link.url,
  };
};

/**
 * A restart continuation goes live as it starts. A launch's run is left alone while it prepares
 * the workspace: a cancelled delivery's launch still makes its branch and worktree, and its run is
 * interrupted once its launch reports (see `FactoryWorker`).
 */
const LIVE_RUN_STATUSES: ReadonlySet<string> = new Set(["starting", "running"]);

/**
 * The run a run carries on: core's restart continuation, its usage-limit resume, or a manual
 * continuation such as "Run on another model".
 */
const continuationOf = (
  run: Pick<
    OrchestrationV2Run,
    "restartContinuationOfRunId" | "usageLimitContinuationOfRunId" | "manualContinuationOfRunId"
  >,
) =>
  run.restartContinuationOfRunId ??
  run.usageLimitContinuationOfRunId ??
  run.manualContinuationOfRunId;

const make = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
  const worker = yield* FactoryWorker.FactoryWorker;
  const factory = yield* FactoryService.FactoryService;
  const changes = yield* FactoryChanges.FactoryChanges;
  const activity = yield* FactoryActivity.FactoryActivity;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const engine = yield* Orchestrator.OrchestratorV2;
  const scope = yield* Effect.scope;
  const ready = yield* Deferred.make<void>();
  // The sequence of the last event the tail has read; jobs for events up to it are queued.
  const handled = yield* TxRef.make(0);
  // Ends held while their run's restart continuation is pending, until checked again.
  const held = yield* TxRef.make<ReadonlyMap<RunId, OrchestrationV2Run>>(new Map());

  const logSkipped = (message: string) => (cause: unknown) =>
    Effect.logWarning(message, cause).pipe(Effect.asVoid);

  /**
   * Whether core still captures a completed run's turn-end checkpoint. Core commits that capture
   * with the run's update repeated, and Factory takes the run's end from it, as it did when core
   * completed runs only after capture. The effect id is `RunExecutionService`'s.
   */
  const settling = (run: Pick<OrchestrationV2Run, "id" | "status" | "checkpointId">) =>
    run.status !== "completed" || run.checkpointId !== null
      ? Effect.succeed(false)
      : outbox.get(`effect:checkpoint.capture:${run.id}`).pipe(
          Effect.map(
            Option.exists((effect) => effect.status === "pending" || effect.status === "running"),
          ),
          Effect.orElseSucceed(() => false),
        );

  /**
   * The thread a delivery's pull request is linked to: its author's, or for a parent, which has
   * none, its last child's author's (see `FactoryPullRequest`). None without one.
   */
  const pullRequestThread = Effect.fn("FactoryReactor.pullRequestThread")(function* ({
    state,
  }: FactoryDeliveryStore.StoredFactoryDelivery) {
    if (state.kind !== "parent") return state.threads.author;
    const last = state.children.at(-1);
    if (last === undefined) return undefined;
    return Option.getOrUndefined(yield* deliveries.get(last))?.state.threads.author;
  });

  /** Whether the delivery recorded its pull request, and has not taken its merge or close. */
  // In a workspace of several repositories, while any of its pull requests is open.
  const followsPullRequest = ({ state }: FactoryDeliveryStore.StoredFactoryDelivery) =>
    deliveryPullRequests(state).some(({ outcome }) => outcome === undefined);

  /**
   * Steps the deliveries with an open pull request linked to the thread with the link's merge or
   * close, whatever a follow-through round is doing. The engine takes it only for the pull
   * request a delivery opened, and only once.
   */
  const stepPullRequest = Effect.fn("FactoryReactor.stepPullRequest")(function* ({
    threadId,
    event,
  }: PullRequestEnded) {
    for (const delivery of yield* deliveries.listActive()) {
      if (!followsPullRequest(delivery)) continue;
      if ((yield* pullRequestThread(delivery)) !== threadId) continue;
      yield* worker.step(delivery.deliveryId, event);
    }
  });

  /** The wake a run starts, as `wakeOf` judges it from its command's record and events. */
  const wakeOfRun = Effect.fn("FactoryReactor.wakeOfRun")(function* (run: RunCreated) {
    const receipt = Option.getOrUndefined(yield* receipts.getByCommandId(run.commandId));
    if (receipt?.status !== "accepted") return undefined;
    const events = yield* eventSink
      .readByCommandId({ commandId: run.commandId })
      .pipe(Stream.runCollect);
    return wakeOf(run, receipt.commandType, events);
  });

  /**
   * Steps the run's wake, if any, into the delivery whose pull request may be linked to its thread.
   * A child opens no pull request (its parent's links to its last author thread), so a child's
   * wake goes to its parent. Stepped regardless of state read here: the engine judges it under the
   * delivery's lock, which the PR stage holds until the pull request and its thread are stored.
   */
  const takeWake = Effect.fn("FactoryReactor.takeWake")(function* (run: RunCreated) {
    const launchedBy = launchDeliveryId(run.threadId);
    if (launchedBy === undefined) return;
    const wake = yield* wakeOfRun(run);
    if (wake === undefined) return;
    const launcher = Option.getOrUndefined(yield* deliveries.get(launchedBy));
    yield* worker.step(launcher?.parentId ?? launchedBy, wake);
  });

  /**
   * Steps, through `takeWake` as the tail would, each run created on the followed thread (see
   * `followedThread`) since the delivery's first watch command while no server ran Factory.
   * The engine takes each run once, so a repeated sweep takes nothing new. Nothing for a delivery
   * whose pull request is not watched or no longer open.
   */
  const catchUpFeedback = Effect.fn("FactoryReactor.catchUpFeedback")(function* (
    deliveryId: FactoryDeliveryId,
  ) {
    const delivery = Option.getOrUndefined(yield* deliveries.get(deliveryId));
    const threadId = delivery === undefined ? undefined : followedThread(delivery.state);
    const followThrough = delivery?.state.followThrough;
    if (
      delivery === undefined ||
      isTerminal(delivery.state) ||
      !followsPullRequest(delivery) ||
      threadId === undefined ||
      followThrough === undefined
    ) {
      return;
    }
    const last = yield* eventSink.latestSequence({ threadId });
    if (last <= followThrough.watchedAfter) return;
    const read = yield* eventSink
      .stream({ threadId, afterSequence: followThrough.watchedAfter })
      .pipe(
        // The log replays every event of the thread up to its last before it goes live.
        Stream.takeUntil((stored) => stored.sequence >= last),
        Stream.runCollect,
      );
    for (const stored of read) {
      const run = runCreated(stored);
      if (run !== undefined) yield* takeWake(run);
    }
  });

  /**
   * The merge or close of a delivery's open pull request that core's sync stored while no server
   * ran Factory, read from its thread's link as the projection has it: the step the tail would
   * have taken. None while the link shows it open.
   */
  const catchUpPullRequest = Effect.fn("FactoryReactor.catchUpPullRequest")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
  ) {
    if (!followsPullRequest(delivery)) return;
    const threadId = yield* pullRequestThread(delivery);
    if (threadId === undefined) return;
    const shell = yield* projections.getThreadShell(threadId);
    for (const pullRequest of deliveryPullRequests(delivery.state)) {
      if (pullRequest.outcome !== undefined) continue;
      const link = shell?.pullRequests?.find(
        (candidate) => candidate.number === pullRequest.number && candidate.url === pullRequest.url,
      );
      const event = link === undefined ? undefined : pullRequestEnded(link);
      if (event !== undefined) yield* worker.step(delivery.deliveryId, event);
    }
  });

  /**
   * Blocks a delivery still waiting on a usage limit long after its reset, as its run's failure
   * did before waits: core sends no continuation for a thread with a pending request, a settled
   * one, or one its gate declined, and the wait would hold the queue for good.
   */
  const blockOverdueLimitWait = Effect.fn("FactoryReactor.blockOverdueLimitWait")(function* (
    delivery: FactoryDeliveryStore.StoredFactoryDelivery,
  ) {
    const limit = waitsOnLimit(delivery.state);
    if (
      limit === undefined ||
      !limitWaitOverdue(limit, DateTime.toEpochMillis(yield* DateTime.now))
    )
      return;
    const { awaiting } = delivery.state;
    if (awaiting?.type !== "run") return;
    yield* worker.step(delivery.deliveryId, {
      type: "run.finished",
      threadId: awaiting.threadId,
      runId: awaiting.runId,
      status: "failed",
    });
  });

  /**
   * Core's sync stops reading a settled thread's pull requests, so a delivery whose thread was
   * settled before its pull request merged would never hear of it: Factory asks the host itself.
   */
  const refreshSettledPullRequests = deliveries.listActive().pipe(
    Effect.flatMap((active) =>
      Effect.forEach(
        active,
        (delivery) =>
          Effect.gen(function* () {
            yield* blockOverdueLimitWait(delivery).pipe(
              Effect.catchCause(logSkipped("factory overdue limit wait check skipped")),
            );
            if (!followsPullRequest(delivery)) return;
            const threadId = yield* pullRequestThread(delivery);
            if (threadId === undefined) return;
            const shell = yield* projections.getThreadShell(threadId);
            if (
              shell === null ||
              (shell.settledAt === null && shell.settledOverride !== "settled")
            ) {
              return;
            }
            yield* worker.refreshPullRequest(delivery.deliveryId, threadId);
          }).pipe(Effect.catchCause(logSkipped("factory settled pull request refresh skipped"))),
        { discard: true },
      ),
    ),
    Effect.catchCause(logSkipped("factory settled pull request refresh failed")),
  );

  /**
   * Catches one delivery up with what happened while no server ran it: family repair, then pull
   * request end and wakes, then a run's end or thread deletion. A lost awaited effect runs
   * again or blocks (`failInterruptedEffect`, `recoverPullRequest`).
   * Each step rereads the delivery, so one cancelled here takes nothing more.
   */
  const reconcile = Effect.fn("FactoryReactor.reconcile")(
    function* (listed: FactoryDeliveryStore.StoredFactoryDelivery) {
      const { deliveryId } = listed;
      yield* worker.finishFamily(deliveryId);
      const read = deliveries.get(deliveryId).pipe(Effect.map(Option.getOrUndefined));
      const delivery = yield* read;
      if (delivery === undefined) return;
      yield* catchUpPullRequest(delivery);
      yield* catchUpFeedback(deliveryId);
      const awaiting = (yield* read)?.state.awaiting;
      if (awaiting?.type === "child") {
        yield* worker.takeChildApproval(deliveryId);
      } else if (awaiting?.type === "effect") {
        yield* worker.failInterruptedEffect(deliveryId);
      } else if (awaiting?.type === "run") {
        yield* takeRunEnd(awaiting.threadId, awaiting.runId, (event) =>
          worker.step(deliveryId, event),
        );
        const waiting = yield* read;
        if (waiting !== undefined) yield* blockOverdueLimitWait(waiting);
      } else {
        // Blocked on a failed run before Factory knew a usage limit for a wait: it waits now,
        // unless its reset is so long past that the wait would only block again.
        const block = (yield* read)?.state.block;
        if (block?.reason === "run_ended" && block.runStatus === "failed") {
          const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
          yield* takeRunEnd(block.threadId, block.runId, (event) =>
            event.type === "run.limited" && !limitWaitOverdue(event.limit, nowMs)
              ? worker.step(deliveryId, event)
              : Effect.void,
          );
        }
      }
      // Blocked on a PR stage whose result the restart lost, as the step above may have just
      // stored or an earlier server did, it records what that stage's watch command proves. A
      // read that fails is logged; the next boot, and any resume, recovers it again first.
      yield* worker.recoverPullRequest(deliveryId);
    },
    Effect.catchCause(logSkipped("factory delivery reconcile skipped")),
  );

  // Comments a previous process recorded and never finished go first, in their order. Work a
  // cancelled delivery's thread carried on after the restart is stopped last, once every
  // cancellation the restart cut short is complete, and so are the watches such a cancellation
  // left to end.
  const bootSweep = worker.postUnfinishedComments.pipe(
    Effect.catchCause(logSkipped("factory comment recovery failed")),
    Effect.andThen(deliveries.listActive()),
    Effect.flatMap((active) => Effect.forEach(active, reconcile, { discard: true })),
    Effect.catchCause(logSkipped("factory boot reconcile failed")),
    Effect.andThen(
      worker.releaseWatches.pipe(Effect.catchCause(logSkipped("factory watch release failed"))),
    ),
    Effect.andThen(worker.stopCancelledRuns),
  );

  /** Tells a client following a delivery that a request on its family's thread moved. */
  const announceRequest = ({ threadId }: RequestChanged) =>
    FactoryOwnership.familyOf<FactoryStoreError | ProjectionStore.ProjectionStoreV2Error>(
      {
        delivery: (deliveryId) =>
          deliveries.get(deliveryId).pipe(Effect.map(Option.getOrUndefined)),
        lineage: (id) =>
          projections.getThreadRecords(id, []).pipe(
            Effect.map(({ thread }) => thread.lineage),
            Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.undefined }),
          ),
      },
      threadId,
    ).pipe(
      Effect.flatMap((family) => (family === null ? Effect.void : changes.announce)),
      Effect.catchCause(logSkipped("factory request change skipped")),
    );

  /**
   * Declines each approval pending in a run Factory started on an active delivery's reviewer
   * thread. Reviews run unattended, so nobody would answer it, and their checks pass without what
   * it asks (the network, so far); waiting only holds the review until the provider gives up.
   * Turns the owner typed there, and every other role's thread, keep theirs.
   */
  const declineReviewerRequests = Effect.fn("FactoryReactor.declineReviewerRequests")(
    function* ({ threadId }: RequestChanged) {
      const launchedBy = launchDeliveryId(threadId);
      if (launchedBy === undefined) return;
      const delivery = Option.getOrUndefined(yield* deliveries.get(launchedBy));
      if (
        delivery === undefined ||
        isTerminal(delivery.state) ||
        delivery.state.threads.reviewer !== threadId
      ) {
        return;
      }
      const { runtimeRequests } = yield* projections.getThreadRecords(threadId, [
        "runtimeRequests",
      ]);
      const factoryRequests = yield* Effect.filter(
        runtimeRequests.filter(isPendingApproval),
        (request) =>
          activity
            .requestOwnership({ threadId, requestId: request.id })
            .pipe(Effect.map((ownership) => ownership.run?.class === "factory")),
      );
      if (factoryRequests.length === 0) return;
      yield* worker.declineReviewerApprovals(
        threadId,
        factoryRequests.map((request) => request.id),
      );
    },
    Effect.catchCause(logSkipped("factory reviewer request decline skipped")),
  );

  /**
   * Waits, off the job queue, for the restart continuation core may start for `run`, then checks
   * its end again: either a run carries it on by then, or it is taken as it ended. A declined
   * continuation emits no thread event, so nothing else would.
   */
  const hold = (threadId: ThreadId, run: OrchestrationV2Run) =>
    TxRef.update(held, (runs) => new Map(runs).set(run.id, run)).pipe(
      Effect.andThen(
        engine.awaitRestartContinuation(run).pipe(
          Effect.andThen(jobs.enqueue({ type: "run.ended", threadId, runId: run.id })),
          Effect.ensuring(
            TxRef.update(held, (runs) => {
              const rest = new Map(runs);
              rest.delete(run.id);
              return rest;
            }),
          ),
          Effect.forkIn(scope),
        ),
      ),
      Effect.asVoid,
    );

  /**
   * Takes the run's end through `deliver`: each restart continuation that carried it on, in
   * order, then the last run's end. An end that did not complete is held while that run's
   * continuation is pending (see `hold`), a completed one while `settling`.
   */
  const takeRunEnd = Effect.fn("FactoryReactor.takeRunEnd")(function* (
    threadId: ThreadId,
    runId: RunId,
    deliver: (event: FactoryThreadEvent) => Effect.Effect<unknown, FactoryStoreError>,
  ) {
    const records = yield* projections
      .getThreadRecords(threadId, ["runs"])
      .pipe(
        Effect.asSome,
        Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeedNone }),
      );
    if (Option.isNone(records) || records.value.thread.deletedAt !== null) {
      return yield* deliver({ type: "thread.deleted", threadId });
    }
    const { runs } = records.value;
    const first = runs.find((candidate) => candidate.id === runId);
    if (first === undefined) return;
    // Each run that carried the last one on, in order: a restart's, a usage limit's or the owner's.
    let last = first;
    for (let hops = 0; hops < runs.length; hops++) {
      const next = runs.find((candidate) => continuationOf(candidate) === last.id);
      if (next === undefined) break;
      yield* deliver({ type: "run.continued", threadId, runId: next.id, continues: last.id });
      last = next;
    }
    const { status } = last;
    if (!isTerminalRunStatus(status)) return;
    const pending =
      status === "completed"
        ? yield* settling(last)
        : yield* engine.restartContinuationPending(last);
    if (pending) {
      if (status !== "completed") yield* hold(threadId, last);
      return;
    }
    const limit = status === "failed" ? yield* limitOf(threadId, last) : undefined;
    if (limit !== undefined) {
      return yield* deliver({ type: "run.limited", threadId, runId: last.id, limit });
    }
    yield* deliver({ type: "run.finished", threadId, runId: last.id, status });
  });

  /** The usage limit the failed run hit, read from its error items. */
  const limitOf = Effect.fn("FactoryReactor.limitOf")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
      turnItemRunIds: [run.id],
      turnItemTypes: ["error"],
    });
    return usageLimitOf(run, turnItems, DateTime.toEpochMillis(yield* DateTime.now));
  });

  // Annotated: `hold` enqueues jobs, so inferring it would be circular.
  const jobs: DrainableWorker<Job> = yield* makeDrainableWorker((job: Job) => {
    if (job === "boot") return bootSweep;
    if (job === "settled-pull-requests") return refreshSettledPullRequests;
    if (job === "base-retries") return factory.retryUnreadableBases;
    if (job === "archive-ended") return worker.archiveEnded;
    if (job.type === "request.changed") {
      return announceRequest(job).pipe(Effect.andThen(declineReviewerRequests(job)));
    }
    if (job.type === "run.live") return worker.stopCancelledRun(job);
    if (job.type === "run.ended") {
      return takeRunEnd(job.threadId, job.runId, worker.stepThread).pipe(
        Effect.catchCause(logSkipped("factory run end skipped")),
      );
    }
    if (job.type === "pr.ended") {
      return stepPullRequest(job).pipe(
        Effect.catchCause(logSkipped("factory pull request event skipped")),
      );
    }
    if (job.type === "run.created") {
      // A run the owner's reply in a thread that asked them started answers its delivery.
      return takeWake(job).pipe(
        Effect.catchCause(logSkipped("factory pull request wake skipped")),
        Effect.andThen(
          factory
            .answerInThread(job)
            .pipe(Effect.catchCause(logSkipped("factory owner reply skipped"))),
        ),
      );
    }
    return worker
      .stepThread(job)
      .pipe(Effect.catchCause(logSkipped("factory thread event skipped")));
  });

  /**
   * A run's end, a thread's deletion, a run created or going live on a thread a Factory launch
   * made, a pull request link stored merged or closed, and a runtime request moving; everything
   * else passes by.
   */
  const onDomainEvent = (stored: OrchestrationV2StoredEvent): Effect.Effect<void> => {
    const { event } = stored;
    switch (event.type) {
      case "run.created":
      case "run.updated": {
        const { id: runId, threadId, status } = event.payload;
        const launched = launchDeliveryId(threadId) !== undefined;
        const created = launched ? runCreated(stored) : undefined;
        const continues = continuationOf(event.payload);
        const wake = (
          launched && event.type === "run.created" && continues !== undefined
            ? jobs.enqueue({ type: "run.continued", threadId, runId, continues })
            : Effect.void
        ).pipe(Effect.andThen(created === undefined ? Effect.void : jobs.enqueue(created)));
        if (isTerminalRunStatus(status)) {
          if (event.type !== "run.updated") return wake;
          // Core may carry it on in a restart continuation.
          if (launched && status !== "completed") {
            return jobs.enqueue({ type: "run.ended", threadId, runId });
          }
          const finished = jobs.enqueue({ type: "run.finished", threadId, runId, status });
          return Effect.flatMap(settling(event.payload), (pending) =>
            pending ? Effect.void : finished,
          );
        }
        return LIVE_RUN_STATUSES.has(status) && launched
          ? wake.pipe(Effect.andThen(jobs.enqueue({ type: "run.live", threadId, runId })))
          : wake;
      }
      case "thread.deleted":
        return jobs.enqueue({ type: "thread.deleted", threadId: event.payload.id });
      case "runtime-request.updated":
        return jobs.enqueue({ type: "request.changed", threadId: event.threadId });
      case "thread.pull-request-link-updated": {
        const ended = pullRequestEnded(event.payload);
        return ended === undefined
          ? Effect.void
          : jobs.enqueue({ type: "pr.ended", threadId: event.threadId, event: ended });
      }
      default:
        return Effect.void;
    }
  };

  /**
   * Hands on every logged event after the last one handled. A failed subscription is logged and
   * started again from there, so no event is lost or handled twice for as long as the server runs.
   */
  const follow = Effect.gen(function* () {
    let failures = 0;
    while (true) {
      const from = yield* TxRef.get(handled);
      const exit = yield* Effect.exit(
        Stream.runForEach(eventSink.stream({ afterSequence: from }), (stored) =>
          TxRef.get(handled).pipe(
            Effect.flatMap((last) =>
              stored.sequence <= last
                ? Effect.void
                : onDomainEvent(stored).pipe(Effect.andThen(TxRef.set(handled, stored.sequence))),
            ),
          ),
        ),
      );
      if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return yield* exit;
      yield* logSkipped("factory thread event stream failed")(exit.cause);
      failures = (yield* TxRef.get(handled)) > from ? 1 : failures + 1;
      yield* Effect.sleep(
        Duration.min(Duration.times(TAIL_RETRY_FIRST, 2 ** (failures - 1)), TAIL_RETRY_MAX),
      );
    }
  });

  // The log position is read before the sweep, so the sweep reads every event up to it in the
  // projections and the tail replays every later one from the log, however long the sweep takes.
  // Their jobs queue behind the sweep. All of it waits for activation, so no Factory work runs
  // in a server that never takes over.
  const start: FactoryReactor["Service"]["start"] = forkParked(
    Effect.gen(function* () {
      const position = yield* eventSink.latestSequence();
      yield* TxRef.set(handled, position);
      yield* jobs.enqueue("boot");
      // Queued behind the boot sweep, then again on its interval.
      yield* Effect.forkScoped(
        jobs
          .enqueue("settled-pull-requests")
          .pipe(Effect.repeat(Schedule.spaced(SETTLED_PULL_REQUEST_INTERVAL))),
      );
      yield* Effect.forkScoped(
        jobs.enqueue("base-retries").pipe(Effect.repeat(Schedule.spaced(BASE_RETRY_INTERVAL))),
      );
      yield* Effect.forkScoped(
        jobs.enqueue("archive-ended").pipe(Effect.repeat(Schedule.spaced(ARCHIVE_ENDED_INTERVAL))),
      );
      yield* Deferred.succeed(ready, undefined);
      yield* follow;
    }).pipe(
      Effect.catchCause(logSkipped("factory thread event tail failed")),
      // A tail that stopped hands on nothing more; drain must not wait for it.
      Effect.ensuring(
        TxRef.set(handled, Number.POSITIVE_INFINITY).pipe(
          Effect.andThen(Deferred.succeed(ready, undefined)),
        ),
      ),
    ),
  );

  const drain = Effect.gen(function* () {
    yield* Deferred.await(ready);
    const target = yield* eventSink
      .latestSequence()
      .pipe(Effect.catchCause(() => Effect.succeed(0)));
    yield* TxRef.get(handled).pipe(
      Effect.flatMap((sequence) => (sequence >= target ? Effect.void : Effect.txRetry)),
      Effect.tx,
    );
    yield* jobs.drain;
    // A held end whose continuation settled is about to be checked again; one still pending is not
    // waited for, as nothing may ever settle it.
    while (true) {
      const settled: Array<RunId> = [];
      for (const run of (yield* TxRef.get(held)).values()) {
        if (!(yield* engine.restartContinuationPending(run))) settled.push(run.id);
      }
      if (settled.length === 0) return;
      yield* TxRef.get(held).pipe(
        Effect.flatMap((runs) =>
          settled.some((runId) => runs.has(runId)) ? Effect.txRetry : Effect.void,
        ),
        Effect.tx,
      );
      yield* jobs.drain;
    }
  });

  return FactoryReactor.of({ start, drain });
});

/**
 * The reactor, reading command receipts from the database every orchestration store shares, to
 * tell a watch's wake from any other run.
 */
export const layer = Layer.effect(FactoryReactor, make).pipe(
  Layer.provide(
    Layer.mergeAll(CommandReceiptStore.layer, EffectOutbox.layer, FactoryActivity.layer),
  ),
);
