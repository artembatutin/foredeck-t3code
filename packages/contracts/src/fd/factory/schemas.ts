import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  ForwardCompatibleArray,
  ForwardCompatibleOptional,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../baseSchemas.ts";
import { ModelSelection } from "../../modelSelection.ts";
import { RuntimeMode } from "../../providerPolicy.ts";
import {
  WorkItemRef,
  WorkItemTitle,
  WorkItemSummary,
  workItemRefString,
  type WorkPriority,
  WorkStatus,
} from "../work-management/index.ts";

/**
 * Nothing here imports `environment.ts`, `project.ts` or `orchestrationV2.ts`: core contract
 * modules import fd entries, so a reverse import can close an ESM cycle that fails at load
 * (`imports.test.ts` locks it). Factory reaches Work only through its entry; Work never imports
 * Factory.
 */

/** A short id that is also safe as an evidence file or folder name. */
const FactorySlug = Schema.String.check(
  Schema.isBetweenLength(1, 64),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
);

/** Server-minted; also names the delivery's evidence folder under T3 home. */
export const FactoryDeliveryId = FactorySlug.pipe(Schema.brand("FactoryDeliveryId"));
export type FactoryDeliveryId = typeof FactoryDeliveryId.Type;

/** A task's id, unique within its delivery; names the task's approval evidence. */
export const FactoryTaskId = FactorySlug.pipe(Schema.brand("FactoryTaskId"));
export type FactoryTaskId = typeof FactoryTaskId.Type;

const FACTORY_DELIVERY_STATUSES = [
  "queued",
  "running",
  "waiting",
  "blocked",
  "stopping",
  "stopped",
  "approved",
  "pr_open",
  "done",
  "cancelled",
] as const;
/** Why a delivery blocked: the tags of the server's block, one per reason. */
const FACTORY_BLOCK_REASONS = [
  "run_ended",
  "thread_deleted",
  "effect_failed",
  "unsettled",
  "verify_failed",
  "repeated_failure",
  "receipt_refused",
  "unsupported_stage",
  "review_changes_required",
  "code_changed",
  "invalid_submission",
  "plan_empty",
  "watch_ended",
  "follow_through_exhausted",
  "allowance_exhausted",
  "reviewed_refused",
  "record_mismatch",
  "merge_conflict",
  "pull_request_closed",
  "done_refused",
  "credential_scope",
  "owner_decision",
] as const;
const FACTORY_STAGE_NAMES = [
  "plan",
  "approve_plan",
  "author",
  "verify",
  "review",
  "repair",
  "record",
  "integrate",
  "pr",
  "follow_through",
  "refresh",
] as const;
const FACTORY_STAGE_KINDS = ["agent", "command", "gate", "integrate", "pr"] as const;
const FACTORY_STAGE_OUTCOMES = ["passed", "failed", "blocked", "cancelled"] as const;

export const FactoryDeliveryStatus = Schema.Literals(FACTORY_DELIVERY_STATUSES);
export type FactoryDeliveryStatus = typeof FactoryDeliveryStatus.Type;

/**
 * Whether a delivery counts against its project's Deliveries at once: a single or parent delivery
 * not done, cancelled or blocked. A child runs inside its parent, which counts for it. A client
 * may hold a status newer than it knows, which counts.
 */
export const factoryCountsAgainstLimit = (delivery: {
  readonly status: FactoryDeliveryStatus | "unknown";
  readonly child: boolean;
}): boolean =>
  !delivery.child &&
  delivery.status !== "done" &&
  delivery.status !== "cancelled" &&
  delivery.status !== "blocked";

export const FactoryStageName = Schema.Literals(FACTORY_STAGE_NAMES);
export type FactoryStageName = typeof FactoryStageName.Type;

export const FactoryStageKind = Schema.Literals(FACTORY_STAGE_KINDS);
export type FactoryStageKind = typeof FactoryStageKind.Type;

/** How a stage attempt ended. */
export const FactoryStageOutcome = Schema.Literals(FACTORY_STAGE_OUTCOMES);
export type FactoryStageOutcome = typeof FactoryStageOutcome.Type;

/** The roles a delivery runs threads for. */
export const FactoryRole = Schema.Literals(["planner", "author", "reviewer"]);
export type FactoryRole = typeof FactoryRole.Type;

/** Nonblank prose an agent or the owner writes, bounded so plans and reviews stay small. */
const FactoryText = (maxLength: number) =>
  TrimmedNonEmptyString.check(Schema.isMaxLength(maxLength));

/**
 * A normalized repository-relative POSIX path. Shape only: the server still resolves it inside
 * the worktree (realpath, no escape) before trusting it as evidence.
 */
const FactoryRepoPath = Schema.String.check(
  Schema.isBetweenLength(1, 1024),
  Schema.makeFilter((value: string) => {
    if (/[\\\p{Cc}]/u.test(value)) return "Use forward slashes and no control characters.";
    if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
      return "Use a path relative to the repository root.";
    }
    for (const segment of value.split("/")) {
      if (segment === "" || segment === "." || segment === "..") {
        return "Use a normalized path without empty, '.' or '..' segments.";
      }
      if (segment.toLowerCase() === ".git") return "Choose a path outside Git metadata.";
    }
    return true;
  }),
);
const FactoryRepoPaths = Schema.Array(FactoryRepoPath).check(Schema.isMaxLength(100));

/**
 * Where one repository of a project's workspace sits, relative to the project folder as its task
 * folder lays it out: empty for the project folder itself.
 */
const FactoryWorkspaceRepositoryPath = Schema.Union([Schema.Literal(""), FactoryRepoPath]);

/** At most this many repositories cross the wire for one delivery or receipt; a server cuts the rest. */
export const FACTORY_WORKSPACE_REPOSITORIES_MAX = 32;
const workspaceRepositoriesMax = Schema.isMaxLength(FACTORY_WORKSPACE_REPOSITORIES_MAX);

/** A command the server runs in the worktree: an executable and its arguments, not a shell line. */
export const FactoryCommand = Schema.Struct({
  executable: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  args: Schema.Array(Schema.String.check(Schema.isMaxLength(8192))).check(Schema.isMaxLength(256)),
});
export type FactoryCommand = typeof FactoryCommand.Type;

export const FactoryPlanTaskKind = Schema.Literals([
  "feature",
  "fix",
  "refactor",
  "tests",
  "migration",
  "docs",
  "chore",
]);
export type FactoryPlanTaskKind = typeof FactoryPlanTaskKind.Type;

export const FactoryTaskRisk = Schema.Literals(["normal", "high"]);
export type FactoryTaskRisk = typeof FactoryTaskRisk.Type;

const FactoryTestPlanEntry = Schema.Struct({
  /** 1-based position of the acceptance criterion this check proves. */
  criterion: PositiveInt,
  check: FactoryText(2000),
  paths: FactoryRepoPaths,
});

/** A plan holds at most this many tasks, each with at most this many acceptance criteria. */
export const FACTORY_PLAN_TASKS_MAX = 50;
export const FACTORY_TASK_CRITERIA_MAX = 50;

/**
 * One planned task (port of a Looper `plan.json` task). Shape only: unique ids, a test plan entry
 * per criterion and ids unused in the delivery are the server's plan validation.
 */
export const FactoryPlanTask = Schema.Struct({
  id: FactoryTaskId,
  /** Becomes the child Work item's title on approval. */
  title: WorkItemTitle,
  kind: FactoryPlanTaskKind,
  summary: FactoryText(8000),
  acceptance: Schema.Array(FactoryText(2000)).check(
    Schema.isBetweenLength(1, FACTORY_TASK_CRITERIA_MAX),
  ),
  testPlan: Schema.Array(FactoryTestPlanEntry).check(Schema.isMaxLength(FACTORY_TASK_CRITERIA_MAX)),
  likelyPaths: FactoryRepoPaths,
  risk: FactoryTaskRisk,
});
export type FactoryPlanTask = typeof FactoryPlanTask.Type;

/** A planner's submission. No tasks ends planning with the note, never an implied success. */
export const FactoryPlan = Schema.Struct({
  tasks: Schema.Array(FactoryPlanTask).check(Schema.isMaxLength(FACTORY_PLAN_TASKS_MAX)),
  note: Schema.optionalKey(FactoryText(8000)),
});
export type FactoryPlan = typeof FactoryPlan.Type;

export const FactoryReviewVerdict = Schema.Literals(["pass", "changes-required"]);
export type FactoryReviewVerdict = typeof FactoryReviewVerdict.Type;

export const FactoryFindingSeverity = Schema.Literals(["high", "medium", "low"]);
export type FactoryFindingSeverity = typeof FactoryFindingSeverity.Type;

export const FactoryAcceptanceStatus = Schema.Literals(["verified", "failed", "untested"]);
export type FactoryAcceptanceStatus = typeof FactoryAcceptanceStatus.Type;

/**
 * Where a criterion is checked: in review (tests, code, strings), at the pull request stage (what
 * the body says), or by the owner (a manual or real-device pass, store assets, another service's
 * settings). Only a review criterion blocks a review; the others are left to their stage.
 */
