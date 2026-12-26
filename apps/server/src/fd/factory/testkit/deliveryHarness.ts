/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert } from "@effect/vitest";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  AuthSettingsWriteScope,
  AuthWorkReadScope,
  AuthWorkWriteScope,
} from "@t3tools/contracts/auth";
import {
  CommandId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  type RunId,
  RuntimeRequestId,
  TurnItemId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type GitRunStackedActionInput,
  type GitRunStackedActionResult,
  type VcsRemoveWorktreeInput,
} from "@t3tools/contracts/git";
import {
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2RunStatus,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ProviderRequestKind, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  type PullRequestDetail,
  type PullRequestListResult,
  type PullRequestState,
} from "@t3tools/contracts/pullRequest";
import {
  type ServerProvider,
  type ServerProviderRuntimeModeRestriction,
} from "@t3tools/contracts/server";
import {
  SourceControlProviderError,
  SourceControlProviderKind,
} from "@t3tools/contracts/sourceControl";
import {
  type FactoryCleanupSettings,
  type FactoryCommand,
  type FactoryDeliveryId,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import type { WorkCommentInput, WorkItemRef } from "@t3tools/contracts/fd/work-management";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as GitHubDriver from "@t3tools/source-control-github/server/driver";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as ChildProcess from "effect/process/ChildProcess";
import { git } from "./gitCommand.ts";

import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as CheckpointStore from "../../../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as GitManager from "../../../git/GitManager.ts";
import * as GitWorkflow from "../../../git/GitWorkflowService.ts";
import { CodexProviderCapabilities } from "../../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as AutomaticTurnGate from "../../../orchestration-v2/AutomaticTurnGate.ts";
import * as BackgroundCompactionService from "../../../orchestration-v2/BackgroundCompactionService.ts";
import * as CommandReceiptStore from "../../../orchestration-v2/CommandReceiptStore.ts";
import * as DelegatedTaskQuestionReactor from "../../../orchestration-v2/DelegatedTaskQuestionReactor.ts";
import * as EffectOutbox from "../../../orchestration-v2/EffectOutbox.ts";
import * as EffectWorker from "../../../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as LegacyV1ThreadImporter from "../../../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecoveryService from "../../../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as RuntimePolicy from "../../../orchestration-v2/RuntimePolicy.ts";
import * as ProviderReplayHarness from "../../../../testkit/ProviderReplayHarness.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../../../processRunner.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../../../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../../../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import * as ProjectSetupScriptRunner from "../../../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../../../project/RepositoryIdentityResolver.ts";
import * as WorktreeSetupTracker from "../../../project/WorktreeSetupTracker.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderInstanceRegistry from "../../../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";
import * as ServerActivation from "../../../serverActivation.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as AgentSourceControlEnvironment from "../../../sourceControl/AgentSourceControlEnvironment.ts";
import * as ServerSourceControlHost from "../../../sourceControl/ServerSourceControlHost.ts";
import * as SourceControlProviderRegistry from "../../../sourceControl/SourceControlProviderRegistry.ts";
import * as TerminalManager from "../../../terminal/Manager.ts";
import * as TextGeneration from "../../../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../../vcs/VcsProcess.ts";
import * as LayoutCommandApprovals from "../../../workspace/LayoutCommandApprovals.ts";
import * as TaskFolders from "../../../workspace/TaskFolders.ts";
import * as TaskFolderStore from "../../../workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "../../../workspace/WorkspaceFolders.ts";
import * as WorkspacePaths from "../../../workspace/WorkspacePaths.ts";
import { HandoffAdmission, HandoffBackend, ProjectAssistant } from "../../assistant/index.ts";
import * as AssistantHandoff from "../../assistant-handoff/index.ts";
import { RepositorySet } from "../../multirepo/index.ts";
import {
  PullRequestReviewEvidence,
  type PullRequestReviewEvidenceSource,
} from "../../pull-request-checks/index.ts";
import * as WorkManagement from "../../work-management/index.ts";
import { FactoryCloseOutPatience } from "../FactoryPullRequest.ts";
import * as FactoryReactor from "../FactoryReactor.ts";
import * as FactoryStartSignals from "../FactoryStartSignals.ts";
import * as Factory from "../index.ts";
import type { StoredFactoryDelivery } from "../persistence/FactoryDeliveryStore.ts";
import { spawningThrough } from "./gitProcesses.ts";

/**
 * A single-item delivery on the server's real orchestration stack: a Git project with a Markdown
 * Work item, a fake provider whose turns the test ends, and a fake PR service. Integration tests
 * drive the delivery with it and drain every worker; nothing sleeps or polls.
 */

const projectId = ProjectId.make("project-factory-delivery");
const driver = ProviderDriverKind.make("codex");

/**
 * A thread a real adapter loaded for the recording session, which runs its turns: core opens that
 * session only for threads bound to its driver.
 */
export const onRecordingSession = (thread: OrchestrationV2ProviderThread) => ({
  ...thread,
  driver,
  nativeThreadRef: thread.nativeThreadRef === null ? null : { ...thread.nativeThreadRef, driver },
});
/** The fake provider's instance, which every Factory thread here runs on. */
export const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };
const identity = ["-c", "user.name=Ada Lovelace", "-c", "user.email=ada@example.com"];

const owner: WorkManagement.WorkActor = {
  id: "session:owner",
  grants: [AuthWorkReadScope, AuthWorkWriteScope, AuthSettingsWriteScope],
  label: "owner",
};

/** Verify commands as Factory runs them: an executable and arguments, never a shell line. */
const node = (script: string): FactoryCommand => ({
  executable: process.execPath,
  args: ["-e", script],
});
export const verifyCommands = {
  passes: node("console.log('checks passed')"),
  fails: node("console.log('one check failed'); process.exit(3)"),
  commits: {
    executable: "git",
    args: [
      ...identity,
      "commit",
      "--allow-empty",
      "--no-verify",
      "-m",
      "chore: verify side effect",
    ],
  },
  dirties: node("require('node:fs').writeFileSync('verify-output.txt', 'left behind')"),
} satisfies Record<string, FactoryCommand>;

/**
 * A provider whose turns run until the test ends them. Every turn it is asked to start or
 * interrupt is recorded, and the test ends one by sending its terminal events, as a provider
 * process would.
 */
