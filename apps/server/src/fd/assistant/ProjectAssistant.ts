import * as ServerActivation from "../../serverActivation.ts";
import * as Clock from "effect/Clock";
import * as ProcessRunner from "../../processRunner.ts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import {
  CommandId,
  MessageId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type AssistantOverview,
  type AssistantReviewSnapshot,
  type AssistantReviewStarted,
  type SpokenReply,
} from "@t3tools/contracts/fd/assistant";
import { type ProviderUserInputAnswers } from "@t3tools/contracts/providerPolicy";
import {
  type WorkItemId,
  workItemRefString,
  type WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import { isAssistantThread } from "@t3tools/shared/fd/assistant";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as Threads from "../../orchestration-v2/ThreadManagementService.ts";
import * as Launches from "../../orchestration-v2/ThreadLaunchService.ts";
import {
  DispatchModeLimit,
  exceededDispatchModeLimit,
} from "../../orchestration-v2/DispatchModeLimit.ts";
import * as Projects from "../../project/ProjectService.ts";
import * as Git from "../../vcs/GitVcsDriver.ts";
import * as FactoryExecutor from "./FactoryExecutor.ts";
import * as HandoffAdmission from "./HandoffAdmission.ts";
import * as HandoffBackend from "./handoffBackend.ts";
import * as HandoffMigrations from "./handoffMigrations.ts";
import * as Looper from "./Looper.ts";
import * as OwnerReview from "./ownerReview.ts";
import * as PortfolioStore from "./PortfolioStore.ts";
import * as Portfolio from "./portfolio.ts";
import { managesAssignment } from "./projectScope.ts";
import { Dispatch, OCCUPIED_STATES } from "./dispatch.ts";
import * as WorkCapture from "./WorkCapture.ts";
import * as WorkCaptureStore from "./WorkCaptureStore.ts";

export class AssistantError extends Schema.TaggedError<AssistantError>()("AssistantError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return this.reason;
  }
}

export class ProjectAssistant extends Context.Service<
  ProjectAssistant,
  {
    readonly revise: (input: {
      projectId: ProjectId;
      ideaId?: string;
      patch: Portfolio.BriefPatch;
      reason?: string;
      /** The revision an owner edited; another one is refused, overwriting nothing. */
      expectedRevision?: number;
      /**
       * The assistant thread saving it. It cannot authorize an idea in the run whose capture
       * withdrew the authorization: the owner reviews the item first. A scheduled task's run there
       * is the rater's: what it creates is the rater's proposal, and it never authorizes.
       */
      managerThreadId?: ThreadId;
    }) => Effect.Effect<Portfolio.ProjectBrief, AssistantError>;
    /** What a start of the idea would capture and run, as it stands now, for its owner to review. */
    readonly review: (
      input: OwnerReview.OwnerReviewInput,
    ) => Effect.Effect<AssistantReviewSnapshot, AssistantError>;
    /**
     * Captures and starts exactly what the owner reviewed, or nothing: see `ownerReview`. Repeating
     * a confirmation converges on what it started, and starts nothing more.
     */
    readonly startReview: (
      input: OwnerReview.OwnerStartInput,
    ) => Effect.Effect<AssistantReviewStarted, AssistantError>;
    readonly inspect: (
      projectId?: ProjectId,
      ideaId?: string,
    ) => Effect.Effect<
      {
        summary: string;
        workerBrief: string | null;
        briefs: ReadonlyArray<Portfolio.ProjectBrief>;
        assignments: ReadonlyArray<Portfolio.Assignment>;
        dispatches: ReadonlyArray<Dispatch>;
        /** Each idea's captured item, null until one is named, and its newest delivery. */
        ideas: ReadonlyArray<{
          ideaId: string;
          item: NonNullable<AssistantOverview["ideas"][number]["capture"]>["item"];
          delivery?: AssistantOverview["ideas"][number]["delivery"];
        }>;
      },
      AssistantError
    >;
    readonly enqueue: (
      input: Omit<
        Dispatch,
        | "brief"
        | "threadId"
        | "commandId"
        | "messageId"
        | "runId"
        | "cancelRequested"
        | "lastNotice"
        | "lastProgress"
        | "answeredRequestIds"
        | "looper"
        | "looperRunId"
        | "previousLooperRunId"
        | "history"
        | "resumeWorkspace"
      > & { projectId: ProjectId; ideaId?: string; executor?: "foredeck" | "factory" },
    ) => Effect.Effect<Portfolio.Assignment, AssistantError>;
    readonly control: (input: {
      assignmentId: string;
      managerThreadId: ThreadId;
      action: "stop" | "resume" | "retry" | "cancel";
      /** The owner's own control from a client; only theirs answers a result that waits on them. */
      byOwner?: boolean;
    }) => Effect.Effect<Portfolio.Assignment, AssistantError>;
    readonly answer: (input: {
      assignmentId: string;
      managerThreadId: ThreadId;
      requestId: RuntimeRequestId;
      answers: ProviderUserInputAnswers;
    }) => Effect.Effect<void, AssistantError>;
    readonly verify: (input: {
      assignmentId: string;
      managerThreadId: ThreadId;
      evidence: ReadonlyArray<string>;
    }) => Effect.Effect<Portfolio.Assignment, AssistantError>;
    readonly overview: Effect.Effect<AssistantOverview, AssistantError>;
    readonly saveSpeech: (threadId: ThreadId, text: string) => Effect.Effect<void, AssistantError>;
    readonly speech: (threadId: ThreadId) => Effect.Effect<typeof SpokenReply.Type, AssistantError>;
    readonly tick: Effect.Effect<void, AssistantError>;
  }
>()("t3/fd/assistant/ProjectAssistant") {}

const isAssistantError = Schema.is(AssistantError);
const isExecutorRefusal = Schema.is(FactoryExecutor.FactoryExecutorRefusal);
const isStaleRevision = Schema.is(PortfolioStore.BriefRevisionStale);
const encodeQuestions = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const failure = (reason: string) => new AssistantError({ reason });
const protect = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.mapError((cause) =>
      isAssistantError(cause)
        ? cause
        : isExecutorRefusal(cause)
          ? new AssistantError({ reason: cause.reason })
          : HandoffAdmission.isHandoffReviewRequired(cause) || isStaleRevision(cause)
            ? new AssistantError({ reason: cause.message })
            : new AssistantError({
                reason:
                  "The assistant operation could not be completed; inspect the assignment before retrying.",
                cause,
              }),
    ),
  );