export const FactoryCriterionCheck = Schema.Literals(["review", "pull_request", "owner"]);
export type FactoryCriterionCheck = typeof FactoryCriterionCheck.Type;

const FactoryReviewFinding = Schema.Struct({
  /** Stable across rounds, so a later round can say which findings it rechecked. */
  id: FactorySlug,
  severity: FactoryFindingSeverity,
  required: Schema.Boolean,
  /**
   * In a workspace of several repositories, the one `file` is in, by its path in the workspace,
   * and `file` is relative to it. Left out for a project of one repository.
   */
  repository: Schema.optionalKey(FactoryWorkspaceRepositoryPath),
  file: FactoryRepoPath,
  /** Null when the finding concerns the whole file. */
  line: Schema.NullOr(PositiveInt),
  /** The cause and its consequence, not only the symptom. */
  detail: FactoryText(4000),
});

const FactoryAcceptanceCheck = Schema.Struct({
  criterion: PositiveInt,
  /** The criterion in the reviewer's words: the item's, or inferred when it lists none. */
  requirement: Schema.optionalKey(FactoryText(1000)),
  status: FactoryAcceptanceStatus,
  evidence: FactoryText(4000),
  paths: FactoryRepoPaths,
  /**
   * On a criterion no change to the branch can meet: what only the owner can decide or supply,
   * with the options. A review whose only unmet criteria carry it waits on the owner instead of
   * sending the author a round.
   */
  owner_decision: Schema.optionalKey(FactoryText(1000)),
  /** Where the criterion is checked; absent means in review. */
  checked_at: Schema.optionalKey(FactoryCriterionCheck),
});

/**
 * A reviewer's submission (port of Looper's `findings.json`, keeping its `missing_evidence` key).
 * Shape only: the server decides whether it blocks (blocking severities, criteria not verified,
 * missing evidence).
 */
export const FactoryReview = Schema.Struct({
  verdict: FactoryReviewVerdict,
  findings: Schema.Array(FactoryReviewFinding).check(Schema.isMaxLength(100)),
  acceptance: Schema.Array(FactoryAcceptanceCheck).check(Schema.isMaxLength(50)),
  missing_evidence: Schema.Array(FactoryText(2000)).check(Schema.isMaxLength(50)),
});
export type FactoryReview = typeof FactoryReview.Type;

/**
 * An integrate reviewer's submission, a review of a parent's whole branch: `FactoryReview` with
 * room for one acceptance entry per criterion of the largest plan, its criteria numbered across
 * the approved tasks in plan order. Its type is the review's.
 */
export const FactoryIntegrateReview = Schema.Struct({
  ...FactoryReview.fields,
  acceptance: Schema.Array(FactoryAcceptanceCheck).check(
    Schema.isMaxLength(FACTORY_PLAN_TASKS_MAX * FACTORY_TASK_CRITERIA_MAX),
  ),
});

const RoleProfile = Schema.NullOr(ModelSelection).pipe(
  Schema.withDecodingDefault(Effect.succeed(null)),
);

const RoundLimit = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 }));

export const FACTORY_REVIEWERS_MAX = 5;

/** The label of the Ready items a project whose pipeline starts automatically starts by itself. */
export const FACTORY_AUTOPILOT_LABEL = "autopilot";

/** Opens the id of the message that asks a thread to resolve its pull request's conflicts. */
export const FACTORY_CONFLICT_MESSAGE = "factory-merge-conflict-message:";

/** The label of an item that waits on the owner: Factory never starts it by itself or next. */
export const FACTORY_NEEDS_OWNER_LABEL = "needs-owner";

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 } as const;

/**
 * While a delivery is in progress, a next start compares this many of its first candidates with
 * the files running deliveries touch, and tries those that touch none first.
 */
export const FACTORY_NEXT_OVERLAP_CANDIDATES = 20;

/**
 * The order Factory starts queued items in: highest priority first, then created first, an item
 * without a creation time last, then by item id, so the order sources list items in never counts.
 */
const factoryNextPickOrder = (
  left: Pick<WorkItemSummary, "ref" | "priority" | "createdAt">,
  right: Pick<WorkItemSummary, "ref" | "priority" | "createdAt">,
): number => {
  const rank = (item: Pick<WorkItemSummary, "priority">) =>
    item.priority === null ? 3 : PRIORITY_RANK[item.priority];
  const created = (item: Pick<WorkItemSummary, "createdAt">) => {
    const time = item.createdAt === undefined ? Number.NaN : Date.parse(item.createdAt);
    return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
  };
  const [a, b] = [created(left), created(right)];
  const [x, y] = [left.ref.itemId, right.ref.itemId];
  return (
    rank(left) - rank(right) || (a === b ? 0 : a < b ? -1 : 1) || (x === y ? 0 : x < y ? -1 : 1)
  );
};

type PickItem = Pick<WorkItemSummary, "ref" | "priority" | "blockedBy">;

/**
 * The queued items Factory starts before their own priority would place them: each that a queued
 * item of higher priority waits on, directly or through other waiting items, with the highest
 * such priority and the nearest item holding it, keyed by `workItemRefString`. `queued` is every
 * queued item, those waiting on others too; a cycle of waits visits each item once.
 */
export const factoryPickLifts = <Item extends PickItem>(
  queued: ReadonlyArray<Item>,
): ReadonlyMap<string, { readonly priority: WorkPriority; readonly before: Item }> => {
  const rank = (priority: WorkItemSummary["priority"]) =>
    priority === null ? 3 : PRIORITY_RANK[priority];
  const waiters = new Map<string, Array<Item>>();
  for (const item of queued) {
    for (const itemId of item.blockedBy) {
      const blocker = workItemRefString({ sourceId: item.ref.sourceId, itemId });
      const list = waiters.get(blocker);
      if (list === undefined) waiters.set(blocker, [item]);
      else list.push(item);
    }
  }
  const lifts = new Map<string, { readonly priority: WorkPriority; readonly before: Item }>();
  for (const item of queued) {
    const key = workItemRefString(item.ref);
    const seen = new Set([key]);
    let best: Item | undefined;
    // Breadth first, so of the waiting items with the highest priority the nearest is named.
    const pending = [...(waiters.get(key) ?? [])];
    for (let index = 0; index < pending.length; index++) {
      const waiter = pending[index]!;
      const waiterKey = workItemRefString(waiter.ref);
      if (seen.has(waiterKey)) continue;
      seen.add(waiterKey);
      if (
        waiter.priority !== null &&
        (best === undefined || rank(waiter.priority) < rank(best.priority))
      ) {
        best = waiter;
      }
      pending.push(...(waiters.get(waiterKey) ?? []));
    }
    if (best !== undefined && best.priority !== null && rank(best.priority) < rank(item.priority)) {
      lifts.set(key, { priority: best.priority, before: best });
    }
  }
  return lifts;
};

/** `factoryNextPickOrder` over `queued`, each item at the priority `factoryPickLifts` gives it. */
export const factoryLiftedPickOrder = <Item extends PickItem & Pick<WorkItemSummary, "createdAt">>(
  queued: ReadonlyArray<Item>,
) => {
  const lifts = factoryPickLifts(queued);
  const lifted = (item: Pick<WorkItemSummary, "ref" | "priority" | "createdAt">) => ({
    ...item,
    priority: lifts.get(workItemRefString(item.ref))?.priority ?? item.priority,
  });
  return (
    left: Pick<WorkItemSummary, "ref" | "priority" | "createdAt">,
    right: Pick<WorkItemSummary, "ref" | "priority" | "createdAt">,
  ): number => factoryNextPickOrder(lifted(left), lifted(right));
};

/**
 * A reviewer a project adds to its pipeline: a read-only agent that judges the verified commit
 * under the built-in review rules plus its own `instructions`. Null `model` uses the reviewer's.
 */
export const FactoryReviewerSpec = Schema.Struct({
  id: FactorySlug,
  name: FactoryText(60),
  instructions: FactoryText(4000),
  model: RoleProfile,
});
export type FactoryReviewerSpec = typeof FactoryReviewerSpec.Type;

/**
 * What a project changes in the standard pipeline. Reviewers run in order after verify, the
 * built-in code review first when `codeReview` is on; a pipeline needs at least one of them.
 */
export const FactoryPipelineSettings = Schema.Struct({
  /**
   * `automatic` starts the project's Ready items labeled `FACTORY_AUTOPILOT_LABEL` by itself, one
   * at a time, whenever a start may have become possible. A project with no stored value reads
   * `automatic`, so queueing an item is all it takes; `owner` pauses the queue.
   */
  start: Schema.Literals(["owner", "automatic"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("automatic" as const)),
  ),
  codeReview: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** `automatic` approves a parent's plan with tasks as it arrives, without waiting at the gate. */
  planApproval: Schema.Literals(["owner", "automatic"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("owner" as const)),
  ),
  reviewers: Schema.Array(FactoryReviewerSpec)
    .check(Schema.isMaxLength(FACTORY_REVIEWERS_MAX))
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** `automatic` merges a delivery's pull request as soon as it opens, its reviews passed. */
  merge: Schema.Literals(["owner", "automatic"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("owner" as const)),
  ),
});
export type FactoryPipelineSettings = typeof FactoryPipelineSettings.Type;