export const makeFakeProvider = Effect.sync(() => {
  // A provider session owns its stream. Sharing one queue lets another live session consume
  // this turn's terminal event, leaving its actual run waiting forever.
  const turnEvents = new Map<RunId, Queue.Queue<ProviderAdapter.ProviderAdapterEvent>>();
  const emit = (
    turn: ProviderAdapter.ProviderAdapterTurnInput,
    event: ProviderAdapter.ProviderAdapterEvent,
  ) =>
    Effect.suspend(() => {
      const events = turnEvents.get(turn.runId);
      return events === undefined
        ? Effect.die(`No provider session started run ${turn.runId}.`)
        : Queue.offer(events, event);
    });
  const started: Array<ProviderAdapter.ProviderAdapterTurnInput> = [];
  const interrupted: Array<ProviderAdapter.ProviderAdapterInterruptInput> = [];
  const responded: Array<ProviderAdapter.ProviderAdapterRuntimeRequestResponseInput> = [];
  const threadLoads: {
    before?: (() => Effect.Effect<void, ProviderAdapter.ProviderAdapterError>) | undefined;
    ensure?: ProviderAdapter.ProviderAdapterSessionRuntime["ensureThread"];
    resume?: ProviderAdapter.ProviderAdapterSessionRuntime["resumeThread"];
    snapshot?: ProviderAdapter.ProviderAdapterSessionRuntime["readThreadSnapshot"];
  } = {};
  const providerTurnId = (turn: ProviderAdapter.ProviderAdapterTurnInput) =>
    ProviderTurnId.make(`provider-turn:${turn.attemptId}`);
  const providerTurn = (
    turn: ProviderAdapter.ProviderAdapterTurnInput,
    status: "running" | "completed" | "failed" | "cancelled",
    at: DateTime.Utc,
  ) => ({
    id: providerTurnId(turn),
    providerThreadId: turn.providerThread.id,
    nodeId: turn.rootNodeId,
    runAttemptId: turn.attemptId,
    nativeTurnRef: { driver, nativeId: `native:${turn.attemptId}`, strength: "strong" as const },
    ordinal: turn.providerTurnOrdinal,
    status,
    startedAt: at,
    completedAt: status === "running" ? null : at,
  });

  const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
        const now = yield* DateTime.now;
        const { cwd } = input.runtimePolicy;
        if (cwd === null) return yield* Effect.die("A Factory thread runs in its worktree.");
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: modelSelection.model,
            capabilities: CodexProviderCapabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: (ensureInput) =>
            Effect.suspend(() => threadLoads.before?.() ?? Effect.void).pipe(
              Effect.andThen(
                Effect.suspend(
                  () =>
                    threadLoads.ensure?.(ensureInput).pipe(Effect.map(onRecordingSession)) ??
                    Effect.succeed({
                      id: ProviderThreadId.make(`provider-thread:${ensureInput.threadId}`),
                      driver,
                      providerInstanceId: instanceId,
                      providerSessionId: input.providerSessionId,
                      appThreadId: ensureInput.threadId,
                      ownerNodeId: null,
                      nativeThreadRef: {
                        driver,
                        nativeId: `/native/${ensureInput.threadId}`,
                        strength: "strong",
                      },
                      nativeConversationHeadRef: null,
                      status: "idle",
                      firstRunOrdinal: null,
                      lastRunOrdinal: null,
                      handoffIds: [],
                      forkedFrom: null,
                      createdAt: now,
                      updatedAt: now,
                    } satisfies OrchestrationV2ProviderThread),
                ),
              ),
            ),
          resumeThread: (resumeInput) =>
            Effect.suspend(() => threadLoads.before?.() ?? Effect.void).pipe(
              Effect.andThen(
                Effect.suspend(
                  () =>
                    threadLoads.resume?.(resumeInput).pipe(Effect.map(onRecordingSession)) ??
                    Effect.succeed(resumeInput.providerThread),
                ),
              ),
            ),
          startTurn: (turn) =>
            Effect.gen(function* () {
              started.push(turn);
              turnEvents.set(turn.runId, events);
              yield* Queue.offer(events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: providerTurn(turn, "running", yield* DateTime.now),
              });
            }),
          steerTurn: () => Effect.die("Factory never steers a turn."),
          // The turn goes on until the test ends it, as a provider still finishing it would.
          interruptTurn: (input) => Effect.sync(() => void interrupted.push(input)),
          respondToRuntimeRequest: (input) => Effect.sync(() => void responded.push(input)),
          readThreadSnapshot: (input) =>
            Effect.suspend(() => threadLoads.snapshot?.(input) ?? Effect.die("unused")),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };

  /** Ends the turn the way a provider reports it: the turn's last update, then its terminal. */
  const endTurn = (
    turn: ProviderAdapter.ProviderAdapterTurnInput,
    status: "completed" | "failed" | "cancelled",
  ) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      yield* emit(turn, {
        type: "provider_turn.updated",
        driver,
        providerTurn: providerTurn(turn, status, now),
      });
      const terminal = {
        type: "turn.terminal",
        driver,
        providerThreadId: turn.providerThread.id,
        providerTurnId: providerTurnId(turn),
        runOrdinal: turn.runOrdinal,
        threadDisposition: "reusable",
      } as const;
      yield* emit(
        turn,
        status === "failed"
          ? {
              ...terminal,
              status,
              failureItemOrdinal: 1,
              failure: {
                class: "provider_error",
                message: "The provider stopped the turn.",
                code: null,
                retryable: false,
              },
            }
          : { ...terminal, status, failure: null },
      );
    });

  /**
   * Reports further native turns of the run's attempt, each completed with the usage given, as a
   * provider whose one run spans several native turns does. Their ordinals sit far above the
   * run's own turn, so they never collide with a later run's.
   */
  const reportTurns = (
    turn: ProviderAdapter.ProviderAdapterTurnInput,
    usages: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "tokenUsage" | "turnTokenUsage">>,
  ) =>
    Effect.forEach(
      usages,
      (usage, index) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;
          yield* emit(turn, {
            type: "provider_turn.updated",
            driver,
            providerTurn: {
              ...providerTurn(turn, "completed", now),
              id: ProviderTurnId.make(`provider-turn:${turn.attemptId}:${index + 1}`),
              ordinal: turn.providerTurnOrdinal * 1000 + index + 1,
              ...usage,
            },
          });
        }),
      { discard: true },
    );

  /** Posts the turn's final assistant message, as a provider does before the turn ends. */
  const say = (turn: ProviderAdapter.ProviderAdapterTurnInput, text: string) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      yield* emit(turn, {
        type: "message.updated",
        driver,
        message: {
          id: MessageId.make(`assistant:${turn.attemptId}`),
          threadId: turn.threadId,
          runId: turn.runId,
          nodeId: turn.rootNodeId,
          role: "assistant",
          text,
          attachments: [],
          streaming: false,
          createdBy: "agent",
          creationSource: "provider",
          createdAt: now,
          updatedAt: now,
        },
      });
    });

  /**
   * Starts a command in the turn that goes on running in the background, as a dev server does:
   * its run can end while the command still runs.
   */
  const startCommand = (turn: ProviderAdapter.ProviderAdapterTurnInput, input: string) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const id = `command:${turn.attemptId}`;
      yield* emit(turn, {
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: TurnItemId.make(id),
          threadId: turn.threadId,
          runId: turn.runId,
          nodeId: turn.rootNodeId,
          providerThreadId: turn.providerThread.id,
          providerTurnId: providerTurnId(turn),
          nativeItemRef: { driver, nativeId: id, strength: "strong" },
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "command_execution",
          input,
        },
      });
    });

  /**
   * Reports a provider-native subagent the turn started, as a provider does: `running` while it
   * works, which it can go on doing after the turn ends, and then `completed`.
   */
  const reportSubagent = (
    turn: ProviderAdapter.ProviderAdapterTurnInput,
    status: "running" | "completed",
  ) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const id = `subagent:${turn.attemptId}`;
      yield* emit(turn, {
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: TurnItemId.make(id),
          threadId: turn.threadId,
          runId: turn.runId,
          nodeId: turn.rootNodeId,
          providerThreadId: turn.providerThread.id,
          providerTurnId: providerTurnId(turn),
          nativeItemRef: { driver, nativeId: id, strength: "strong" },
          parentItemId: null,
          ordinal: 2,
          status,
          title: "Check the export",
          startedAt: now,
          completedAt: status === "running" ? null : now,
          updatedAt: now,
          type: "subagent",
          subagentId: NodeId.make(id),
          origin: "provider_native",
          driver,
          providerInstanceId: instanceId,
          childThreadId: null,
          prompt: "Check the export.",
          result: status === "running" ? null : "Checked.",
        },
      });
    });

  let questions = 0;
  /**
   * Asks the owner one question during the turn, as a provider's user-input request: `live` while
   * the provider waits for the answer in this turn, `message` for one answered with a new message.
   * Returns the request.
   */
  const ask = (turn: ProviderAdapter.ProviderAdapterTurnInput, mode: "live" | "message") =>
    Effect.gen(function* () {
      questions += 1;
      const now = yield* DateTime.now;
      const native = `question:${turn.attemptId}:${questions}`;
      const requestId = RuntimeRequestId.make(`request:${native}`);
      const nodeId = NodeId.make(`node:${native}`);
      const providerSessionId = turn.providerThread.providerSessionId;
      if (providerSessionId === null) return yield* Effect.die("The turn has no provider session.");
      const nativeItemRef = { driver, nativeId: native, strength: "strong" as const };
      yield* emit(turn, {
        type: "node.updated",
        driver,
        node: {
          id: nodeId,
          threadId: turn.threadId,
          runId: turn.runId,
          parentNodeId: turn.rootNodeId,
          rootNodeId: turn.rootNodeId,
          kind: "user_input_request",
          status: "waiting",
          countsForRun: false,
          providerThreadId: turn.providerThread.id,
          providerTurnId: providerTurnId(turn),
          nativeItemRef,
          runtimeRequestId: requestId,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: null,
        },
      });
      yield* emit(turn, {
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: TurnItemId.make(`item:${native}`),
          threadId: turn.threadId,
          runId: turn.runId,
          nodeId,
          providerThreadId: turn.providerThread.id,
          providerTurnId: providerTurnId(turn),
          nativeItemRef,
          parentItemId: null,
          ordinal: 10 + questions,
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId,
          questions: [{ id: "format", header: "Format", question: "Which format?", options: [] }],
          ...(mode === "message" ? { responseMode: "message" as const } : {}),
        },
      });
      yield* emit(turn, {
        type: "runtime_request.updated",
        driver,
        runtimeRequest: {
          id: requestId,
          nodeId,
          providerTurnId: providerTurnId(turn),
          nativeRequestRef: nativeItemRef,
          kind: "user_input",
          status: "pending",
          responseCapability:
            mode === "message" ? { type: "message" } : { type: "live", providerSessionId },
          createdAt: now,
          resolvedAt: null,
        },
      });
      return requestId;
    });

  /** Asks the owner to approve one action during the turn, as a provider's approval request. */
  const askApproval = (
    turn: ProviderAdapter.ProviderAdapterTurnInput,
    requestKind: ProviderRequestKind,
    prompt: string,
    reason?: string,
  ) =>
    Effect.gen(function* () {
      questions += 1;
      const now = yield* DateTime.now;
      const native = `approval:${turn.attemptId}:${questions}`;
      const requestId = RuntimeRequestId.make(`request:${native}`);
      const nodeId = NodeId.make(`node:${native}`);
      const providerSessionId = turn.providerThread.providerSessionId;
      if (providerSessionId === null) return yield* Effect.die("The turn has no provider session.");
      const nativeItemRef = { driver, nativeId: native, strength: "strong" as const };
      yield* emit(turn, {
        type: "node.updated",
        driver,
        node: {
          id: nodeId,
          threadId: turn.threadId,
          runId: turn.runId,
          parentNodeId: turn.rootNodeId,
          rootNodeId: turn.rootNodeId,
          kind: "approval_request",
          status: "waiting",
          countsForRun: false,
          providerThreadId: turn.providerThread.id,
          providerTurnId: providerTurnId(turn),
          nativeItemRef,
          runtimeRequestId: requestId,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: null,
        },
      });
      yield* emit(turn, {
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: TurnItemId.make(`item:${native}`),
          threadId: turn.threadId,
          runId: turn.runId,
          nodeId,
          providerThreadId: turn.providerThread.id,
          providerTurnId: providerTurnId(turn),
          nativeItemRef,
          parentItemId: null,
          ordinal: 10 + questions,
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "approval_request",
          requestId,
          requestKind,
          prompt,
          ...(reason === undefined ? {} : { reason }),
        },
      });
      yield* emit(turn, {
        type: "runtime_request.updated",
        driver,
        runtimeRequest: {
          id: requestId,
          nodeId,
          providerTurnId: providerTurnId(turn),
          nativeRequestRef: nativeItemRef,
          kind: requestKind,
          status: "pending",
          responseCapability: { type: "live", providerSessionId },
          createdAt: now,
          resolvedAt: null,
        },
      });
      return requestId;
    });

  return {
    adapter,
    started,
    interrupted,
    responded,
    threadLoads,
    endTurn,
    reportTurns,
    say,
    startCommand,
    reportSubagent,
    ask,
    askApproval,
  };
});

type FakeProvider = Effect.Success<typeof makeFakeProvider>;

/** A stacked action the fake PR service ran, with the worktree's HEAD and branch at the call. */
export interface PullRequestCall {
  readonly input: GitRunStackedActionInput;
  readonly head: string;
  readonly branch: string;
}

/** A command Factory's own services dispatch to the orchestrator. */
export type FactoryDispatch = Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0];

/** An interrupt Factory asks a thread for, as it asks core's thread management. */
export type FactoryInterrupt = Parameters<
  ThreadManagement.ThreadManagementService["Service"]["interruptThread"]
>[0];

/**
 * Core's thread management as Factory's services see it: each interrupt they ask for runs
 * `hooks.beforeInterrupt` first, and each command they dispatch through it
 * `hooks.beforeThreadDispatch`, so a test can refuse either as core would.
 */
const factoryThreads = (hooks: {
  beforeInterrupt?: ((input: FactoryInterrupt) => Effect.Effect<void>) | undefined;
  beforeThreadDispatch?: ((command: FactoryDispatch) => Effect.Effect<void>) | undefined;
}) =>
  Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (threads) =>
      ThreadManagement.ThreadManagementService.of({
        ...threads,
        interruptThread: (input) =>
          Effect.suspend(() => hooks.beforeInterrupt?.(input) ?? Effect.void).pipe(
            Effect.andThen(threads.interruptThread(input)),
          ),
        dispatch: (command) =>
          Effect.suspend(() => hooks.beforeThreadDispatch?.(command) ?? Effect.void).pipe(
            Effect.andThen(threads.dispatch(command)),
          ),
      }),
    ),
  );

/**
 * The orchestrator as Factory's services see it: each command runs `hooks.before` first, so a
 * test can commit something of the owner's between what Factory read and its command, and each
 * thread shell Factory reads runs `hooks.beforeShell` first, so a test can fail that read.
 */
const factoryOrchestrator = (hooks: {
  before?: ((command: FactoryDispatch) => Effect.Effect<void>) | undefined;
  beforeShell?: ((threadId: ThreadId) => Effect.Effect<void>) | undefined;
}) =>
  Layer.effect(
    Orchestrator.OrchestratorV2,
    Effect.map(Orchestrator.OrchestratorV2, (orchestrator) =>
      Orchestrator.OrchestratorV2.of({
        ...orchestrator,
        dispatch: (command) =>
          Effect.suspend(() => hooks.before?.(command) ?? Effect.void).pipe(
            Effect.andThen(orchestrator.dispatch(command)),
          ),
        getThreadShell: (threadId) =>
          Effect.suspend(() => hooks.beforeShell?.(threadId) ?? Effect.void).pipe(
            Effect.andThen(orchestrator.getThreadShell(threadId)),
          ),
      }),
    ),
  );

