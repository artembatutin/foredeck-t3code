import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  FactoryDeliveryId,
  FactoryDeliveryStatus,
  FactoryPipelineSettings,
  FactoryPlan,
  FactoryReviewDetails,
  FactoryReviewedExecution,
  FactoryReviewSummary,
  FactoryRole,
  FactoryStageName,
  FactoryTaskRisk,
  FactoryVerifyReceipt,
} from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkItemRef, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { defaultRoundLimits, type FactoryDeliveryState } from "../pipeline/state.ts";
import { FactoryStoreError } from "./errors.ts";

/** The Work item already has a delivery that is not done or cancelled. */
export class FactoryDeliveryActive extends Schema.TaggedError<FactoryDeliveryActive>()(
  "FactoryDeliveryActive",
  { itemRef: WorkItemRef, deliveryId: FactoryDeliveryId },
) {
  override get message(): string {
    return `Work item ${this.itemRef.itemId} already has an active Factory delivery (${this.deliveryId}).`;
  }
}

// The engine's state as stored. `fromRow` and `toRow` type it as `FactoryDeliveryState` both ways,
// so a field or variant changed on one side alone stops compiling. An optional field added to the
// engine's state still has to be added here by hand. A field added after rows were stored decodes
// with a default, so those rows keep loading.
const Problems = Schema.Array(Schema.String);
const ReceiptRefusals = Schema.Array(Schema.Literals(["head_changed", "tree_dirty"]));

const OwnerAsker = Schema.Literals(["author", "reviewer"]);

const StoredWorkspace = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("worktree"),
    branch: Schema.String,
    baseRef: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("existing_worktree"), worktreePath: Schema.String }),
]);

const StoredLaunch = Schema.Struct({
  id: PositiveInt,
  type: Schema.Literal("launch_thread"),
  role: FactoryRole,
  workspace: StoredWorkspace,
  // Added with resume: only a resume's replay of a launch names a checkpoint.
  resumeCheckpoint: Schema.optionalKey(FactoryStageName),
  // Added with review passes: only a project reviewer's launch names one.
  reviewer: Schema.optionalKey(Schema.String),
});

/** A moved base of one repository of a workspace, as a refresh round brings it in. */
const StoredMovedRepositoryBase = Schema.Struct({
  name: Schema.String,
  base: Schema.String,
  branch: Schema.String,
});

/** A merged submodule's new pin, as a refresh round commits it. */
const StoredMovedPin = Schema.Struct({
  name: Schema.String,
  submodule: Schema.String,
  commit: Schema.String,
  reviewed: Schema.Boolean,
});

const StoredEffect = Schema.Union([
  StoredLaunch,
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("send_fix_commit_turn"),
    threadId: ThreadId,
    problems: Problems,
    // Added with resume: only a resume's turn names a checkpoint.
    checkpoint: Schema.optionalKey(FactoryStageName),
  }),
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("check_settle"),
    threadId: ThreadId,
    runId: RunId,
    checkpoint: Schema.optionalKey(FactoryStageName),
  }),
  Schema.Struct({ id: PositiveInt, type: Schema.Literal("run_command"), stage: FactoryStageName }),
  // Added with planning.
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("read_fallback_plan"),
    threadId: ThreadId,
    runId: RunId,
  }),
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("send_plan_retry_turn"),
    threadId: ThreadId,
    problems: Problems,
    checkpoint: Schema.optionalKey(FactoryStageName),
  }),
  // Added with the plan gate's replan.
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("send_replan_turn"),
    threadId: ThreadId,
    note: Schema.String,
  }),
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("read_fallback_review"),
    threadId: ThreadId,
    runId: RunId,
  }),
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("send_review_retry_turn"),
    threadId: ThreadId,
    problems: Problems,
  }),
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("send_repair_turn"),
    kind: Schema.Literals(["fix-verify", "fix-review"]),
    threadId: ThreadId,
    round: PositiveInt,
  }),
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("send_review_follow_up_turn"),
    threadId: ThreadId,
    round: PositiveInt,
  }),
  Schema.Struct({ id: PositiveInt, type: Schema.Literal("record_approval") }),
  Schema.Struct({ id: PositiveInt, type: Schema.Literal("open_pr") }),
  // Added with follow-through.
  Schema.Struct({ id: PositiveInt, type: Schema.Literal("close_out") }),
  // Added with plan approval.
  Schema.Struct({ id: PositiveInt, type: Schema.Literal("create_children") }),
  // Added with the per-child phase.
  Schema.Struct({ id: PositiveInt, type: Schema.Literal("start_child"), child: FactoryDeliveryId }),
  // Added with automatic merge.
  Schema.Struct({ id: PositiveInt, type: Schema.Literal("merge_pr") }),
  // Added with refresh rounds.
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("refresh_base"),
    base: Schema.String,
    branch: Schema.String,
  }),
  // Added with refresh rounds across several repositories.
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("refresh_base"),
    repositories: Schema.Array(StoredMovedRepositoryBase),
  }),
  // Added with merged submodules' pins.
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("refresh_base"),
    pins: Schema.Array(StoredMovedPin),
  }),
  // Added with conflict rounds.
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("send_conflict_turn"),
    threadId: ThreadId,
  }),
  // Added with owner decisions.
  Schema.Struct({
    id: PositiveInt,
    type: Schema.Literal("send_owner_answer_turn"),
    threadId: ThreadId,
    role: OwnerAsker,
    round: PositiveInt,
  }),
]);