/** The parent branch pattern before a project changes it. */
const FACTORY_PARENT_BRANCH_PATTERN_DEFAULT = "release/{key}";

export const FACTORY_PROPOSE_AFTER_DAYS_MAX = 3650;

/** Where new work branches start and how a parent's own branch is named. */
export const FactoryBranchSettings = Schema.Struct({
  /**
   * Where an item with no parent starts: `default`, the remote's default branch, freshly
   * fetched; `checkout`, what the project folder has checked out (its remote branch when only
   * behind it).
   */
  topLevelStart: Schema.Literals(["default", "checkout"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("default" as const)),
  ),
  /** A parent item's branch name: `{key}` is the item's key, `{slug}` its title. */
  parentBranchPattern: TrimmedNonEmptyString.check(
    Schema.isMaxLength(200),
    Schema.makeFilter(
      (pattern) =>
        pattern.includes("{key}") ||
        "The parent branch pattern needs {key}, so each parent gets a branch of its own.",
    ),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(FACTORY_PARENT_BRANCH_PATTERN_DEFAULT))),
  /** Whether a parent branch's pull request opens as a draft. */
  parentPullRequestDraft: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type FactoryBranchSettings = typeof FactoryBranchSettings.Type;

/** What becomes of a delivery's branch and worktree once it ends. */
export const FactoryCleanupSettings = Schema.Struct({
  deleteRemoteAfterMerge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  deleteLocalAfterMerge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Only a clean one no thread works in; the branch it holds stays while it does. */
  removeWorktree: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /**
   * What a cancel leaves: `keep_local`, the branch here and nothing pushed; `push`, the branch
   * pushed too; `delete`, nothing, except commits no remote has.
   */
  onCancel: Schema.Literals(["keep_local", "push", "delete"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("keep_local" as const)),
  ),
  /** Days after which an ended delivery's unmerged branch is proposed for deletion; null never. */
  proposeAfterDays: Schema.NullOr(
    PositiveInt.check(Schema.isLessThanOrEqualTo(FACTORY_PROPOSE_AFTER_DAYS_MAX)),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});
export type FactoryCleanupSettings = typeof FactoryCleanupSettings.Type;

/**
 * A project's Factory settings, stored in Factory's own table. Absent keys decode to the
 * defaults, so a row saved by an older server keeps loading. A delivery refuses to start while
 * `verifyCommand` is null.
 */
export const FactoryProjectSettings = Schema.Struct({
  verifyCommand: Schema.NullOr(FactoryCommand).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /**
   * When set, runs in the delivery's worktree before each author's first turn (a single item's, or
   * each child's in the parent's worktree), under the verify timeout. A failure blocks the delivery.
   */
  setupCommand: Schema.NullOr(FactoryCommand).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /**
   * When set, runs on the base branch's merged commit after each merged delivery closes out, under
   * the verify timeout; null runs `verifyCommand` there instead. While its last run failed, a
   * scheduled `next` starts nothing.
   */
  mainCheckCommand: Schema.NullOr(FactoryCommand).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /** The model for each role's threads; null uses the default (the reviewer's is the author's). */
  roles: Schema.Struct({
    planner: RoleProfile,
    author: RoleProfile,
    reviewer: RoleProfile,
  }).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  limits: Schema.Struct({
    maxFixRounds: RoundLimit.pipe(Schema.withDecodingDefault(Effect.succeed(2))),
    maxReviewRounds: RoundLimit.pipe(Schema.withDecodingDefault(Effect.succeed(2))),
    /**
     * The rounds checks' and bots' feedback may start on a delivery's open pull request before it
     * blocks; a resume allows as many again. A person's comment always starts one.
     */
    maxFollowThroughRounds: RoundLimit.pipe(Schema.withDecodingDefault(Effect.succeed(3))),
    verifyTimeoutMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })).pipe(
      Schema.withDecodingDefault(Effect.succeed(30)),
    ),
    /**
     * How many of the project's deliveries may be in progress before `next` starts none; null
     * has no limit. Starting a named item is never limited.
     */
    maxActiveDeliveries: Schema.NullOr(PositiveInt).pipe(
      Schema.withDecodingDefault(Effect.succeed(null)),
    ),
  }).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Review findings at these severities block the delivery. */
  blockingSeverities: Schema.Array(FactoryFindingSeverity).pipe(
    Schema.withDecodingDefault(Effect.succeed(["high"] as const)),
  ),
  /** The effort option value high-risk tasks and later rounds use where the provider offers it. */
  highRiskEffort: TrimmedNonEmptyString.check(Schema.isMaxLength(64)).pipe(
    Schema.withDecodingDefault(Effect.succeed("xhigh")),
  ),
  pipelineId: FactorySlug.pipe(Schema.withDecodingDefault(Effect.succeed("standard"))),
  pipeline: FactoryPipelineSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  branches: FactoryBranchSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  cleanup: FactoryCleanupSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /**
   * `automatic` lets the project assistant authorize a brief the rater (a scheduled task's run)
   * proposed, within the project's caps and unless it changes Factory's own checks. Every other
   * brief, and every brief under `owner`, waits for the owner.
   */
  intake: Schema.Literals(["owner", "automatic"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("owner" as const)),
  ),
  /**
   * The order a delivery's pull requests merge in, by repository path relative to the project
   * folder; a repository it does not name merges after those it does. Empty for a project of one
   * repository.
   */
  repositoryMergeOrder: Schema.Array(FactoryWorkspaceRepositoryPath)
    .check(workspaceRepositoriesMax)
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type FactoryProjectSettings = typeof FactoryProjectSettings.Type;

/** What a main check runs: the saved main check command, else the verify command; null runs none. */
export const factoryMainCheckCommand = (
  settings: Pick<FactoryProjectSettings, "mainCheckCommand" | "verifyCommand">,
): FactoryCommand | null => settings.mainCheckCommand ?? settings.verifyCommand;

/** The rule files a project can override under `.foredeck/factory/prompts`. */
export const FactoryPromptName = Schema.Literals([
  "plan",
  "author",
  "review",
  "fix-verify",
  "fix-review",
  "fix-commit",
  "integrate",
]);
export type FactoryPromptName = typeof FactoryPromptName.Type;

/**
 * Where publication from a repository goes, as what publishes resolves it: each destination by its
 * role, since two remotes exchanging URLs leave any one set of them the same. Each list is sorted.
 */
const FactoryReviewedPublication = Schema.Struct({
  /** Where a push goes: the push URLs of the remote it picks, which can be its fetch URLs. */
  push: Schema.Array(Schema.String),
  /** That remote's fetch URLs, which name the pull request's head repository. */
  head: Schema.Array(Schema.String),
  /** The source control provider that would open the pull request. */
  provider: TrimmedNonEmptyString,
  /**
   * The repository that provider says it would open the pull request against. Null only when no
   * provider hosts the repository, so no pull request can be opened from it.
   */
  repository: Schema.NullOr(Schema.String),
  /** A hash of every `remote.*` and `url.*` Git setting, in Git's order. */
  remoteConfig: Schema.String,
});

/** A prompt override as an owner reviewed it: the SHA-256 of its text, or that none existed. */
const FactoryReviewedPromptOverride = Schema.Union([
  Schema.Literal("absent"),
  Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
]);

/**
 * What an owner reviewed for one delivery: it runs on these, never on project settings, which it
 * cannot widen. Every field is required, so a partial review cannot start anything; a defaulted
 * role holds what it resolved to. `verifyTimeoutMinutes` is per command; no aggregate budget
 * exists, though follow-through rounds stop at the project's default limit.
 */
export const FactoryReviewedExecution = Schema.Struct({
  receiptId: FactorySlug,
  reviewVersion: PositiveInt,
  roles: Schema.Struct({
    planner: ModelSelection,
    author: ModelSelection,
    reviewer: ModelSelection,
  }),
  verifyCommand: FactoryCommand,
  setupCommand: Schema.NullOr(FactoryCommand),
  limits: Schema.Struct({
    maxFixRounds: RoundLimit,
    maxReviewRounds: RoundLimit,
    maxFixCommitTurns: RoundLimit,
    verifyTimeoutMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
  }),
  blockingSeverities: Schema.Array(FactoryFindingSeverity),
  highRiskEffort: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  pipelineId: FactorySlug,
  repository: Schema.Struct({
    projectId: ProjectId,
    workspaceRoot: Schema.String,
    publication: FactoryReviewedPublication,
    /**
     * In a project of several repositories, each one a delivery spans, by its folder and its name
     * in the workspace, with where it publishes; `publication` is then the first one's. A
     * repository not listed is never published to. Absent for a project of one repository and
     * from reviews stored before.
     */
    repositories: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          name: FactoryWorkspaceRepositoryPath,
          path: Schema.String,
          publication: FactoryReviewedPublication,
        }),
      ).check(workspaceRepositoriesMax),
    ),
  }),
  runtimeCeiling: RuntimeMode,
  promptOverrides: Schema.Struct({
    plan: FactoryReviewedPromptOverride,
    author: FactoryReviewedPromptOverride,
    review: FactoryReviewedPromptOverride,
    "fix-verify": FactoryReviewedPromptOverride,
    "fix-review": FactoryReviewedPromptOverride,
    "fix-commit": FactoryReviewedPromptOverride,
    integrate: FactoryReviewedPromptOverride,
  }),
  /**
   * The pipeline the owner reviewed, its reviewers running on the reviewer's selection (their
   * `model` is null). Absent from reviews made before pipelines: those run the built-in review
   * alone and wait for the owner at the plan gate.
   */
  pipeline: Schema.optionalKey(FactoryPipelineSettings),
});
export type FactoryReviewedExecution = typeof FactoryReviewedExecution.Type;