/** The process runner, each of whose runs goes through `hooks.around` when set. */
const hookedProcessRunner = (hooks: World["processes"]) =>
  Layer.effect(
    ProcessRunner.ProcessRunner,
    Effect.map(ProcessRunner.make(), (runner) =>
      ProcessRunner.ProcessRunner.of({
        run: (input) =>
          Effect.suspend(() => hooks.around?.(input, runner.run) ?? runner.run(input)),
      }),
    ),
  );

/** A comment posted through Work, as the Work service received it. */
export interface CommentCall {
  readonly actor: WorkManagement.WorkActor;
  readonly input: WorkCommentInput;
}

/** The pull request the fake PR service opens for a world's first branch. */
export const fakePullRequest = { number: 7, url: "https://github.com/acme/alpha/pull/7" };

interface HostedPullRequest {
  readonly number: number;
  readonly url: string;
  title: string;
  body: string;
  state: PullRequestState;
  /** The bare repository its branch was pushed to. */
  origin?: string;
  /** The commit its merge made on the base, when the host merges into its origin. */
  mergeCommitSha?: string;
}

type HostedMergeability = "mergeable" | "conflicting" | "unknown";

/**
 * The fake host's pull requests, one per branch as a real host's are: the first is
 * `fakePullRequest` and each later branch takes the next number. Saved as `create_pr` sent them.
 */
const hostedPullRequests = () => {
  const byBranch = new Map<string, HostedPullRequest>();
  /** Every pull request the host ever held, a replaced one included. */
  const everyOne: Array<readonly [string, HostedPullRequest]> = [];
  let numbered = 0;
  const merges: Array<{ readonly number: number; readonly expectedHeadSha?: string }> = [];
  /** How the fake host answers the next merges, one each, before merging as it would. */
  const mergeAnswers: Array<Effect.Effect<void, PullRequestService.PullRequestError>> = [];
  /** Whether the host would merge each pull request, by number; `unknown` until set. */
  const mergeability = new Map<number, HostedMergeability>();
  return {
    merges,
    mergeAnswers,
    mergeabilityOf: (number: number) => mergeability.get(number) ?? "unknown",
    /** Takes a merge in without merging, as a merge queue does; the pull request stays open. */
    queuesMerges: false,
    /**
     * How a merge lands on its origin's `main`, when set: one new commit (`squash`) or a merge
     * commit of the branch (`merge`). Unset, a merge changes no repository.
     */
    mergesInto: undefined as "squash" | "merge" | undefined,
    /** The branch's pull request in `repository`, the project's own (`alpha`) by default. */
    of: (branch: string, repository = "alpha") => {
      const key = `${repository}\0${branch}`;
      const known = byBranch.get(key);
      // As a host does, a branch whose pull request closed gets a new one.
      if (known !== undefined && known.state !== "closed") return known;
      const number = fakePullRequest.number + numbered;
      numbered += 1;
      const hosted: HostedPullRequest = {
        number,
        url: `https://github.com/acme/${repository}/pull/${number}`,
        title: "",
        body: "",
        state: "open",
      };
      byBranch.set(key, hosted);
      everyOne.push([key, hosted]);
      return hosted;
    },
    byNumber: (number: number) =>
      everyOne
        .map(([key, hosted]) => [key.slice(key.indexOf("\0") + 1), hosted] as const)
        .find(([, hosted]) => hosted.number === number),
    /** Those `create_pr` opened: a branch only pushed has none. */
    open: () =>
      [...byBranch]
        .filter(([, { state, title }]) => state === "open" && title !== "")
        .map(([key, { number }]) => ({ headBranch: key.slice(key.indexOf("\0") + 1), number })),
    reword: (number: number, title: string) => {
      for (const [, hosted] of everyOne) {
        if (hosted.number === number) hosted.title = title;
      }
    },
    setState: (number: number, state: PullRequestState) => {
      for (const [, hosted] of everyOne) {
        if (hosted.number === number) hosted.state = state;
      }
    },
    setMergeability: (number: number, value: HostedMergeability) => {
      mergeability.set(number, value);
    },
  };
};
type HostedPullRequests = ReturnType<typeof hostedPullRequests>;

/** No checkout here has a hosted remote, so links fall back to the project's identity. */
const noRepositoryIdentity = Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
  resolve: () => Effect.succeed(null),
});

/** The project's tracked folders as the server reads them: none, as no project tracks any. */
const workspaceFolders = WorkspaceFolders.layer.pipe(Layer.provide(TaskFolderStore.layer));

const projectEnrichment = ProjectEnrichmentService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      noRepositoryIdentity,
      Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
        resolvePath: () => Effect.succeed(null),
        invalidate: () => Effect.void,
      }),
    ),
  ),
);

/** No project here tracks folders, so every worktree is a single checkout. */
const noTaskFolders = Layer.mock(TaskFolders.TaskFolders)({
  plan: () => Effect.succeed(null),
  find: () => Effect.succeed(null),
});

/** A project has no setup script here, and no thread or branch name is generated. */
const noSetupScript = Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
  runForThread: () => Effect.succeed({ status: "no-script" as const }),
});
const noTextGeneration = Layer.mock(TextGeneration.TextGeneration)({});

/** Real worktree creation: the Git workflow over the real git driver and manager. */
const gitWorkflow = GitWorkflow.layer.pipe(
  Layer.provide(VcsDriverRegistry.layer),
  Layer.provide(
    GitManager.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          noTextGeneration,
          noSetupScript,
          ProviderRegistryMock.layer(),
          // Only draft pull request actions reach it, which worktree creation never takes.
          Layer.mock(PullRequestService.PullRequestService)({ pollsChecks: () => false }),
          Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
            resolveLink: () => Effect.undefined,
            // No host provider: the worktree records no branch base with one.
            resolve: ({ cwd }) =>
              Effect.fail(
                new SourceControlProviderError({
                  provider: SourceControlProviderKind.make("unknown"),
                  operation: "detectProvider",
                  cwd,
                  detail: "No source control provider in this test.",
                }),
              ),
          }),
        ),
      ),
    ),
  ),
);

/**
 * Core's task folders as the server builds them, over real Git: for a project folder that holds
 * several repositories (see `withProject`'s `repositories`).
 */
export const realTaskFolders = TaskFolders.layer.pipe(
  Layer.provide(
    Layer.mergeAll(TaskFolderStore.layer, LayoutCommandApprovals.layer, ManagedPolicy.layerTest()),
  ),
  Layer.provide(gitWorkflow),
);

/**
 * The fake PR service: its stacked action records the call with HEAD and branch, pushes to the bare
 * `origin` like `create_pr` (expected commit as upstream, else HEAD) and reports the PR open. With
 * `publishing.throughDriver` it pushes via the driver bound to the checked target: a push elsewhere
 * fails before writing and nothing opens. Worktree removals are recorded, then run by real git.
 */
const fakePullRequests = (
  calls: Array<PullRequestCall>,
  removals: Array<VcsRemoveWorktreeInput>,
  hooks: Array<Effect.Effect<void>>,
  hosted: HostedPullRequests,
  publishing: World["publishing"],
) =>
  Layer.unwrap(
    Effect.map(GitVcsDriver.GitVcsDriver, (git) => {
      const read = (cwd: string, args: ReadonlyArray<string>) =>
        git.execute({ operation: "test.pr", cwd, args, timeoutMs: 30_000 }).pipe(
          Effect.map((result) => result.stdout.trim()),
          Effect.orDie,
        );
      return Layer.mock(GitWorkflow.GitWorkflowService)({
        runStackedAction: (input, options) =>
          Effect.gen(function* () {
            const head = yield* read(input.cwd, ["rev-parse", "HEAD"]);
            const branch = yield* read(input.cwd, ["branch", "--show-current"]);
            calls.push({ input, head, branch });
            for (const hook of hooks.splice(0)) yield* hook;
            const expectedTarget = options?.expectedPushTarget;
            if (publishing.throughDriver === true && expectedTarget !== undefined) {
              yield* git.pushCurrentBranch(input.cwd, null, {
                ...(input.expectedHeadSha === undefined
                  ? {}
                  : { commitSha: input.expectedHeadSha }),
                expectedTarget,
              });
            } else if (input.expectedHeadSha === undefined) {
              yield* read(input.cwd, ["push", "-u", "origin", `HEAD:refs/heads/${branch}`]);
            } else {
              yield* read(input.cwd, [
                "push",
                "origin",
                `${input.expectedHeadSha}:refs/heads/${branch}`,
              ]);
              yield* read(input.cwd, ["branch", "--set-upstream-to", `origin/${branch}`]);
            }
            // A workspace's repositories each push to their own `<name>.git`.
            const origin = (yield* read(input.cwd, ["remote", "get-url", "origin"])).replace(
              /\.git$/,
              "",
            );
            const repository = origin.slice(origin.lastIndexOf("/") + 1);
            const pullRequest = hosted.of(branch, repository === "origin" ? "alpha" : repository);
            pullRequest.origin = `${origin}.git`;
            if (input.action === "create_pr") {
              pullRequest.title = input.prTitle ?? "";
              pullRequest.body = input.prBody ?? "";
            }
            return {
              action: input.action,
              branch: { status: "skipped_not_requested" },
              commit: { status: "skipped_not_requested" },
              push: { status: "pushed", branch, setUpstream: true },
              pr: {
                status: "created",
                number: pullRequest.number,
                url: pullRequest.url,
                baseBranch: "main",
                headBranch: branch,
                ...(input.prTitle === undefined ? {} : { title: input.prTitle }),
              },
              toast: { title: "Created pull request", cta: { kind: "none" } },
            } satisfies GitRunStackedActionResult;
          }),
        removeWorktree: (input) =>
          Effect.sync(() => removals.push(input)).pipe(Effect.andThen(git.removeWorktree(input))),
      });
    }),
  );

/**
 * Lands a merge of `branch` at `head` on the `main` of the bare `origin` as `style` says, as a host
 * does, and returns the commit it made there.
 */
const mergeOnOrigin = (
  git: GitVcsDriver.GitVcsDriver["Service"],
  origin: string,
  head: string,
  style: "squash" | "merge",
) =>
  Effect.gen(function* () {
    const run = (args: ReadonlyArray<string>) =>
      git
        .execute({
          operation: "test.hostMerge",
          cwd: origin,
          // Core runs Git with `safe.bareRepository=explicit`: a bare repository is named.
          args: ["--git-dir", origin, ...args],
          timeoutMs: 30_000,
        })
        .pipe(Effect.map((result) => result.stdout.trim()));
    const base = yield* run(["rev-parse", "refs/heads/main"]);
    const tree = (yield* run(["merge-tree", "--write-tree", base, head])).split("\n")[0]!;
    const commit = yield* run([
      "-c",
      "user.name=Host",
      "-c",
      "user.email=host@example.com",
      "commit-tree",
      tree,
      "-p",
      base,
      ...(style === "merge" ? ["-p", head] : []),
      "-m",
      style === "merge" ? "Merge pull request" : "Squashed pull request",
    ]);
    yield* run(["update-ref", "refs/heads/main", commit, base]);
    return commit;
  }).pipe(Effect.orDie);

