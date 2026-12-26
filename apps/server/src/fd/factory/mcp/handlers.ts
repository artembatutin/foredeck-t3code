import {
  AuthOrchestrationOperateScope,
  AuthWorkReadScope,
  AuthWorkWriteScope,
} from "@t3tools/contracts/auth";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import { type OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  FACTORY_AUTOPILOT_LABEL,
  FactoryDeliveryId,
  type FactoryErrorReason,
  type FactoryFinishedDelivery,
  FactoryMcpFailure,
  type FactoryQueueHolding,
  factoryMainCheckCommand,
} from "@t3tools/contracts/fd/factory";
import {
  workItemHeld,
  type WorkItemRef,
  type WorkItemSummary,
  WorkSourceId,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { requireThreadScope } from "../../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../../mcp/McpToolAccess.ts";
import { loadCaller, resolveProjectId } from "../../../mcp/threadAccess.ts";
import type { ProjectionStoreV2Error } from "../../../orchestration-v2/ProjectionStore.ts";
import {
  actorFromCaller,
  parseWorkItemReference,
  resolveWorkTarget,
  toWorkError,
  type WorkActor,
  type WorkDomainError,
  WorkService,
} from "../../work-management/index.ts";
import * as FactoryQuestions from "../FactoryQuestions.ts";
import * as FactoryService from "../FactoryService.ts";
import { startedMessage, toFactoryDelivery } from "../snapshot.ts";
import type { FactoryStoreError } from "../persistence/errors.ts";
import { toFactoryError } from "../wireError.ts";
import { factoryGuide } from "./guide.ts";
import { FactoryToolkit } from "./tools.ts";

const decodeDeliveryId = Schema.decodeUnknownOption(FactoryDeliveryId);
const decodeSourceId = Schema.decodeUnknownOption(WorkSourceId);

/** A status read lists the project's sources to resolve an item and changes nothing in Work. */
const sourceReader: WorkActor = { id: "factory", grants: [AuthWorkReadScope], label: "Factory" };

const invalidRequest = (message: string) =>
  new FactoryMcpFailure({ code: "invalid_request", message });

/** Status failures carry fixed text; what Work or the store reported stays server-side. */
const workUnavailable = () =>
  new FactoryMcpFailure({
    code: "unavailable",
    message: "Factory could not read the project's Work sources. Try again.",
  });
const storeUnavailable = () =>
  new FactoryMcpFailure({
    code: "unavailable",
    message: "Factory could not read its deliveries. Try again.",
  });

/** A started delivery, with the sentence naming where its work starts and goes. */
const startedAnswer = (delivery: Parameters<typeof toFactoryDelivery>[0]) => ({
  delivery: toFactoryDelivery(delivery),
  message: startedMessage(delivery.state),
});

/** Why `factory_deliver` started nothing: a start's refusal, or a thread read for a next call. */
type DeliverError = FactoryService.FactoryStartError | ProjectionStoreV2Error;

/** A refused start's code: its own for each refusal an agent can act on, else by wire reason. */
const startCode = (error: DeliverError, reason: FactoryErrorReason): FactoryMcpFailure["code"] => {
  switch (error._tag) {
    case "FactoryVerifyCommandMissingError":
    case "FactoryModelMissingError":
      return "not_configured";
    case "FactoryDeliveryActive":
      return "delivery_active";
    case "FactoryProjectMissingError":
      return "project_missing";
    case "ThreadLaunchBaseRefError":
      return "no_base_commit";
    case "FactoryBranchUnavailableError":
      return "no_free_branch";
    case "FactoryRemoteMissingError":
      return "no_remote";
    case "FactoryParentRetiredError":
      return "unsupported_source";
    case "FactoryTooManyRepositoriesError":
      return "several_repositories";
    case "FactoryRepositoryUnreadyError":
      return error.reason === "no_commit" ? "no_base_commit" : "no_remote";
    case "ThreadLaunchNotRepositoryError":
    case "ThreadLaunchRepositoryUnusableError":
      return "not_repository";
    default:
      return reason === "not_found" || reason === "invalid_request" ? reason : "unavailable";
  }
};

/**
 * A refused start as an agent hears it, with the fixed text the RPC methods answer with: never
 * what Work, Git or the store reported.
 */
const startFailure = (error: DeliverError) => {
  const { reason, message } = toFactoryError(error);
  return new FactoryMcpFailure({ code: startCode(error, reason), message });
};

/** `startFailure`, except that a next call names a project, not an item's. */
const nextFailure = (error: DeliverError) =>
  error._tag === "FactoryProjectMissingError"
    ? new FactoryMcpFailure({
        code: "project_missing",
        message: "The project is not on this environment.",
      })
    : startFailure(error);

type Hold<T extends FactoryService.FactoryStartHold["type"]> = Extract<
  FactoryService.FactoryStartHold,
  { type: T }
>;

const pausedMessage = (result: Hold<"paused">) =>
  `Nothing was started: the autopilot is paused, because ${result.items.length} of the project's deliveries (${result.items.join(", ")}) are blocked with ${result.reason}${result.stage === null ? "" : ` at ${result.stage}`}. It stays paused until the owner resumes or cancels one of them.`;

/** The status read leaves `logPath` out: no log path reaches a read-only caller. */
const mainFailingMessage = (commit: string, logPath?: string) =>
  `Nothing was started: the autopilot is paused, because the project's main check failed on commit ${commit}${logPath === undefined ? "" : ` (log: ${logPath})`}. It stays paused until a main check passes: after the next merge, or when the owner runs Check main now in the project's Factory settings.`;

const mainCheckingMessage = (commit: string | null) =>
  `Nothing was started: the project's main check is still running${commit === null ? "" : ` on commit ${commit}`} after a merge. Nothing starts until it has finished; if it passes, call next again.`;

const usageLimitedMessage = (resetAt: string) =>
  `Nothing was started: a delivery of the project waits for the usage limit of the model a new delivery would start on, which resets at ${resetAt}. Nothing starts on that model until then; Factory starts the next item by itself once the limit resets.`;

/** What a next call answers when it started nothing because its model's usage limit is reached. */
const usageLimited = (result: Hold<"usage_limited">) => ({
  waiting: true,
  reason: "usage_limited",
  resetAt: result.resetAt,
  message: usageLimitedMessage(result.resetAt),
});

const atLimitMessage = (active: number, limit: number) =>
  `Nothing was started: the project has ${active} ${active === 1 ? "delivery" : "deliveries"} in progress and allows ${limit} at once. Factory starts the next item once one is done, cancelled or blocked.`;

/** What a next call answers when it started nothing because deliveries share a block. */
const paused = (result: Hold<"paused">) => ({
  paused: true,
  reason: result.reason,
  stage: result.stage,
  items: result.items,
  message: pausedMessage(result),
});

/** What a next call answers when it started nothing because the last main check failed. */
const mainFailing = (result: Hold<"main_failing">) => ({
  paused: true,
  reason: "main_check_failed",
  commit: result.commit,
  logPath: result.logPath,
  message: mainFailingMessage(result.commit, result.logPath),
});

/** What a next call answers when it started nothing because a main check has not ended. */
const mainChecking = (result: Hold<"main_checking">) => ({
  waiting: true,
  reason: "main_check_running",
  commit: result.commit,
  message: mainCheckingMessage(result.commit),
});

const incompleteMessage =
  "Nothing Ready was started: a Work source of the project could not be listed whole, and Factory never starts an item past one it could not see.";

/** The sentence naming the source, and the file in it, that held the listing. */
const holdingMessage = ({ source, item }: FactoryQueueHolding) => {
  if (item === undefined) return `The Work source ${source} could not be read completely.`;
  const [file] = item.files;
  return file === undefined
    ? `In the Work source ${source}, ${item.key} could not be read (${item.problem}).`
    : `In the Work source ${source}, ${item.key} in ${file} could not be read (${item.problem}).`;
};

/** What a next call answers when it started nothing, with what held the listing when known. */
const nothingReady = (incomplete: boolean, holding: FactoryQueueHolding | undefined) => {
  if (!incomplete) {
    return {
      nothingReady: true,
      incomplete,
      message: "No Work item of the project is Ready, so nothing was started.",
    };
  }
  if (holding === undefined) return { nothingReady: true, incomplete, message: incompleteMessage };
  const { item } = holding;
  return {
    nothingReady: true,
    incomplete,
    holding: {
      sourceId: holding.sourceId,
      source: holding.source,
      ...(item === undefined
        ? {}
        : { item: { key: item.key, files: item.files, problem: item.problem } }),
    },
    message: `${incompleteMessage} ${holdingMessage(holding)}`,
  };
};

/** What a next call answers when the project already has its limit of deliveries in progress. */
const atLimit = (active: number, limit: number) => ({
  atLimit: true,
  active,
  limit,
  message: atLimitMessage(active, limit),
});

/** What holds the next automatic start, as a status read shows it, with next's sentence. */
const holdingOf = (hold: FactoryService.FactoryStartHold) => {
  switch (hold.type) {
    case "main_checking":
      return {
        type: "main_check_running",
        commit: hold.commit,
        message: mainCheckingMessage(hold.commit),
      } as const;
    case "main_failing":
      return {
        type: "main_check_failed",
        commit: hold.commit,
        message: mainFailingMessage(hold.commit),
      } as const;
    case "paused":
      return {
        type: "paused",
        reason: hold.reason,
        stage: hold.stage,
        items: hold.items,
        message: pausedMessage(hold),
      } as const;
    case "at_limit":
      return {
        type: "at_limit",
        active: hold.active,
        limit: hold.limit,
        message: atLimitMessage(hold.active, hold.limit),
      } as const;
    case "usage_limited":
      return {
        type: "usage_limited",
        resetAt: hold.resetAt,
        message: usageLimitedMessage(hold.resetAt),
      } as const;
  }
};

/** A status read lists at most this many queued items, and as many skipped ones. */
const STATUS_QUEUE_MAX = 50;

const queuedItem = ({ ref, key, title }: WorkItemSummary) => ({
  item: workItemRefString(ref),
  key,
  title,
});

/** A delivery that ended, as a status read lists it: its item named once, by reference. */
const finishedEntry = (delivery: FactoryFinishedDelivery) => ({
  deliveryId: delivery.deliveryId,
  item: workItemRefString(delivery.itemRef),
  key: delivery.key ?? null,
  title: delivery.title ?? null,
  status: delivery.status,
  stage: delivery.stage ?? null,
  pullRequest: delivery.pullRequest ?? null,
  startedAt: delivery.startedAt,
  endedAt: delivery.endedAt,
  ...(delivery.rounds === undefined ? {} : { rounds: delivery.rounds }),
  ...(delivery.notPassed === undefined ? {} : { notPassed: delivery.notPassed }),
});

/** Why a labeled todo item will not start, with what holds it. */
const skipReasonOf = (skip: FactoryService.FactoryQueueSkip) => {
  switch (skip.reason) {
    case "blocked":
      return { reason: skip.reason, blockedBy: skip.blockedBy };
    case "held":
      return { reason: skip.reason, outcome: skip.outcome };
    case "needs_owner":
      return { reason: skip.reason };
    case "delivering":
      return { reason: skip.reason, deliveryId: skip.deliveryId };
    case "open_thread":
      return { reason: skip.reason, threadId: skip.threadId };
    case "start_failed":
      return {
        reason: skip.reason,
        failure: skip.failure.reason,
        failures: skip.failure.failures,
        retryAt: skip.failure.retryAt,
      };
    // Named as a start of the item would be refused.
    case "project_refused": {
      const { code, message } = startFailure(skip.error);
      return { reason: code, message };
    }
  }
};

/** Why a labeled todo item will not start, as a status read lists it. */
const notStartingOf = (skip: FactoryService.FactoryQueueSkip) => ({
  ...queuedItem(skip.item),
  ...skipReasonOf(skip),
});

/** A project's active deliveries the status read lists, newest first. */
const STATUS_ACTIVE_MAX = 20;
const FINISHED_WINDOW = Duration.hours(24);

/**
 * One project's whole Factory picture: settings without command text, active deliveries, what
 * holds the next automatic start, the main check without its log, what ended in the last day,
 * and how far the build is behind. Reads only.
 */
const projectStatus = Effect.fn("handlers.projectStatus")(function* (requested?: ProjectId) {
  const projectId = yield* resolveProjectId(yield* loadCaller(), requested);
  const service = yield* FactoryService.FactoryService;
  const endedSince = DateTime.formatIso(
    DateTime.subtractDuration(yield* DateTime.now, FINISHED_WINDOW),
  );
  const [overview, active, finished] = yield* Effect.all(
    [
      service.projectOverview(projectId),
      service.list({ projectId, activeOnly: true }),
      service.listFinished({ endedSince, projectId }),
    ],
    { concurrency: "unbounded" },
  ).pipe(Effect.mapError(storeUnavailable));
  const queued = yield* service
    .queue({ projectId, label: FACTORY_AUTOPILOT_LABEL, limit: STATUS_QUEUE_MAX })
    .pipe(Effect.mapError(workUnavailable));
  const { settings } = overview;
  return {
    projectId,
    settings: {
      start: settings.pipeline.start,
      merge: settings.pipeline.merge,
      planApproval: settings.pipeline.planApproval,
      deliveriesAtOnce: settings.limits.maxActiveDeliveries,
      queueLabel: FACTORY_AUTOPILOT_LABEL,
      verifyCommandSet: settings.verifyCommand !== null,
      mainCheckCommandSet: settings.mainCheckCommand !== null,
      mainCheckRuns: factoryMainCheckCommand(settings) !== null,
    },
    active: active.slice(0, STATUS_ACTIVE_MAX).map(toFactoryDelivery),
    activeTruncated: active.length > STATUS_ACTIVE_MAX,
    holding: Option.match(overview.holding, { onNone: () => null, onSome: holdingOf }),
    queue: queued.queue.map((item, index) => ({
      ...queuedItem(item),
      priority: item.priority,
      position: index + 1,
    })),
    queueTruncated: queued.truncated,
    notStarting: queued.notStarting.slice(0, STATUS_QUEUE_MAX).map(notStartingOf),
    queueIncomplete: queued.incomplete,
    mainCheck: {
      last: Option.match(overview.lastMainCheck, {
        onNone: () => null,
        onSome: ({ commit, passed, finishedAt }) => ({ commit, passed, finishedAt }),
      }),
      running: Option.match(overview.runningMainCheck, {
        onNone: () => null,
        onSome: ({ commit, startedAt }) => ({ commit, startedAt }),
      }),
    },
    finished: { ...finished, deliveries: finished.deliveries.map(finishedEntry) },
    buildBehind: overview.buildBehind,
  };
});

/** The item a tool names, resolved among its project's sources as `work_read` does. */
const resolveItem = Effect.fn("handlers.resolveItem")(function* (params: {
  readonly item: string;
  readonly sourceId?: string;
  readonly projectId?: ProjectId;
}) {
  const reference = parseWorkItemReference(params.item);
  if (reference === undefined) {
    return yield* invalidRequest(
      "Name the item as <sourceId>:<itemId>, a key such as fd-7k3qa2, #123 or PROJ-12, or its URL.",
    );
  }
  if (reference.type === "ref") return reference.ref;
  const sourceId = params.sourceId === undefined ? Option.none() : decodeSourceId(params.sourceId);
  if (params.sourceId !== undefined && Option.isNone(sourceId)) {
    return yield* invalidRequest("sourceId is not a Work source id.");
  }
  const projectId = yield* resolveProjectId(yield* loadCaller(), params.projectId);
  const work = yield* WorkService.WorkService;
  const { sources } = yield* work
    .listSources(sourceReader, { projectId, includeDisconnected: false })
    .pipe(Effect.mapError(workUnavailable));
  const resolved = resolveWorkTarget({
    reference,
    sources,
    sourceId: Option.getOrUndefined(sourceId),
  });
  if (resolved.ok) return resolved.ref;
  return yield* new FactoryMcpFailure({
    code: "not_found",
    message:
      "No single active Work source of the project holds that item. Pass sourceId, or name the item as <sourceId>:<itemId>.",
  });
});

const forbiddenQueue = () =>
  new FactoryMcpFailure({
    code: "forbidden",
    message:
      "Queuing changes Work items for Factory to start threads on, and a plan-mode thread or read-only client only reads.",
  });

/** One item `factory_queue` failed on: Work's bounded message, or the reference's refusal. */
const queueItemFailure = (error: FactoryMcpFailure | OrchestratorMcpFailure | WorkDomainError) =>
  error._tag === "FactoryMcpFailure" || error._tag === "OrchestratorMcpFailure"
    ? error.message
    : toWorkError(error).message;

interface QueueWritten {
  readonly ref: WorkItemRef;
  readonly key: string;
  readonly status: string;
}

/**
 * Puts one item in the queue or takes it out: the label alone, written only when it changes,
 * and for add the held result released as the item panel's Queue does. Its status stays.
 */
const queueOne = Effect.fn("handlers.queueOne")(function* (input: {
  readonly item: string;
  readonly action: "add" | "remove";
  readonly actor: WorkActor;
  readonly sourceId: string | undefined;
  readonly projectId: ProjectId;
}) {
  const ref = yield* resolveItem({
    item: input.item,
    projectId: input.projectId,
    ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
  });
  const work = yield* WorkService.WorkService;
  const current = yield* work.getItem(input.actor, { ref });
  const labeled = current.labels.includes(FACTORY_AUTOPILOT_LABEL);
  if (input.action === "remove") {
    if (labeled) {
      yield* work.updateItem(input.actor, {
        ref: current.ref,
        labels: { add: [], remove: [FACTORY_AUTOPILOT_LABEL] },
      });
    }
  } else {
    if (!labeled) {
      yield* work.updateItem(input.actor, {
        ref: current.ref,
        labels: { add: [FACTORY_AUTOPILOT_LABEL], remove: [] },
      });
    }
    if (workItemHeld(current)) yield* work.dismissResult(input.actor, { ref: current.ref });
  }
  return { ref: current.ref, key: current.key, status: current.status } satisfies QueueWritten;
});

const queueMessage = (action: "add" | "remove", start: "owner" | "automatic") => {
  if (action === "remove") return "Taken out of the queue. Factory starts none of these by itself.";
  return start === "automatic"
    ? "Factory starts these by itself, in this order."
    : "Queued. Nothing starts until the owner starts one, or factory_deliver is called with next.";
};

/** A queued item's place, or why it will not start, as the queue read after the writes shows. */
const queuePlaceOf = (written: QueueWritten, queued: FactoryService.FactoryQueue) => {
  const item = workItemRefString(written.ref);
  const position = queued.queue.findIndex(({ ref }) => workItemRefString(ref) === item);
  if (position >= 0) return { position: position + 1 };
  const skip = queued.notStarting.find(({ item: { ref } }) => workItemRefString(ref) === item);
  if (skip !== undefined) return skipReasonOf(skip);
  // Only todo items are delivered; others keep the label until they are todo again.
  if (written.status !== "todo") return { reason: "not_todo", status: written.status } as const;
  // Past the checked part of the queue, in a source not listed whole, or of another project.
  return { reason: "not_listed" } as const;
};

const QUEUE_READ_MAX = 50;

/**
 * Every thread recorded as the delivery's own: its planner, author and reviewers, including a
 * project reviewer's of an earlier round and the thread its pull request is linked to.
 */
const deliveryThreads = (delivery: FactoryService.FactoryDeliveryWithRuns) =>
  new Set([
    ...Object.values(delivery.state.threads),
    delivery.state.pullRequestThread,
    ...delivery.state.reviews.map(({ threadId }) => threadId),
    ...delivery.stageRuns.map(({ threadId }) => threadId),
  ]);

type ControlAction = "stop" | "resume" | "cancel";

type ControlError =
  | FactoryService.FactoryStopRefusedError
  | FactoryService.FactoryResumeRefusedError
  | FactoryService.FactoryCancelRefusedError
  | FactoryService.FactoryPullRequestUnknownError
  | FactoryService.FactoryDeliveryNotFoundError
  | FactoryStoreError
  | ProjectionStoreV2Error;

/** A refused control with the RPC's fixed text; a storage failure's cause stays server-side. */
const controlFailure = (action: ControlAction) => (error: ControlError) => {
  switch (error._tag) {
    case "FactoryDeliveryNotFoundError":
      return new FactoryMcpFailure({ code: "not_found", message: toFactoryError(error).message });
    case "FactoryStopRefusedError":
    case "FactoryResumeRefusedError":
    case "FactoryCancelRefusedError":
      return new FactoryMcpFailure({
        code: "not_allowed_now",
        message: toFactoryError(error).message,
      });
    case "FactoryPullRequestUnknownError":
      return new FactoryMcpFailure({ code: "unavailable", message: toFactoryError(error).message });
    default:
      return new FactoryMcpFailure({
        code: "unavailable",
        message: `Factory could not ${action} the delivery; nothing changed. Try again.`,
      });
  }
};

const WAIT_DEFAULT_SECONDS = 300;

/** Statuses a delivery leaves only when someone acts, so a wait on it answers at once. */
const WAIT_SETTLED: ReadonlySet<string> = new Set(["done", "cancelled", "blocked", "stopped"]);

/** Statuses a project wait answers on when an active delivery moves into one. */
const WAIT_HALTED: ReadonlySet<string> = new Set(["blocked", "stopped"]);

/**
 * The first answer `check` gives as Factory's change epoch moves, the feed the deliveries
 * subscription serves, or none once `seconds` pass. The epoch's first value comes on subscribe,
 * so a change between the caller's read and the subscription is still seen.
 */
const firstChange = <A, E, R>(check: Effect.Effect<Option.Option<A>, E, R>, seconds: number) =>
  Effect.flatMap(FactoryService.FactoryService, (service) =>
    service.subscribe.pipe(
      Stream.mapEffect(() => check),
      Stream.filter(Option.isSome),
      Stream.runHead,
      Effect.map(Option.flatten),
      Effect.timeoutOption(Duration.seconds(seconds)),
      Effect.map(Option.flatten),
    ),
  );

/** Waits for one delivery's status or stage to move from what it is now. */
const waitForDelivery = Effect.fn("handlers.waitForDelivery")(function* (
  delivery: string,
  seconds: number,
) {
  const service = yield* FactoryService.FactoryService;
  const deliveryId = decodeDeliveryId(delivery);
  const found = Option.isNone(deliveryId)
    ? Option.none()
    : yield* service.get(deliveryId.value).pipe(Effect.mapError(storeUnavailable));
  if (Option.isNone(found)) {
    return yield* new FactoryMcpFailure({
      code: "not_found",
      message: "No Factory delivery has that id.",
    });
  }
  const before = found.value.state;
  if (WAIT_SETTLED.has(before.status)) {
    return { changed: true, delivery: toFactoryDelivery(found.value) };
  }
  const moved = yield* firstChange(
    service
      .get(found.value.deliveryId)
      .pipe(
        Effect.map(
          Option.filter(
            ({ state }) => state.status !== before.status || state.stage !== before.stage,
          ),
        ),
        Effect.mapError(storeUnavailable),
      ),
    seconds,
  );
  return Option.match(moved, {
    onNone: () => ({ changed: false, delivery: toFactoryDelivery(found.value) }),
    onSome: (current) => ({ changed: true, delivery: toFactoryDelivery(current) }),
  });
});

/** Waits for a delivery of the project to start, end, block or stop. */
const waitForProject = Effect.fn("handlers.waitForProject")(function* (
  requested: ProjectId | undefined,
  seconds: number,
) {
  const projectId = yield* resolveProjectId(yield* loadCaller(), requested);
  const service = yield* FactoryService.FactoryService;
  const listActive = service
    .list({ projectId, activeOnly: true })
    .pipe(Effect.mapError(storeUnavailable));
  const before = yield* listActive;
  const statusBefore = new Map(before.map(({ deliveryId, state }) => [deliveryId, state.status]));
  const changes = Effect.gen(function* () {
    const active = yield* listActive;
    const activeIds = new Set(active.map(({ deliveryId }) => deliveryId));
    const moved = active.filter(({ deliveryId, state }) => {
      const status = statusBefore.get(deliveryId);
      return status === undefined || (WAIT_HALTED.has(state.status) && !WAIT_HALTED.has(status));
    });
    const ended = yield* Effect.forEach(
      [...statusBefore.keys()].filter((deliveryId) => !activeIds.has(deliveryId)),
      (deliveryId) => service.get(deliveryId).pipe(Effect.mapError(storeUnavailable)),
    );
    const changed = [...moved, ...ended.flatMap(Option.toArray)];
    return changed.length === 0 ? Option.none() : Option.some(changed);
  });
  const changed = yield* firstChange(changes, seconds);
  return Option.match(changed, {
    onNone: () => ({
      changed: false,
      projectId,
      active: before.slice(0, STATUS_ACTIVE_MAX).map(toFactoryDelivery),
      activeTruncated: before.length > STATUS_ACTIVE_MAX,
    }),
    onSome: (deliveries) => ({
      changed: true,
      projectId,
      deliveries: deliveries.slice(0, STATUS_ACTIVE_MAX).map(toFactoryDelivery),
    }),
  });
});

export const toolLayer = McpToolAccess.toLayer(FactoryToolkit, {
  // Acts as the calling thread, while its run is live, and submits only that thread's own review.
  // Factory's rule admits it in plan mode, where Work's read-only rule would refuse a write: the
  // submission changes no file or thread, and only the registered reviewer's is taken.
  factory_submit_review: McpToolAccess.actsAsCaller(({ review }) =>
    Effect.gen(function* () {
      const { thread } = yield* requireThreadScope((yield* loadCaller()).scope, "This tool");
      const service = yield* FactoryService.FactoryService;
      const accepted = yield* service.submitReview({ threadId: thread.threadId, review }).pipe(
        Effect.mapError((error) => {
          switch (error._tag) {
            case "FactoryReviewRefusedError":
              return new FactoryMcpFailure({ code: error.reason, message: error.message });
            case "FactoryReviewInvalidError":
              return new FactoryMcpFailure({
                code: error.blocked ? "delivery_blocked" : "invalid_review",
                message: error.message,
              });
            case "FactoryReviewCodeChangedError":
              return new FactoryMcpFailure({ code: "delivery_blocked", message: error.message });
            default:
              // Judging or storage failed, so nothing was recorded; the cause stays server-side.
              return new FactoryMcpFailure({
                code: "unavailable",
                message: "Factory could not take the review; nothing was recorded.",
              });
          }
        }),
      );
      return {
        deliveryId: accepted.deliveryId,
        round: accepted.review.round,
        summary: accepted.review.summary,
      };
    }),
  ),
  // The planner's own plan, under the reviewer's rule: a planner works in plan mode, and only the
  // registered planner's submission is taken.
  factory_submit_plan: McpToolAccess.actsAsCaller(({ plan }) =>
    Effect.gen(function* () {
      const { thread } = yield* requireThreadScope((yield* loadCaller()).scope, "This tool");
      const service = yield* FactoryService.FactoryService;
      const accepted = yield* service.submitPlan({ threadId: thread.threadId, plan }).pipe(
        Effect.mapError((error) => {
          switch (error._tag) {
            case "FactoryPlanRefusedError":
              return new FactoryMcpFailure({ code: error.reason, message: error.message });
            case "FactoryPlanInvalidError":
              return new FactoryMcpFailure({
                code: error.blocked ? "delivery_blocked" : "invalid_plan",
                message: error.message,
              });
            default:
              // Judging or storage failed, so nothing was recorded; the cause stays server-side.
              return new FactoryMcpFailure({
                code: "unavailable",
                message: "Factory could not take the plan; nothing was recorded.",
              });
          }
        }),
      );
      return {
        deliveryId: accepted.deliveryId,
        round: accepted.plan.round,
        taskIds: accepted.plan.tasks.map((task) => task.id),
      };
    }),
  ),
  // The author's own report, taken only from the registered author's live run.
  factory_submit_done: McpToolAccess.actsAsCaller(({ summary, commits, files, tests }) =>
    Effect.gen(function* () {
      const { thread } = yield* requireThreadScope((yield* loadCaller()).scope, "This tool");
      const service = yield* FactoryService.FactoryService;
      const accepted = yield* service
        .submitDone({ threadId: thread.threadId, report: { summary, commits, files, tests } })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "FactoryDoneRefusedError"
              ? new FactoryMcpFailure({ code: error.reason, message: error.message })
              : new FactoryMcpFailure({
                  code: "unavailable",
                  message: "Factory could not take the report; nothing was recorded.",
                }),
          ),
        );
      return {
        deliveryId: accepted.deliveryId,
        next: "End your turn. Factory verifies the branch and a reviewer checks your report.",
      };
    }),
  ),
  // The author's own questions, taken only from the registered author's live run.
  factory_ask_owner: McpToolAccess.actsAsCaller(({ questions }) =>
    Effect.gen(function* () {
      const { thread } = yield* requireThreadScope((yield* loadCaller()).scope, "This tool");
      const service = yield* FactoryService.FactoryService;
      const asked = yield* service.askOwner({ threadId: thread.threadId, questions }).pipe(
        Effect.mapError((error) =>
          error._tag === "FactoryOwnerAskRefusedError"
            ? new FactoryMcpFailure({ code: error.reason, message: error.message })
            : new FactoryMcpFailure({
                code: "unavailable",
                message: "Factory could not take the questions; nothing was recorded.",
              }),
        ),
      );
      return {
        deliveryId: asked.deliveryId,
        next: "End your turn. Factory asks the owner and sends you their answer.",
      };
    }),
  ),
  // Acts as the calling thread while its run is live, under the submit tools' rule: a reviewer or
  // planner asks from plan mode, and the question it sends runs read-only.
  factory_ask: McpToolAccess.actsAsCaller(({ to, question }) =>
    Effect.gen(function* () {
      const { thread } = yield* requireThreadScope((yield* loadCaller()).scope, "This tool");
      const questions = yield* FactoryQuestions.FactoryQuestions;
      return yield* questions.ask({ threadId: thread.threadId, to, question }).pipe(
        Effect.mapError((error) =>
          error._tag === "FactoryQuestionRefusedError"
            ? new FactoryMcpFailure({ code: error.reason, message: error.message })
            : new FactoryMcpFailure({
                code: "unavailable",
                message: "Factory could not ask the question; nothing was answered.",
              }),
        ),
      );
    }),
  ),
  // Snapshots and summaries only, never a log, evidence path or command, so a read-only client or
  // a plan-mode thread may read any delivery or project, as `work_read` reads any item.
  factory_status: McpToolAccess.reads(({ delivery, item, sourceId, projectId }) =>
    Effect.gen(function* () {
      const service = yield* FactoryService.FactoryService;
      if (delivery !== undefined && item === undefined) {
        const deliveryId = decodeDeliveryId(delivery);
        const found = Option.isNone(deliveryId)
          ? Option.none()
          : yield* service.get(deliveryId.value).pipe(Effect.mapError(storeUnavailable));
        if (Option.isNone(found)) {
          return yield* new FactoryMcpFailure({
            code: "not_found",
            message: "No Factory delivery has that id.",
          });
        }
        return { delivery: toFactoryDelivery(found.value) };
      }
      if (item !== undefined && delivery === undefined) {
        const ref = yield* resolveItem({
          item,
          ...(sourceId === undefined ? {} : { sourceId }),
          ...(projectId === undefined ? {} : { projectId }),
        });
        const listed = yield* service
          .listByItem(ref)
          .pipe(
            Effect.mapError((error) =>
              error._tag === "FactoryStoreError" ? storeUnavailable() : workUnavailable(),
            ),
          );
        return {
          item: workItemRefString(listed.itemRef),
          deliveries: listed.deliveries.map(toFactoryDelivery),
        };
      }
      if (delivery === undefined && item === undefined) return yield* projectStatus(projectId);
      return yield* invalidRequest("Pass at most one of delivery and item.");
    }),
  ),
  // Fixed text and the project's pipeline choices, no command text, so any reader may call it.
  factory_guide: McpToolAccess.reads(({ projectId }) =>
    Effect.gen(function* () {
      const resolved = yield* resolveProjectId(yield* loadCaller(), projectId);
      const service = yield* FactoryService.FactoryService;
      const { settings } = yield* service
        .projectOverview(resolved)
        .pipe(Effect.mapError(storeUnavailable));
      return {
        guide: factoryGuide(FACTORY_AUTOPILOT_LABEL),
        project: {
          projectId: resolved,
          queueLabel: FACTORY_AUTOPILOT_LABEL,
          start: settings.pipeline.start,
          merge: settings.pipeline.merge,
          deliveriesAtOnce: settings.limits.maxActiveDeliveries,
        },
      };
    }),
  ),
  // A wait reads what factory_status reads, so it takes the same access; a client that drops the
  // call interrupts it, and with it the subscription.
  factory_wait: McpToolAccess.reads(({ delivery, projectId, timeoutSeconds }) =>
    Effect.gen(function* () {
      const seconds = timeoutSeconds ?? WAIT_DEFAULT_SECONDS;
      if (delivery !== undefined) return yield* waitForDelivery(delivery, seconds);
      return yield* waitForProject(projectId, seconds);
    }),
  ),
  // A delivery starts threads, so it takes Work's grant for thread starts (`actorFromCaller`):
  // a read-only client, refused before this runs, or a plan-mode thread only reads. The caller's
  // runtime mode becomes the delivery's ceiling, which Factory applies at each of its launches.
  factory_deliver: McpToolAccess.startsThreads(
    () => ({}),
    (params, started) =>
      Effect.gen(function* () {
        const { item, next, label, sourceId, projectId } = params;
        const caller = yield* loadCaller();
        if (!actorFromCaller(caller).grants.includes(AuthOrchestrationOperateScope)) {
          return yield* new FactoryMcpFailure({
            code: "forbidden",
            message:
              "A Factory delivery starts threads, and a plan-mode thread or read-only client only reads.",
          });
        }
        if (params["kind"] === "parent") {
          return yield* startFailure(new FactoryService.FactoryParentRetiredError());
        }
        const exactlyOne = "Pass exactly one of item and next: true.";
        const service = yield* FactoryService.FactoryService;
        if (next === true) {
          if (item !== undefined) return yield* invalidRequest(exactlyOne);
          const nextProjectId = projectId ?? caller.caller?.projectId;
          if (nextProjectId === undefined) {
            return yield* invalidRequest("next needs projectId, the project to deliver from.");
          }
          if (sourceId !== undefined) {
            return yield* invalidRequest(
              "next delivers a single item from any of the project's sources; pass only projectId and label.",
            );
          }
          const result = yield* service
            .startNext({
              projectId: nextProjectId,
              ...(label === undefined ? {} : { label }),
              runtimeModeCeiling: started.runtimeMode,
            })
            .pipe(Effect.mapError(nextFailure));
          switch (result.type) {
            case "started":
              return startedAnswer(result.delivery);
            case "paused":
              return paused(result);
            case "main_failing":
              return mainFailing(result);
            case "main_checking":
              return mainChecking(result);
            case "usage_limited":
              return usageLimited(result);
            case "at_limit":
              return atLimit(result.active, result.limit);
            case "nothing_ready":
              return nothingReady(result.incomplete, result.holding);
          }
        }
        if (item === undefined) return yield* invalidRequest(exactlyOne);
        if (label !== undefined) return yield* invalidRequest("label applies only with next.");
        const itemRef = yield* resolveItem({
          item,
          ...(sourceId === undefined ? {} : { sourceId }),
          ...(projectId === undefined ? {} : { projectId }),
        });
        const delivery = yield* service
          .start({ itemRef, runtimeModeCeiling: started.runtimeMode })
          .pipe(Effect.mapError(startFailure));
        return startedAnswer(delivery);
      }),
    // Factory threads carry no link origin, so a linked caller cannot start a delivery.
    { refused: "start Factory deliveries in this environment" },
  ),
  // factory_deliver's access: queued items become deliveries that start threads, so the caller
  // needs Work's write grant and the grant to start threads. A read-only client is refused
  // before this runs, a plan-mode thread here, both before anything is written.
  factory_queue: McpToolAccess.writesWithCapability(({ items, action, sourceId, projectId }) =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      const actor = actorFromCaller(caller);
      if (
        !actor.grants.includes(AuthWorkWriteScope) ||
        !actor.grants.includes(AuthOrchestrationOperateScope)
      ) {
        return yield* forbiddenQueue();
      }
      const project = yield* resolveProjectId(caller, projectId);
      const service = yield* FactoryService.FactoryService;
      // Each item is written on its own: one Work refuses fails alone.
      const written = yield* Effect.forEach(items, (item) =>
        queueOne({ item, action, actor, sourceId, projectId: project }).pipe(
          Effect.mapError(queueItemFailure),
          Effect.result,
        ),
      );
      const [queued, overview, active] = yield* Effect.all(
        [
          service
            .queue({ projectId: project, label: FACTORY_AUTOPILOT_LABEL, limit: QUEUE_READ_MAX })
            .pipe(
              Effect.tapError((cause) =>
                Effect.logWarning("the Factory queue could not be read after a write", { cause }),
              ),
              Effect.mapError(
                () =>
                  new FactoryMcpFailure({
                    code: "unavailable",
                    message:
                      "The items were written, but Factory could not read the queue. Read it with factory_status.",
                  }),
              ),
            ),
          service.projectOverview(project).pipe(Effect.mapError(storeUnavailable)),
          action === "remove"
            ? service.list({ activeOnly: true }).pipe(Effect.mapError(storeUnavailable))
            : Effect.succeed([]),
        ],
        { concurrency: "unbounded" },
      );
      const running = new Map(
        active.map(({ itemRef, deliveryId }) => [workItemRefString(itemRef), deliveryId]),
      );
      return {
        items: written.map((result, index) => {
          if (result._tag === "Failure") return { item: items[index], error: result.failure };
          const entry = {
            item: workItemRefString(result.success.ref),
            key: result.success.key,
          };
          if (action === "add") {
            return { ...entry, queued: true, ...queuePlaceOf(result.success, queued) };
          }
          const deliveryId = running.get(entry.item);
          return {
            ...entry,
            queued: false,
            reason: "not_queued",
            ...(deliveryId === undefined
              ? {}
              : {
                  deliveryId,
                  note: "Its delivery is already running and was left alone; the owner can cancel it in Factory.",
                }),
          };
        }),
        message: queueMessage(action, overview.settings.pipeline.start),
      };
    }),
  ),
  // factory_deliver's access: stop, resume and cancel run and interrupt the delivery's threads,
  // so the caller needs the grant to start threads. A read-only client is refused before this
  // runs, a plan-mode thread here. Resume keeps the ceiling the delivery was stored with.
  factory_control: McpToolAccess.writesWithCapability(({ delivery, action }) =>
    Effect.gen(function* () {
      const caller = yield* loadCaller();
      if (!actorFromCaller(caller).grants.includes(AuthOrchestrationOperateScope)) {
        return yield* new FactoryMcpFailure({
          code: "forbidden",
          message:
            "Controlling a Factory delivery runs and interrupts its threads, and a plan-mode thread or read-only client only reads.",
        });
      }
      const service = yield* FactoryService.FactoryService;
      const deliveryId = decodeDeliveryId(delivery);
      const found = Option.isNone(deliveryId)
        ? Option.none()
        : yield* service.get(deliveryId.value).pipe(Effect.mapError(storeUnavailable));
      if (Option.isNone(found)) {
        return yield* new FactoryMcpFailure({
          code: "not_found",
          message: "No Factory delivery has that id.",
        });
      }
      const callerThread = caller.scope.thread?.threadId;
      if (callerThread !== undefined && deliveryThreads(found.value).has(callerThread)) {
        return yield* new FactoryMcpFailure({
          code: "forbidden",
          message: "A delivery's own agents cannot control it.",
        });
      }
      const id = found.value.deliveryId;
      const controlled = yield* (
        action === "stop"
          ? service.stop(id)
          : action === "resume"
            ? service.resume(id)
            : service.cancel(id)
      ).pipe(Effect.mapError(controlFailure(action)));
      return { delivery: toFactoryDelivery(controlled) };
    }),
  ),
});