const StoredCommit = { headSha: Schema.String, tree: Schema.String };

const StoredAwaiting = Schema.Union([
  Schema.Struct({ type: Schema.Literal("effect"), effect: StoredEffect }),
  Schema.Struct({ type: Schema.Literal("run"), threadId: ThreadId, runId: RunId }),
  // Added with the per-child phase.
  Schema.Struct({ type: Schema.Literal("child"), deliveryId: FactoryDeliveryId }),
]);

/** A workspace repository's pull request, by the repository's name there, as a block names it. */
const StoredNamedPullRequest = Schema.Struct({ repository: Schema.String, number: PositiveInt });

const StoredBlock = Schema.Union([
  Schema.Struct({
    reason: Schema.Literal("run_ended"),
    threadId: ThreadId,
    runId: RunId,
    runStatus: Schema.Literals(["failed", "cancelled", "interrupted", "rolled_back"]),
  }),
  Schema.Struct({ reason: Schema.Literal("thread_deleted"), threadId: ThreadId }),
  Schema.Struct({
    reason: Schema.Literal("effect_failed"),
    effect: StoredEffect,
    detail: Schema.String,
    hostRefused: Schema.optionalKey(
      Schema.Struct({
        runtimeMode: RuntimeMode,
        provider: Schema.String,
        driver: Schema.String,
        detail: Schema.optionalKey(Schema.String),
        choose: Schema.Literals(["resume", "thread", "automatic_turn", "review", "before_review"]),
        alternatives: Schema.Array(RuntimeMode),
        threadId: Schema.optionalKey(ThreadId),
      }),
    ),
    // Added with scope refusals: absent from every other failure and from older rows.
    credentialScope: Schema.optionalKey(
      Schema.Struct({
        host: Schema.String,
        scope: Schema.String,
        file: Schema.optionalKey(Schema.String),
        command: Schema.String,
      }),
    ),
    // Added with Factory's own merge tries: absent from every other failure and from older rows.
    baseUnreadable: Schema.optionalKey(Schema.Struct({ at: Schema.String, tries: NonNegativeInt })),
  }),
  Schema.Struct({ reason: Schema.Literal("unsettled"), problems: Problems }),
  Schema.Struct({ reason: Schema.Literal("verify_failed") }),
  Schema.Struct({
    reason: Schema.Literal("repeated_failure"),
    stage: Schema.Literals(["verify", "review"]),
  }),
  Schema.Struct({ reason: Schema.Literal("receipt_refused"), refusals: ReceiptRefusals }),
  Schema.Struct({ reason: Schema.Literal("unsupported_stage"), stage: FactoryStageName }),
  Schema.Struct({
    reason: Schema.Literal("review_changes_required"),
    summary: FactoryReviewSummary,
  }),
  Schema.Struct({ reason: Schema.Literal("code_changed"), changes: ReceiptRefusals }),
  Schema.Struct({ reason: Schema.Literal("invalid_submission"), problems: Problems }),
  Schema.Struct({ reason: Schema.Literal("plan_empty"), note: Schema.NullOr(Schema.String) }),
  Schema.Struct({ reason: Schema.Literal("watch_ended") }),
  // Added with the follow-through limit.
  Schema.Struct({
    reason: Schema.Literal("follow_through_exhausted"),
    rounds: NonNegativeInt,
    report: Schema.NullOr(Schema.String),
  }),
  // Added with reviewed deliveries.
  Schema.Struct({
    reason: Schema.Literal("allowance_exhausted"),
    allowance: Schema.Literals(["fix", "review", "fix_commit"]),
    used: NonNegativeInt,
    approved: NonNegativeInt,
    problems: Problems,
  }),
  Schema.Struct({ reason: Schema.Literal("reviewed_refused"), detail: Schema.String }),
  Schema.Struct({
    reason: Schema.Literal("record_mismatch"),
    expected: Schema.Struct(StoredCommit),
    actual: Schema.Struct({ ...StoredCommit, clean: Schema.Boolean }),
    differences: Schema.Array(
      Schema.Literals(["head_changed", "tree_changed", "not_reviewed", "tree_dirty"]),
    ),
    // Added with deliveries of several repositories.
    repositories: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  // Added with conflict rounds.
  Schema.Struct({ reason: Schema.Literal("merge_conflict"), files: Schema.Array(Schema.String) }),
  // Added with already-done reports.
  Schema.Struct({ reason: Schema.Literal("done_refused"), summary: FactoryReviewSummary }),
  // Added with owner decisions.
  Schema.Struct({
    reason: Schema.Literal("owner_decision"),
    role: OwnerAsker,
    threadId: ThreadId,
    questions: Problems,
    // Added with author-reviewer disagreements.
    disagreement: Schema.optionalKey(Schema.Literal(true)),
  }),
  // Added with follow-through across several repositories.
  Schema.Struct({
    reason: Schema.Literal("pull_request_closed"),
    merged: Schema.Array(StoredNamedPullRequest),
    closed: Schema.Array(StoredNamedPullRequest),
  }),
]);

const StoredAcceptedReview = Schema.Struct({
  round: PositiveInt,
  source: Schema.Literals(["mcp", "fallback"]),
  summary: FactoryReviewSummary,
  evidencePath: Schema.String,
  fingerprint: Schema.optionalKey(Schema.String),
  // Added with review details: reviews accepted before them have none, and none is made up.
  details: Schema.optionalKey(FactoryReviewDetails),
  // Added with review passes: reviews accepted before them name no thread.
  threadId: Schema.optionalKey(ThreadId),
  // Added with owner decisions.
  ownerDecision: Schema.optionalKey(Problems),
  // Added with author-reviewer disagreements.
  authorReply: Schema.optionalKey(Schema.String),
});

const StoredAcceptedPlan = Schema.Struct({
  ...FactoryPlan.fields,
  round: PositiveInt,
  source: Schema.Literals(["mcp", "fallback"]),
  evidencePath: Schema.String,
});

const StoredRoundLimit = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 }));