/**
 * Merges pull request `number` on the fake host at the head its last merge asked for, landing it
 * on its origin's `main` as `mergesInto` says, as the host does at once or once its queue gets
 * to it.
 */
const landMerge = (
  git: GitVcsDriver.GitVcsDriver["Service"],
  hosted: HostedPullRequests,
  number: number,
) =>
  Effect.gen(function* () {
    const [, saved] =
      hosted.byNumber(number) ?? assert.fail(`The host holds no pull request #${number}.`);
    if (hosted.mergesInto !== undefined && saved.origin !== undefined) {
      saved.mergeCommitSha = yield* mergeOnOrigin(
        git,
        saved.origin,
        hosted.merges.findLast((merge) => merge.number === number)?.expectedHeadSha ??
          assert.fail("A merge with no head."),
        hosted.mergesInto,
      );
    }
    hosted.setState(number, "merged");
  });

/** What the fake host saved of a pull request: what `create_pr` sent, on the branch it holds. */
const fakeSavedPullRequests = (hosted: HostedPullRequests) =>
  Layer.unwrap(
    Effect.map(GitVcsDriver.GitVcsDriver, (git) =>
      Layer.mock(PullRequestService.PullRequestService)({
        pollsChecks: () => false,
        invalidate: () => Effect.void,
        servesProject: () => Effect.succeed(true),
        list: () =>
          Effect.sync(
            () =>
              ({
                entries: hosted.open().map(({ headBranch, number }) => ({
                  number,
                  title: "",
                  url: "",
                  headBranch,
                  baseBranch: "main",
                })),
                errors: [],
                truncated: false,
                providers: [{ configured: true }],
              }) as unknown as PullRequestListResult,
          ),
        // Only the list of a workspace's other pull requests rewrites a body.
        update: ({ number, body }) =>
          Effect.sync(() => {
            const [, saved] =
              hosted.byNumber(number) ?? assert.fail(`The host holds no pull request #${number}.`);
            if (body !== undefined) saved.body = body;
          }),
        runAction: ({ action, number, expectedHeadSha }) =>
          Effect.suspend(() => {
            if (action !== "merge") return assert.fail(`The fake host takes no ${action}.`);
            hosted.merges.push({
              number,
              ...(expectedHeadSha === undefined ? {} : { expectedHeadSha }),
            });
            return (hosted.mergeAnswers.shift() ?? Effect.void).pipe(
              Effect.andThen(
                Effect.gen(function* () {
                  if (!hosted.queuesMerges) yield* landMerge(git, hosted, number);
                  return undefined;
                }),
              ),
            );
          }),
        detail: ({ number }) =>
          Effect.suspend(() => {
            const [headBranch, saved] =
              hosted.byNumber(number) ?? assert.fail(`The host holds no pull request #${number}.`);
            const merged = hosted.merges.findLast(
              (merge) => merge.number === number,
            )?.expectedHeadSha;
            return Effect.succeed({
              title: saved.title,
              body: saved.body,
              headBranch,
              baseBranch: "main",
              state: saved.state,
              ...(saved.state === "merged" && merged !== undefined ? { headSha: merged } : {}),
              ...(saved.mergeCommitSha === undefined
                ? {}
                : { mergeCommitSha: saved.mergeCommitSha }),
              mergeability: hosted.mergeabilityOf(number),
            } as unknown as PullRequestDetail);
          }),
      }),
    ),
  );

/**
 * The registry the server builds, on its real host, with GitHub's real provider: it reads the
 * checkout for what its pull request would target. Its API is reachable by no test, since pull
 * requests go through the fake PR service, and a remote it does not host has no provider.
 */
const sourceControlRegistry = (environment: World["hostEnvironment"]) =>
  Layer.effect(
    SourceControlProviderRegistry.SourceControlProviderRegistry,
    Effect.gen(function* () {
      const github = yield* GitHubDriver.driver.make;
      return yield* SourceControlProviderRegistry.makeWithProviders([
        {
          kind: GitHubDriver.driver.kind,
          provider: github.sourceControl,
          discovery: github.discovery,
        },
      ]);
    }),
  ).pipe(
    Layer.provide(ServerSourceControlHost.layer),
    Layer.provide(VcsDriverRegistry.layer),
    Layer.provide(SourceControlRateLimit.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.sync(HostProcess.Environment, () => ({ ...environment }))),
  );

const projectService = ProjectService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(projectEnrichment, WorkspacePaths.layer, LegacyV1ThreadImporter.layer),
  ),
);

/**
 * The project setup script each launch starts in its workspace: none, or what
 * `hooks.runForThread` does when set.
 */
const hookedSetupScripts = (hooks: World["setupScripts"]) =>
  Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
    runForThread: (input) =>
      Effect.suspend(
        () => hooks.runForThread?.(input) ?? Effect.succeed({ status: "no-script" as const }),
      ),
  });

/**
 * Thread launches as the server runs them, with no terminals, clones or Scratch folders, and core's
 * real task folders when `taskFolders` is set.
 */
const threadLaunch = (setupScripts: World["setupScripts"], taskFolders = false) =>
  ThreadLaunch.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        WorktreeSetupTracker.layer,
        Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({ get: () => Effect.succeed(null) }),
        Layer.mock(TerminalManager.TerminalManager)({ close: () => Effect.void }),
        // No project here is the Scratch project, so no thread gets a folder of its own.
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/nowhere",
          folderForThread: () => Effect.succeedNone,
          isScratchProject: () => Effect.succeed(false),
        }),
        // Every project here is a Git repository.
        Layer.mock(CheckpointStore.CheckpointStore)({
          isGitRepository: () => Effect.succeed(true),
        }),
        taskFolders ? realTaskFolders : noTaskFolders,
        gitWorkflow,
        hookedSetupScripts(setupScripts),
        noTextGeneration,
        ProviderRegistryMock.layer(),
      ),
    ),
  );

/** A fake host for a Work source that reads over HTTP with a stored token, as Sentry's does. */
export interface WorkHost {
  readonly http: HttpClient.HttpClient;
  readonly token: string;
}

const tokenBytes = new TextEncoder();

/**
 * Work as the server builds it, with real source adapters, an optional fake GitHub host and an
 * optional fake host for the sources that keep a token.
 */
const work = (githubApi: Partial<WorkManagement.WorkGitHubApi["Service"]> = {}, host?: WorkHost) =>
  WorkManagement.WorkService.layer.pipe(
    Layer.provide(WorkManagement.layerAdapters),
    Layer.provideMerge(WorkManagement.layerPersistence),
    Layer.provide(Layer.mock(WorkManagement.WorkGitHubApi)(githubApi)),
    Layer.provide(SourceControlRateLimit.layer),
    Layer.provide(
      host === undefined ? FetchHttpClient.layer : Layer.succeed(HttpClient.HttpClient, host.http),
    ),
    Layer.provide(
      Layer.mock(ServerSecretStore.ServerSecretStore)(
        // Markdown sources hold no credential.
        host === undefined
          ? {}
          : {
              get: () => Effect.succeedSome(tokenBytes.encode(host.token)),
              set: () => Effect.void,
            },
      ),
    ),
  );

type WorkServiceShape = WorkManagement.WorkService.WorkService["Service"];

/** `work`, recording each comment before Work posts it, then wrapped by `wrap`. */
const recordingWork = (
  calls: Array<CommentCall>,
  wrap: (service: WorkServiceShape) => WorkServiceShape,
  githubApi: Partial<WorkManagement.WorkGitHubApi["Service"]> | undefined,
  host: WorkHost | undefined,
) =>
  Layer.effect(
    WorkManagement.WorkService.WorkService,
    Effect.map(WorkManagement.WorkService.WorkService, (service) =>
      WorkManagement.WorkService.WorkService.of(
        wrap({
          ...service,
          addComment: (actor, input) =>
            Effect.sync(() => calls.push({ actor, input })).pipe(
              Effect.andThen(service.addComment(actor, input)),
            ),
        }),
      ),
    ),
  ).pipe(Layer.provideMerge(work(githubApi, host)));

/**
 * Factory's reactor over the event sink the orchestrator commits through. `Factory.workerLayer`
 * cannot be used here: it brings the server runtime's own sink, which never sees the replay
 * harness's commits. The automatic starts' boot pass and Work debounce are not started, so a live
 * clock never starts an item mid-test; their signals still run (see `drainFactory`).
 */
const factoryReactor = Layer.effectDiscard(
  Effect.flatMap(FactoryReactor.FactoryReactor, (reactor) => reactor.start),
).pipe(
  Layer.provideMerge(FactoryReactor.layer),
  Layer.provide(Layer.succeed(ServerActivation.ServerActivation, Effect.void)),
);

/** Factory down between boots: no reactor runs, and draining one is a mistake in the test. */
const downReactor: typeof factoryReactor = Layer.succeed(
  FactoryReactor.FactoryReactor,
  FactoryReactor.FactoryReactor.of({
    start: Effect.die("Factory's reactor starts only inside world.boot."),
    drain: Effect.die("Factory's reactor runs only inside world.boot."),
  }),
);

/**
 * The fake provider's instance as the instance registry holds it. The runtime policy and Factory
 * read only its advertised runtime modes; none advertised means it runs any mode it is given.
 */
const providerInstances = (
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
  hostPolicy: HostPolicy | undefined,
) => {
  // A test stub: only the snapshot's runtime modes and what its host says of them are ever read.
  const snapshot = Effect.sync(
    () =>
      ({
        instanceId,
        driver,
        supportedRuntimeModes,
        ...(hostPolicy === undefined ? {} : { runtimeModeRestrictions: hostPolicy.restrictions }),
      }) as ServerProvider,
  );
  const instance = {
    instanceId,
    snapshot: { getSnapshot: snapshot },
  } as unknown as ProviderInstance;
  return Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
    getInstance: (id) => Effect.succeed(id === instanceId ? instance : undefined),
  });
};

/** What the provider's host says of its modes, which a test can change as it runs. */
export interface HostPolicy {
  restrictions: ReadonlyArray<ServerProviderRuntimeModeRestriction>;
}

/** The registry clients and a launch read, saying what the provider's host says now. */
const withHostPolicy =
  (hostPolicy: HostPolicy): ProviderRegistryWrapper =>
  (service) => ({
    ...service,
    getProviders: service.getProviders.pipe(
      Effect.map((providers) => {
        const said = { instanceId, driver, runtimeModeRestrictions: hostPolicy.restrictions };
        return providers.some((provider) => provider.instanceId === instanceId)
          ? providers.map((provider) =>
              provider.instanceId === instanceId ? { ...provider, ...said } : provider,
            )
          : [...providers, { models: [], ...said } as unknown as ServerProvider];
      }),
    ),
  });