/** A full Git object id (SHA-1 or SHA-256). */
const FactoryGitObjectId = Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/));

/** One repository's head commit when a workspace's verify ran. */
const FactoryVerifyReceiptRepository = Schema.Struct({
  path: FactoryWorkspaceRepositoryPath,
  headSha: FactoryGitObjectId,
});

const verifyReceiptSummaryFields = {
  /**
   * The verified commit and tree. For a workspace of several repositories each holds one identity
   * computed from all of them, whose own head commits are in `repositories`.
   */
  headSha: FactoryGitObjectId,
  tree: FactoryGitObjectId,
  startedAt: IsoDateTime,
  finishedAt: IsoDateTime,
  /** Null when the process ended without an exit code (killed on timeout or by a signal). */
  code: Schema.NullOr(Schema.Int),
  timedOut: Schema.Boolean,
  durationMs: NonNegativeInt,
  /**
   * Each repository's head commit, for a workspace of several repositories. Absent for a project
   * of one repository and from older servers; a list this build cannot read is left out.
   */
  repositories: ForwardCompatibleOptional(
    Schema.Array(FactoryVerifyReceiptRepository).check(workspaceRepositoriesMax),
  ),
};

/**
 * The number Factory's evidence folder gave a delivery's verify run or accepted review
 * (`verify-<n>`, `review-<n>`): from 1, never reused within the delivery, and never a path.
 */
const FactoryEvidenceNumber = PositiveInt;

/**
 * What clients see of a verify run: never the log, its path or the command line. A blocked
 * delivery read alone carries its blocking log's bounded end as `FactoryDelivery.blockLog`.
 */
export const FactoryVerifyReceiptSummary = Schema.Struct({
  ...verifyReceiptSummaryFields,
  /** The run's number, named by the stage attempt that produced it; older servers send none. */
  number: Schema.optionalKey(FactoryEvidenceNumber),
});
export type FactoryVerifyReceiptSummary = typeof FactoryVerifyReceiptSummary.Type;

/**
 * The server's record of one verify command run against one commit and tree (port of Looper's
 * receipt). Kept in the delivery's evidence folder under T3 home.
 */
export const FactoryVerifyReceipt = Schema.Struct({
  version: PositiveInt,
  ...verifyReceiptSummaryFields,
  command: FactoryCommand,
  settingsHash: TrimmedNonEmptyString,
  platform: TrimmedNonEmptyString,
  logPath: TrimmedNonEmptyString,
  outputHash: TrimmedNonEmptyString,
});
export type FactoryVerifyReceipt = typeof FactoryVerifyReceipt.Type;

/**
 * A review summary lists at most this many entries of each detail list, and cuts each text to
 * this length. Stored delivery state decodes with these bounds, so they never shrink; raising
 * them makes older clients leave out the reviews that use the room.
 */
export const FACTORY_REVIEW_DETAILS_MAX = 20;
export const FACTORY_REVIEW_DETAIL_MAX_LENGTH = 500;

const FactoryReviewDetailText = FactoryText(FACTORY_REVIEW_DETAIL_MAX_LENGTH);
const reviewDetailsMax = Schema.isMaxLength(FACTORY_REVIEW_DETAILS_MAX);

/** One finding as clients see it. */
const FactoryReviewFindingDetail = Schema.Struct({
  id: FactorySlug,
  severity: FactoryFindingSeverity,
  required: Schema.Boolean,
  /** Whether its severity was one the project blocks on when the review was judged. */
  blocking: Schema.Boolean,
  /**
   * In a workspace of several repositories, the one `file` is in, and `file` is relative to it.
   * Absent for a project of one repository, whose `file` is relative to its root.
   */
  repository: Schema.optionalKey(FactoryWorkspaceRepositoryPath),
  file: FactoryRepoPath,
  /** Null when the finding concerns the whole file. */
  line: Schema.NullOr(PositiveInt),
  detail: FactoryReviewDetailText,
});

/**
 * A criterion the reviewer found failed or could not test. Each blocks the review unless it is
 * left to the pull request or the owner.
 */
const FactoryReviewCriterionDetail = Schema.Struct({
  criterion: PositiveInt,
  status: Schema.Literals(["failed", "untested"]),
  /** The reviewer's account of it, without its paths. */
  detail: FactoryReviewDetailText,
  /**
   * What only the owner can decide or supply to meet it, as the reviewer put it. Absent when the
   * reviewer named none, and from older servers.
   */
  ownerDecision: Schema.optionalKey(FactoryReviewDetailText),
  /**
   * Set when the criterion is not review's to check, so it does not block: the pull request
   * stage checks it against the body, or it is left for the owner. Its `detail` is the evidence
   * the pull request and the owner read. Absent from older servers.
   */
  leftFor: Schema.optionalKey(Schema.Literals(["pull_request", "owner"])),
});

/**
 * What a review raised, bounded for clients: its findings, the criteria it did not verify and the
 * evidence it found missing (each of the last two blocks the review). The full review stays in the
 * delivery's evidence; entries past a list's cap are counted in `omitted`, not sent.
 */
export const FactoryReviewDetails = Schema.Struct({
  findings: Schema.Array(FactoryReviewFindingDetail).check(reviewDetailsMax),
  criteria: Schema.Array(FactoryReviewCriterionDetail).check(reviewDetailsMax),
  missingEvidence: Schema.Array(FactoryReviewDetailText).check(reviewDetailsMax),
  omitted: Schema.Struct({
    findings: NonNegativeInt,
    criteria: NonNegativeInt,
    missingEvidence: NonNegativeInt,
  }),
});
export type FactoryReviewDetails = typeof FactoryReviewDetails.Type;

/** What clients see of a review round: the verdict and counts, and what it raised, bounded. */
export const FactoryReviewSummary = Schema.Struct({
  /** For a workspace of several repositories, the identity its verify receipt computes from all. */
  headSha: FactoryGitObjectId,
  verdict: FactoryReviewVerdict,
  blocking: Schema.Boolean,
  findings: Schema.Struct({ high: NonNegativeInt, medium: NonNegativeInt, low: NonNegativeInt }),
  reviewedAt: IsoDateTime,
  /** The project reviewer whose pass this was; absent for the built-in review and older servers. */
  reviewer: Schema.optionalKey(Schema.Struct({ id: FactorySlug, name: FactoryText(60) })),
  /** The review's number, named by the stage attempt that accepted it; older servers send none. */
  number: Schema.optionalKey(FactoryEvidenceNumber),
  /** Absent from older servers, and for reviews accepted before servers kept details. */
  details: Schema.optionalKey(FactoryReviewDetails),
  /** The criteria the review judged, as the reviewer stated them; absent when it stated none. */
  criteria: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ criterion: PositiveInt, requirement: FactoryReviewDetailText }),
    ).check(reviewDetailsMax),
  ),
});
export type FactoryReviewSummary = typeof FactoryReviewSummary.Type;

/**
 * A literal set a newer server may grow: a value this build does not know decodes as
 * `fallback` instead of failing the payload around it. Encoding is unchanged.
 */
const literalsOr = <const L extends ReadonlyArray<string>>(literals: L, fallback: L[number]) => {
  const known = Schema.is(Schema.Literals(literals));
  return Schema.String.pipe(
    Schema.decodeTo(
      Schema.Literals(literals),
      SchemaTransformation.transform<L[number], string>({
        decode: (value) => (known(value) ? value : fallback),
        encode: (value) => value,
      }),
    ),
  );
};

/**
 * A server→client list whose entries a newer server may send unreadable: each is decoded alone and
 * a failing one left out. Unlike `ForwardCompatibleArray` it carries plain values, since an RPC
 * result first checks the raw value against the encoded schema, which would drop that array's
 * fallback and fail the whole response on one bad entry.
 */
const ForwardCompatibleList = <A, I>(entry: Schema.Codec<A, I>) => {
  const decodeEntry = Schema.decodeUnknownOption(entry);
  const encodeEntry = Schema.encodeOption(entry);
  return Schema.Array(Schema.Unknown).pipe(
    Schema.decodeTo(
      Schema.Array(Schema.toType(entry)),
      SchemaTransformation.transform<ReadonlyArray<A>, ReadonlyArray<unknown>>({
        decode: (values) => values.flatMap((value) => Option.toArray(decodeEntry(value))),
        encode: (entries) => entries.flatMap((value) => Option.toArray(encodeEntry(value))),
      }),
    ),
  );
};

