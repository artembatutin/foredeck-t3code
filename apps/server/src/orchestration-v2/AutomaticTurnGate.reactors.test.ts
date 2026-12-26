/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; partial layers still die on any method the case did not expect. */
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  TurnItemId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PullRequestDetail, PullRequestComment } from "@t3tools/contracts/pullRequest";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Logger from "effect/Logger";
import * as TestClock from "effect/testing/TestClock";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EventSink from "./EventSink.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";
import { PULL_REQUEST_WATCH_WAKE_LIMIT } from "./pullRequestWatch.ts";
import * as AutomaticTurnGate from "./AutomaticTurnGate.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by lifecycle tests"),
} as ProviderAdapter.ProviderAdapter["Service"];
const watchedPullRequestDetail = (input: {
  readonly projectId: ProjectId;
  readonly number: number;
  readonly at: string;
}): PullRequestDetail => ({
  provider: SourceControlProviderKind.make("github"),
  capabilities: {
    diff: true,
    comment: true,
    actions: [],
    mergeMethods: [],
    search: false,
    checksAlwaysReport: true,
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
  },
  viewerPermissions: {
    actions: [],
    comment: true,
    resolve: true,
    verdicts: [],
    requestReviewers: false,
  },
  projectId: input.projectId,
  projectTitle: "Watch wake",
  workspaceRoot: "/workspace/watch",
  repository: "pingdotgg/t3code",
  number: input.number,
  title: "Watched pull request",
  body: "",
  url: `https://github.com/pingdotgg/t3code/pull/${input.number}`,
  author: { login: "agent-user", name: null, avatarUrl: null },
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  headSha: "abc1234def",
  baseBranch: "main",
  createdAt: input.at,
  updatedAt: input.at,
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [{ name: "lint", status: "failure", description: null, url: null }],
  mergeCapabilities: { merge: true, squash: true, rebase: true },
  viewer: "agent-user",
});

const seedProject = (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultModelSelection: ModelSelection | null;
  readonly createdAt: string;
}) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`seed:${input.projectId}`),
      aggregateKind: "project",
      aggregateId: input.projectId,
      occurredAt: input.createdAt,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        defaultModelSelection: input.defaultModelSelection,
        scripts: [],
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      },
    }),
  );

const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.merge(
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "automatic-turn-reactors" },
    ProviderAdapterRegistry.layerSingle(orchestrationAdapter),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