const make = Effect.gen(function* () {
  const store = yield* PortfolioStore.PortfolioStore;
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* Threads.ThreadManagementService;
  const launches = yield* Launches.ThreadLaunchService;
  const projects = yield* Projects.ProjectService;
  const git = yield* Git.GitVcsDriver;
  const looper = yield* Looper.Looper;
  const admission = yield* HandoffAdmission.HandoffAdmission;
  const factoryExecutor = yield* FactoryExecutor.make;
  const factoryPort = yield* HandoffBackend.HandoffFactory;
  const mutex = yield* Semaphore.make(1);
  const readDispatches = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ payload: Schema.fromJsonString(Dispatch) }),
    execute: () =>
      sql`SELECT payload_json AS payload FROM fd_assistant_dispatches ORDER BY assignment_id`,
  });
  const save = SqlSchema.void({
    Request: Schema.Struct({ payload: Schema.fromJsonString(Dispatch) }),
    execute: ({ payload }) => sql`INSERT INTO fd_assistant_dispatches (assignment_id, payload_json)
      VALUES (json_extract(${payload}, '$.assignmentId'), ${payload})
      ON CONFLICT (assignment_id) DO UPDATE SET payload_json = excluded.payload_json`,
  });
  const dispatches = () =>
    readDispatches(undefined).pipe(Effect.map((rows) => rows.map((row) => row.payload)));
  const assignment = Effect.fn(function* (id: string) {
    const value = yield* store.getAssignment(id);
    if (Option.isNone(value)) return yield* failure("Assignment not found.");
    return value.value;
  });
  const owned = Effect.fn(function* (id: string, manager: ThreadId) {
    const record = (yield* dispatches()).find((row) => row.assignmentId === id);
    if (
      !record ||
      !isAssistantThread(manager) ||
      !managesAssignment(manager, {
        managerThreadId: record.managerThreadId,
        projectId: record.brief.projectId,
      })
    )
      return yield* failure("Only the assignment's project assistant can control this work.");
    const caller = yield* threads.getThreadShell(manager);
    if (!caller || exceededDispatchModeLimit(caller, record))
      return yield* failure("The assistant's current permissions do not cover this assignment.");
    return record;
  });
  /**
   * Whom a manager thread's turn speaks for. A turn a scheduled task's prompt started is the
   * rater's; the running turn decides, so an owner's message queued behind it changes nothing.
   */
  const actorOf = Effect.fn("ProjectAssistant.actorOf")(function* (
    managerThreadId: ThreadId | undefined,
  ) {
    const owner: Portfolio.BriefActor = { kind: "owner" };
    if (managerThreadId === undefined) return owner;
    const { runs } = yield* threads.getThreadRecords(managerThreadId, ["runs"]);
    const run =
      runs.find(({ status }) => status === "running") ??
      runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];
    if (run === undefined) return owner;
    const { messages } = yield* threads.getThreadRecords(managerThreadId, ["messages"], {
      messageIds: [run.userMessageId],
    });
    const scheduledTaskId = messages.find(({ id }) => id === run.userMessageId)?.scheduledTaskId;
    return scheduledTaskId === undefined
      ? owner
      : ({ kind: "rater", scheduledTaskId } satisfies Portfolio.BriefActor);
  });
  /**
   * Authorizes the rater's unauthorized brief when the project's intake is automatic and its caps
   * allow, or refuses with why the owner must. A brief without an agreed goal and criteria is left
   * to the check that refuses it.
   */
  const intake = Effect.fn("ProjectAssistant.intake")(function* (brief: Portfolio.ProjectBrief) {
    if (!brief.goal.trim() || brief.acceptanceCriteria.length === 0) return brief;
    const project = yield* factoryPort.intake(brief.projectId);
    const decision = Portfolio.intakeDecision(brief, project);
    if (!decision.authorize) return yield* failure(decision.reason);
    return yield* store.reviseBrief({
      projectId: brief.projectId,
      ideaId: brief.ideaId ?? "legacy",
      patch: { executionAuthorized: true },
      reason: "Automatic intake: the rater proposed it, and the project's caps allow it.",
      actor: { kind: "intake" },
    });
  });
  const currentBrief = Effect.fn(function* (id: ProjectId, ideaId = "legacy") {
    const brief = yield* store.getBrief(id, ideaId);
    if (Option.isNone(brief)) return yield* failure("Agree and save a project brief first.");
    return brief.value;
  });
  const move = (id: string, event: Portfolio.AssignmentEvent) =>
    store.transitionAssignment({ assignmentId: id, event });
  const withLimits = Effect.fn("ProjectAssistant.withLimits")(function* <A, E, R>(
    record: Dispatch,
    effect: Effect.Effect<A, E, R>,
  ) {
    const callerLimit = yield* DispatchModeLimit;
    const limit =
      callerLimit === undefined
        ? record
        : {
            runtimeMode:
              exceededDispatchModeLimit(
                { ...callerLimit, interactionMode: record.interactionMode },
                record,
              ) === "runtime"
                ? callerLimit.runtimeMode
                : record.runtimeMode,
            interactionMode:
              callerLimit.interactionMode === "plan" || record.interactionMode === "plan"
                ? ("plan" as const)
                : ("default" as const),
            ...(callerLimit.refused ? { refused: callerLimit.refused } : {}),
          };
    return yield* effect.pipe(Effect.provideService(DispatchModeLimit, limit));
  });

  const notice = Effect.fn(function* (record: Dispatch, key: string, text: string) {
    if (record.lastNotice === key) return record;
    // A durable inbox is read on the owner's next turn and by the work panel. Never
    // inject a synthetic user message or start a manager turn for routine progress.
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* move(record.assignmentId, { type: "record-notice", note: text });
        const next = { ...record, lastNotice: key };
        yield* save({ payload: next });
        return next;
      }),
    );
  });

  /** Releases the slot of an assignment whose worker thread is gone, since it can no longer run. */
  const releaseLostWorker = Effect.fn(function* (work: Portfolio.Assignment, record: Dispatch) {
    if (work.state === "stopping") {
      const stopped = yield* move(work.assignmentId, {
        type: "confirm-stopped",
        note: "The worker thread was deleted.",
      });
      if (record.cancelRequested) yield* move(stopped.assignmentId, { type: "cancel" });
    } else if (["launching", "launch-uncertain", "running", "needs-input"].includes(work.state))
      yield* move(work.assignmentId, {
        type: "fail",
        note: "The worker thread was deleted; inspect retained changes before retrying.",
      });
  });

  const reconcile = Effect.fn(function* (initial: Dispatch) {
    let record = initial;
    let work = yield* assignment(record.assignmentId);
    if (work.executor === "factory") return yield* factoryExecutor.reconcile(work);
    if (
      ![
        ...OCCUPIED_STATES,
        "awaiting-verification",
        "failed",
        "stopped",
        "completed",
        "cancelled",
      ].includes(work.state)
    )
      return;
    if (
      ["awaiting-verification", "failed", "stopped", "completed", "cancelled"].includes(work.state)
    ) {
      yield* notice(
        record,
        `${work.state}:${work.attempt}`,
        `${work.state}. ${work.progress.at(-1)?.text ?? ""} Read this project's portfolio for worker references and evidence.`,
      );
      return;
    }
    if (record.looper) {
      const status = yield* looper.inspect(record.looper);
      if (!status || status.runId === record.previousLooperRunId) {
        if (work.state === "launching")
          work = yield* move(work.assignmentId, {
            type: "uncertain",
            note: "Looper launch not acknowledged. Inspect this runtime before retrying.",
          });
        yield* notice(
          record,
          `uncertain:${work.attempt}`,
          "Looper launch outcome is uncertain. Its slot remains occupied; inspect the saved runtime before taking action.",
        );
        return;
      }
      if (record.looperRunId && record.looperRunId !== status.runId)
        return yield* failure(
          "Looper run identity changed outside this assignment; inspect before continuing.",
        );
      if (!record.looperRunId) {
        record = { ...record, looperRunId: status.runId };
        yield* save({ payload: record });
      }
      if (work.state === "launching" || work.state === "launch-uncertain")
        work = yield* move(work.assignmentId, {
          type: "start",
          workerRefs: [{ kind: "looper-run", id: status.runId }],
        });
      const progress = `${status.runId}:${status.status}:${status.stage}:${status.lastError ?? ""}`;
      if (record.lastProgress !== progress) {
        yield* move(work.assignmentId, {
          type: "record-progress",
          note: `Looper ${status.status}, stage ${status.stage}. ${status.lastError ?? ""}`,
        });
        record = { ...record, lastProgress: progress };
        yield* save({ payload: record });
      }
      if (
        work.state === "stopping" &&
        !["completed", "blocked", "stopped", "error"].includes(status.status)
      )
        yield* looper.stop(record.looper!, status.runId);
      if (["completed", "blocked", "stopped", "error"].includes(status.status)) {
        if (work.state === "stopping") {
          work = yield* move(work.assignmentId, {
            type: "confirm-stopped",
            note: `Looper recorded ${status.status}.`,
          });
          if (record.cancelRequested) work = yield* move(work.assignmentId, { type: "cancel" });
        } else if (work.state === "running") {
          work = yield* move(
            work.assignmentId,
            status.status === "completed"
              ? {
                  type: "finish",
                  note: `Looper ended; inspect ${status.runDir} and task acceptance. Iterations completed does not mean the goal is complete.`,
                }
              : {
                  type: "fail",
                  note: `Looper recorded ${status.status}; inspect ${status.runDir}.`,
                },
          );
        }
      }
      const stale =
        (yield* Clock.currentTimeMillis) - Date.parse(status.updatedAt) > 60_000 &&
        work.state === "running";
      yield* notice(
        record,
        `${stale ? "stale" : work.state}:${work.attempt}`,
        stale
          ? "Looper heartbeat is stale. The assignment still holds its slot; no replacement was launched."
          : `Looper ${work.state}, exact run ${status.runId}. Inspect ${status.runDir} for verification and review evidence.`,
      );
      return;
    }
    const shell = yield* threads.getThreadShell(record.threadId);
    if (shell === null) {
      if (work.state === "launching")
        yield* move(work.assignmentId, {
          type: "uncertain",
          note: "Launch outcome is unknown. No automatic relaunch.",
        });
      // A launch creates its thread inline and always under this lock, so a thread still absent
      // on a later reconciliation was never created: nothing ran, and the slot is released
      // without relaunching.
      else if (work.state === "launch-uncertain")
        yield* move(work.assignmentId, {
          type: "fail",
          note: "The launch never created its worker thread, so nothing ran. Retry starts a fresh attempt.",
        });
      else yield* releaseLostWorker(work, record);
      return;
    }
    if (shell.deletedAt !== null) {
      yield* releaseLostWorker(work, record);
      return;
    }
    const projection = yield* threads.getThreadRecords(
      record.threadId,
      ["runs", "runtimeRequests", "turnItems", "nodes"],
      { turnItemTypes: ["user_input_request", "approval_request"] },
    );
    const original = record.runId
      ? projection.runs.find((run) => run.id === record.runId)
      : projection.runs.find((run) => run.userMessageId === record.messageId);
    if (!original) {
      if (work.state === "launching")
        yield* move(work.assignmentId, {
          type: "uncertain",
          note: "Thread exists, but acceptance of the initial message is unconfirmed.",
        });
      return;
    }
    // Follow only server-recorded restart continuations, never an unrelated user run.
    let run = original;
    for (const candidate of projection.runs.toSorted((a, b) => a.ordinal - b.ordinal)) {
      if (
        candidate.restartContinuationOfRunId === run.id ||
        (candidate.ordinal > run.ordinal &&
          record.answeredRequestIds.some((id) => candidate.userMessageId === `async-answer:${id}`))
      )
        run = candidate;
    }
    if (record.runId !== run.id) {
      record = { ...record, runId: run.id };
      yield* save({ payload: record });
    }
    if (
      ["running", "needs-input", "stopping"].includes(work.state) &&
      record.lastProgress !== `${run.id}:${run.status}`
    ) {
      yield* move(work.assignmentId, {
        type: "record-progress",
        note: `Worker run ${run.id}: ${run.status}.`,
        workerRefs: [{ kind: "run", id: run.id }],
      });
      record = { ...record, lastProgress: `${run.id}:${run.status}` };
      yield* save({ payload: record });
    }
    if (work.state === "launching" || work.state === "launch-uncertain") {
      work = yield* move(work.assignmentId, {
        type: "start",
        workerRefs: [
          { kind: "thread", id: record.threadId },
          { kind: "run", id: run.id },
        ],
        note: "Worker accepted the assignment.",
      });
    }
    if (work.state === "stopping" && !Threads.isTerminalRunStatus(run.status))
      yield* withLimits(
        record,
        threads.interruptThread({
          projectId: work.projectId,
          commandId: CommandId.make(`stop:${record.commandId}`),
          threadId: record.threadId,
          runId: run.id,
        }),
      );
    const pending = projection.runtimeRequests.filter(
      (request) =>
        request.status === "pending" &&
        projection.nodes.some((node) => node.id === request.nodeId && node.runId === run.id),
    );
    if (pending.length && (work.state === "running" || work.state === "needs-input")) {
      if (work.state === "running")
        work = yield* move(work.assignmentId, {
          type: "request-input",
          note: "Worker is waiting for owner input or permission.",
        });
      const question = projection.turnItems.find(
        (item) =>
          item.type === "user_input_request" &&
          pending.some((request) => request.id === item.requestId),
      );
      yield* notice(
        record,
        `question:${pending.map((request) => request.id).join(":")}`,
        question?.type === "user_input_request"
          ? `Owner question from thread ${record.threadId}: ${(yield* encodeQuestions(question.questions)).slice(0, 4000)}. Reply through assistant_answer with its exact request ID ${question.requestId}.`
          : `Worker ${record.threadId} needs a permission decision. Open that worker's approval UI; question tools cannot grant permission.`,
      );
      return;
    }
    if (work.state === "needs-input")
      work = yield* move(work.assignmentId, { type: "provide-input" });
    if (run.status === "completed" && work.state === "running") {
      work = yield* move(work.assignmentId, {
        type: "finish",
        note: "Worker turn completed. Inspect its final response and verify acceptance criteria before marking complete.",
      });
    } else if (
      Threads.isTerminalRunStatus(run.status) &&
      (work.state === "running" || work.state === "stopping")
    ) {
      if (work.state === "stopping") {
        work = yield* move(work.assignmentId, {
          type: "confirm-stopped",
          note: `Executor confirmed ${run.status}.`,
        });
        if (record.cancelRequested) work = yield* move(work.assignmentId, { type: "cancel" });
      } else {
        work = yield* move(work.assignmentId, {
          type: "fail",
          note: `Worker run ${run.id} ended ${run.status}; inspect before retrying.`,
        });
      }
    }
    if (
      ["awaiting-verification", "failed", "stopped", "completed", "cancelled"].includes(work.state)
    )
      yield* notice(
        record,
        `${work.state}:${work.attempt}`,
        `${work.state}; thread ${record.threadId}, run ${run.id}. Completion of a turn is not proof of testing, integration, or deployment.`,
      );
  });

  const launch = Effect.fn(function* (record: Dispatch) {
    const manager = yield* threads.getThreadShell(record.managerThreadId);
    if (
      !manager ||
      manager.deletedAt ||
      manager.archivedAt ||
      exceededDispatchModeLimit(manager, record)
    )
      return yield* failure(
        "The manager is unavailable or its permissions changed. Reauthorize before retrying.",
      );
    if (record.looper) {
      const runId = yield* looper.start(record.looper, record.previousLooperRunId !== null);
      yield* save({ payload: { ...record, looperRunId: runId } });
      return;
    }
    const project = yield* projects.getById(record.brief.projectId);
    if (Option.isNone(project) || project.value.deletedAt !== null)
      return yield* failure("The destination project is unavailable.");
    if ((project.value.repositories?.length ?? 0) > 1)
      return yield* failure(
        "Multi-repository projects currently cannot create isolated worktrees. Keep this assignment queued until an isolated workspace is available.",
      );
    const probe = yield* git.execute({
      operation: "assistant-workspace",
      cwd: project.value.workspaceRoot,
      args: ["rev-parse", "--is-inside-work-tree"],
      allowNonZeroExit: true,
    });
    if (probe.exitCode !== 0 && !probe.stderr.includes("not a git repository"))
      return yield* failure(
        "Cannot determine the project’s Git workspace. Resolve the Git error before retrying.",
      );
    const strategy: Launches.ThreadLaunchWorkspaceStrategy = record.resumeWorkspace
      ? {
          type: "existing_worktree",
          worktreePath: record.resumeWorkspace.worktreePath,
          ...(record.resumeWorkspace.branch ? { branch: record.resumeWorkspace.branch } : {}),
        }
      : probe.exitCode === 0
        ? {
            type: "worktree",
            baseRef: "HEAD",
            branch: `feature/assignment-${record.threadId.slice(-12)}`,
            startFromOrigin: false,
          }
        : { type: "root" };
    if (strategy.type === "worktree")
      yield* launches.checkWorktreeBase({
        projectId: project.value.id,
        workspaceStrategy: strategy,
      });
    return yield* withLimits(
      record,
      launches.launch({
        commandId: record.commandId,
        threadId: record.threadId,
        projectId: record.brief.projectId,
        title: record.brief.goal.slice(0, 100),
        modelSelection: record.modelSelection,
        runtimeMode: record.runtimeMode,
        interactionMode: record.interactionMode,
        workspaceStrategy: strategy,
        createdBy: "agent",
        creationSource: "mcp",
        initialMessage: {
          messageId: record.messageId,
          text:
            Portfolio.renderAssignmentBrief(record.brief) +
            (record.history.length
              ? `\n\nThis continues your project's previous attempt (${record.history.at(-1)!.threadId}), which ended ${record.history.at(-1)!.state}. Inspect retained changes before continuing. Previous evidence: ${record.history.at(-1)!.evidence.join("; ").slice(0, 2000)}`
              : "") +
            "\n\nWork only on this brief. Ask focused questions when blocked. Preserve permissions. Finish with acceptance-criterion evidence, commands and results, and remaining limitations. Distinguish implemented, tested, integrated and deployed. Do not launch other project assignments.",
          attachments: [],
        },
      }),
    );
  });

  const tick = protect(
    mutex.withPermit(
      Effect.gen(function* () {
        for (const record of yield* dispatches())
          yield* reconcile(record).pipe(
            Effect.catch((cause) => Effect.logWarning("Assistant reconciliation deferred", cause)),
          );

        yield* factoryExecutor.maintain;
        yield* admission.normalizeQueue;
        while (true) {
          // Capacity and the claim commit together before any external launch. Unknown outcomes keep a slot.
          const { head } = yield* admission.next;
          if (head === undefined) break;
          // A waiting demand's turn comes before anything behind it, and its own grant takes it.
          if (head.type === "demand") {
            if (!(yield* factoryExecutor.grant(head.demand))) break;
            continue;
          }
          const record = (yield* dispatches()).find(
            (item) => item.assignmentId === head.assignmentId,
          );
          // Nothing launches without its saved dispatch, so the head leaves the queue instead of
          // holding every grant behind it.
          if (!record) {
            yield* move(head.assignmentId, {
              type: "fail",
              note: "Its saved launch details are missing, so it cannot start. Authorize a new assignment.",
            });
            continue;
          }
          // Below, a head exists only while capacity is free, and every claim and grant commits
          // only at the fair head. False means that head cannot go yet: a contended claim or a
          // deferred grant. Granting past it would be refused, so the tick stops and the next asks
          // again.
          if (head.factory) {
            const claimed = yield* factoryExecutor.launch(
              record.brief.projectId,
              head.assignmentId,
              head.root,
            );
            if (!claimed) break;
            continue;
          }
          const claimed = yield* sql.withTransaction(
            Effect.gen(function* () {
              const brief = yield* store.getBrief(record.brief.projectId, record.brief.ideaId);
              if (
                Option.isSome(brief) &&
                Portfolio.renderAssignmentBrief(brief.value) !==
                  Portfolio.renderAssignmentBrief(record.brief)
              ) {
                yield* move(head.assignmentId, {
                  type: "fail",
                  note: "The agreed scope changed after queuing. Authorize a new assignment with the updated brief.",
                });
                return "failed" as const;
              }
              return (yield* admission.claimOrdinary(head.assignmentId))
                ? ("claimed" as const)
                : ("stale" as const);
            }),
          );
          if (claimed === "stale") break;
          if (claimed === "failed") continue;
          yield* launch(record).pipe(
            Effect.matchEffect({
              onFailure: (cause) =>
                isAssistantError(cause)
                  ? move(record.assignmentId, { type: "fail", note: cause.message }).pipe(
                      Effect.asVoid,
                    )
                  : move(record.assignmentId, {
                      type: "uncertain",
                      note: "Launch response failed. Reconcile the saved identity; do not blindly retry.",
                    }).pipe(Effect.asVoid),
              onSuccess: () => reconcile(record),
            }),
          );
        }
      }),
    ),
  );

  const reviews = yield* OwnerReview.make({
    withLock: mutex.withPermit,
    save: (payload) => save({ payload }),
    dispatchOf: (assignmentId) =>
      Effect.map(dispatches(), (rows) => rows.find((row) => row.assignmentId === assignmentId)),
    executor: factoryExecutor,
  });

  return ProjectAssistant.of({
    tick,
    review: Effect.fn("ProjectAssistant.review")((input) => protect(reviews.snapshot(input))),
    startReview: Effect.fn("ProjectAssistant.startReview")((input) =>
      protect(reviews.start(input)),
    ),
    overview: protect(
      Effect.gen(function* () {
        const briefs = yield* store.listBriefs();
        const records = yield* dispatches();
        const work = yield* store.listAssignments();
        const briefOf = (projectId: string, ideaId: string) =>
          briefs.find(
            (brief) => brief.projectId === projectId && (brief.ideaId ?? "legacy") === ideaId,
          );
        const ideas = yield* Effect.forEach(briefs, (brief) =>
          factoryExecutor.overviewCapture(brief.projectId, brief.ideaId ?? "legacy").pipe(
            Effect.map((capture) => ({
              projectId: brief.projectId,
              ideaId: brief.ideaId ?? "legacy",
              goal: brief.goal,
              brief: Portfolio.renderAssignmentBrief(brief),
              authorized: brief.executionAuthorized,
              priority: brief.priority?.rank ?? null,
              priorityReason: brief.priority?.reason ?? "",
              ...Portfolio.provenanceOf(brief),
              ...capture,
            })),
          ),
        );
        const pending = work.some(({ executor }) => executor === "factory")
          ? yield* factoryExecutor.overviewPendingRequests
          : { byRoot: new Map(), complete: true };
        const assignments = yield* Effect.forEach(work, (item) =>
          Effect.gen(function* () {
            const record = records.find((r) => r.assignmentId === item.assignmentId);
            return {
              assignmentId: item.assignmentId,
              projectId: item.projectId,
              ideaId: item.ideaId ?? "legacy",
              state: item.state,
              attempt: item.attempt,
              goal: record?.brief.goal ?? item.assignmentId,
              brief: record
                ? Portfolio.renderAssignmentBrief(record.brief)
                : "Legacy assignment; inspect saved project history.",
              threadId:
                record && !record.looper && item.executor !== "factory" ? record.threadId : null,
              runId: record?.runId ?? null,
              ...(record === undefined ? {} : Portfolio.provenanceOf(record.brief)),
              evidence: item.evidence,
              notice: item.progress.at(-1)?.text ?? "",
              executor: item.executor,
              ...(item.executor === "factory"
                ? yield* factoryExecutor.overviewOf(item, pending)
                : {}),
            };
          }),
        );
        // The newest live assignments first, then the ideas, then the assignments that ended, which
        // the panel still lists, since only so many are asked about.
        const refOf = (item: { readonly sourceId: WorkSourceId; readonly itemId: WorkItemId }) => ({
          sourceId: item.sourceId,
          itemId: item.itemId,
        });
        const newestFirst = assignments.toReversed();
        const ended = (state: string) => state === "completed" || state === "cancelled";
        const sources = yield* factoryExecutor.overviewSources(
          [
            ...newestFirst.filter(({ state }) => !ended(state)),
            ...ideas.map(({ capture }) => ({ workItem: capture?.item ?? undefined })),
            ...newestFirst.filter(({ state }) => ended(state)),
          ].flatMap(({ workItem }) => (workItem === undefined ? [] : [refOf(workItem)])),
        );
        const factsOf = (item: Parameters<typeof refOf>[0] | null | undefined) => {
          const summary =
            item === null || item === undefined
              ? undefined
              : sources.get(workItemRefString(refOf(item)));
          return summary === undefined
            ? undefined
            : {
                title: summary.title,
                status: summary.status,
                statusName: summary.statusName,
                assignee: summary.assignee,
              };
        };
        return {
          ideas: ideas.map((idea) => {
            const brief = briefOf(idea.projectId, idea.ideaId);
            const source = factsOf(idea.capture?.item);
            return {
              ...idea,
              title:
                source?.title ??
                (brief === undefined ? idea.goal : WorkCapture.newItemTitle(brief)),
              ...(source === undefined ? {} : { source }),
            };
          }),
          assignments: assignments.map((assignment) => {
            const record = records.find((r) => r.assignmentId === assignment.assignmentId);
            const source = factsOf(assignment.workItem);
            return {
              ...assignment,
              title:
                source?.title ??
                (record === undefined ? assignment.goal : WorkCapture.newItemTitle(record.brief)),
              priority: briefOf(assignment.projectId, assignment.ideaId)?.priority?.rank ?? null,
              ...(source === undefined ? {} : { source }),
            };
          }),
        };
      }),
    ),
    saveSpeech: Effect.fn("ProjectAssistant.saveSpeech")((threadId, text) =>
      protect(
        Effect.gen(function* () {
          const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
          const run = runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];
          if (!run || run.status !== "running")
            return yield* failure("No active run for this spoken answer.");
          yield* sql`INSERT INTO fd_assistant_spoken_replies (thread_id, run_id, text)
        VALUES (${threadId}, ${run.id}, ${text}) ON CONFLICT(thread_id, run_id) DO UPDATE SET text = excluded.text`;
        }),
      ),
    ),
    speech: Effect.fn("ProjectAssistant.speech")((threadId) =>
      protect(
        Effect.gen(function* () {
          const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
          const run = runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];
          if (!run || run.status !== "completed") return null;
          const rows = yield* sql<{ text: string }>`SELECT text FROM fd_assistant_spoken_replies
        WHERE thread_id = ${threadId} AND run_id = ${run.id}`;
          return rows[0] ? { runId: run.id, text: rows[0].text } : null;
        }),
      ),
    ),
    inspect: Effect.fn("ProjectAssistant.inspect")((projectId, ideaId) =>
      protect(
        Effect.gen(function* () {
          const briefs = (yield* store.listBriefs()).filter(
            (brief) =>
              (!projectId || brief.projectId === projectId) &&
              (!ideaId || (brief.ideaId ?? "legacy") === ideaId),
          );
          const assignments = yield* store.listAssignments(projectId ? { projectId } : undefined);
          return {
            summary: Portfolio.renderManagerSummary(briefs, assignments),
            workerBrief: briefs.length === 1 ? Portfolio.renderAssignmentBrief(briefs[0]!) : null,
            briefs: projectId ? briefs : [],
            assignments: projectId
              ? assignments.filter((a) => !ideaId || (a.ideaId ?? "legacy") === ideaId)
              : [],
            dispatches: projectId
              ? (yield* dispatches()).filter(
                  (row) =>
                    row.brief.projectId === projectId &&
                    (!ideaId || (row.brief.ideaId ?? "legacy") === ideaId),
                )
              : [],
            ideas: projectId
              ? yield* Effect.forEach(briefs, (brief) =>
                  factoryExecutor.overviewCapture(brief.projectId, brief.ideaId ?? "legacy").pipe(
                    Effect.map(({ capture, delivery }) => ({
                      ideaId: brief.ideaId ?? "legacy",
                      item: capture?.item ?? null,
                      ...(delivery === undefined ? {} : { delivery }),
                    })),
                  ),
                )
              : [],
          };
        }),
      ),
    ),
    revise: Effect.fn("ProjectAssistant.revise")((input) =>
      protect(
        Effect.gen(function* () {
          const project = yield* projects.getById(input.projectId);
          if (Option.isNone(project) || project.value.deletedAt !== null)
            return yield* failure("Choose a registered project before saving an idea.");
          const { managerThreadId, ...revision } = input;
          const actor = yield* actorOf(managerThreadId);
          if (actor.kind === "rater" && input.patch.executionAuthorized === true)
            return yield* failure(
              "A scheduled task's run cannot authorize execution. Save the brief unauthorized; assistant_assign with the factory executor authorizes it when the project's intake is automatic, and otherwise the owner does.",
            );
          if (managerThreadId !== undefined && input.patch.executionAuthorized === true) {
            const run = yield* WorkCapture.activeRunOf(threads, managerThreadId);
            const held =
              run === null
                ? []
                : yield* sql<{ readonly held: number }>`SELECT 1 AS held
                    FROM fd_assistant_authorization_holds
                    WHERE project_id = ${input.projectId} AND idea_id = ${input.ideaId ?? "legacy"}
                      AND run_id = ${run}`;
            if (held.length > 0)
              return yield* failure(
                "This turn's Work capture changed the idea's Work item and withdrew its execution authorization. Ask the owner to review the item in Work, and save their authorization only after they reply.",
              );
          }
          return yield* store.reviseBrief({ ...revision, actor });
        }),
      ),
    ),
    enqueue: Effect.fn("ProjectAssistant.enqueue")(({ executor = "foredeck", ...input }) =>
      protect(
        // A Factory assignment's item is read before the lock, so a slow source holds nothing.
        (executor === "factory"
          ? factoryExecutor.readCaptured(input.projectId, input.ideaId ?? "legacy")
          : Effect.undefined
        ).pipe(
          Effect.flatMap((captured) =>
            mutex.withPermit(
              Effect.gen(function* () {
                const existing = yield* store.getAssignment(input.assignmentId);
                if (Option.isSome(existing)) {
                  yield* owned(input.assignmentId, input.managerThreadId);
                  if (
                    existing.value.projectId !== input.projectId ||
                    (existing.value.ideaId ?? "legacy") !== (input.ideaId ?? "legacy")
                  )
                    return yield* failure("This assignment ID belongs to another project.");
                  if ((existing.value.executor === "factory") !== (executor === "factory"))
                    return yield* failure("This assignment ID belongs to another executor.");
                  return existing.value;
                }
                if (!isAssistantThread(input.managerThreadId))
                  return yield* failure("Dispatch requires the project assistant.");
                // Asked before any route prepares anything. The queue entry below enforces it.
                if (
                  yield* admission.ideaReviewed({
                    projectId: input.projectId,
                    ideaId: input.ideaId ?? "legacy",
                  })
                )
                  return yield* new HandoffAdmission.HandoffReviewRequired();
                const saved = yield* currentBrief(input.projectId, input.ideaId);
                const brief =
                  executor === "factory" &&
                  !saved.executionAuthorized &&
                  saved.proposedBy !== undefined
                    ? yield* intake(saved)
                    : saved;
                if (
                  !brief.executionAuthorized ||
                  !brief.goal.trim() ||
                  brief.acceptanceCriteria.length === 0
                )
                  return yield* failure(
                    "Save an agreed goal, acceptance criteria, and explicit execution authorization first.",
                  );
                const project = yield* projects.getById(input.projectId);
                if (Option.isNone(project) || project.value.deletedAt !== null)
                  return yield* failure("The destination project is unavailable.");
                // Factory lays out a project of several repositories; another worker cannot.
                if (executor !== "factory" && (project.value.repositories?.length ?? 0) > 1)
                  return yield* failure(
                    "Multi-repository projects cannot currently create isolated worktrees. No worker was launched.",
                  );
                const authorized =
                  executor === "factory"
                    ? yield* factoryExecutor.authorize({
                        projectId: input.projectId,
                        ideaId: input.ideaId ?? "legacy",
                        brief,
                        runtimeMode: input.runtimeMode,
                        interactionMode: input.interactionMode,
                        looperConfig: input.looperConfig,
                        read: captured,
                      })
                    : null;
                // Factory runs on its own role models; any other worker runs on the assistant's.
                if (
                  authorized === null &&
                  !(yield* threads.isProviderInstanceEnabledForProject({
                    projectId: input.projectId,
                    instanceId: input.modelSelection.instanceId,
                  }))
                )
                  return yield* failure(
                    `Provider ${input.modelSelection.instanceId} is turned off for this project, so this assistant cannot assign work there. Use the project's own assistant, or turn the provider on for the project in Settings → Providers.`,
                  );
                if (
                  input.looperConfig &&
                  (input.runtimeMode !== "full-access" || input.interactionMode !== "default")
                )
                  return yield* failure(
                    "Looper's CLI requires explicit full-access execution; it cannot preserve supervised Foredeck permissions.",
                  );
                const prepared = input.looperConfig
                  ? yield* looper.prepare(
                      input.looperConfig,
                      project.value.workspaceRoot,
                      Portfolio.renderAssignmentBrief(brief),
                    )
                  : null;
                if (
                  prepared &&
                  (yield* dispatches()).some(
                    (row) =>
                      row.looper?.runtimeDir === prepared.runtimeDir ||
                      row.looper?.worktree === prepared.worktree,
                  )
                )
                  return yield* failure(
                    "This Looper runtime or worktree already belongs to an assignment.",
                  );
                const threadId = ThreadId.make(yield* randomUuidV4);
                const record: Dispatch = {
                  ...input,
                  brief,
                  threadId,
                  commandId: CommandId.make(`assignment:${threadId}`),
                  messageId: MessageId.make(`assignment:${threadId}`),
                  runId: null,
                  cancelRequested: false,
                  lastNotice: "",
                  lastProgress: "",
                  answeredRequestIds: [],
                  resumeWorkspace: null,
                  looper: prepared,
                  looperRunId: null,
                  previousLooperRunId: null,
                  history: [],
                };
                return yield* sql.withTransaction(
                  Effect.gen(function* () {
                    yield* store.createAssignment({
                      assignmentId: input.assignmentId,
                      projectId: input.projectId,
                      ideaId: input.ideaId ?? "legacy",
                      executor: authorized ? "factory" : input.looperConfig ? "looper" : "foredeck",
                    });
                    yield* save({ payload: record });
                    // Judged before the move, so a revoked brief is refused with its reason.
                    if (authorized) {
                      yield* factoryExecutor.enterAuthorized(input.assignmentId, authorized);
                    } else {
                      yield* admission.enterQueue(input.assignmentId);
                    }
                    return yield* move(input.assignmentId, { type: "queue" });
                  }),
                );
              }),
            ),
          ),
        ),
      ),
    ),
    control: Effect.fn("ProjectAssistant.control")((input) =>
      protect(
        mutex.withPermit(
          Effect.gen(function* () {
            const record = yield* owned(input.assignmentId, input.managerThreadId);
            let work = yield* assignment(input.assignmentId);
            if (work.executor === "factory") {
              return yield* factoryExecutor.control(work, input.action, {
                byOwner: input.byOwner === true,
              });
            }
            if (input.action === "stop" || input.action === "cancel") {
              if (
                input.action === "cancel" &&
                [
                  "draft",
                  "queued",
                  "launch-uncertain",
                  "stopped",
                  "failed",
                  "awaiting-verification",
                ].includes(work.state)
              )
                return yield* move(input.assignmentId, { type: "cancel" });
              if (work.state !== "stopping")
                work = yield* move(input.assignmentId, { type: "stop" });
              yield* save({ payload: { ...record, cancelRequested: input.action === "cancel" } });
              if (record.looper && record.looperRunId)
                yield* looper.stop(record.looper, record.looperRunId);
              else
                yield* withLimits(
                  record,
                  threads.interruptThread({
                    projectId: work.projectId,
                    commandId: CommandId.make(`stop:${record.commandId}`),
                    threadId: record.threadId,
                    ...(record.runId ? { runId: record.runId } : {}),
                  }),
                );
              return work;
            }
            // Resume/retry is a new attempt with a fresh context; previous attempt evidence stays in its thread.
            const previousThread = record.looper
              ? null
              : yield* threads.getThreadShell(record.threadId);
            const resumeWorkspace = previousThread?.worktreePath
              ? { worktreePath: previousThread.worktreePath, branch: previousThread.branch }
              : null;
            return yield* sql.withTransaction(
              Effect.gen(function* () {
                const brief = yield* currentBrief(work.projectId, work.ideaId);
                if (
                  record.looper &&
                  Portfolio.renderAssignmentBrief(brief) !==
                    Portfolio.renderAssignmentBrief(record.brief)
                )
                  return yield* failure(
                    "Changed Looper scope needs a new configuration and assignment.",
                  );
                const next = yield* move(input.assignmentId, { type: input.action });
                yield* admission.enterQueue(input.assignmentId);
                const id = yield* randomUuidV4;
                yield* save({
                  payload: {
                    ...record,
                    brief,
                    threadId: ThreadId.make(id),
                    commandId: CommandId.make(`assignment:${id}`),
                    messageId: MessageId.make(`assignment:${id}`),
                    runId: null,
                    cancelRequested: false,
                    lastNotice: "",
                    lastProgress: "",
                    answeredRequestIds: [],
                    resumeWorkspace,
                    looperRunId: null,
                    previousLooperRunId: record.looperRunId,
                    history: [
                      ...record.history,
                      {
                        threadId: record.threadId,
                        runId: record.runId,
                        looperRunId: record.looperRunId,
                        brief: record.brief,
                        state: work.state,
                        attempt: work.attempt,
                        evidence: work.evidence,
                      },
                    ],
                  },
                });
                return next;
              }),
            );
          }),
        ),
      ),
    ),
    answer: Effect.fn("ProjectAssistant.answer")((input) =>
      protect(
        mutex.withPermit(
          Effect.gen(function* () {
            const record = yield* owned(input.assignmentId, input.managerThreadId);
            const work = yield* assignment(input.assignmentId);
            if (work.executor === "factory") {
              const threadId = yield* factoryExecutor.questionThread(work, input.requestId);
              yield* withLimits(
                record,
                threads.dispatch({
                  type: "runtime-request.respond",
                  threadId: ThreadId.make(threadId),
                  requestId: input.requestId,
                  commandId: CommandId.make(`answer:${input.requestId}`),
                  answers: input.answers,
                }),
              );
              return;
            }
            const { runtimeRequests, nodes } = yield* threads.getThreadRecords(record.threadId, [
              "runtimeRequests",
              "nodes",
            ]);
            const request = runtimeRequests.find(
              (item) =>
                item.id === input.requestId &&
                nodes.some((node) => node.id === item.nodeId && node.runId === record.runId) &&
                item.kind === "user_input" &&
                (item.status === "pending" || item.status === "resolved"),
            );
            if (!request)
              return yield* failure(
                "This is not a pending question from this assignment. Permission approvals must use the worker approval UI.",
              );
            yield* save({
              payload: {
                ...record,
                answeredRequestIds: [...new Set([...record.answeredRequestIds, input.requestId])],
              },
            });
            yield* withLimits(
              record,
              threads.dispatch({
                type: "runtime-request.respond",
                threadId: record.threadId,
                requestId: input.requestId,
                commandId: CommandId.make(`answer:${input.requestId}`),
                answers: input.answers,
              }),
            );
          }),
        ),
      ),
    ),
    verify: Effect.fn("ProjectAssistant.verify")((input) =>
      protect(
        mutex.withPermit(
          Effect.gen(function* () {
            yield* owned(input.assignmentId, input.managerThreadId);
            const work = yield* assignment(input.assignmentId);
            if (work.executor === "factory")
              return yield* failure(
                "A Factory assignment completes itself once its pull request merges and Factory closes it out, so there is nothing to verify here.",
              );
            if (work.state !== "awaiting-verification")
              return yield* failure("Only a completed worker turn can be verified.");
            if (!input.evidence.length || input.evidence.some((item) => !item.trim()))
              return yield* failure(
                "Record evidence for the acceptance criteria before completing the assignment.",
              );
            return yield* move(input.assignmentId, { type: "complete", evidence: input.evidence });
          }),
        ),
      ),
    ),
  });
});