const FactoryDeliveryStage = Schema.Struct({
  name: literalsOr([...FACTORY_STAGE_NAMES, "unknown"], "unknown"),
  kind: literalsOr([...FACTORY_STAGE_KINDS, "unknown"], "unknown"),
});

/**
 * What an attempt's provider turns used, summed over the turns of its own run: input tokens
 * (cache reads included), the part read from the prompt cache, output tokens, and the highest
 * context any of its turns reached. Absent from older servers and for a provider that reports none.
 */
export const FactoryStageRunUsage = Schema.Struct({
  inputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  /** Absent when no turn reported its context. */
  peakContextTokens: Schema.optionalKey(NonNegativeInt),
});
export type FactoryStageRunUsage = typeof FactoryStageRunUsage.Type;

/** A snapshot carries at most this many stage attempts: the delivery's newest. */
export const FACTORY_SNAPSHOT_STAGE_RUNS_MAX = 50;

/**
 * One attempt of one stage as clients see it: never its evidence path, failure fingerprint or
 * log. From a newer server, a stage or outcome this build does not know decodes as `unknown`.
 */
export const FactoryStageRunSummary = Schema.Struct({
  stage: literalsOr([...FACTORY_STAGE_NAMES, "unknown"], "unknown"),
  /** 1-based, counted per stage of the delivery. */
  attempt: PositiveInt,
  /** Null while the attempt is active. */
  outcome: Schema.NullOr(literalsOr([...FACTORY_STAGE_OUTCOMES, "unknown"], "unknown")),
  /** The thread doing the attempt's work, for agent stages once it is launched. */
  threadId: Schema.optionalKey(ThreadId),
  startedAt: IsoDateTime,
  /** Absent while the attempt is active. */
  finishedAt: Schema.optionalKey(IsoDateTime),
  /**
   * The `number` of the receipt the attempt's command produced, or of the review the attempt
   * accepted. Absent when it produced none (a refused run, a failure before any, a stop or cancel
   * first, or an attempt still active) and from older servers: clients attach a receipt or review
   * to an attempt only by these, never by its times.
   */
  receiptNumber: Schema.optionalKey(FactoryEvidenceNumber),
  reviewNumber: Schema.optionalKey(FactoryEvidenceNumber),
  usage: Schema.optionalKey(FactoryStageRunUsage),
});
export type FactoryStageRunSummary = typeof FactoryStageRunSummary.Type;

/** One count a delivery may spend, as it stands now. */
const FactoryAllowanceCount = Schema.Struct({
  used: NonNegativeInt,
  limit: NonNegativeInt,
  remaining: NonNegativeInt,
});

/**
 * What a delivery has spent of what it may. A repair turn answers one failed verify or blocking
 * review, so these count turns while `attempts` counts every verify and review it ran: one repair
 * and two review attempts is the ordinary shape of a review that asked for one fix.
 */
export const FactoryDeliveryAllowance = Schema.Struct({
  /**
   * `whole_delivery`: what its owner's review approved, kept across stops, resumes and restarts.
   * `since_resume`: a delivery started without a review, whose counts a resume starts over.
   */
  counted: literalsOr(["whole_delivery", "since_resume", "unknown"], "unknown"),
  /** Repair turns answering a failed verify. Null for a parent, which has no repair round. */
  verificationFixes: Schema.NullOr(FactoryAllowanceCount),
  /** Repair turns answering a blocking review. Null for a parent, which has no repair round. */
  reviewFollowUps: Schema.NullOr(FactoryAllowanceCount),
  /** Mechanical turns that settle the branch. */
  fixCommitTurns: FactoryAllowanceCount,
  attempts: Schema.Struct({ verify: NonNegativeInt, review: NonNegativeInt }),
});
export type FactoryDeliveryAllowance = typeof FactoryDeliveryAllowance.Type;

/** The pull request a delivery opened. */
const FactoryDeliveryPullRequest = Schema.Struct({
  number: PositiveInt,
  url: Schema.String,
  /** The thread it is linked to, whose checkout holds its changes. */
  threadId: Schema.optionalKey(ThreadId),
  /** How it left `open`, once the delivery took that; absent while it is open. */
  outcome: Schema.optionalKey(literalsOr(["merged", "closed", "unknown"], "unknown")),
});

/**
 * What the delivery's Work item says now, on a listing. Factory only reads these: what a source
 * says of an item and how its delivery stands are separate facts, and neither moves the other.
 */
export const FactoryDeliverySource = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  status: WorkStatus,
  /** The source's own name for the status, where it has one. */
  statusName: Schema.NullOr(Schema.String),
  /** The human the source assigns it to, never the agents that work on it. */
  assignee: Schema.NullOr(Schema.String),
});
export type FactoryDeliverySource = typeof FactoryDeliverySource.Type;

/**
 * The delivery's Work item as a list row draws and edits it, on a listing: the row's fields and
 * the revision a rename is checked against, never its body, links or blockers.
 */
export const FactoryDeliveryItem = Schema.Struct({
  kind: WorkItemSummary.fields.kind,
  key: WorkItemSummary.fields.key,
  title: WorkItemSummary.fields.title,
  status: WorkItemSummary.fields.status,
  nativeStatus: WorkItemSummary.fields.nativeStatus,
  nativeType: WorkItemSummary.fields.nativeType,
  priority: WorkItemSummary.fields.priority,
  nativePriority: WorkItemSummary.fields.nativePriority,
  labels: WorkItemSummary.fields.labels,
  assignee: WorkItemSummary.fields.assignee,
  updatedAt: WorkItemSummary.fields.updatedAt,
  revision: WorkItemSummary.fields.revision,
  invalid: WorkItemSummary.fields.invalid,
});
export type FactoryDeliveryItem = typeof FactoryDeliveryItem.Type;

/** What a listing sends of an item's summary; see `FactoryDeliveryItem`. */
export const factoryDeliveryItem = (summary: WorkItemSummary): FactoryDeliveryItem => ({
  kind: summary.kind,
  key: summary.key,
  title: summary.title,
  status: summary.status,
  nativeStatus: summary.nativeStatus,
  ...(summary.nativeType === undefined ? {} : { nativeType: summary.nativeType }),
  priority: summary.priority,
  ...(summary.nativePriority === undefined ? {} : { nativePriority: summary.nativePriority }),
  labels: summary.labels,
  assignee: summary.assignee,
  updatedAt: summary.updatedAt,
  revision: summary.revision,
  invalid: summary.invalid,
});

/** A listed item as a Work row reads it; what a listing leaves out reads as nothing. */
export const factoryDeliveryItemSummary = (
  ref: WorkItemRef,
  item: FactoryDeliveryItem,
): WorkItemSummary => ({
  ...item,
  ref,
  blocked: false,
  parent: null,
  blockedBy: [],
  url: null,
});

/**
 * What one role runs on. `selection` is what it actually asks for: its latest turn's, escalation
 * included, or its launch's. `binding` is `reviewed` when the owner's review binds it (value in
 * `reviewed`, which `selection` can differ from), else `read_now`. `acknowledged` is only what a
 * provider reported, never a copy of the request.
 */
export const FactoryRoleExecution = Schema.Struct({
  role: literalsOr(["planner", "author", "reviewer", "unknown"], "unknown"),
  selection: ModelSelection,
  binding: literalsOr(["reviewed", "read_now", "unknown"], "unknown"),
  reviewed: Schema.optionalKey(ModelSelection),
  acknowledged: Schema.optionalKey(ModelSelection),
});
export type FactoryRoleExecution = typeof FactoryRoleExecution.Type;

/** What each role a delivery uses runs on, in plan, author, review order. */
export const FactoryDeliveryExecution = Schema.Struct({
  roles: ForwardCompatibleList(FactoryRoleExecution),
});
export type FactoryDeliveryExecution = typeof FactoryDeliveryExecution.Type;

/**
 * The end of the verify output that blocked a delivery, bounded and without terminal control
 * sequences: text only, never the log's path or the command line. `cut` says the log holds more.
 */
export const FactoryDeliveryBlockLog = Schema.Struct({
  text: Schema.String,
  cut: Schema.Boolean,
});
export type FactoryDeliveryBlockLog = typeof FactoryDeliveryBlockLog.Type;

/**
 * What a delivery blocked at its verify stage knows about trying again: whether its last two verify
 * receipts ran on the same commit, and whether the verify command saved now differs from the one
 * its last receipt ran, with when the settings holding it were last saved. Facts only, never a
 * command.
 */
export const FactoryVerifyBlockFacts = Schema.Struct({
  sameHead: Schema.Boolean,
  commandChanged: Schema.Boolean,
  savedAt: Schema.optionalKey(IsoDateTime),
});
export type FactoryVerifyBlockFacts = typeof FactoryVerifyBlockFacts.Type;

/**
 * A delivery as clients see it. From a newer server, an unknown status, stage name, stage kind or
 * attempt outcome decodes as `unknown` (show it read-only, offer no controls), unknown fields are
 * dropped, and an unreadable receipt, review summary or attempt is left out, not fatal.
 */
/** At most this many pending actions cross the wire for one delivery; the rest are counted. */
export const FACTORY_PENDING_ACTIONS_MAX = 10;
/** The most of a provider's own reason that crosses the wire with one. */
export const FACTORY_PENDING_REASON_MAX = 500;