it.effect.each(
  (["checks", "unreadable", "closed", "comment-limit"] as const).flatMap((wake) =>
    (["deferred", "declined", "error"] as const).map((answer) => [wake, answer] as const),
  ),
)("a %s wake the gate answers with %s changes nothing and is asked again", ([wake, answer]) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const name = `${wake}-${answer}`;
    const threadId = ThreadId.make(`runtime-pull-request-watch-gated-${name}`);
    const projectId = ProjectId.make(`pr-watch-gated-project-${name}`);
    yield* seedProject({
      projectId,
      title: "Watch gated",
      workspaceRoot: "/workspace/watch-gated",
      defaultModelSelection: null,
      createdAt: "2026-10-01T00:00:00.000Z",
    });
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`pr-watch-gated-create-${name}`),
      threadId,
      projectId,
      title: "Watch gated",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    const key = { host: "github.com", repository: "pingdotgg/t3code", number: 21 };
    const url = "https://github.com/pingdotgg/t3code/pull/21";
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`pr-watch-gated-start-${name}`),
      threadId,
      ...key,
      watching: true,
      link: { url, source: "agent" },
    });
    const watchOf = Effect.map(
      orchestrator.getThreadShell(threadId),
      (thread) => thread?.pullRequests?.[0]?.watch,
    );
    if (wake === "comment-limit") {
      // One comment-only wake short of the limit, on the head and failure the host reports.
      const started = (yield* watchOf)!;
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make(`pr-watch-gated-near-limit-${name}`),
        threadId,
        ...key,
        startedAt: started.startedAt,
        watch: {
          ...started,
          headSha: "abc1234def",
          failedChecks: ["lint"],
          wakes: PULL_REQUEST_WATCH_WAKE_LIMIT - 1,
        },
      });
    }
    if (wake === "checks") {
      // A new watch baselines the failure it starts on, so begin from an already read clean head.
      const { awaitingBaseline: _baseline, ...started } = (yield* watchOf)!;
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make(`pr-watch-gated-baselined-${name}`),
        threadId,
        ...key,
        startedAt: started.startedAt,
        watch: { ...started, headSha: "abc1234def" },
      });
    }
    const before = yield* watchOf;
    assert.isDefined(before);

    const detail: PullRequestDetail = {
      ...watchedPullRequestDetail({ projectId, number: key.number, at: "2026-10-02T12:00:00Z" }),
      state: wake === "closed" ? "closed" : "open",
    };
    const remark: PullRequestComment = {
      id: "remark-gated",
      kind: "issue-comment",
      author: { login: "reviewer", name: null, avatarUrl: null },
      body: "Please rename this.",
      createdAt: "2999-01-01T00:00:00.000Z",
      url: null,
      path: null,
      reviewState: null,
    };
    let reads = 0;
    let decision: "deferred" | "declined" | "handled" | "error" | "admit" = answer;
    const consults: Array<AutomaticTurnGate.AutomaticTurn> = [];
    // Watches earlier tests left on share these sweeps; their wakes are left as they are.
    const gate = AutomaticTurnGate.AutomaticTurnGate.of({
      admit: (turn, dispatch) =>
        Effect.gen(function* () {
          if (turn.threadId !== threadId) return AutomaticTurnGate.notNow("deferred");
          consults.push(turn);
          if (decision === "admit") return AutomaticTurnGate.ran(yield* dispatch);
          if (decision === "error") {
            return yield* new AutomaticTurnGate.AutomaticTurnDecisionError({
              kind: turn.kind,
              thread: turn.threadId,
              stage: "read",
              cause: new Error("the manager could not be read"),
            });
          }
          return AutomaticTurnGate.notNow(decision);
        }),
      hand: () => Effect.die("a pull request watch hands no native wake"),
    });
    const commands: Array<string> = [];
    const recording = Orchestrator.OrchestratorV2.of({
      ...orchestrator,
      dispatch: (command) =>
        Effect.sync(() => {
          if ("threadId" in command && command.threadId === threadId) commands.push(command.type);
        }).pipe(Effect.andThen(orchestrator.dispatch(command))),
    });
    const logged: Array<string> = [];
    const capture = Logger.make(({ message }) => {
      const [text, fields] = Array.isArray(message) ? message : [message];
      const about = (fields as { readonly threadId?: unknown } | undefined)?.threadId;
      if (typeof text === "string" && about === threadId) logged.push(text);
    });
    const reactor = yield* PullRequestWatchReactor.makeWithSource({
      detail: (reference) =>
        Effect.suspend(() => {
          if (reference.projectId === projectId) reads += 1;
          return wake === "unreadable" ? Effect.die("host unreachable") : Effect.succeed(detail);
        }),
      activity: () =>
        wake === "unreadable"
          ? Effect.die("host unreachable")
          : Effect.succeed({
              comments: wake === "comment-limit" ? [remark] : [],
              commentCount: wake === "comment-limit" ? 1 : 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
      threadComments: () => Effect.succeed({ comments: [], nextCursor: null, hasMore: false }),
      checks: () => Effect.die("no checks poll in this test"),
      pollsChecks: () => false,
      watchFingerprint: () => Effect.succeed(null),
      invalidate: () => Effect.void,
      changes: () => Effect.succeed(Stream.never),
      withSharedProjectReads: (effect) => effect,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, AgentPullRequestEnds.layer),
      ),
      Effect.provideService(AutomaticTurnGate.AutomaticTurnGate, gate),
      Effect.provideService(Orchestrator.OrchestratorV2, recording),
    );
    const sweep = reactor.sweep.pipe(Effect.provide(Logger.layer([capture])));
    const unchanged = Effect.gen(function* () {
      assert.deepEqual(yield* watchOf, before);
      const records = yield* orchestrator.getThreadRecords(threadId, ["messages", "runs"]);
      assert.deepEqual(records.messages, []);
      assert.deepEqual(records.runs, []);
      assert.notInclude(commands, "thread.pull-request-watch.sync");
      assert.notInclude(logged, "pull request watch ended");
    });

    // An unreadable pull request is given up on only after repeated failed reads.
    const passesToWake = wake === "unreadable" ? 8 : 1;
    for (let pass = 0; pass < passesToWake; pass += 1) yield* sweep;
    assert.lengthOf(consults, 1);
    assert.deepEqual(consults[0], {
      kind: "pull_request_wake",
      threadId,
      messageId: consults[0]!.messageId,
      key: url,
      pullRequest: { ...key, url },
      watchStartedAt: before!.startedAt,
      ending: wake === "checks" ? null : wake,
      changes: wake === "checks" ? ["checks-failed"] : wake === "comment-limit" ? ["remarks"] : [],
    });
    assert.match(consults[0]!.messageId, /^message:pr-watch:/);
    yield* unchanged;

    // Nothing remembers the pass: the next one reads the pull request and asks again.
    const readsBefore = reads;
    yield* sweep;
    assert.equal(reads, readsBefore + 1);
    assert.lengthOf(consults, 2);
    yield* unchanged;
    assert.equal(
      logged.filter((text) => text === "pull request watch wake could not be decided").length,
      answer === "error" ? 2 : 0,
    );

    if (wake === "checks" && answer === "declined") {
      // Handled, the news is recorded as told without a run, so no later pass reports it.
      decision = "handled";
      yield* sweep;
      yield* sweep;
      assert.lengthOf(consults, 3);
      assert.deepEqual((yield* watchOf)?.failedChecks, ["lint"]);
      const records = yield* orchestrator.getThreadRecords(threadId, ["messages", "runs"]);
      assert.deepEqual([records.messages, records.runs], [[], []]);
      return;
    }

    // Admitted, the wake lands under the message it was presented with.
    decision = "admit";
    yield* sweep;
    assert.lengthOf(consults, 3);
    const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
    assert.deepEqual(
      messages.map((message) => message.id),
      [consults[2]!.messageId],
    );
    assert.equal((yield* watchOf) === undefined, wake !== "checks");
    assert.equal(
      logged.filter((text) => text === "pull request watch ended").length,
      wake === "checks" ? 0 : 1,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("presents a due resume to the gate, and disarms it once declined", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const events = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("recovery:gated");
    const projectId = ProjectId.make("recovery:project:gated");
    yield* seedProject({
      projectId,
      title: "Recovery project",
      workspaceRoot: process.cwd(),
      defaultModelSelection: modelSelection,
      createdAt: DateTime.formatIso(yield* DateTime.now),
    });
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("recovery:create:gated"),
      threadId,
      projectId,
      title: "Limited thread",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("recovery:message:gated"),
      threadId,
      messageId: MessageId.make("recovery:message:gated"),
      text: "Work on this.",
      attachments: [],
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "web",
    });
    const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    const now = yield* DateTime.now;
    const resetAt = DateTime.formatIso(DateTime.add(now, { minutes: 1 }));
    yield* events.write({
      commandId: CommandId.make("recovery:failure:gated"),
      events: [
        {
          id: EventId.make("recovery:run:gated"),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: { ...run, status: "failed", completedAt: now },
        },
        {
          id: EventId.make("recovery:error:gated"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make("recovery:error:gated"),
            type: "error",
            threadId,
            runId: run.id,
            nodeId: run.rootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "failed",
            title: "Usage limit reached",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            failure: {
              class: "usage_limit",
              message: "Plan limit reached.",
              code: "usageLimitExceeded",
              retryable: null,
              resetAt,
            },
          },
        },
      ],
    });

    let answer: "deferred" | "declined" = "deferred";
    const consults: Array<AutomaticTurnGate.AutomaticTurn> = [];
    const gate = AutomaticTurnGate.AutomaticTurnGate.of({
      admit: (turn) =>
        Effect.sync(() => {
          // Earlier tests in this layer leave due recoveries on their own threads.
          if (turn.threadId === threadId) consults.push(turn);
          return AutomaticTurnGate.notNow(answer);
        }),
      hand: () => Effect.die("a usage-limit resume hands no native wake"),
    });
    const registered = yield* Deferred.make<Effect.Effect<void>>();
    const layerWorker = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(Scheduler.Scheduler)({
            // Hands the sweep to the test to run, as the scheduler would each tick.
            register: <E, R>(_name: string, runDueWork: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                const context = yield* Effect.context<R>();
                yield* Deferred.succeed(
                  registered,
                  runDueWork.pipe(Effect.provideContext(context), Effect.orDie),
                );
              }),
          }),
          ServerSettings.layerTest({ autoResumeLimitedThreads: true }),
          Layer.succeed(AutomaticTurnGate.AutomaticTurnGate, gate),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const sweep = yield* Deferred.await(registered);
      const current = Effect.map(orchestrator.getThreadProjection(threadId), (projection) => ({
        recovery: projection.thread.limitRecovery,
        runs: projection.runs.length,
      }));

      // Before the reset the sweep arms the recovery, which is no turn and asks nothing.
      yield* sweep;
      const armed = (yield* current).recovery;
      assert.equal(armed?.autoResume, true);
      assert.lengthOf(consults, 0);

      // A deferred resume starts nothing, and the next sweep presents the same one again.
      yield* TestClock.adjust("1 minute");
      yield* sweep;
      yield* sweep;
      const identity = `${threadId}:${run.id}:${Date.parse(resetAt)}:${armed!.requestId}`;
      const resume: AutomaticTurnGate.UsageLimitResumeTurn = {
        kind: "usage_limit_resume",
        threadId,
        messageId: MessageId.make(`limit-resume:${identity}`),
        key: `limit-resume:${identity}`,
        usageLimitContinuationOfRunId: run.id,
      };
      assert.deepEqual(consults, [resume, resume]);
      assert.deepEqual(yield* current, { recovery: armed, runs: 1 });

      // A declined resume disarms the recovery once and is never presented again.
      answer = "declined";
      yield* sweep;
      yield* sweep;
      assert.deepEqual(consults, [resume, resume, resume]);
      assert.deepEqual(yield* current, {
        recovery: {
          runId: run.id,
          resetAt,
          autoResume: false,
          snooze: false,
          requestId: CommandId.make(`limit-disarm:${identity}`),
        },
        runs: 1,
      });

      // The owner arms the same run and reset again: a new recovery, whose own decline
      // disarms it in turn instead of replaying the first disarm.
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("recovery:rearm:gated"),
        threadId,
        limitRecovery: { runId: run.id, resetAt, autoResume: true },
      });
      yield* sweep;
      yield* sweep;
      const rearmed = `${threadId}:${run.id}:${Date.parse(resetAt)}:recovery:rearm:gated`;
      assert.deepEqual(consults.slice(3), [
        {
          ...resume,
          messageId: MessageId.make(`limit-resume:${rearmed}`),
          key: `limit-resume:${rearmed}`,
        },
      ]);
      assert.deepEqual(yield* current, {
        recovery: {
          runId: run.id,
          resetAt,
          autoResume: false,
          snooze: false,
          requestId: CommandId.make(`limit-disarm:${rearmed}`),
        },
        runs: 1,
      });
      const shell = (yield* orchestrator.getShellSnapshot()).threads.find(
        (thread) => thread.id === threadId,
      );
      assert.equal(shell?.lastErrorClass, "usage_limit");
    }).pipe(Effect.provide(layerWorker));
  }).pipe(Effect.provide(layerTest)),
);