const StoredOpenedPullRequest = Schema.Struct({
  number: PositiveInt,
  url: Schema.String,
  headBranch: Schema.String,
  outcome: Schema.optionalKey(Schema.Literals(["merged", "closed"])),
});

const StoredDeliveryState = Schema.Struct({
  // Added with planning, as were the planner launch, plan round and plan: rows stored before it
  // are single items that never planned. `child` was added with the per-child phase; see
  // `fromRow` for children stored before it.
  kind: Schema.Literals(["single", "parent", "child"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("single" as const)),
  ),
  status: FactoryDeliveryStatus,
  stage: Schema.NullOr(FactoryStageName),
  branch: Schema.String,
  baseRef: Schema.String,
  worktreePath: Schema.NullOr(Schema.String),
  baseline: Schema.NullOr(Schema.String),
  // Added with deliveries of several repositories: absent from a single repository's.
  repositories: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: Schema.String,
        baseRef: Schema.String,
        baseline: Schema.optionalKey(Schema.String),
        // Added with a pull request in each changed repository: absent until its PR stage ran.
        name: Schema.optionalKey(Schema.String),
        pullRequest: Schema.optionalKey(StoredOpenedPullRequest),
      }),
    ),
  ),
  // Added with ordered merges: a workspace delivery stored before them merges by name.
  mergeOrder: Schema.optionalKey(Schema.Array(Schema.String)),
  // Added with a pull request in each changed submodule: absent until one is published.
  submodules: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        submoduleOf: Schema.String,
        pullRequest: Schema.optionalKey(StoredOpenedPullRequest),
        baseBranch: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  threads: Schema.Struct({
    planner: Schema.optionalKey(ThreadId),
    author: Schema.optionalKey(ThreadId),
    reviewer: Schema.optionalKey(ThreadId),
  }),
  // Added with resume: rows stored before it recorded no launch.
  authorLaunch: Schema.NullOr(StoredLaunch).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  plannerLaunch: Schema.NullOr(StoredLaunch).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  awaiting: Schema.NullOr(StoredAwaiting),
  fixCommitTurns: NonNegativeInt,
  effectsIssued: NonNegativeInt,
  receipts: Schema.Array(FactoryVerifyReceipt),
  // Added with review: rows stored before it have none.
  reviewRound: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  invalidSubmissions: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  reviews: Schema.Array(StoredAcceptedReview).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  // Added with repair rounds: rows stored before them have spent none, under the default limits.
  limits: Schema.Struct({
    maxFixRounds: StoredRoundLimit,
    maxReviewRounds: StoredRoundLimit,
    // Added with the follow-through limit: absent rows run its default.
    maxFollowThroughRounds: Schema.optionalKey(StoredRoundLimit),
  }).pipe(Schema.withDecodingDefault(Effect.succeed(defaultRoundLimits))),
  risk: FactoryTaskRisk.pipe(Schema.withDecodingDefault(Effect.succeed("normal" as const))),
  // Added with runtime ceilings: absent from rows stored before them and from deliveries started
  // without one, which launch with the project's default as before.
  runtimeModeCeiling: Schema.optionalKey(RuntimeMode),
  // Added with reviewed deliveries: absent from every delivery started without a review, which
  // reads the project's settings as each step runs.
  reviewedExecution: Schema.optionalKey(FactoryReviewedExecution),
  supersededReceipts: Schema.optionalKey(Schema.Array(Schema.String)),
  reviewResumeOwed: Schema.optionalKey(Schema.String),
  rounds: Schema.Struct({ fix: NonNegativeInt, review: NonNegativeInt }).pipe(
    Schema.withDecodingDefault(Effect.succeed({ fix: 0, review: 0 })),
  ),
  fingerprints: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  reviewResponse: Schema.NullOr(
    Schema.Struct({
      threadId: ThreadId,
      runId: RunId,
      // Added with review passes: a reply stored before them answers the last review.
      answers: Schema.optionalKey(PositiveInt),
    }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  // Added with review passes: rows stored before them run the built-in review alone and wait for
  // the owner at the plan gate, and are in their first pass.
  pipeline: Schema.optionalKey(FactoryPipelineSettings),
  reviewPass: Schema.optionalKey(NonNegativeInt),
  reviewRelaunched: Schema.optionalKey(NonNegativeInt),
  planRound: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  plan: Schema.NullOr(StoredAcceptedPlan).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  // Added with plan approval: rows stored before it never had a plan approved.
  planApproved: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  children: Schema.Array(FactoryDeliveryId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  // Added with the per-child phase: no child reported an approval before it.
  approvedChildren: Schema.Array(FactoryDeliveryId).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  // Added with the PR stage: rows stored before it opened none. Its outcome was added with
  // follow-through: a pull request stored without one is open.
  pullRequest: Schema.NullOr(StoredOpenedPullRequest).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  // Added with parents' follow-through: the thread a parent's pull request is linked to, absent
  // until its PR stage reports it, and from parents stored before.
  pullRequestThread: Schema.optionalKey(ThreadId),
  // Added with follow-through rounds: absent until a PR stage watches the pull request, and from
  // rows whose pull request opened before, whose feedback nothing adopts.
  followThrough: Schema.optionalKey(
    Schema.Struct({
      watchedAfter: NonNegativeInt,
      armedAt: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
      watchStartedAt: Schema.NullOr(Schema.String).pipe(
        Schema.withDecodingDefault(Effect.succeed(null)),
      ),
      heldUntil: Schema.NullOr(NonNegativeInt).pipe(
        Schema.withDecodingDefault(Effect.succeed(null)),
      ),
      heldPullRequest: Schema.optionalKey(
        Schema.Struct({ number: PositiveInt, url: Schema.String }),
      ),
      runs: Schema.Array(RunId),
      pending: Schema.Array(RunId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
      watchEnded: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
      // Added with the follow-through limit: rows stored before it counted no rounds.
      rounds: Schema.optionalKey(NonNegativeInt),
      fromPeople: Schema.optionalKey(Schema.Array(RunId)),
      latestReport: Schema.optionalKey(Schema.NullOr(Schema.String)),
      refused: Schema.optionalKey(Schema.Array(RunId)),
    }),
  ),
  // Set by a cancel while a watch Factory started may be on, until the worker ends it.
  releaseWatch: Schema.optionalKey(Schema.Literal(true)),
  closeItemOnMerge: Schema.optionalKey(Schema.Literal(true)),
  // Added with admission: absent while no awaited effect waits for it, and from rows stored
  // before it.
  admissionWait: Schema.optionalKey(Schema.Struct({ effectId: PositiveInt })),
  // Added with author launch notes: absent when the launch noted nothing, and from older rows.
  note: Schema.optionalKey(Schema.String),
  // Added with usage-limit waits: absent while the awaited run did not hit one, and from older rows.
  limitWait: Schema.optionalKey(
    Schema.Struct({
      runId: RunId,
      resetAt: Schema.String,
      instanceId: Schema.String,
      model: Schema.String,
    }),
  ),
  // Added with Factory's own merge tries: absent outside one, and from older rows.
  baseRetries: Schema.optionalKey(PositiveInt),
  // Added with refresh rounds: absent outside one, and from older rows.
  refresh: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ base: Schema.String, branch: Schema.String }),
      // Added with refresh rounds across several repositories.
      Schema.Struct({ repositories: Schema.Array(StoredMovedRepositoryBase) }),
      // Added with merged submodules' pins.
      Schema.Struct({ pins: Schema.Array(StoredMovedPin) }),
    ]),
  ),
  // Added with already-done reports: absent while none stands, and from older rows.
  doneClaim: Schema.optionalKey(
    Schema.Struct({
      threadId: ThreadId,
      runId: RunId,
      report: Schema.Struct({
        commits: Schema.Array(Schema.String),
        files: Schema.Array(Schema.String),
        tests: Schema.Array(Schema.String),
        summary: Schema.String,
      }),
    }),
  ),
  doneRefusals: Schema.optionalKey(NonNegativeInt),
  // Added with owner decisions: absent while nothing waits on or answers the owner.
  ownerQuestions: Schema.optionalKey(
    Schema.Struct({ threadId: ThreadId, runId: RunId, questions: Problems }),
  ),
  ownerAnswer: Schema.optionalKey(
    Schema.Struct({ questions: Problems, answer: Schema.NullOr(Schema.String) }),
  ),
  block: Schema.NullOr(StoredBlock),
  // Added with stop after step: rows stored before it name no checkpoint, even when stopped. The
  // stop request is the `stopping` status, which every stored row could already hold. A blocked
  // row may name one too, when a resume blocked it before it moved on.
  checkpoint: Schema.NullOr(FactoryStageName).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
});