/**
 * One thing a delivery is waiting on someone for, as the server read it: a request on one of its
 * threads, its plan gate, or a mode the provider's host policy refused. Clients word it through
 * `@t3tools/shared/fd/approvals`, so an unfamiliar `kind` reads as unknown rather than failing.
 */
export const FactoryPendingAction = Schema.Struct({
  kind: Schema.String,
  /** Whose work the run that asked is; null without a run. */
  runClass: Schema.NullOr(Schema.Literals(["factory", "explicit", "unknown"])),
  /** The mode the asking thread runs in; null when none does. */
  runtimeMode: Schema.NullOr(RuntimeMode),
  /** Where it is decided; null when no thread exists yet, so it is decided on the delivery. */
  threadId: Schema.NullOr(ThreadId),
  projectId: ProjectId,
  requestId: Schema.NullOr(Schema.String),
  capability: Schema.Literals(["live", "message", "not_resumable"]),
  /** Why the provider says it asks, when it says. */
  reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(FACTORY_PENDING_REASON_MAX))),
  /**
   * The Work item whose delivery decides it, for what no thread asks: a parent lists its awaited
   * child's this way, and that is decided on the child.
   */
  item: Schema.optionalKey(WorkItemRef),
  /** For a mode the host refused: the provider, and the modes it could run instead. */
  refused: Schema.optionalKey(
    Schema.Struct({
      provider: Schema.String,
      driver: Schema.String,
      /** What the policy allows, as the provider read it. */
      detail: Schema.optionalKey(Schema.String),
      /** How the owner chooses another mode. */
      choose: Schema.Literals(["resume", "thread", "automatic_turn", "review", "before_review"]),
      alternatives: Schema.Array(RuntimeMode),
    }),
  ),
});
export type FactoryPendingAction = typeof FactoryPendingAction.Type;

/**
 * A bounded list of pending actions. `complete` is false when its requests could not be read, so
 * an empty list never reads as nothing waiting.
 */
export const FactoryPendingActions = Schema.Struct({
  items: ForwardCompatibleArray(FactoryPendingAction),
  omitted: NonNegativeInt,
  complete: Schema.Boolean,
});
export type FactoryPendingActions = typeof FactoryPendingActions.Type;

/** Cuts a delivery's pending actions to what crosses the wire, counting what it leaves out. */
export const boundedPendingActions = (
  actions: ReadonlyArray<FactoryPendingAction>,
  complete: boolean,
): FactoryPendingActions => ({
  items: actions.slice(0, FACTORY_PENDING_ACTIONS_MAX),
  omitted: Math.max(0, actions.length - FACTORY_PENDING_ACTIONS_MAX),
  complete,
});

/** What became of an ended delivery's branch, here and on the project's remote. */
export const FactoryBranchCleanup = Schema.Struct({
  local: literalsOr(["deleted", "kept", "absent", "unknown"], "unknown"),
  remote: literalsOr(["deleted", "kept", "absent", "unknown"], "unknown"),
  /** The deleted branch's last commit, to bring it back from. */
  sha: Schema.optionalKey(Schema.String),
  /**
   * Why a kept one stays: `setting`, `failed`, or branch cleanup's `BranchKeepReason`, as text so
   * this module does not import that one. A client shows a reason it does not know as none.
   */
  reason: Schema.optionalKey(Schema.String),
});
export type FactoryBranchCleanup = typeof FactoryBranchCleanup.Type;

/**
 * One repository of a delivery's workspace and what the delivery did in it. A repository it did
 * not change has no pull request.
 */
export const FactoryDeliveryRepository = Schema.Struct({
  path: FactoryWorkspaceRepositoryPath,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  /** Checked out by the repository that pins it, so it has no worktree of its own. */
  submodule: Schema.Boolean,
  baseBranch: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  changed: Schema.Boolean,
  /** Absent before its checkout exists. */
  headSha: Schema.optionalKey(FactoryGitObjectId),
  /** Absent until the delivery opens one in it. */
  pullRequest: ForwardCompatibleOptional(FactoryDeliveryPullRequest),
  /** Set once the delivery ended and its branch here was looked at. */
  branchCleanup: ForwardCompatibleOptional(FactoryBranchCleanup),
});
export type FactoryDeliveryRepository = typeof FactoryDeliveryRepository.Type;