/** What the server's layers are built from. */
interface ServerInput {
  readonly provider: FakeProvider;
  readonly supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined;
  readonly hostPolicy: HostPolicy | undefined;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly pullRequestCalls: Array<PullRequestCall>;
  readonly worktreeRemovals: Array<VcsRemoveWorktreeInput>;
  readonly hostedPullRequests: HostedPullRequests;
  readonly publishHooks: Array<Effect.Effect<void>>;
  readonly publishing: World["publishing"];
  readonly gitProcesses: World["gitProcesses"];
  readonly factoryDispatch: World["factoryDispatch"];
  readonly processes: World["processes"];
  readonly setupScripts: World["setupScripts"];
  readonly commentCalls: Array<CommentCall>;
  readonly wrapWork: (service: WorkServiceShape) => WorkServiceShape;
  readonly reviewEvidence?: PullRequestReviewEvidenceSource | undefined;
  readonly closeOutChecks?: number | undefined;
  readonly githubApi: Partial<WorkManagement.WorkGitHubApi["Service"]> | undefined;
  readonly workHost: WorkHost | undefined;
  readonly wrapProviders: ProviderRegistryWrapper | undefined;
  readonly manualReactor: boolean;
  readonly admission: typeof Factory.FactoryAdmission.FactoryAdmission.Service | undefined;
  readonly handoff: HandoffOption | undefined;
  readonly assistantThreads: ThreadServiceWrapper | undefined;
  readonly assistantFactory: FactoryPortWrapper | undefined;
  readonly automaticTurnGate: boolean;
  readonly gateConsults: GateConsults | undefined;
  readonly projectPlan: ProjectPlan | undefined;
  /** Core's real task folders, for core's launches and Factory alike, in place of none. */
  readonly taskFolders: boolean;
  readonly hostEnvironment: World["hostEnvironment"];
  readonly root: string;
  readonly t3Home: string;
  /** The T3 home's managed worktrees folder, where Factory's worktrees live. */
  readonly worktreesDir: string;
  /** The harness's one database, already built: every build of the server shares it. */
  readonly database: Layer.Layer<Layer.Success<typeof SqlitePersistence.layerMemory>>;
}

/** What core's task folders plan for the project at `root`. */
type ProjectPlan = (root: string, projectId: ProjectId) => TaskFolders.TaskFolderPlan | null;

/**
 * The plan of a plain project folder at `root` holding `names`, each a repository, as core
 * reads one.
 */
export const plainFolderPlan =
  (names: ReadonlyArray<string>): ProjectPlan =>
  (root, projectId) => {
    const repositories = names.map((name) => ({ name, path: `${root}/${name}` }));
    return {
      projectId,
      projectRoot: root,
      projectIsRepository: false,
      anchor: root,
      repositories,
      trackedRepositories: repositories.map(({ path }) => path),
      laysOutFolder: false,
    };
  };

/** Takes Factory's gate and installs it nowhere: core's producers keep the default inline gate. */
const inertGateInstaller = Layer.succeed(
  AutomaticTurnGate.AutomaticTurnGateInstaller,
  AutomaticTurnGate.AutomaticTurnGateInstaller.of({ install: () => Effect.void }),
);

/** Told how each consult of the gate ended, undecided ones included; see `withProject`. */
type GateConsults = (
  turn: AutomaticTurnGate.AutomaticTurn,
  exit: Exit.Exit<unknown, unknown>,
) => Effect.Effect<void>;

/** The installable gate, with what Factory installs into it reporting each consult's end. */
const observedGate = (observe: GateConsults) =>
  Layer.effect(
    AutomaticTurnGate.AutomaticTurnGateInstaller,
    Effect.map(AutomaticTurnGate.AutomaticTurnGateInstaller, (inner) =>
      AutomaticTurnGate.AutomaticTurnGateInstaller.of({
        install: (gate) =>
          inner.install(
            AutomaticTurnGate.AutomaticTurnGate.of({
              admit: (turn, dispatch) =>
                gate.admit(turn, dispatch).pipe(Effect.onExit((exit) => observe(turn, exit))),
              hand: (turn, dispatch, options) =>
                gate
                  .hand(turn, dispatch, options)
                  .pipe(Effect.onExit((exit) => observe(turn, exit))),
            }),
          ),
      }),
    ),
  ).pipe(Layer.provideMerge(AutomaticTurnGate.layerInstallable));

/**
 * With `on`, the server's one installable automatic turn gate beneath its runtime, so core's
 * producers (restart continuations, native wakes, delegated completions) consult Factory's gate,
 * plus the continuation request queue the adapters and worker share. Otherwise Factory installs
 * its gate nowhere and those producers run ungated.
 */
const automaticTurnGate = (
  on: boolean,
  consults: GateConsults | undefined,
): Layer.Layer<AutomaticTurnGate.AutomaticTurnGateInstaller> =>
  on
    ? Layer.merge(
        consults === undefined ? AutomaticTurnGate.layerInstallable : observedGate(consults),
        ProviderContinuationRequests.layer,
      )
    : inertGateInstaller;

/**
 * The driver with every new worktree's index refreshed before it is returned. A test commits as
 * the author as soon as the launch returns, and core otherwise swaps a refreshed index in about a
 * second later under index.lock, which fails a Git command that starts in that moment.
 */
const refreshingIndexBeforeReturning = Layer.effect(
  GitVcsDriver.GitVcsDriver,
  Effect.map(GitVcsDriver.GitVcsDriver, (driver) => ({
    ...driver,
    createWorktree: (worktree, options) =>
      driver.createWorktree(worktree, { ...options, refreshIndexBeforeReturning: true }),
  })),
);

/**
 * The server's orchestration stack around the fake provider, on the harness's database, with the
 * project root and T3 home in temp folders: everything Factory runs on. Turns run under the
 * server's runtime policy, which runs a mode the provider does not advertise as one it does.
 * Effects run only when the test drains the worker.
 */
const coreLayer = (input: ServerInput) => {
  const { database } = input;
  const serverConfig = ServerConfig.layerTest(input.root, input.t3Home);
  const runtimePolicy = RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(RepositorySet.layerDefault),
    Layer.provide(workspaceFolders),
    // No project here tracks folders or is in a task folder, so nothing reaches Git.
    Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
    Layer.provide(providerInstances(input.supportedRuntimeModes, input.hostPolicy)),
    Layer.provide(AgentSourceControlEnvironment.layerNone),
    Layer.provide(ProjectStore.layer),
    Layer.provide(database),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(serverConfig),
    Layer.provide(NodeServices.layer),
    // The database is the harness's own, already built, so it never fails this build.
    Layer.orDie,
  );
  const orchestration = ProviderReplayHarness.layerWithRegistry(
    { name: "factory-delivery" },
    ProviderAdapterRegistry.layerSingle(input.provider.adapter),
    {
      databaseLayer: database,
      runEffectWorker: false,
      runtimePolicyLayer: runtimePolicy,
      // Factory's worktrees and the services core restores one with, as the server does, so a turn
      // sent on a delivery's thread after Factory removed its worktree finds it recreated.
      worktreesDir: input.worktreesDir,
      turnStartWorkspace: Layer.mergeAll(
        BackgroundCompactionService.layer,
        projectService,
        gitWorkflow,
        noTaskFolders,
        hookedSetupScripts(input.setupScripts),
      ).pipe(Layer.orDie),
    },
  );
  return recordingWork(input.commentCalls, input.wrapWork, input.githubApi, input.workHost).pipe(
    Layer.provideMerge(threadLaunch(input.setupScripts, input.taskFolders)),
    Layer.provideMerge(projectService),
    Layer.provideMerge(ThreadManagement.layer),
    Layer.provideMerge(orchestration),
    Layer.provideMerge(sourceControlRegistry(input.hostEnvironment)),
    Layer.provideMerge(Layer.merge(workspaceFolders, noRepositoryIdentity)),
    Layer.provideMerge(
      Layer.mergeAll(
        ProjectStore.layer,
        ProjectionStore.layer,
        CommandReceiptStore.layer,
        IdAllocator.layer,
        hookedProcessRunner(input.processes),
        refreshingIndexBeforeReturning.pipe(
          Layer.provide(
            GitVcsDriver.layer.pipe(
              Layer.provide(
                spawningThrough(
                  (command) => input.gitProcesses.before?.(command) ?? Effect.succeed(command),
                ),
              ),
            ),
          ),
        ),
        // The thread launches' own, which Factory follows a launch without a run on.
        WorktreeSetupTracker.layer,
      ),
    ),
    Layer.provideMerge(database),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(FeatureFlags.layerTest()),
    Layer.provideMerge(serverConfig),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(DocumentText.layer.pipe(Layer.provide(NodeServices.layer))),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(automaticTurnGate(input.automaticTurnGate, input.gateConsults)),
  );
};

/** How a world runs the project assistant's admission beneath Factory; see `withProject`. */
export interface HandoffOption {
  /** Where the admission path stops for the test, provided beneath the admission service. */
  readonly probe?: typeof HandoffAdmission.HandoffAdmissionProbe.Service;
  /** Wraps the one admission instance everything uses, to see what it decided. */
  readonly admission?: (
    service: HandoffAdmission.HandoffAdmission["Service"],
  ) => HandoffAdmission.HandoffAdmission["Service"];
}

/** The admission service with the probe and the wrapper given, one instance per build. */
const admissionOf = (input: ServerInput) => {
  const built = HandoffAdmission.layerLive.pipe(
    Layer.provide(
      input.handoff?.probe === undefined
        ? Layer.empty
        : Layer.succeed(HandoffAdmission.HandoffAdmissionProbe, input.handoff.probe),
    ),
  );
  const wrap = input.handoff?.admission;
  return wrap === undefined
    ? built
    : Layer.effect(
        HandoffAdmission.HandoffAdmission,
        Effect.map(HandoffAdmission.HandoffAdmission, wrap),
      ).pipe(Layer.provide(built));
};

/**
 * The project assistant's admission of the roots it manages, its Work port, and the bridge's
 * admission port and turn redelivery, as the server composes them beneath Factory, with the probe
 * given. Built in Factory's scope, so a rebuild is a new admission instance as a new process's.
 */
const handoffLayer = (input: ServerInput) =>
  AssistantHandoff.layerAdmission.pipe(
    Layer.provide(DelegatedTaskQuestionReactor.layer),
    Layer.provideMerge(AssistantHandoff.layerBackend),
    Layer.provideMerge(admissionOf(input)),
  );

/**
 * Factory and its reactor over the core services, opening pull requests through the fake PR
 * service, with the admission port given: the assistant's, through `handoff`, with the handoff
 * option; Factory's default otherwise.
 */