/** A delivery: its identity beside the engine's state. */
export interface StoredFactoryDelivery {
  readonly deliveryId: FactoryDeliveryId;
  readonly projectId: ProjectId;
  readonly itemRef: WorkItemRef;
  /** Set on a planned child. */
  readonly parentId: FactoryDeliveryId | null;
  readonly state: FactoryDeliveryState;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** The row shape; the state travels as a JSON column. */
const DeliveryDbRow = Schema.Struct({
  deliveryId: FactoryDeliveryId,
  projectId: ProjectId,
  sourceId: WorkSourceId,
  itemId: WorkItemId,
  parentId: Schema.NullOr(FactoryDeliveryId),
  state: Schema.fromJsonString(StoredDeliveryState),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

/** Written beside the state, so the active-item index can see it. */
const DeliveryWriteRow = Schema.Struct({ ...DeliveryDbRow.fields, status: FactoryDeliveryStatus });

// Plan approval stored its children as single items before the child kind existed, and a single
// item ends in its own pull request. A delivery with a parent is always a child.
const fromRow = (row: typeof DeliveryDbRow.Type): StoredFactoryDelivery => ({
  deliveryId: row.deliveryId,
  projectId: row.projectId,
  itemRef: { sourceId: row.sourceId, itemId: row.itemId },
  parentId: row.parentId,
  state:
    row.parentId !== null && row.state.kind === "single"
      ? { ...row.state, kind: "child" }
      : row.state,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const toRow = (delivery: StoredFactoryDelivery): typeof DeliveryWriteRow.Type => ({
  deliveryId: delivery.deliveryId,
  projectId: delivery.projectId,
  sourceId: delivery.itemRef.sourceId,
  itemId: delivery.itemRef.itemId,
  parentId: delivery.parentId,
  status: delivery.state.status,
  state: delivery.state,
  createdAt: delivery.createdAt,
  updatedAt: delivery.updatedAt,
});

/** The statuses a delivery never leaves; the migration's active-item index lists the same. */
const isTerminal = (status: FactoryDeliveryStatus) => status === "done" || status === "cancelled";

/**
 * Factory deliveries and their engine state. A Work item has at most one delivery that is not
 * done or cancelled. Callers pass item ids in Work's canonical spelling, or one item could hold
 * two active deliveries under two spellings.
 */
export class FactoryDeliveryStore extends Context.Service<
  FactoryDeliveryStore,
  {
    readonly insert: (input: {
      readonly deliveryId: FactoryDeliveryId;
      readonly projectId: ProjectId;
      readonly itemRef: WorkItemRef;
      readonly parentId?: FactoryDeliveryId;
      readonly state: FactoryDeliveryState;
    }) => Effect.Effect<StoredFactoryDelivery, FactoryStoreError | FactoryDeliveryActive>;
    readonly get: (
      deliveryId: FactoryDeliveryId,
    ) => Effect.Effect<Option.Option<StoredFactoryDelivery>, FactoryStoreError>;
    /** Replaces the delivery's engine state; none when the delivery does not exist. */
    readonly update: (
      deliveryId: FactoryDeliveryId,
      state: FactoryDeliveryState,
    ) => Effect.Effect<Option.Option<StoredFactoryDelivery>, FactoryStoreError>;
    /** Deliveries that are not done or cancelled, oldest first, for the boot reconcile. */
    readonly listActive: () => Effect.Effect<
      ReadonlyArray<StoredFactoryDelivery>,
      FactoryStoreError
    >;
    /** Every delivery of the item, whatever its status, oldest first. */
    readonly listByItem: (
      itemRef: WorkItemRef,
    ) => Effect.Effect<ReadonlyArray<StoredFactoryDelivery>, FactoryStoreError>;
    /**
     * Every delivery, or one project's or item's, newest first: whatever its status, or with
     * `activeOnly` only those not done or cancelled.
     */
    readonly list: (input: {
      readonly projectId?: ProjectId;
      readonly itemRef?: WorkItemRef;
      readonly activeOnly?: boolean;
    }) => Effect.Effect<ReadonlyArray<StoredFactoryDelivery>, FactoryStoreError>;
    /**
     * Deliveries in `status`, done or cancelled, whose last change, their end, is at or after
     * `endedSince`, newest ended first, at most `limit`, of one project when `projectId` is set.
     * `endedSince` is an ISO time as stored, in UTC.
     */
    readonly listEnded: (input: {
      readonly status: "done" | "cancelled";
      readonly endedSince: string;
      readonly limit: number;
      readonly projectId?: ProjectId;
    }) => Effect.Effect<ReadonlyArray<StoredFactoryDelivery>, FactoryStoreError>;
    /** How many deliveries (of one project, with `projectId`) ended done and cancelled since. */
    readonly countEnded: (input: {
      readonly endedSince: string;
      readonly projectId?: ProjectId;
    }) => Effect.Effect<{ readonly done: number; readonly cancelled: number }, FactoryStoreError>;
    /**
     * Deliveries, cancelled ones included, that must still end the pull request watch a Factory
     * command started (`releaseWatch`), oldest first, for the boot sweep.
     */
    readonly listReleasingWatch: () => Effect.Effect<
      ReadonlyArray<StoredFactoryDelivery>,
      FactoryStoreError
    >;
  }
>()("t3/fd/factory/persistence/FactoryDeliveryStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const now = Effect.map(DateTime.now, DateTime.formatIso);

  const selectDeliveries = SqlSchema.findAll({
    Request: Schema.Struct({
      deliveryId: Schema.optional(FactoryDeliveryId),
      projectId: Schema.optional(ProjectId),
      itemRef: Schema.optional(WorkItemRef),
      activeOnly: Schema.optional(Schema.Boolean),
      releasingWatch: Schema.optional(Schema.Boolean),
      newestFirst: Schema.optional(Schema.Boolean),
    }),
    Result: DeliveryDbRow,
    // The status literals match the active-item index's, so SQLite can use it.
    execute: (request) => sql`
      SELECT
        delivery_id AS "deliveryId",
        project_id AS "projectId",
        source_id AS "sourceId",
        item_id AS "itemId",
        parent_id AS "parentId",
        state_json AS state,
        created_at AS "createdAt",
        updated_at AS "updatedAt"
      FROM fd_factory_deliveries
      WHERE ${sql.and([
        ...(request.deliveryId === undefined ? [] : [sql`delivery_id = ${request.deliveryId}`]),
        ...(request.projectId === undefined ? [] : [sql`project_id = ${request.projectId}`]),
        ...(request.itemRef === undefined
          ? []
          : [sql`source_id = ${request.itemRef.sourceId} AND item_id = ${request.itemRef.itemId}`]),
        ...(request.activeOnly === true ? [sql`status NOT IN ('done', 'cancelled')`] : []),
        ...(request.releasingWatch === true
          ? [sql`json_extract(state_json, '$.releaseWatch') = 1`]
          : []),
      ])}
      ${
        request.newestFirst === true
          ? sql`ORDER BY created_at DESC, delivery_id DESC`
          : sql`ORDER BY created_at ASC, delivery_id ASC`
      }
    `,
  });

  const selectEnded = SqlSchema.findAll({
    Request: Schema.Struct({
      status: Schema.Literals(["done", "cancelled"]),
      endedSince: Schema.String,
      limit: Schema.Number,
      projectId: Schema.optional(ProjectId),
    }),
    Result: DeliveryDbRow,
    execute: ({ status, endedSince, limit, projectId }) => sql`
      SELECT
        delivery_id AS "deliveryId",
        project_id AS "projectId",
        source_id AS "sourceId",
        item_id AS "itemId",
        parent_id AS "parentId",
        state_json AS state,
        created_at AS "createdAt",
        updated_at AS "updatedAt"
      FROM fd_factory_deliveries
      WHERE status = ${status} AND updated_at >= ${endedSince}
        ${projectId === undefined ? sql`` : sql`AND project_id = ${projectId}`}
      ORDER BY updated_at DESC, delivery_id DESC
      LIMIT ${limit}
    `,
  });

  const selectEndedCounts = SqlSchema.findAll({
    Request: Schema.Struct({ endedSince: Schema.String, projectId: Schema.optional(ProjectId) }),
    Result: Schema.Struct({ status: Schema.String, count: Schema.Number }),
    execute: ({ endedSince, projectId }) => sql`
      SELECT status, COUNT(*) AS count
      FROM fd_factory_deliveries
      WHERE status IN ('done', 'cancelled') AND updated_at >= ${endedSince}
        ${projectId === undefined ? sql`` : sql`AND project_id = ${projectId}`}
      GROUP BY status
    `,
  });

  const insertDelivery = SqlSchema.void({
    Request: DeliveryWriteRow,
    execute: (row) => sql`
      INSERT INTO fd_factory_deliveries (
        delivery_id, project_id, source_id, item_id, parent_id, status, state_json,
        created_at, updated_at
      )
      VALUES (
        ${row.deliveryId}, ${row.projectId}, ${row.sourceId}, ${row.itemId}, ${row.parentId},
        ${row.status}, ${row.state}, ${row.createdAt}, ${row.updatedAt}
      )
    `,
  });

  const writeState = SqlSchema.void({
    Request: DeliveryWriteRow,
    execute: (row) => sql`
      UPDATE fd_factory_deliveries SET
        status = ${row.status},
        state_json = ${row.state},
        updated_at = ${row.updatedAt}
      WHERE delivery_id = ${row.deliveryId}
    `,
  });

  const readDelivery = (deliveryId: FactoryDeliveryId) =>
    selectDeliveries({ deliveryId }).pipe(
      Effect.map((rows) => Option.map(Option.fromUndefinedOr(rows[0]), fromRow)),
    );

  const insert: FactoryDeliveryStore["Service"]["insert"] = Effect.fn(
    "FactoryDeliveryStore.insert",
  )(
    function* (input) {
      if (!isTerminal(input.state.status)) {
        const [active] = yield* selectDeliveries({ itemRef: input.itemRef, activeOnly: true });
        if (active !== undefined) {
          return yield* new FactoryDeliveryActive({
            itemRef: input.itemRef,
            deliveryId: active.deliveryId,
          });
        }
      }
      const at = yield* now;
      const created: StoredFactoryDelivery = {
        deliveryId: input.deliveryId,
        projectId: input.projectId,
        itemRef: input.itemRef,
        parentId: input.parentId ?? null,
        state: input.state,
        createdAt: at,
        updatedAt: at,
      };
      yield* insertDelivery(toRow(created));
      return created;
    },
    sql.withTransaction,
    Effect.catchTags(FactoryStoreError.catchStorage("deliveries.insert")),
  );

  const update: FactoryDeliveryStore["Service"]["update"] = Effect.fn(
    "FactoryDeliveryStore.update",
  )(
    function* (deliveryId, state) {
      const current = yield* readDelivery(deliveryId);
      if (Option.isNone(current)) return current;
      const updated: StoredFactoryDelivery = { ...current.value, state, updatedAt: yield* now };
      yield* writeState(toRow(updated));
      return Option.some(updated);
    },
    sql.withTransaction,
    Effect.catchTags(FactoryStoreError.catchStorage("deliveries.update")),
  );

  return FactoryDeliveryStore.of({
    insert,
    get: Effect.fn("FactoryDeliveryStore.get")((deliveryId) =>
      readDelivery(deliveryId).pipe(
        Effect.catchTags(FactoryStoreError.catchStorage("deliveries.get")),
      ),
    ),
    update,
    listActive: Effect.fn("FactoryDeliveryStore.listActive")(() =>
      selectDeliveries({ activeOnly: true }).pipe(
        Effect.map((rows) => rows.map(fromRow)),
        Effect.catchTags(FactoryStoreError.catchStorage("deliveries.listActive")),
      ),
    ),
    listByItem: Effect.fn("FactoryDeliveryStore.listByItem")((itemRef) =>
      selectDeliveries({ itemRef }).pipe(
        Effect.map((rows) => rows.map(fromRow)),
        Effect.catchTags(FactoryStoreError.catchStorage("deliveries.listByItem")),
      ),
    ),
    list: Effect.fn("FactoryDeliveryStore.list")(({ projectId, itemRef, activeOnly }) =>
      selectDeliveries({
        ...(projectId === undefined ? {} : { projectId }),
        ...(itemRef === undefined ? {} : { itemRef }),
        ...(activeOnly === true ? { activeOnly } : {}),
        newestFirst: true,
      }).pipe(
        Effect.map((rows) => rows.map(fromRow)),
        Effect.catchTags(FactoryStoreError.catchStorage("deliveries.list")),
      ),
    ),
    listEnded: Effect.fn("FactoryDeliveryStore.listEnded")((input) =>
      selectEnded(input).pipe(
        Effect.map((rows) => rows.map(fromRow)),
        Effect.catchTags(FactoryStoreError.catchStorage("deliveries.listEnded")),
      ),
    ),
    countEnded: Effect.fn("FactoryDeliveryStore.countEnded")((input) =>
      selectEndedCounts(input).pipe(
        Effect.map((rows) => ({
          done: rows.find((row) => row.status === "done")?.count ?? 0,
          cancelled: rows.find((row) => row.status === "cancelled")?.count ?? 0,
        })),
        Effect.catchTags(FactoryStoreError.catchStorage("deliveries.countEnded")),
      ),
    ),
    listReleasingWatch: Effect.fn("FactoryDeliveryStore.listReleasingWatch")(() =>
      selectDeliveries({ releasingWatch: true }).pipe(
        Effect.map((rows) => rows.map(fromRow)),
        Effect.catchTags(FactoryStoreError.catchStorage("deliveries.listReleasingWatch")),
      ),
    ),
  });
});

export const layer = Layer.effect(FactoryDeliveryStore, make);