export const FactoryDelivery = Schema.Struct({
  deliveryId: FactoryDeliveryId,
  projectId: ProjectId,
  itemRef: WorkItemRef,
  /** Set on a planned child. */
  parentId: Schema.optionalKey(FactoryDeliveryId),
  /** A parent's child deliveries in plan order, once its plan is approved. */
  childIds: Schema.Array(FactoryDeliveryId),
  status: literalsOr([...FACTORY_DELIVERY_STATUSES, "unknown"], "unknown"),
  /** Absent before the first stage starts. */
  stage: Schema.optionalKey(FactoryDeliveryStage),
  /** Repair rounds spent on the current task, counted against the project's limits. */
  rounds: Schema.Struct({ fix: NonNegativeInt, review: NonNegativeInt }),
  branch: Schema.optionalKey(Schema.String),
  worktreePath: Schema.optionalKey(Schema.String),
  /** The latest thread of each role. */
  threads: Schema.Struct({
    planner: Schema.optionalKey(ThreadId),
    author: Schema.optionalKey(ThreadId),
    reviewer: Schema.optionalKey(ThreadId),
  }),
  receipts: ForwardCompatibleList(FactoryVerifyReceiptSummary),
  reviews: ForwardCompatibleList(FactoryReviewSummary),
  /**
   * The newest stage attempts, at most `FACTORY_SNAPSHOT_STAGE_RUNS_MAX`, in the order they
   * started. Older servers send none.
   */
  stageRuns: ForwardCompatibleList(FactoryStageRunSummary).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /**
   * The plan of the delivery's current plan round while one is recorded: its tasks and the
   * planner's note, never its evidence. A parent waiting at the plan gate waits on this one, which
   * the owner edits, rejects or replans. Absent from servers from before planning; from a newer
   * server, a plan this build cannot read is left out instead of failing the snapshot.
   */
  plan: ForwardCompatibleOptional(FactoryPlan),
  /** Why the delivery waits on the owner, at a gate or blocked; absent when it does not. */
  needsYou: Schema.optionalKey(Schema.String),
  /**
   * Which reason blocked it, beside `needsYou`'s sentence. Absent unless blocked, when the server
   * recorded none, and from older servers; a newer server's reason reads as unknown.
   */
  blockReason: Schema.optionalKey(literalsOr([...FACTORY_BLOCK_REASONS, "unknown"], "unknown")),
  /**
   * For a delivery blocked `owner_decision`: the thread that asked, where the owner's reply answers
   * and resumes it. Absent otherwise and from older servers.
   */
  askingThreadId: Schema.optionalKey(ThreadId),
  /**
   * For a blocked delivery whose block names a command the owner runs to clear it, such as the one
   * that adds a credential's missing scope: that command, whole. Absent otherwise and from older
   * servers.
   */
  blockCommand: Schema.optionalKey(Schema.String),
  /**
   * Set while the effect the delivery awaits is marked as waiting for a project assistant slot.
   * It never means the owner has anything to do. Absent otherwise and from older servers.
   */
  capacityWait: Schema.optionalKey(Schema.Boolean),
  /**
   * A note Factory took for the owner without blocking, until its pull request opens: such as a
   * push its credential will be refused for a missing token scope. It never blocks the delivery.
   * Absent otherwise and from older servers.
   */
  note: Schema.optionalKey(Schema.String),
  /**
   * Set while the run its stage awaits failed on the model's usage limit: the stage continues by
   * itself at `resetAt`, or on another model the owner picks. It never means the owner has anything
   * to do. Absent otherwise and from older servers.
   */
  limitWait: Schema.optionalKey(
    Schema.Struct({ resetAt: IsoDateTime, instanceId: Schema.String, model: Schema.String }),
  ),
  /** Absent from older servers, which report `rounds` alone. */
  allowance: ForwardCompatibleOptional(FactoryDeliveryAllowance),
  /**
   * Absent until it opens one, and from older servers. For a workspace of several repositories,
   * the first open one of `repositories`, so a client that reads no list still links one.
   */
  pullRequest: ForwardCompatibleOptional(FactoryDeliveryPullRequest),
  /**
   * Each repository of its workspace, for a project of several; absent for a project of one and
   * from older servers. An entry this build cannot read is left out, and a list past
   * `FACTORY_WORKSPACE_REPOSITORIES_MAX` is refused on encode, so a server cuts it.
   */
  repositories: ForwardCompatibleOptional(
    ForwardCompatibleList(FactoryDeliveryRepository).check(workspaceRepositoriesMax),
  ),
  /**
   * Whether anything of it is under way now, rather than it resting on its owner or its pull
   * request. Absent from older servers, which cannot say.
   */
  proceeding: Schema.optionalKey(Schema.Boolean),
  /**
   * What its Work item says now: only on a listing, only for a delivery not done or cancelled, and
   * absent when its source could not be read in time.
   */
  source: ForwardCompatibleOptional(FactoryDeliverySource),
  /**
   * Its Work item as a row draws and edits it: on a listing, only for a delivery not done or
   * cancelled, and absent when its source could not be read in time and from older servers.
   */
  item: ForwardCompatibleOptional(FactoryDeliveryItem),
  /**
   * The project assistant's rank for its idea, on a listing, ended or not; null when the idea has
   * no rank, and absent when the assistant never managed it. Not the Work item's own priority.
   */
  queuePriority: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  /**
   * What it waits on someone for: only on a listing, only for a delivery not done or cancelled, and
   * absent while nothing does.
   */
  pendingActions: ForwardCompatibleOptional(FactoryPendingActions),
  /**
   * What each of its roles runs on: only when one delivery is read, since it takes a read per thread
   * that a listing refetched on every step must not cost. Absent from older servers.
   */
  execution: ForwardCompatibleOptional(FactoryDeliveryExecution),
  /**
   * The end of the failed verify that blocked it: only when one delivery is read, since a listing
   * refetched on every step must not grow. Absent otherwise, when the log could not be read, and
   * from older servers.
   */
  blockLog: ForwardCompatibleOptional(FactoryDeliveryBlockLog),
  /**
   * Set while it is blocked at its verify stage, when the server read the project's settings.
   * Absent otherwise and from older servers.
   */
  verifyBlock: ForwardCompatibleOptional(FactoryVerifyBlockFacts),
  /** Set once it ended and its branch was looked at; absent before, and from older servers. */
  branchCleanup: ForwardCompatibleOptional(FactoryBranchCleanup),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type FactoryDelivery = typeof FactoryDelivery.Type;

export const FactorySettingsGetInput = Schema.Struct({ projectId: ProjectId });
export type FactorySettingsGetInput = typeof FactorySettingsGetInput.Type;

/**
 * The last run of a project's main check: the commit it checked and whether it passed (exited 0
 * in time). `code` is null when it timed out or a signal ended it. Its log stays on the server.
 */
export const FactoryMainCheckResult = Schema.Struct({
  commit: Schema.String,
  passed: Schema.Boolean,
  code: Schema.NullOr(Schema.Int),
  timedOut: Schema.Boolean,
  finishedAt: Schema.String,
});
export type FactoryMainCheckResult = typeof FactoryMainCheckResult.Type;

/** A main check asked for and not yet ended: the commit it checks once read, and when it was asked for. */
export const FactoryMainCheckRunning = Schema.Struct({
  commit: Schema.NullOr(Schema.String),
  startedAt: IsoDateTime,
});
export type FactoryMainCheckRunning = typeof FactoryMainCheckRunning.Type;

/**
 * The project's last automatic start attempt, with only the facts its sentence needs (see
 * `FactoryService.FactoryStartNextResult`): `main_failing` met a failed main check,
 * `main_checking` one queued or running, on `commit` once read. Log paths stay on the server.
 */
/**
 * The source, and the task file in it, an incomplete listing stopped at. `files` are the file's
 * name and, for an id it shares, the other files' names: never a path. `problem` is the file's
 * diagnostic code (`conflict_markers`, `duplicate_id`, ...), never a raw error.
 */
export const FactoryQueueHolding = Schema.Struct({
  sourceId: Schema.String,
  source: Schema.String,
  item: Schema.optionalKey(
    Schema.Struct({
      ref: WorkItemRef,
      key: Schema.String,
      files: Schema.Array(Schema.String).check(Schema.isMaxLength(8)),
      problem: Schema.String,
    }),
  ),
});
export type FactoryQueueHolding = typeof FactoryQueueHolding.Type;

export const FactoryNextAttempt = Schema.Union([
  Schema.Struct({ type: Schema.Literal("started") }),
  Schema.Struct({
    type: Schema.Literal("nothing_ready"),
    incomplete: Schema.Boolean,
    /** What made it incomplete; absent from older servers and when it is complete. */
    holding: ForwardCompatibleOptional(FactoryQueueHolding),
  }),
  Schema.Struct({
    type: Schema.Literal("at_limit"),
    active: NonNegativeInt,
    limit: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("paused"),
    reason: Schema.String,
    stage: Schema.NullOr(FactoryStageName),
  }),
  Schema.Struct({ type: Schema.Literal("main_failing") }),
  Schema.Struct({ type: Schema.Literal("main_checking"), commit: Schema.NullOr(Schema.String) }),
  /** A delivery of the project waits for the usage limit of the model a new one would start on. */
  Schema.Struct({ type: Schema.Literal("usage_limited"), resetAt: IsoDateTime }),
  /**
   * The attempt failed on something other than one item, such as a fetch; Factory tries the
   * project again by itself at `retryAt`. Its cause stays in the server's log.
   */
  Schema.Struct({ type: Schema.Literal("failed"), retryAt: IsoDateTime }),
]);
export type FactoryNextAttempt = typeof FactoryNextAttempt.Type;

/**
 * Why starting an item failed for a reason of its own: `branch` no branch name could be taken for
 * it, `task_folder` its worktree's task folder could not be made, `item_unreadable` Work could not
 * read it, `parent_branch` its parent's branch could not be worked out, made or pushed.
 */
export const FactoryStartFailureReason = Schema.Literals([
  "branch",
  "task_folder",
  "item_unreadable",
  "parent_branch",
]);
export type FactoryStartFailureReason = typeof FactoryStartFailureReason.Type;

/**
 * A queued item Factory passes over because its last start failed for `reason`, `failures` times
 * in a row. It is tried again when it changes, or once `retryAt` has passed.
 */
export const FactoryNotStarted = Schema.Struct({
  itemRef: WorkItemRef,
  key: Schema.String,
  reason: FactoryStartFailureReason,
  failures: NonNegativeInt,
  retryAt: IsoDateTime,
});
export type FactoryNotStarted = typeof FactoryNotStarted.Type;

/** The project's last automatic start attempt and when it ended, as the server holds it in memory. */
export const FactoryNextStatus = Schema.Struct({
  attempt: FactoryNextAttempt,
  finishedAt: IsoDateTime,
  /** The items passed over after a failed start; absent from servers that do not skip them. */
  notStarted: Schema.optionalKey(Schema.Array(FactoryNotStarted)),
  /**
   * The Ready items the last attempt that read the queue put after the others, in its order,
   * because they name files a delivery in progress changes; absent when none.
   */
  overlapping: Schema.optionalKey(Schema.Array(WorkItemRef)),
});
export type FactoryNextStatus = typeof FactoryNextStatus.Type;

/** Replaces the project's settings; absent keys take the defaults. */
export const FactorySettingsSetInput = Schema.Struct({
  projectId: ProjectId,
  settings: FactoryProjectSettings,
});
export type FactorySettingsSetInput = typeof FactorySettingsSetInput.Type;

/** Asks what the project's canonical checkout offers as verify and setup commands. */
export const FactoryCommandDiscoverInput = Schema.Struct({ projectId: ProjectId });
export type FactoryCommandDiscoverInput = typeof FactoryCommandDiscoverInput.Type;

/**
 * A command to offer the owner, never run or saved by being proposed. `script` is a script of the
 * checkout's `package.json`, `preset` one Factory ships. `purpose` says which field it suits;
 * `any` suits either.
 */
export const FactoryCommandProposal = Schema.Struct({
  /** Stable within one answer: `script:<name>` or `preset:<name>`. */
  id: Schema.String,
  label: Schema.String,
  source: literalsOr(["script", "preset", "unknown"], "unknown"),
  purpose: literalsOr(["verify", "setup", "any"], "any"),
  command: FactoryCommand,
});
export type FactoryCommandProposal = typeof FactoryCommandProposal.Type;

/** A package manager's install and the lockfile that names it. */
export const FactoryLockfileSetup = Schema.Struct({
  command: FactoryCommand,
  lockfile: Schema.String,
});
export type FactoryLockfileSetup = typeof FactoryLockfileSetup.Type;

/**
 * What discovery read of the checkout and what it proposes from that. `scripts` says how the read of
 * `package.json` went, so a checkout with nothing to offer reads differently from one Factory could
 * not read. `packageManager` is the one the checkout's lockfile names; null without a lockfile.
 */
export const FactoryCommandDiscovery = Schema.Struct({
  scripts: literalsOr(["found", "none", "no_package_json", "unreadable", "unknown"], "unknown"),
  packageManager: Schema.NullOr(Schema.String),
  /** Every package manager lockfile the checkout holds; more than one makes the choice a guess. */
  lockfiles: Schema.Array(Schema.String),
  /**
   * What a delivery runs as setup while none is saved: the install of the one package manager
   * whose lockfile the checkout holds. Null without a lockfile, with several managers', or from a
   * server before this default.
   */
  defaultSetup: Schema.NullOr(FactoryLockfileSetup).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  proposals: ForwardCompatibleList(FactoryCommandProposal),
  /** The scripts left out past the bound, or for names no command can carry. */
  omittedScripts: NonNegativeInt,
});
export type FactoryCommandDiscovery = typeof FactoryCommandDiscovery.Type;

/** A command to check as the verify runner would resolve it; nothing saves or runs it. */
export const FactoryCommandValidateInput = Schema.Struct({
  projectId: ProjectId,
  command: FactoryCommand,
});
export type FactoryCommandValidateInput = typeof FactoryCommandValidateInput.Type;

/**
 * What resolving a command in the server's real environment found, without running it. `found` means
 * only that the executable and any runtime its script names exist, not that the command passes. A
 * problem is an answer rather than a failure: a command may be right for a worktree the checkout
 * does not resemble yet, so the owner decides.
 */
export const FactoryCommandValidation = Schema.Struct({
  status: literalsOr(
    ["found", "missing_executable", "missing_runtime", "not_executable", "batch_script", "unknown"],
    "unknown",
  ),
  /** Where the executable resolved; null when it did not. */
  resolvedPath: Schema.NullOr(Schema.String),
  /** The server's own words for the owner, with what to do about a problem. */
  message: Schema.String,
});
export type FactoryCommandValidation = typeof FactoryCommandValidation.Type;

export const FactoryDeliveryStartInput = Schema.Struct({
  itemRef: WorkItemRef,
  /**
   * Absent means `single`. `parent` plans the item's children first, and only a Markdown source
   * can hold them. A server from before planning fails to decode `parent` rather than deliver
   * the item as a single one.
   */
  kind: Schema.optionalKey(Schema.Literals(["single", "parent"])),
});
export type FactoryDeliveryStartInput = typeof FactoryDeliveryStartInput.Type;

/** Names one delivery, for stop, resume, cancel and get. */
export const FactoryDeliveryRefInput = Schema.Struct({ deliveryId: FactoryDeliveryId });
export type FactoryDeliveryRefInput = typeof FactoryDeliveryRefInput.Type;

/**
 * The owner's choice to run a delivery's stage that waits for its model's usage limit on another
 * model now, for this delivery only.
 */
export const FactoryDeliveryRunOnModelInput = Schema.Struct({
  deliveryId: FactoryDeliveryId,
  modelSelection: ModelSelection,
});
export type FactoryDeliveryRunOnModelInput = typeof FactoryDeliveryRunOnModelInput.Type;

/**
 * The owner's edit of the gated plan, as `FactoryPlan` encodes it. Only titles, summaries,
 * criteria, test plans, order and which tasks stay may change. The wire takes any value: the server
 * judges it with the plan validator and edit rules, so a broken plan is refused as
 * `invalid_request` instead of failing the request's decoding.
 */
export const FactoryPlanUpdateInput = Schema.Struct({
  deliveryId: FactoryDeliveryId,
  plan: Schema.Unknown,
});
export type FactoryPlanUpdateInput = typeof FactoryPlanUpdateInput.Type;

export const FACTORY_REPLAN_NOTE_MAX_LENGTH = 8000;

/**
 * What the owner asks the planner to change, as the server takes it; the planner thread gets it
 * as a follow-up turn. Clients can check a note against it before sending.
 */
export const FactoryReplanNote = FactoryText(FACTORY_REPLAN_NOTE_MAX_LENGTH);

/**
 * The wire takes any string as the note: the server trims it and refuses one that is blank or
 * past `FACTORY_REPLAN_NOTE_MAX_LENGTH` as `invalid_request` (see `FactoryReplanNote`), rather
 * than failing the request's decoding.
 */
export const FactoryPlanReplanInput = Schema.Struct({
  deliveryId: FactoryDeliveryId,
  note: Schema.String,
});
export type FactoryPlanReplanInput = typeof FactoryPlanReplanInput.Type;

/**
 * Every delivery on the environment, or one project's; with `activeOnly`, only those not done or
 * cancelled. A server older than `activeOnly` ignores it and lists every delivery, so a client
 * asking for active ones still filters what comes back.
 */
export const FactoryDeliveryListInput = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  activeOnly: Schema.optionalKey(Schema.Boolean),
});
export type FactoryDeliveryListInput = typeof FactoryDeliveryListInput.Type;

