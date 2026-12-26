import {
  type MessageId,
  type ProjectId,
  type RunId,
  type RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2RunStatus,
  type OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import { type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { runRanAfter } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type {
  AutomaticTurn,
  PullRequestWakeTurn,
} from "../../orchestration-v2/AutomaticTurnGate.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EffectOutbox from "../../orchestration-v2/EffectOutbox.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import {
  cancelledRosterTaskWork,
  cancelledTurnItemWork,
  isAwaitedWork,
} from "../../orchestration-v2/RestartBackgroundNote.ts";
import * as FactoryAdmission from "./FactoryAdmission.ts";
import * as FactoryOwnership from "./FactoryOwnership.ts";
import { isConflictMessage, launchThreadId } from "./FactoryThreadEffects.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import { type RunCreated, runCreated, WATCH_SYNC_COMMAND, wakeOf } from "./followThrough.ts";
import type { FactoryStoreError } from "./persistence/errors.ts";
import * as FactoryAutomaticTurnStore from "./persistence/FactoryAutomaticTurnStore.ts";
import * as FactoryDeliveryStore from "./persistence/FactoryDeliveryStore.ts";
import {
  type FactoryDeliveryState,
  followedThread,
  isProceeding,
  isTerminal,
  isTerminalRunStatus,
  ownsWake,
} from "./pipeline/state.ts";

/** Factory could not read whose work a thread carries, so nothing was decided for it. */
export class FactoryOwnershipReadError extends Schema.TaggedError<FactoryOwnershipReadError>()(
  "FactoryOwnershipReadError",
  { threadId: ThreadId, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Factory could not read whose work thread ${this.threadId} carries.`;
  }
}

/**
 * Where a root delivery's family is, as releasing its capacity and retiring it judge: `proceeding`
 * while Factory moves it on by itself, `parked` while it waits for its owner or its pull request,
 * `terminal` once done or cancelled, `missing` for an unknown delivery.
 */
export type FactoryActivityPhase = "proceeding" | "parked" | "terminal" | "missing";

/**
 * `busy`: a job runs for the family, or thread work not shown to be the owner's (threads are read
 * only once parked or terminal). `deferred`: an effect awaits admission with no job.
 * `backgroundWaits`: open awaited native work per provider thread plus undelivered delegated
 * cohorts; not the family's work until its automatic turn is admitted. `unknown`: never idle.
 */
export interface FactoryActivityReport {
  readonly phase: FactoryActivityPhase;
  readonly busy: boolean;
  readonly deferred: boolean;
  readonly backgroundWaits: number;
  readonly unknown: boolean;
}

/**
 * Whose a runtime request is, as a caller policy judges an answer to it: the root of the family its
 * thread belongs to (null for none), the request as core holds it (null when it has none of that
 * id), and the run it was asked in, with that run's class on the root's family (null without a
 * root or a run).
 */
export interface FactoryRequestOwnership {
  readonly root: FactoryDeliveryId | null;
  readonly request: {
    readonly status: OrchestrationV2RuntimeRequest["status"];
    readonly kind: OrchestrationV2RuntimeRequest["kind"];
    readonly capability: OrchestrationV2RuntimeRequest["responseCapability"]["type"];
    readonly runId: RunId | null;
  } | null;
  readonly run: {
    readonly status: OrchestrationV2RunStatus;
    readonly class: FactoryOwnership.FactoryProvenance["class"];
  } | null;
}

/**
 * A request still pending on a thread of a root's family, as the root's manager judges relaying an
 * answer to it: the thread and id that answer it, the request as core holds it, the run it was
 * asked in with that run's class on the root's family (null without a run), and, for a question,
 * what it asks.
 */
export interface FactoryFamilyRequest {
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly kind: OrchestrationV2RuntimeRequest["kind"];
  readonly capability: OrchestrationV2RuntimeRequest["responseCapability"]["type"];
  readonly run: {
    readonly status: OrchestrationV2RunStatus;
    readonly class: FactoryOwnership.FactoryProvenance["class"];
  } | null;
  readonly questions: unknown;
  /** The thread's own project and mode, which its request is judged and explained under. */
  readonly projectId: ProjectId;
  readonly runtimeMode: RuntimeMode;
  /** Why the provider says it asks, when it says. */
  readonly reason?: string;
}

/**
 * The requests pending on deliveries' threads, for a listing: under each delivery whose launch made
 * the thread and under its root, so a parent shows its whole family and a child its own.
 * `complete` is false once more threads hold one than a listing reads.
 */
export interface FactoryPendingRequests {
  readonly byDelivery: ReadonlyMap<FactoryDeliveryId, ReadonlyArray<FactoryFamilyRequest>>;
  readonly complete: boolean;
}

/**
 * Reads whose work Factory's family threads carry (see `FactoryOwnership`), and what a root's
 * family is doing, from core's records, Factory's deliveries and the automatic turns Factory
 * recorded. Every read is strict and read-only: a failure fails a decision, and makes a report
 * `unknown`.
 */
export class FactoryActivity extends Context.Service<
  FactoryActivity,
  {
    /** The thread's family (see `FactoryOwnership.familyOf`); null for a thread of none. */
    readonly family: (
      threadId: ThreadId,
    ) => Effect.Effect<FactoryOwnership.FactoryFamily | null, FactoryOwnershipReadError>;
    /** The automatic turn's class on a family thread of `root`, from its exact source. */
    readonly classify: (
      turn: AutomaticTurn,
      root: FactoryDeliveryId,
    ) => Effect.Effect<FactoryOwnership.FactoryProvenance, FactoryOwnershipReadError>;
    /**
     * Whether the wake reports nothing its thread's delivery does not already handle, so the thread
     * needs no turn for it: that no check ever reported, which asks nothing, or a conflict while
     * the delivery's own conflict round merges the base. The push that follows moves the head, so
     * the watch reports a conflict that is still there.
     */
    readonly handlesWake: (
      turn: PullRequestWakeTurn,
    ) => Effect.Effect<boolean, FactoryOwnershipReadError>;
    /** Whose the runtime request on the thread is (see `FactoryRequestOwnership`), read-only. */
    readonly requestOwnership: (input: {
      readonly threadId: ThreadId;
      readonly requestId: RuntimeRequestId;
    }) => Effect.Effect<FactoryRequestOwnership, FactoryOwnershipReadError>;
    /**
     * What the root's family is doing, read-only (see `FactoryActivityReport`). Fails only when
     * Factory's own deliveries cannot be read.
     */
    readonly activity: (
      root: FactoryDeliveryId,
    ) => Effect.Effect<FactoryActivityReport, FactoryStoreError>;
    /**
     * Where the turn sent as `messageId` is: `live` while its run has not ended, `ended` once it
     * has, `none` with no run of that message or no such thread. A failed read fails it.
     */
    readonly turnRunState: (input: {
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
    }) => Effect.Effect<"live" | "ended" | "none", FactoryOwnershipReadError>;
    /** Every request still pending on a thread of the root's family. */
    readonly familyRequests: (
      root: FactoryDeliveryId,
    ) => Effect.Effect<ReadonlyArray<FactoryFamilyRequest>, FactoryOwnershipReadError>;
    /**
     * Every request pending on any delivery's thread. A listing runs on every step of every
     * delivery, so this starts from the threads that hold a request, however many deliveries or
     * threads exist, and reads nothing of the rest.
     */
    readonly pendingRequests: Effect.Effect<FactoryPendingRequests, FactoryOwnershipReadError>;
  }
>()("t3/fd/factory/FactoryActivity") {}

/** A listing reads the requests of at most this many threads. */
const PENDING_REQUEST_THREADS_MAX = 200;

type ReadFailure =
  | ProjectionStore.ProjectionStoreV2Error
  | EventStore.EventStoreV2Error
  | CommandReceiptStore.CommandReceiptStoreV2Error
  | EffectOutbox.EffectOutboxError
  | FactoryStoreError
  | FactoryAdmission.FactoryAdmissionReadError;

/** `read`, keeping each key's result, so one decision or report reads each record once. */
const memoized = <K, A, E>(keyOf: (key: K) => string, read: (key: K) => Effect.Effect<A, E>) => {
  const results = new Map<string, { readonly value: A }>();
  return (key: K) =>
    Effect.suspend(() => {
      const id = keyOf(key);
      const kept = results.get(id);
      return kept === undefined
        ? Effect.tap(read(key), (value) => Effect.sync(() => results.set(id, { value })))
        : Effect.succeed(kept.value);
    });
};

/** A run whose provider turn may still start or go on: queued, held included, or under way. */
const isOpenRun = (status: string) => !isTerminalRunStatus(status);

/** Whose work a class names: anything not shown to be someone's own on purpose counts. */
const counts = (provenance: FactoryOwnership.FactoryProvenance) => provenance.class !== "explicit";

const idleReport = (phase: FactoryActivityPhase): FactoryActivityReport => ({
  phase,
  busy: false,
  deferred: false,
  backgroundWaits: 0,
  unknown: false,
});

/** Where the delivery itself is, by its own state; see `FactoryActivityPhase`. */
const ownPhase = (state: FactoryDeliveryState): FactoryActivityPhase => {
  if (isTerminal(state)) return "terminal";
  // Only a start moves a queued delivery on, and nothing waits on its owner before then.
  return state.status === "queued" || isProceeding(state) ? "proceeding" : "parked";
};

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const events = yield* EventStore.EventStoreV2;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const outbox = yield* EffectOutbox.EffectOutboxV2;
  const deliveries = yield* FactoryDeliveryStore.FactoryDeliveryStore;
  const turns = yield* FactoryAutomaticTurnStore.FactoryAutomaticTurnStore;
  const worker = yield* FactoryWorker.FactoryWorker;
  const admission = yield* FactoryAdmission.FactoryAdmission;

  /** A fresh set of strict reads for one decision or report. */
  const makeReads = () => {
    const delivery = memoized(String, (deliveryId: FactoryDeliveryId) =>
      deliveries.get(deliveryId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.map((stored) =>
          stored === undefined ? undefined : { parentId: stored.parentId, state: stored.state },
        ),
      ),
    );
    const lineage = memoized(String, (threadId: ThreadId) =>
      projections.getThreadRecords(threadId, []).pipe(
        Effect.map(({ thread }) => thread.lineage),
        Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.undefined }),
      ),
    );
    const thread = memoized(String, (threadId: ThreadId) =>
      projections
        .getThreadRecords(threadId, ["runs", "subagents", "providerThreads", "contextTransfers"])
        .pipe(
          Effect.map(
            ({
              thread: shell,
              runs,
              subagents,
              providerThreads,
              contextTransfers,
            }): FactoryOwnership.FamilyThread => ({
              lineage: shell.lineage,
              forkedFrom: shell.forkedFrom,
              contextTransfers,
              runs,
              subagents,
              providerThreads,
            }),
          ),
          Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.undefined }),
        ),
    );
    /** The thread's turn items still open: pending, running or waiting. */
    const openTurnItems = memoized(String, (threadId: ThreadId) =>
      projections
        .getThreadRecords(threadId, ["turnItems"], {
          turnItemStatuses: ["pending", "running", "waiting"],
        })
        .pipe(
          Effect.map(({ turnItems }) => turnItems),
          Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed([]) }),
        ),
    );
    const message = memoized(
      ([threadId, messageId]: readonly [ThreadId, MessageId]) => `${threadId}\u0000${messageId}`,
      ([threadId, messageId]) =>
        projections.getThreadRecords(threadId, ["messages"], { messageIds: [messageId] }).pipe(
          Effect.map(({ messages }) => messages.find((candidate) => candidate.id === messageId)),
          Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.undefined }),
        ),
    );
    /** Each run's creation in the thread's log, which names the command that created it. */
    const runCreations = memoized(String, (threadId: ThreadId) =>
      events.read({ threadId, eventType: "run.created" }).pipe(
        Stream.runCollect,
        Effect.map(
          (stored) =>
            new Map<RunId, RunCreated>(
              stored.flatMap((event) => {
                const created = runCreated(event);
                return created === undefined ? [] : [[created.runId, created] as const];
              }),
            ),
        ),
      ),
    );
    const wake = Effect.fn("FactoryActivity.wake")(function* (threadId: ThreadId, runId: RunId) {
      const created = (yield* runCreations(threadId)).get(runId);
      if (created === undefined) return undefined;
      const receipt = Option.getOrUndefined(yield* receipts.getByCommandId(created.commandId));
      if (receipt?.status !== "accepted" || receipt.commandType !== WATCH_SYNC_COMMAND) {
        return undefined;
      }
      const committed = yield* events
        .readByCommandId({ commandId: created.commandId })
        .pipe(Stream.runCollect);
      return wakeOf(created, receipt.commandType, committed);
    });
    const recorded = (threadId: ThreadId, messageId: MessageId) =>
      turns.get({ threadId, messageId }).pipe(
        Effect.map(
          Option.match({
            onNone: () => undefined,
            onSome: (decision): FactoryOwnership.FactoryProvenance =>
              decision.class === "factory"
                ? { class: "factory", root: decision.root }
                : { class: decision.class },
          }),
        ),
      );
    const management = memoized(String, (root: FactoryDeliveryId) => admission.management(root));
    const reads: FactoryOwnership.OwnershipReads<ReadFailure> = {
      delivery,
      lineage,
      thread,
      message: (threadId, messageId) => message([threadId, messageId]),
      wake,
      recorded,
      management,
    };
    return { ...reads, runCreations, openTurnItems };
  };

  const readFailed = (threadId: ThreadId) => (cause: unknown) =>
    new FactoryOwnershipReadError({ threadId, cause });

  /**
   * The family's threads: every thread a family delivery's launch made (named by the launch's
   * effect, numbered up to the effects it issued) and every thread delegated from one, to
   * `MAX_FAMILY_DEPTH` levels.
   */
  const familyThreads = Effect.fn("FactoryActivity.familyThreads")(function* <E>(
    reads: Pick<FactoryOwnership.OwnershipReads<E>, "thread">,
    family: ReadonlyArray<FactoryDeliveryStore.StoredFactoryDelivery>,
  ) {
    const pending: Array<{
      readonly threadId: ThreadId;
      readonly parent: ThreadId | null;
      readonly depth: number;
    }> = family.flatMap(({ deliveryId, state }) =>
      Array.from({ length: state.effectsIssued }, (_, index) => ({
        threadId: launchThreadId(deliveryId, index + 1),
        parent: null,
        depth: 0,
      })),
    );
    const seen = new Set<ThreadId>();
    const found: Array<{
      readonly threadId: ThreadId;
      readonly thread: FactoryOwnership.FamilyThread;
    }> = [];
    for (const { threadId, parent, depth } of pending) {
      if (seen.has(threadId)) continue;
      seen.add(threadId);
      const thread = yield* reads.thread(threadId);
      if (thread === undefined) continue;
      // A task's thread belongs to the family only as its lineage child.
      if (
        parent !== null &&
        (thread.lineage.relationshipToParent !== "subagent" ||
          thread.lineage.parentThreadId !== parent)
      ) {
        continue;
      }
      for (const task of thread.subagents) {
        if (task.childThreadId === null) continue;
        if (depth === FactoryOwnership.MAX_FAMILY_DEPTH) {
          return yield* new FactoryOwnership.FactoryFamilyDepthError({
            threadId: task.childThreadId,
          });
        }
        pending.push({ threadId: task.childThreadId, parent: threadId, depth: depth + 1 });
      }
      found.push({ threadId, thread });
    }
    return found;
  });

  /** The root's delivery with its children; a child it names that is not stored has no row. */
  const readFamily = Effect.fn("FactoryActivity.readFamily")(function* (root: FactoryDeliveryId) {
    const rootDelivery = Option.getOrUndefined(yield* deliveries.get(root));
    if (rootDelivery === undefined) return [];
    const children = yield* Effect.forEach(rootDelivery.state.children, (childId) =>
      deliveries.get(childId),
    );
    return [rootDelivery, ...children.flatMap(Option.toArray)];
  });

  /**
   * Whether work on the family's threads is under way or about to start, and what its runs wait
   * for, on every thread of the family.
   */
  const probeThreads = Effect.fn("FactoryActivity.probeThreads")(function* (
    root: FactoryDeliveryId,
    owner: FactoryDeliveryState,
    family: ReadonlyArray<FactoryDeliveryStore.StoredFactoryDelivery>,
  ) {
    const reads = makeReads();
    const classes = FactoryOwnership.classifier(reads, root);
    let busy = false;
    let backgroundWaits = 0;
    for (const { threadId, thread } of yield* familyThreads(reads, family)) {
      for (const run of thread.runs) {
        if (isOpenRun(run.status) && counts(yield* classes.run(threadId, run.id))) busy = true;
        if (
          run.delegatedCompletion?.disposition === "open" &&
          counts(yield* classes.run(threadId, run.id))
        ) {
          backgroundWaits += 1;
        }
      }
      // A restart cut the run its continuation carries on, which has yet to run or decline.
      // That run is core's (see `restartContinuationRun`): the latest that started, by
      // `runRanAfter`. A queued run never started, held behind the cut one, and once a later
      // run starts core delivers no continuation for an earlier one.
      const source = thread.runs.reduce<(typeof thread.runs)[number] | undefined>(
        (last, run) =>
          run.status !== "queued" && (last === undefined || runRanAfter(run, last)) ? run : last,
        undefined,
      );
      if (
        source !== undefined &&
        !isOpenRun(source.status) &&
        counts(yield* classes.run(threadId, source.id))
      ) {
        const continuation = yield* outbox.get(`effect:restart-continuation:${source.id}`);
        if (
          Option.exists(
            continuation,
            (effect) => effect.status === "pending" || effect.status === "running",
          )
        ) {
          busy = true;
        }
      }
      // Awaited work as core judges it for a restart (`hasOpenAwaitedWork`): open native work,
      // classed by its run, or listed by the provider's root thread, classed by every run there.
      // App-owned delegations count on their own thread. Each provider thread holding such work
      // is one wait.
      const awaiting = new Set<string>();
      for (const item of yield* reads.openTurnItems(threadId)) {
        if (item.type === "subagent" && item.origin === "app_owned" && item.childThreadId !== null)
          continue;
        const work = cancelledTurnItemWork(item);
        if (work === undefined || !isAwaitedWork(work)) continue;
        const providerThreadId =
          item.providerThreadId ??
          thread.runs.find((run) => run.id === item.runId)?.providerThreadId ??
          null;
        const key = providerThreadId ?? item.id;
        if (awaiting.has(key)) continue;
        const provenance =
          item.runId !== null
            ? yield* classes.run(threadId, item.runId)
            : providerThreadId !== null
              ? yield* classes.providerThread(threadId, providerThreadId)
              : undefined;
        if (provenance === undefined || counts(provenance)) awaiting.add(key);
      }
      for (const providerThread of thread.providerThreads) {
        if (
          awaiting.has(providerThread.id) ||
          providerThread.ownerNodeId !== null ||
          !(providerThread.pendingBackgroundTasks ?? []).some((task) =>
            isAwaitedWork(cancelledRosterTaskWork(task)),
          )
        ) {
          continue;
        }
        if (counts(yield* classes.providerThread(threadId, providerThread.id))) {
          awaiting.add(providerThread.id);
        }
      }
      backgroundWaits += awaiting.size;
    }
    // A wake of the root's own pull request that it has not taken yet: Factory takes it as a
    // round (or, cancelled, to stop it), whether its run still goes on or has already ended.
    const followed = followedThread(owner);
    const { followThrough } = owner;
    if (followed !== undefined && followThrough !== undefined) {
      for (const created of (yield* reads.runCreations(followed)).values()) {
        if (
          created.sequence <= followThrough.watchedAfter ||
          followThrough.runs.includes(created.runId)
        ) {
          continue;
        }
        const wake = yield* reads.wake(followed, created.runId);
        if (wake !== undefined && ownsWake(owner, wake)) busy = true;
      }
    }
    return { busy, backgroundWaits };
  });

  const activity: FactoryActivity["Service"]["activity"] = Effect.fn("FactoryActivity.activity")(
    function* (root) {
      const rootDelivery = Option.getOrUndefined(yield* deliveries.get(root));
      if (rootDelivery === undefined) return idleReport("missing");
      const children = yield* Effect.forEach(rootDelivery.state.children, (childId) =>
        deliveries.get(childId),
      );
      const family = [rootDelivery, ...children.flatMap(Option.toArray)];
      // A child the root names that is not stored: what it does cannot be read.
      const unreadChild = children.some(Option.isNone);
      const { awaiting } = rootDelivery.state;
      // A parent awaiting a child proceeds exactly when the child does. An approved or ended
      // child hands its parent its approval or its cancel by itself, so the parent proceeds then.
      const awaited =
        awaiting?.type === "child"
          ? family.find(({ deliveryId }) => deliveryId === awaiting.deliveryId)
          : undefined;
      const phase =
        awaited === undefined || isTerminal(rootDelivery.state)
          ? ownPhase(rootDelivery.state)
          : isTerminal(awaited.state) || awaited.state.status === "approved"
            ? "proceeding"
            : ownPhase(awaited.state);
      const jobs = yield* Effect.forEach(family, ({ deliveryId }) =>
        worker.jobsInFlight(deliveryId),
      );
      const deferred = family.some(({ state }, index) => {
        const effect = state.awaiting?.type === "effect" ? state.awaiting.effect : undefined;
        return (
          effect !== undefined && state.admissionWait?.effectId === effect.id && jobs[index] === 0
        );
      });
      const report: FactoryActivityReport = {
        phase,
        busy: jobs.some((count) => count > 0),
        deferred,
        backgroundWaits: 0,
        unknown: unreadChild || (awaiting?.type === "child" && awaited === undefined),
      };
      if (phase !== "parked" && phase !== "terminal") return report;
      return yield* probeThreads(rootDelivery.parentId ?? root, rootDelivery.state, family).pipe(
        Effect.map(({ busy, backgroundWaits }) => ({
          ...report,
          busy: report.busy || busy,
          backgroundWaits,
        })),
        Effect.orElseSucceed(() => ({ ...report, unknown: true })),
      );
    },
  );

  const requestOwnership: FactoryActivity["Service"]["requestOwnership"] = Effect.fn(
    "FactoryActivity.requestOwnership",
  )(
    function* ({ threadId, requestId }) {
      const reads = makeReads();
      const family = yield* FactoryOwnership.familyOf(reads, threadId);
      if (family === null) return { root: null, request: null, run: null };
      // A family thread whose record is gone holds no request.
      const context = yield* projections
        .getRuntimeResponseContext(threadId, requestId)
        .pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.undefined }));
      const request = context?.request;
      if (request === undefined) return { root: family.root, request: null, run: null };
      // Core answers a request in the run its node belongs to.
      const runId = context?.node?.runId ?? null;
      const run =
        runId === null
          ? undefined
          : (yield* reads.thread(threadId))?.runs.find((candidate) => candidate.id === runId);
      return {
        root: family.root,
        request: {
          status: request.status,
          kind: request.kind,
          capability: request.responseCapability.type,
          runId,
        },
        run:
          run === undefined
            ? null
            : {
                status: run.status,
                class: (yield* FactoryOwnership.classifier(reads, family.root).run(
                  threadId,
                  run.id,
                )).class,
              },
      } satisfies FactoryRequestOwnership;
    },
    (effect, { threadId }) => effect.pipe(Effect.mapError(readFailed(threadId))),
  );

  const turnRunState: FactoryActivity["Service"]["turnRunState"] = ({ threadId, messageId }) =>
    projections.getThreadRecords(threadId, ["runs"]).pipe(
      Effect.map(({ runs }) => {
        const run = runs.find((candidate) => candidate.userMessageId === messageId);
        return run === undefined
          ? ("none" as const)
          : isOpenRun(run.status)
            ? ("live" as const)
            : ("ended" as const);
      }),
      Effect.catchTags({
        ProjectionStoreThreadNotFoundError: () => Effect.succeed("none" as const),
      }),
      Effect.mapError(readFailed(threadId)),
    );

  /** The requests pending on one thread of a family, each with its run's class on that family. */
  const threadRequests = Effect.fn("FactoryActivity.threadRequests")(function* (
    threadId: ThreadId,
    thread: FactoryOwnership.FamilyThread,
    classes: ReturnType<typeof FactoryOwnership.classifier<ReadFailure>>,
  ) {
    const records = yield* projections.getThreadRecords(
      threadId,
      ["runtimeRequests", "nodes", "turnItems"],
      { turnItemTypes: ["user_input_request", "approval_request"] },
    );
    const found: Array<FactoryFamilyRequest> = [];
    for (const request of records.runtimeRequests) {
      if (request.status !== "pending") continue;
      // Core answers a request in the run its node belongs to.
      const runId = records.nodes.find((node) => node.id === request.nodeId)?.runId;
      const run = thread.runs.find((candidate) => candidate.id === runId);
      const question = records.turnItems.find(
        (item) => item.type === "user_input_request" && item.requestId === request.id,
      );
      const approval = records.turnItems.find(
        (item) => item.type === "approval_request" && item.requestId === request.id,
      );
      found.push({
        threadId,
        requestId: request.id,
        kind: request.kind,
        capability: request.responseCapability.type,
        run:
          run === undefined
            ? null
            : { status: run.status, class: (yield* classes.run(threadId, run.id)).class },
        questions: question?.type === "user_input_request" ? question.questions : null,
        projectId: records.thread.projectId,
        runtimeMode: records.thread.runtimeMode,
        ...(approval?.type === "approval_request" && approval.reason
          ? { reason: approval.reason }
          : {}),
      });
    }
    return records.thread.deletedAt === null ? found : [];
  });

  const familyRequests: FactoryActivity["Service"]["familyRequests"] = Effect.fn(
    "FactoryActivity.familyRequests",
  )(
    function* (root) {
      const reads = makeReads();
      const classes = FactoryOwnership.classifier(reads, root);
      const found: Array<FactoryFamilyRequest> = [];
      for (const { threadId, thread } of yield* familyThreads(reads, yield* readFamily(root))) {
        found.push(...(yield* threadRequests(threadId, thread, classes)));
      }
      return found;
    },
    (effect, root) => effect.pipe(Effect.mapError(readFailed(ThreadId.make(root)))),
  );

  const pendingRequests: FactoryActivity["Service"]["pendingRequests"] = Effect.gen(function* () {
    const reads = makeReads();
    const threadIds = yield* projections.getThreadsWithPendingRequests();
    const byDelivery = new Map<FactoryDeliveryId, Array<FactoryFamilyRequest>>();
    for (const threadId of threadIds.slice(0, PENDING_REQUEST_THREADS_MAX)) {
      const family = yield* FactoryOwnership.familyOf(reads, threadId);
      if (family === null) continue;
      const thread = yield* reads.thread(threadId);
      if (thread === undefined) continue;
      const classes = FactoryOwnership.classifier(reads, family.root);
      const requests = yield* threadRequests(threadId, thread, classes);
      if (requests.length === 0) continue;
      for (const deliveryId of new Set([family.root, family.launchedBy])) {
        byDelivery.set(deliveryId, [...(byDelivery.get(deliveryId) ?? []), ...requests]);
      }
    }
    return { byDelivery, complete: threadIds.length <= PENDING_REQUEST_THREADS_MAX };
  }).pipe(Effect.mapError(readFailed(ThreadId.make("pending-requests"))));

  return FactoryActivity.of({
    turnRunState,
    familyRequests,
    pendingRequests,
    family: Effect.fn("FactoryActivity.family")((threadId) =>
      FactoryOwnership.familyOf(makeReads(), threadId).pipe(Effect.mapError(readFailed(threadId))),
    ),
    classify: Effect.fn("FactoryActivity.classify")((turn, root) =>
      FactoryOwnership.classifier(makeReads(), root)
        .turn(turn)
        .pipe(Effect.mapError(readFailed(turn.threadId))),
    ),
    handlesWake: Effect.fn("FactoryActivity.handlesWake")(
      function* (turn) {
        const needless = turn.changes.every(
          (kind) => kind === "no-checks" || kind === "conflicting",
        );
        if (turn.ending !== null || turn.changes.length === 0 || !needless) return false;
        const reads = makeReads();
        const family = yield* FactoryOwnership.familyOf(reads, turn.threadId);
        if (family === null) return false;
        const { root } = family;
        const provenance = yield* FactoryOwnership.classifier(reads, root).turn(turn);
        if (provenance.class !== "factory") return false;
        if (!turn.changes.includes("conflicting")) return true;
        const awaiting = (yield* reads.delivery(root))?.state.awaiting;
        if (awaiting?.type === "effect") return awaiting.effect.type === "send_conflict_turn";
        if (awaiting?.type !== "run" || awaiting.threadId !== turn.threadId) return false;
        const thread = yield* reads.thread(turn.threadId);
        const round = thread?.runs.find((run) => run.id === awaiting.runId);
        return round !== undefined && isConflictMessage(round.userMessageId);
      },
      (effect, turn) => effect.pipe(Effect.mapError(readFailed(turn.threadId))),
    ),
    requestOwnership,
    activity,
  });
});

/** The service over the readers of core's records its context holds. */
export const layerOverReaders = Layer.effect(FactoryActivity, make);

/**
 * The service over its own readers of core's projections, event log, command receipts and effect
 * outbox, on the server's SQL client, so it needs nothing of the orchestration runtime.
 */
export const layer = layerOverReaders.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProjectionStore.layer,
      EventStore.layer,
      CommandReceiptStore.layer,
      EffectOutbox.layer,
    ),
  ),
);