const factoryLayer = (input: ServerInput, handoff: ReturnType<typeof handoffLayer>) =>
  (input.manualReactor ? downReactor : factoryReactor).pipe(
    Layer.provideMerge(
      Factory.layerLive.pipe(
        Layer.provide(
          input.taskFolders
            ? realTaskFolders
            : input.projectPlan === undefined
              ? Layer.empty
              : Layer.mock(TaskFolders.TaskFolders)({
                  plan: ({ projectId }) =>
                    Effect.sync(() => input.projectPlan!(input.root, projectId)),
                }),
        ),
        Layer.provide(
          Layer.succeed(
            PullRequestReviewEvidence,
            input.reviewEvidence ?? (() => Effect.succeed(null)),
          ),
        ),
        Layer.provide(
          Layer.succeed(FactoryCloseOutPatience, {
            interval: 0,
            checks: input.closeOutChecks ?? 0,
          }),
        ),
      ),
    ),
    Layer.provide(factoryOrchestrator(input.factoryDispatch)),
    Layer.provide(factoryThreads(input.factoryDispatch)),
    Layer.provide(
      fakePullRequests(
        input.pullRequestCalls,
        input.worktreeRemovals,
        input.publishHooks,
        input.hostedPullRequests,
        input.publishing,
      ),
    ),
    Layer.provide(fakeSavedPullRequests(input.hostedPullRequests)),
    Layer.provide(
      input.wrapProviders === undefined && input.hostPolicy === undefined
        ? ProviderRegistryMock.layer(input.providers)
        : Layer.effect(
            ProviderRegistry.ProviderRegistry,
            Effect.map(ProviderRegistry.ProviderRegistry, (service) => {
              const said =
                input.hostPolicy === undefined
                  ? service
                  : withHostPolicy(input.hostPolicy)(service);
              return input.wrapProviders === undefined ? said : input.wrapProviders(said);
            }),
          ).pipe(Layer.provide(ProviderRegistryMock.layer(input.providers))),
    ),
    Layer.provide(providerInstances(input.supportedRuntimeModes, input.hostPolicy)),
    Layer.provide(
      input.handoff !== undefined
        ? handoff
        : input.admission === undefined
          ? Layer.empty
          : Layer.succeed(Factory.FactoryAdmission.FactoryAdmission, input.admission),
    ),
  );

type ProviderRegistryWrapper = (
  service: ProviderRegistry.ProviderRegistry["Service"],
) => ProviderRegistry.ProviderRegistry["Service"];

/** Wraps the thread service the project assistant alone sees; see `withProject`. */
type ThreadServiceWrapper = (
  service: ThreadManagement.ThreadManagementService["Service"],
) => ThreadManagement.ThreadManagementService["Service"];

/** Wraps the Factory port the project assistant starts and controls deliveries through. */
type FactoryPortWrapper = (
  service: typeof HandoffBackend.HandoffFactory.Service,
) => typeof HandoffBackend.HandoffFactory.Service;

/**
 * The project assistant and Work capture over the bridge's ports and the one admission instance, as
 * the server composes them, optionally wrapped by `assistantThreads` and `assistantFactory`. Rebuilt
 * with Factory, so a rebuild is a new instance as in a new process. No tick runs: a test drives the
 * assistant's services itself.
 */
const assistantLayer = (input: ServerInput, handoff: ReturnType<typeof handoffLayer>) =>
  ProjectAssistant.layerLive.pipe(
    Layer.provide(AssistantHandoff.layerBackend),
    Layer.provide(
      input.assistantFactory === undefined
        ? AssistantHandoff.layerFactory
        : Layer.effect(
            HandoffBackend.HandoffFactory,
            Effect.map(HandoffBackend.HandoffFactory, input.assistantFactory),
          ).pipe(Layer.provideMerge(AssistantHandoff.layerFactory)),
    ),
    Layer.provide(handoff),
    Layer.provide(
      input.assistantThreads === undefined
        ? Layer.empty
        : Layer.effect(
            ThreadManagement.ThreadManagementService,
            Effect.map(ThreadManagement.ThreadManagementService, input.assistantThreads),
          ),
    ),
  );

/**
 * Core's startup recovery, in the order the server runs it before anything else (see
 * `serverRuntimeStartup`): the provider runtime's recovery, then the orchestrator's delegated
 * tasks.
 */
const recoverCore = Effect.gen(function* () {
  const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
  yield* recovery.recover;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.recoverDelegatedTasks;
}).pipe(
  Effect.provide(ProviderRuntimeRecoveryService.layer.pipe(Layer.provide(EffectOutbox.layer))),
  Effect.orDie,
);

/**
 * The server on the harness's database: core, and Factory with the assistant, each in its own scope
 * under `parent`. `restart` closes Factory's (with `orchestration`, core's too) and rebuilds them
 * over the same database like a new process, dropping all in-memory state. A rebuilt core runs its
 * startup recovery before Factory is built over it.
 */
const makeServer = (input: ServerInput, parent: Scope.Scope) =>
  Effect.gen(function* () {
    const build = <ROut, E, RIn>(layer: Layer.Layer<ROut, E, RIn>) =>
      Effect.gen(function* () {
        const scope = yield* Scope.fork(parent, "sequential");
        const context = yield* Layer.buildWithMemoMap(layer, Layer.makeMemoMapUnsafe(), scope);
        return { scope, context };
      });
    // One layer object, so each build shares one admission instance between Factory's port, the
    // assistant and the test.
    const handoff = handoffLayer(input);
    const factoryServices = factoryLayer(input, handoff);
    const buildFactory = (core: Context.Context<Layer.Success<ReturnType<typeof coreLayer>>>) =>
      build(
        Layer.mergeAll(
          factoryServices,
          assistantLayer(input, handoff).pipe(Layer.provide(factoryServices)),
          handoff,
        ).pipe(Layer.provide(Layer.succeedContext(core))),
      );
    let core = yield* build(coreLayer(input));
    let factory = yield* buildFactory(core.context);
    return {
      context: () => Context.merge(core.context, factory.context),
      restart: (orchestration: boolean) =>
        Effect.gen(function* () {
          yield* Scope.close(factory.scope, Exit.void);
          if (orchestration) {
            yield* Scope.close(core.scope, Exit.void);
            core = yield* build(coreLayer(input));
            yield* recoverCore.pipe(Effect.provideContext(core.context));
          }
          factory = yield* buildFactory(core.context);
        }).pipe(Effect.orDie),
    };
  });

export { git };

const decodeSettings = Schema.decodeUnknownSync(FactoryProjectSettings);

const delivery = (deliveryId: FactoryDeliveryId) =>
  Effect.flatMap(Factory.FactoryService.FactoryService, (service) => service.get(deliveryId)).pipe(
    Effect.map(Option.getOrThrow),
  );

/** Every effect the orchestrator queued, run until none is left. */
export const drainOrchestration = Effect.flatMap(
  EffectWorker.OrchestrationEffectWorkerV2,
  (worker) => worker.drain(),
);
/**
 * Every thread event the reactor has to hand on, then every Factory effect that followed, then
 * the automatic starts those signalled and the effects of what they started.
 */
export const drainFactory = Effect.gen(function* () {
  yield* Effect.flatMap(FactoryReactor.FactoryReactor, (reactor) => reactor.drain);
  yield* Effect.flatMap(Factory.FactoryWorker.FactoryWorker, (worker) => worker.drain);
  yield* Effect.flatMap(FactoryStartSignals.FactoryStartSignals, (signals) => signals.drain);
  yield* Effect.flatMap(Factory.FactoryWorker.FactoryWorker, (worker) => worker.drain);
});

export const ended: ReadonlyArray<OrchestrationV2RunStatus> = [
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
];

/**
 * The first of `statuses` the event log records for the run, read from the start of the log and
 * awaited when it is not there yet. Callers include the ended statuses, so a run that ends some
 * other way fails the test at once instead of leaving it waiting.
 */
export const runReached = (runId: RunId, statuses: ReadonlyArray<OrchestrationV2RunStatus>) =>
  Effect.flatMap(EventSink.EventSinkV2, (sink) =>
    sink.stream().pipe(
      Stream.map(({ event }) =>
        (event.type === "run.created" || event.type === "run.updated") && event.payload.id === runId
          ? event.payload.status
          : null,
      ),
      Stream.filter(
        (status): status is OrchestrationV2RunStatus =>
          status !== null && statuses.includes(status),
      ),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    ),
  );

export const threadProjection = (threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.getThreadProjection(threadId),
  );

/** What a test body runs with: the server layers and the platform. */
export type Services =
  | Layer.Success<ReturnType<typeof coreLayer>>
  | Layer.Success<ReturnType<typeof factoryLayer>>
  | Layer.Success<ReturnType<typeof assistantLayer>>
  | Layer.Success<ReturnType<typeof handoffLayer>>
  | NodeServices.NodeServices;

/** A started delivery whose first thread's (the author's, or a parent's planner's) turn runs. */
interface StartedAuthor {
  readonly deliveryId: FactoryDeliveryId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly worktreePath: string;
}