/** Newest first. A delivery this build cannot read is left out instead of failing the list. */
export const FactoryDeliveryList = Schema.Struct({
  deliveries: ForwardCompatibleList(FactoryDelivery),
});
export type FactoryDeliveryList = typeof FactoryDeliveryList.Type;

/** The finished-deliveries read answers at most this many, the newest ended. */
export const FACTORY_FINISHED_DELIVERIES_MAX = 50;

/** The environment's deliveries that ended, done or cancelled, at or after `endedSince`. */
export const FactoryFinishedDeliveriesInput = Schema.Struct({
  endedSince: IsoDateTime,
});
export type FactoryFinishedDeliveriesInput = typeof FactoryFinishedDeliveriesInput.Type;

/**
 * An ended delivery as a list shows it: never its receipts, reviews or logs, nor attempts that
 * passed. `key` and `title` are absent when its Work source could not be read in time.
 */
export const FactoryFinishedDelivery = Schema.Struct({
  deliveryId: FactoryDeliveryId,
  projectId: ProjectId,
  itemRef: WorkItemRef,
  key: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  status: literalsOr(["done", "cancelled", "unknown"], "unknown"),
  pullRequest: Schema.optionalKey(Schema.Struct({ number: PositiveInt, url: Schema.String })),
  startedAt: IsoDateTime,
  endedAt: IsoDateTime,
  /** The stage it ended in; absent when it ended before any started. */
  stage: Schema.optionalKey(literalsOr([...FACTORY_STAGE_NAMES, "unknown"], "unknown")),
  /**
   * On a cancelled delivery that is its item's newest ended one, whose Work item reads done now:
   * its pull request was merged by hand. Absent otherwise, when its source could not be read, and
   * from older servers.
   */
  itemDone: Schema.optionalKey(Schema.Literal(true)),
  /** Its Work item as a row draws and edits it; absent as `key` is, and from older servers. */
  item: ForwardCompatibleOptional(FactoryDeliveryItem),
  /** The repair rounds its state holds; absent from older servers. */
  rounds: Schema.optionalKey(Schema.Struct({ fix: NonNegativeInt, review: NonNegativeInt })),
  /**
   * Its newest attempts that ended other than passed, oldest first; absent when all passed and
   * from older servers.
   */
  notPassed: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        stage: literalsOr([...FACTORY_STAGE_NAMES, "unknown"], "unknown"),
        attempt: PositiveInt,
        outcome: literalsOr([...FACTORY_STAGE_OUTCOMES, "unknown"], "unknown"),
      }),
    ),
  ),
});
export type FactoryFinishedDelivery = typeof FactoryFinishedDelivery.Type;

/**
 * Newest ended first, every cancelled one before the cap drops any, then done ones. A delivery
 * this build cannot read is left out instead of failing the list. `done` and `cancelled` count
 * every delivery that ended each way since the time, uncapped; an older server leaves them out.
 */
export const FactoryFinishedDeliveries = Schema.Struct({
  deliveries: ForwardCompatibleList(FactoryFinishedDelivery),
  done: Schema.optionalKey(NonNegativeInt),
  cancelled: Schema.optionalKey(NonNegativeInt),
});
export type FactoryFinishedDeliveries = typeof FactoryFinishedDeliveries.Type;

/**
 * A plan part a refused edit names: a task, with a field in draft terms (`title`, `summary`,
 * `acceptance`, `acceptance.<n>` from 1, `acceptance.<n>.testPlan`, `testPlan`,
 * `testPlan.<i>.criterion|check|paths` from 0) or none for the whole task. No text: clients word it
 * themselves and treat an unknown field as the whole task.
 */
export const FactoryPlanField = Schema.Struct({
  taskId: FactoryTaskId,
  field: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
});
export type FactoryPlanField = typeof FactoryPlanField.Type;

const FACTORY_ERROR_REASONS = [
  "invalid_request",
  "not_found",
  "not_configured",
  "model_missing",
  "conflict",
  "refused",
  "unsupported_source",
  "unavailable",
] as const;

/**
 * `invalid_request`: not one Factory takes. `not_configured`: settings lack what it needs.
 * `model_missing`: no model chosen for the role a start launches. `conflict`: the item has an
 * unfinished delivery. `refused`: status or checkout disallows it now. `unsupported_source`: the
 * source cannot hold it. `unavailable`: storage or server failed, or a newer server's reason.
 */
export const FactoryErrorReason = literalsOr(FACTORY_ERROR_REASONS, "unavailable");
export type FactoryErrorReason = typeof FactoryErrorReason.Type;

/**
 * How the `factory.*` methods fail. The message is Factory's fixed text, never a storage cause,
 * command output or what a Work source answered.
 */
export class FactoryError extends Schema.TaggedError<FactoryError>()("FactoryError", {
  reason: FactoryErrorReason,
  message: Schema.String,
  /** The missing or refused delivery, or for `conflict` the item's active one. */
  deliveryId: Schema.optionalKey(FactoryDeliveryId),
  /**
   * The parts of the plan a refused plan edit or approval names, each once, when the server can
   * name any. Absent from other errors and from older servers, and dropped by older clients; an
   * entry this build cannot read is left out rather than failing the error.
   */
  fields: Schema.optionalKey(ForwardCompatibleList(FactoryPlanField)),
}) {}