/**
 * Assistant persistence on the core-migrated SQL client. The `fd_assistant_migrations` ledger
 * migrates first, so no assistant store is ever built against an older schema. server.ts also
 * mounts it with core, Work and Factory persistence; one build shares the one instance.
 */
export const layerPersistence = Layer.merge(PortfolioStore.layer, WorkCaptureStore.layer).pipe(
  Layer.provide(HandoffMigrations.layer),
);
/** One writer per idea runs in the one capture service a build shares; see `WorkCapture`. */
const layerCapture = WorkCapture.layer.pipe(Layer.provide(layerPersistence));
export const layer = Layer.effect(ProjectAssistant, make).pipe(
  Layer.provide(Layer.merge(layerPersistence, layerCapture)),
);
/**
 * The assistant and its Work capture. Captures reach Work through whichever `HandoffBackend` is
 * provided beneath this layer; without one, nothing is captured.
 */
export const layerLive = Layer.merge(
  layer.pipe(Layer.provide(Looper.layer.pipe(Layer.provide(ProcessRunner.layer)))),
  layerCapture,
);
export const workerLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const assistant = yield* ProjectAssistant;
    yield* assistant.tick.pipe(
      Effect.catch((cause) => Effect.logWarning(cause.message)),
      Effect.repeat(Schedule.spaced("2 seconds")),
      ServerActivation.forkParked,
    );
  }),
);