export interface World {
  readonly provider: FakeProvider;
  readonly projectId: ProjectId;
  readonly root: string;
  readonly t3Home: string;
  readonly itemRef: WorkItemRef;
  readonly itemKey: string;
  readonly itemTitle: string;
  /** `git status` of the project root once the item is committed. */
  readonly rootStatus: string;
  /**
   * The server process's environment as its source control providers read it. The core takes it
   * when it builds, so a change takes effect at a `rebuild` with `orchestration`, as at a restart.
   */
  readonly hostEnvironment: Record<string, string>;
  /** Every stacked action the fake PR service ran, in order. */
  readonly pullRequestCalls: ReadonlyArray<PullRequestCall>;
  /** Rewords a pull request on the fake host, as someone could there at any time. */
  /** The body the fake host holds for pull request `number` now. */
  readonly hostedPullRequestBody: (number: number) => string;
  readonly rewordPullRequest: (number: number, title: string) => void;
  /** Merges or closes a pull request on the fake host only, as a merge outside T3 does. */
  readonly setHostedPullRequestState: (number: number, state: PullRequestState) => void;
  /** Merges a pull request whose merge the fake host queued, as its queue gets to it. */
  readonly landQueuedMerge: (
    number: number,
  ) => Effect.Effect<void, never, GitVcsDriver.GitVcsDriver>;
  /** Sets whether the fake host reports a pull request as mergeable, opened yet or not. */
  readonly setHostedMergeability: (number: number, mergeability: HostedMergeability) => void;
  /** The merges the fake host took, in order, with the head each required. */
  readonly hostedMerges: ReadonlyArray<{
    readonly number: number;
    readonly expectedHeadSha?: string;
  }>;
  /**
   * How the fake host answers its next merges, one each and in order; one that succeeds merges
   * as the host would, and one that fails merges nothing it does not do itself.
   */
  readonly hostMergeAnswers: Array<Effect.Effect<void, PullRequestService.PullRequestError>>;
  /** Every worktree removal Factory asked the Git workflow for, in order. */
  readonly worktreeRemovals: ReadonlyArray<VcsRemoveWorktreeInput>;
  /**
   * Effects the fake PR service runs once each, in order, during its next stacked action, while
   * the PR stage awaits its result.
   */
  readonly publishHooks: Array<Effect.Effect<void>>;
  /**
   * How the fake PR service pushes, when set: with `throughDriver`, through the Git driver's own
   * push bound to the target Factory checked, which refuses to push anywhere else.
   */
  readonly publishing: { throughDriver?: boolean | undefined };
  /**
   * Hands each process the server's Git driver starts to `before` first, when set, as
   * `spawningThrough` does: a test can run Git as an older one would.
   */
  readonly gitProcesses: {
    before?:
      | ((command: ChildProcess.StandardCommand) => Effect.Effect<ChildProcess.StandardCommand>)
      | undefined;
  };
  /**
   * Run before each command Factory's services dispatch to the orchestrator (`before`) or
   * through core's thread management (`beforeThreadDispatch`), before each thread shell they read
   * from it (`beforeShell`), and before each interrupt they ask a thread for (`beforeInterrupt`),
   * when set.
   */
  readonly factoryDispatch: {
    before?: ((command: FactoryDispatch) => Effect.Effect<void>) | undefined;
    beforeThreadDispatch?: ((command: FactoryDispatch) => Effect.Effect<void>) | undefined;
    beforeShell?: ((threadId: ThreadId) => Effect.Effect<void>) | undefined;
    beforeInterrupt?: ((input: FactoryInterrupt) => Effect.Effect<void>) | undefined;
  };
  /**
   * Runs each process the server's process runner is asked for, such as a verify or setup
   * command, in its place when set, given the input and the runner's own `run`: a test can hold a
   * command back, change its input or look around once it ended.
   */
  readonly processes: {
    around?:
      | ((
          input: ProcessRunner.ProcessRunInput,
          run: ProcessRunner.ProcessRunner["Service"]["run"],
        ) => ReturnType<ProcessRunner.ProcessRunner["Service"]["run"]>)
      | undefined;
  };
  /**
   * Runs in place of the project setup script a thread launch starts in its workspace, when set;
   * the project has none otherwise.
   */
  readonly setupScripts: {
    runForThread?:
      | ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"]
      | undefined;
  };
  /** Every comment posted through Work, in order; the item's own source holds them too. */
  readonly commentCalls: ReadonlyArray<CommentCall>;
  readonly evidenceDir: (deliveryId: FactoryDeliveryId) => string;
  readonly exists: (path: string) => Effect.Effect<boolean>;
  /** Starts the delivery and returns it once its author's first turn is running. */
  readonly start: Effect.Effect<StartedAuthor, never, Services>;
  /** `start`, with the start's options; a parent returns once its planner's turn is running. */
  readonly startWith: (options: {
    readonly kind?: "single" | "parent";
    readonly runtimeModeCeiling?: RuntimeMode;
  }) => Effect.Effect<StartedAuthor, never, Services>;
  /** Returns a delivery started some other way (an MCP tool) once its author's turn is running. */
  readonly launched: (
    deliveryId: FactoryDeliveryId,
  ) => Effect.Effect<StartedAuthor, never, Services>;
  /**
   * Runs `body` as a server process that boots Factory: a reactor of its own starts, and its boot
   * sweep and what that set off finish first. With `manualReactor`, Factory's reactor runs only
   * inside a boot, so between two boots it is down while core recovery and the effect worker go
   * on; otherwise one reactor runs throughout, and this runs `body` as it is.
   */
  readonly boot: <A, E>(body: Effect.Effect<A, E, Services>) => Effect.Effect<A, E, Services>;
  /**
   * Runs `body` on a server restarted over the same database: Factory's services are rebuilt (with
   * `orchestration`, the core runtime too, running startup recovery first), dropping in-memory
   * state; the reactor runs its boot sweep (with `manualReactor`, inside `world.boot`). The old
   * services are closed, so everything after the restart belongs in `body`.
   */
  readonly rebuild: <A, E>(
    body: Effect.Effect<A, E, Services>,
    options?: { readonly orchestration?: boolean },
  ) => Effect.Effect<A, E, Services>;
  /** A fresh core launch service and tracker, closed before returning to inspect shutdown. */
  readonly launchScope: <A, E>(
    body: Effect.Effect<A, E, Services | Scope.Scope>,
  ) => Effect.Effect<A, E, Services>;
  /**
   * Sends the owner's own turn on the thread, as the web client does, and returns its run once
   * the provider has started it.
   */
  readonly ownerTurn: (threadId: ThreadId, text: string) => Effect.Effect<RunId, never, Services>;
  /**
   * Adds a project of the owner's rooted at `root` and starts a thread on it with no worktree of
   * its own, so its turns run in `root`. Returns the thread and its first run once the provider
   * has started it.
   */
  readonly ownerThreadAt: (
    root: string,
    text: string,
    /** The thread's own id, for a thread only its id tells apart; a minted one when absent. */
    threadId?: ThreadId,
  ) => Effect.Effect<{ readonly threadId: ThreadId; readonly runId: RunId }, never, Services>;
  /**
   * Ends the provider turn of `runId` and waits until orchestration has finished the run and
   * Factory has handled its end, including every effect that followed. Returns the run's status.
   */
  readonly endRun: (
    runId: RunId,
    status: "completed" | "failed" | "cancelled",
  ) => Effect.Effect<OrchestrationV2RunStatus, never, Services>;
}

/**
 * A Git project with a committed Markdown Work item and a project verify command, in a server
 * with the fake provider. The item's file is committed before the delivery starts, so the
 * delivery starts from a clean checkout.
 */
export const withProject = <A, E>(
  verifyCommand: FactoryCommand,
  body: (world: World) => Effect.Effect<A, E, Services>,
  options: {
    readonly limits?: {
      readonly maxFixRounds?: number;
      readonly maxReviewRounds?: number;
      readonly maxFollowThroughRounds?: number;
    };
    /** Who merges the project's pull requests: the owner, as a new project has it, by default. */
    readonly merge?: "owner" | "automatic";
    /** What ended deliveries leave of their branches and worktrees; the defaults when absent. */
    readonly cleanup?: Partial<FactoryCleanupSettings>;
    /** The runtime modes the provider advertises; none, so it runs any, when absent. */
    readonly supportedRuntimeModes?: ReadonlyArray<RuntimeMode>;
    /** What the provider's host says of its modes; absent, as for any adapter but one. */
    readonly hostPolicy?: HostPolicy;
    /** Model options Factory can select for its turns. */
    readonly providers?: ReadonlyArray<ServerProvider>;
    /** The title of the item the project's source holds; the export button by default. */
    readonly itemTitle?: string;
    /** The description of the item the project's source holds; none by default. */
    readonly itemBody?: string;
    /** Wraps the Work service the server runs with, to fail some of its calls. */
    readonly work?: (service: WorkServiceShape) => WorkServiceShape;
    /** What a pull request's checks hand its reviewer; nothing when absent. */
    readonly reviewEvidence?: PullRequestReviewEvidenceSource;
    /** Reads a close-out waits through for a source that closes its own items, without delay. */
    readonly closeOutChecks?: number;
    /**
     * Whether the project's source closes an item when its pull request merges. On here, so a
     * merged delivery's close-out can be followed to its end; false is what a new source has.
     */
    readonly closeOnMerge?: boolean;
    /** Whether the project's source starts an item on launch; false, as a new source has it. */
    readonly autoStart?: boolean;
    /** Whether the fake host queues a merge it is asked for instead of merging at once. */
    readonly queuesMerges?: boolean;
    /** How the fake host lands each merge on its origin's `main`; on none when absent. */
    readonly mergesInto?: "squash" | "merge";
    /** Fake GitHub transport for tests of the real Work GitHub adapter. */
    readonly githubApi?: Partial<WorkManagement.WorkGitHubApi["Service"]>;
    /** Fake host and stored token for tests of a real Work source that reads over HTTP. */
    readonly workHost?: WorkHost;
    /** Wraps the provider registry Factory reads, to act while one of its reads runs. */
    readonly wrapProviders?: ProviderRegistryWrapper;
    /** Factory's reactor runs only inside `world.boot`; see there. */
    readonly manualReactor?: boolean;
    /** The admission port Factory is built with, rebuilds included; its default otherwise. */
    readonly admission?: typeof Factory.FactoryAdmission.FactoryAdmission.Service;
    /**
     * Builds Factory over the project assistant's admission, as the server does (see
     * `handoffLayer`), in place of `admission`.
     */
    readonly handoff?: HandoffOption;
    /**
     * Wraps the thread service the project assistant reads and acts through, leaving every other
     * service's untouched, so a test can hold the assistant's tick inside its lock.
     */
    readonly assistantThreads?: ThreadServiceWrapper;
    /** Wraps the Factory port the project assistant uses, to count or fail its calls. */
    readonly assistantFactory?: FactoryPortWrapper;
    /**
     * Gives core's producers the installable automatic turn gate Factory installs, as the server
     * does (see `automaticTurnGate`); without it they run every automatic turn inline.
     */
    readonly automaticTurnGate?: boolean;
    /** Told how each consult of that gate ended, a decision it could not make included. */
    readonly gateConsults?: GateConsults;
    /** What core's task folders tell Factory of the project; Factory has none when absent. */
    readonly projectPlan?: ProjectPlan;
    /**
     * Makes the project a plain folder of these repositories, each on `main` with a commit and its
     * own bare `origin`, laid out by core's task folders. `bare` ones have no commit, `local` ones
     * no remote, and `beside` ones sit next to the project folder, which tracks them. With
     * `root`, the project folder is a repository too, on `main` with its own `alpha.git` origin.
     */
    readonly repositories?: {
      readonly names: ReadonlyArray<string>;
      readonly root?: boolean;
      readonly beside?: ReadonlyArray<string>;
      readonly bare?: ReadonlyArray<string>;
      readonly local?: ReadonlyArray<string>;
    };
    /** Where top-level items start; the project's checkout by default. */
    readonly topLevelStart?: "default" | "checkout";
  } = {},
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const t3Home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-t3-home-" });
    const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "fd-factory-project-" });
    const root = path.join(parent, "alpha");
    yield* fileSystem.makeDirectory(root);
    const provider = yield* makeFakeProvider;
    const pullRequestCalls: Array<PullRequestCall> = [];
    const hostEnvironment: World["hostEnvironment"] = {};
    const worktreeRemovals: Array<VcsRemoveWorktreeInput> = [];
    const hosted = hostedPullRequests();
    hosted.queuesMerges = options.queuesMerges ?? false;
    hosted.mergesInto = options.mergesInto;
    const publishHooks: Array<Effect.Effect<void>> = [];
    const publishing: World["publishing"] = {};
    const gitProcesses: World["gitProcesses"] = {};
    const factoryDispatch: World["factoryDispatch"] = {};
    const processes: World["processes"] = {};
    const setupScripts: World["setupScripts"] = {};
    const commentCalls: Array<CommentCall> = [];
    const server = yield* makeServer(
      {
        provider,
        supportedRuntimeModes: options.supportedRuntimeModes,
        hostPolicy: options.hostPolicy,
        providers: options.providers,
        pullRequestCalls,
        worktreeRemovals,
        hostedPullRequests: hosted,
        publishHooks,
        publishing,
        gitProcesses,
        factoryDispatch,
        processes,
        setupScripts,
        commentCalls,
        wrapWork: options.work ?? ((service) => service),
        reviewEvidence: options.reviewEvidence,
        closeOutChecks: options.closeOutChecks,
        githubApi: options.githubApi,
        workHost: options.workHost,
        wrapProviders: options.wrapProviders,
        manualReactor: options.manualReactor === true,
        admission: options.admission,
        handoff: options.handoff,
        assistantThreads: options.assistantThreads,
        assistantFactory: options.assistantFactory,
        automaticTurnGate: options.automaticTurnGate === true,
        gateConsults: options.gateConsults,
        projectPlan: options.projectPlan,
        taskFolders: options.repositories !== undefined,
        hostEnvironment,
        root,
        t3Home,
        worktreesDir: path.join(t3Home, "worktrees"),
        // One database for every build of the server, as a T3 home keeps across restarts.
        database: Layer.succeedContext(yield* Layer.build(SqlitePersistence.layerMemory)),
      },
      yield* Effect.scope,
    );

    return yield* Effect.gen(function* () {
      const several = options.repositories;
      // The project folder is a repository of its own, tracking none or `several`.
      const rootIsRepository = several === undefined || several.root === true;
      if (rootIsRepository) {
        // The project's remote: a bare repository the fake PR service pushes to.
        if (several === undefined) {
          yield* git(parent, ["init", "--bare", path.join(parent, "origin.git")]);
        } else {
          yield* git(parent, ["init", "--bare", "-b", "main", path.join(parent, "alpha.git")]);
        }
        const origin = path.join(parent, several === undefined ? "origin.git" : "alpha.git");
        yield* git(root, ["init", "-b", "main"]);
        yield* git(root, ["remote", "add", "origin", origin]);
        yield* fileSystem.writeFileString(path.join(root, "README.md"), "# Alpha\n");
        yield* git(root, ["add", "-A"]);
        yield* git(root, [...identity, "commit", "--no-verify", "-m", "chore: initial commit"]);
      }
      if (several !== undefined) {
        for (const name of [...several.names, ...(several.beside ?? [])]) {
          const repository = several.beside?.includes(name)
            ? path.join(parent, name)
            : path.join(root, name);
          yield* fileSystem.makeDirectory(repository);
          yield* git(repository, ["init", "-b", "main"]);
          if (several.bare?.includes(name) === true) continue;
          yield* fileSystem.writeFileString(path.join(repository, "README.md"), `# ${name}\n`);
          yield* git(repository, ["add", "-A"]);
          yield* git(repository, [
            ...identity,
            "commit",
            "--no-verify",
            "-m",
            "chore: initial commit",
          ]);
          if (several.local?.includes(name) === true) continue;
          const origin = path.join(parent, `${name}.git`);
          yield* git(parent, ["init", "--bare", "-b", "main", origin]);
          yield* git(repository, ["remote", "add", "origin", origin]);
          yield* git(repository, ["push", "--quiet", "origin", "main"]);
        }
      }

      const projects = yield* ProjectService.ProjectService;
      yield* projects.create({
        commandId: CommandId.make("create-project"),
        projectId,
        title: "Alpha",
        workspaceRoot: root,
        ...(options.repositories?.beside === undefined
          ? {}
          : {
              trackedFolders: options.repositories.beside.map((name) => ({
                name,
                path: path.join(parent, name),
              })),
            }),
      });
      const workService = yield* WorkManagement.WorkService.WorkService;
      const source = yield* workService.saveSource(owner, {
        projectId,
        label: "Tasks",
        config: {
          kind: "markdown",
          directory: "tasks",
          autoStart: options.autoStart ?? false,
          closeOnMerge: options.closeOnMerge ?? true,
        },
      });
      const item = yield* workService.createItem(owner, {
        sourceId: source.sourceId,
        title: options.itemTitle ?? "Add the export button",
        ...(options.itemBody === undefined ? {} : { body: options.itemBody }),
      });
      if (rootIsRepository) {
        yield* git(root, ["add", "-A"]);
        yield* git(root, [...identity, "commit", "--no-verify", "-m", "docs: add the export task"]);
      }
      // A project that merges by itself verifies each delivery on its base, which its remote holds;
      // each repository of a workspace pushed its own as it was made.
      if (rootIsRepository && (options.merge === "automatic" || several !== undefined)) {
        yield* git(root, ["push", "--quiet", "origin", "main"]);
      }

      const settings = yield* Factory.FactorySettings.FactorySettings;
      yield* settings.set(
        projectId,
        decodeSettings({
          verifyCommand,
          roles: { author: modelSelection },
          limits: options.limits ?? {},
          // Tests opt in to automatic start, so queued items wait unless one turns it on.
          pipeline: { start: "owner", merge: options.merge ?? "owner" },
          cleanup: options.cleanup ?? {},
          // The task is committed in the checkout only, so deliveries start from it.
          branches: { topLevelStart: options.topLevelStart ?? "checkout" },
        }),
      );

      const launched: World["launched"] = (deliveryId) =>
        Effect.gen(function* () {
          yield* drainFactory;
          const { awaiting, worktreePath } = (yield* delivery(deliveryId)).state;
          assert.strictEqual(awaiting?.type, "run");
          if (awaiting?.type !== "run" || worktreePath === null) {
            return assert.fail("The first launch did not record its run and worktree.");
          }
          // The launch returns once the worktree is recorded; the run starts once preparation
          // releases it.
          assert.strictEqual(yield* runReached(awaiting.runId, ["starting", ...ended]), "starting");
          yield* drainOrchestration;
          return { deliveryId, threadId: awaiting.threadId, runId: awaiting.runId, worktreePath };
        }).pipe(Effect.orDie);
      const startWith: World["startWith"] = (options) =>
        Effect.flatMap(Factory.FactoryService.FactoryService, (service) =>
          service.start({ ...options, itemRef: item.ref }),
        ).pipe(
          Effect.orDie,
          Effect.flatMap(({ deliveryId }) => launched(deliveryId)),
        );

      const endRun: World["endRun"] = (runId, status) =>
        Effect.gen(function* () {
          if (!provider.started.some((candidate) => candidate.runId === runId)) {
            // Core starts a queued run in a reaction once the run ahead of it settles.
            yield* runReached(runId, ["starting", ...ended]);
            yield* drainOrchestration;
          }
          const turn = provider.started.find((candidate) => candidate.runId === runId);
          if (turn === undefined) return assert.fail(`No provider turn started run ${runId}.`);
          yield* provider.endTurn(turn, status);
          // The turn's end settles the run; its checkpoint capture follows as a queued effect.
          const reached = yield* runReached(runId, ended);
          yield* drainOrchestration;
          yield* drainFactory;
          return reached;
        }).pipe(Effect.orDie);

      let ownerTurns = 0;
      const ownerTurn: World["ownerTurn"] = (threadId, text) =>
        Effect.gen(function* () {
          ownerTurns += 1;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const sent = yield* threads.sendToThread({
            projectId,
            commandId: CommandId.make(`owner-turn:${ownerTurns}`),
            threadId,
            messageId: MessageId.make(`owner-turn-message:${ownerTurns}`),
            text,
            attachments: [],
            mode: "queue",
            createdBy: "user",
            creationSource: "web",
          });
          assert.strictEqual(yield* runReached(sent.run.id, ["starting", ...ended]), "starting");
          yield* drainOrchestration;
          return sent.run.id;
        }).pipe(Effect.orDie);

      const ownerThreadAt: World["ownerThreadAt"] = (workspaceRoot, text, threadId) =>
        Effect.gen(function* () {
          ownerTurns += 1;
          const ownerProject = ProjectId.make(`project-owner-${ownerTurns}`);
          yield* (yield* ProjectService.ProjectService).create({
            commandId: CommandId.make(`create-owner-project:${ownerTurns}`),
            projectId: ownerProject,
            title: `Owner ${ownerTurns}`,
            workspaceRoot,
          });
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const messageId = MessageId.make(`owner-launch-message:${ownerTurns}`);
          const launched = yield* launches.launch({
            commandId: CommandId.make(`owner-launch:${ownerTurns}`),
            ...(threadId === undefined ? {} : { threadId }),
            projectId: ownerProject,
            title: "Owner thread",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            initialMessage: { messageId, text, attachments: [] },
            createdBy: "user",
            creationSource: "web",
          });
          const run =
            launched.projection.runs.find((candidate) => candidate.userMessageId === messageId) ??
            assert.fail("The owner's launch started no run.");
          assert.strictEqual(yield* runReached(run.id, ["starting", ...ended]), "starting");
          yield* drainOrchestration;
          return { threadId: launched.threadId, runId: run.id };
        }).pipe(Effect.orDie);

      const boot: World["boot"] = (body) =>
        options.manualReactor !== true
          ? body
          : Effect.gen(function* () {
              const reactor = yield* FactoryReactor.FactoryReactor;
              yield* reactor.start;
              yield* drainFactory;
              return yield* body;
            }).pipe(Effect.provide(FactoryReactor.layer), Effect.scoped);

      const rebuild: World["rebuild"] = (after, rebuildOptions) =>
        server
          .restart(rebuildOptions?.orchestration === true)
          .pipe(
            Effect.andThen(Effect.suspend(() => Effect.provideContext(after, server.context()))),
          );

      const rootStatus = rootIsRepository
        ? yield* git(root, ["status", "--porcelain=v1", "--untracked-files=all"])
        : "";
      return yield* body({
        provider,
        projectId,
        root,
        t3Home,
        itemRef: item.ref,
        itemKey: item.key,
        itemTitle: item.title,
        rootStatus,
        hostEnvironment,
        pullRequestCalls,
        rewordPullRequest: hosted.reword,
        hostedPullRequestBody: (number: number) => hosted.byNumber(number)?.[1].body ?? "",
        setHostedPullRequestState: hosted.setState,
        landQueuedMerge: (number: number) =>
          Effect.flatMap(GitVcsDriver.GitVcsDriver, (git) => landMerge(git, hosted, number)),
        setHostedMergeability: hosted.setMergeability,
        hostedMerges: hosted.merges,
        hostMergeAnswers: hosted.mergeAnswers,
        worktreeRemovals,
        publishHooks,
        publishing,
        gitProcesses,
        factoryDispatch,
        processes,
        setupScripts,
        commentCalls,
        evidenceDir: (deliveryId) => path.join(t3Home, "userdata", "fd-factory", deliveryId),
        exists: (target) => fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false)),
        start: startWith({}),
        startWith,
        launched,
        boot,
        rebuild,
        launchScope: (body) =>
          body.pipe(
            Effect.provide(
              threadLaunch(setupScripts).pipe(
                Layer.provideMerge(WorktreeSetupTracker.layer),
                Layer.orDie,
              ),
              { local: true },
            ),
            Effect.scoped,
          ),
        ownerTurn,
        ownerThreadAt,
        endRun,
      });
    }).pipe(Effect.provideContext(server.context()));
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    // The server starts no new parent; these tests still store one as it was started before.
    Effect.provideService(Factory.FactoryService.ParentStartsForTests, true),
  );

/** Commits `export.ts` with `text` in the worktree, as the author agent would during its turn. */
export const authorCommits = (
  worktreePath: string,
  subject: string,
  text = "export const x = 1;\n",
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.writeFileString(path.join(worktreePath, "export.ts"), text);
    yield* git(worktreePath, ["add", "-A"]);
    yield* git(worktreePath, [...identity, "commit", "--no-verify", "-m", subject]);
  });

export const stateOf = (deliveryId: FactoryDeliveryId) =>
  delivery(deliveryId).pipe(Effect.map((stored: StoredFactoryDelivery) => stored.state));
