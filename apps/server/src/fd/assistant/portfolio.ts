// oxlint-disable-next-line effecttsgo/node-builtin-import -- a synchronous hash keeps this module pure.
import * as NodeCrypto from "node:crypto";

import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  ASSISTANT_TITLE_MAX,
  AssistantBriefAuthorizer,
  AssistantBriefTitle,
} from "@t3tools/contracts/fd/assistant";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Types from "effect/Types";

/** Lower ranks run first. A brief without a priority is unranked and sorts last. */
const Priority = Schema.Struct({
  rank: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  reason: Schema.String,
});
export type Priority = typeof Priority.Type;

/**
 * A project's agreed, environment-local brief. `constraints`, `decisions` and a set `title` are
 * scope, delivered as written; `conversationNotes` never reach a Work item or worker.
 * Authorization lives only in `executionAuthorized` and its review receipt, never in scope text.
 */
export const ProjectBrief = Schema.Struct({
  projectId: ProjectId,
  ideaId: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  goal: Schema.String,
  acceptanceCriteria: Schema.Array(Schema.String),
  constraints: Schema.Array(Schema.String),
  decisions: Schema.optionalKey(Schema.Array(Schema.String)),
  priority: Schema.NullOr(Priority),
  openQuestions: Schema.Array(Schema.String),
  conversationNotes: Schema.optionalKey(Schema.Array(Schema.String)),
  executionAuthorized: Schema.Boolean,
  /** Set by the server when the rater's run creates the brief; no caller can set it. */
  proposedBy: Schema.optionalKey(Schema.Struct({ scheduledTaskId: Schema.String })),
  authorizedBy: Schema.optionalKey(AssistantBriefAuthorizer),
  revision: Schema.Int,
  updatedAt: IsoDateTime,
});
export type ProjectBrief = typeof ProjectBrief.Type;

/** Fields to change. Absent keys keep their value; `priority: null` makes the project unranked. */
export const BriefPatch = Schema.Struct({
  /** Blank removes it, so the title derives from the goal again. */
  title: Schema.optionalKey(AssistantBriefTitle),
  goal: Schema.optionalKey(Schema.String),
  acceptanceCriteria: Schema.optionalKey(Schema.Array(Schema.String)),
  constraints: Schema.optionalKey(Schema.Array(Schema.String)),
  decisions: Schema.optionalKey(Schema.Array(Schema.String)),
  priority: Schema.optionalKey(Schema.NullOr(Priority)),
  openQuestions: Schema.optionalKey(Schema.Array(Schema.String)),
  conversationNotes: Schema.optionalKey(Schema.Array(Schema.String)),
  executionAuthorized: Schema.optionalKey(Schema.Boolean),
});
export type BriefPatch = typeof BriefPatch.Type;

const listChange = <const Field extends string>(field: Field) =>
  Schema.Struct({
    field: Schema.Literal(field),
    previous: Schema.Array(Schema.String),
    next: Schema.Array(Schema.String),
  });

export const BriefChange = Schema.Union([
  Schema.Struct({ field: Schema.Literal("title"), previous: Schema.String, next: Schema.String }),
  Schema.Struct({ field: Schema.Literal("goal"), previous: Schema.String, next: Schema.String }),
  listChange("acceptanceCriteria"),
  listChange("constraints"),
  listChange("decisions"),
  listChange("openQuestions"),
  listChange("conversationNotes"),
  Schema.Struct({
    field: Schema.Literal("priority"),
    previous: Schema.NullOr(Priority),
    next: Schema.NullOr(Priority),
  }),
  Schema.Struct({
    field: Schema.Literal("executionAuthorized"),
    previous: Schema.Boolean,
    next: Schema.Boolean,
    by: Schema.optionalKey(AssistantBriefAuthorizer),
  }),
]);
export type BriefChange = typeof BriefChange.Type;

/** One recorded correction. A priority change keeps the previous rank and both reasons. */
export const BriefRevision = Schema.Struct({
  projectId: ProjectId,
  ideaId: Schema.optionalKey(Schema.String),
  revision: Schema.Int,
  changes: Schema.Array(BriefChange),
  reason: Schema.NullOr(Schema.String),
  recordedAt: IsoDateTime,
});
export type BriefRevision = typeof BriefRevision.Type;

const normalizeList = (items: ReadonlyArray<string>) =>
  items.map((item) => item.trim()).filter((item) => item.length > 0);

const sameList = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((item, index) => item === right[index]);

/** The fields of a brief its worker and its Work item state: changing one needs a new review. */
const SCOPE_FIELDS: ReadonlySet<BriefChange["field"]> = new Set([
  "title",
  "goal",
  "acceptanceCriteria",
  "constraints",
  "decisions",
]);

const samePriority = (left: Priority | null, right: Priority | null) =>
  left === null || right === null
    ? left === right
    : left.rank === right.rank && left.reason === right.reason;

/**
 * Who revises a brief, as the server knows it, never as a caller says: the owner's turn or
 * surface, the rater's (a scheduled task's run in the assistant's thread), or automatic intake.
 */
export type BriefActor =
  | { readonly kind: "owner" }
  | { readonly kind: "rater"; readonly scheduledTaskId: string }
  | { readonly kind: "intake" };

/**
 * Apply a patch to the current brief, or to an empty brief when the project has none yet.
 * An existing brief that would not change comes back without a revision, so repeating a
 * correction records nothing. The rater never authorizes: its `executionAuthorized: true` is
 * dropped, and only the owner or intake set it.
 */
export function reviseBrief(
  current: ProjectBrief | undefined,
  input: {
    readonly projectId: ProjectId;
    readonly ideaId?: string;
    readonly patch: BriefPatch;
    readonly reason: string | null;
    readonly at: string;
    readonly actor?: BriefActor;
  },
): { readonly brief: ProjectBrief; readonly revision?: BriefRevision } {
  const actor = input.actor ?? { kind: "owner" };
  const base: ProjectBrief = current ?? {
    projectId: input.projectId,
    ideaId: input.ideaId ?? "legacy",
    goal: "",
    acceptanceCriteria: [],
    constraints: [],
    decisions: [],
    priority: null,
    openQuestions: [],
    executionAuthorized: false,
    ...(actor.kind === "rater" ? { proposedBy: { scheduledTaskId: actor.scheduledTaskId } } : {}),
    revision: 0,
    updatedAt: input.at,
  };
  const { patch } = input;
  const changes: Array<BriefChange> = [];
  const next: Types.Mutable<ProjectBrief> = { ...base };

  const title = patch.title?.trim();
  if (title !== undefined && title !== (base.title ?? "")) {
    if (title === "") delete next.title;
    else next.title = title;
    changes.push({ field: "title", previous: base.title ?? "", next: title });
  }
  const goal = patch.goal?.trim();
  if (goal !== undefined && goal !== base.goal) {
    next.goal = goal;
    changes.push({ field: "goal", previous: base.goal, next: goal });
  }
  for (const field of [
    "acceptanceCriteria",
    "constraints",
    "openQuestions",
    "decisions",
    "conversationNotes",
  ] as const) {
    const value = patch[field];
    if (value === undefined) continue;
    const normalized = normalizeList(value);
    if (sameList(normalized, base[field] ?? [])) continue;
    next[field] = normalized;
    changes.push({ field, previous: base[field] ?? [], next: normalized });
  }
  if (patch.priority !== undefined) {
    const priority =
      patch.priority === null
        ? null
        : { rank: patch.priority.rank, reason: patch.priority.reason.trim() };
    if (!samePriority(priority, base.priority)) {
      next.priority = priority;
      changes.push({ field: "priority", previous: base.priority, next: priority });
    }
  }
  const scopeChanged = changes.some((change) => SCOPE_FIELDS.has(change.field));
  const asked =
    actor.kind === "rater" && patch.executionAuthorized === true
      ? undefined
      : patch.executionAuthorized;
  const authorized = asked ?? (scopeChanged ? false : undefined);
  if (authorized !== undefined && authorized !== base.executionAuthorized) {
    next.executionAuthorized = authorized;
    if (authorized) {
      const by = actor.kind === "intake" ? "intake" : "owner";
      next.authorizedBy = by;
      changes.push({ field: "executionAuthorized", previous: false, next: true, by });
    } else {
      delete next.authorizedBy;
      changes.push({ field: "executionAuthorized", previous: true, next: false });
    }
  }

  if (current !== undefined && changes.length === 0) return { brief: current };
  const revision = base.revision + 1;
  return {
    brief: { ...next, revision, updatedAt: input.at },
    revision: {
      projectId: input.projectId,
      ideaId: input.ideaId ?? "legacy",
      revision,
      changes,
      reason: input.reason?.trim() || null,
      recordedAt: input.at,
    },
  };
}

/**
 * What marks a brief as changing Factory's own checks or settings, by Factory's own words, setting
 * names and sources. Matched against the text and its camelCase-split copy, so identifiers read as
 * words. Deliberately broad: a false match only means the owner authorizes it.
 */
const FACTORY_CHECK_PATTERNS: ReadonlyArray<RegExp> = [
  // Verify, main and setup checks, and the commands that run them.
  /\bverif(?:y|ies|ied|ication|ier)\b/i,
  /\b(?:main|setup)[ -]?(?:check|command)s?\b/i,
  /\bcheck[ -]?commands?\b/i,
  /\b(?:fd:check|check:changed)\b/i,
  // Reviews, findings and what blocks.
  /\breview(?:s|er|ers|ing)?\b/i,
  /\bfindings?\b/i,
  /\bseverit(?:y|ies)\b/i,
  /\b(?:non-?)?block(?:s|ed|ing|er|ers)?\b/i,
  // Approval, merge and start gates, and who they wait for.
  /\bapprov(?:e|es|ed|al|als|ing)\b/i,
  /\bmerg(?:e|es|ed|ing)\b/i,
  /\bgates?\b/i,
  /\bstart queued\b|\bqueued items?\b|\bauto(?:matic(?:ally)?)?[ -]?starts?\b/i,
  /\bowner'?s?\b/i,
  // Permissions and runtime modes.
  /\bpermission/i,
  /\bruntime[ -]?modes?\b/i,
  /\b(?:full[ -]access|approval[ -]required)\b/i,
  /\bsandbox/i,
  // Settings, limits and caps.
  /\bfactory\b[^.\n]{0,40}\bsettings?\b/i,
  /\bpipelines?\b/i,
  /\b(?:un)?limit(?:s|ed)?\b/i,
  /\bcaps?\b/i,
  /\bmax(?:imum)?\b[^.\n]{0,20}\b(?:deliver\w*|rounds?|fix\w*|reviews?)\b/i,
  /\bactive deliver/i,
  /\bdeliveries at once\b/i,
  /\bfix rounds?\b|\breview rounds?\b|\btimeout\b/i,
  // The autopilot, the rater and its schedule.
  /\bautopilot\b/i,
  /\bintake\b/i,
  /\brater\b/i,
  /\brubric\b/i,
  /\bscheduled[ -]?tasks?\b/i,
  // Factory's and the assistant's sources, prompts, tool policy and tools.
  /fd\/(?:factory|assistant|assistant-handoff)\b/i,
  /\.foredeck\/factory|factory\/prompts/i,
  /toolPolicy|callerTools|CallerPolicy/i,
  /\b(?:factory|assistant)_[a-z_]+\b/i,
];

/** Whether a brief's scope touches Factory's own checks, which only the owner may authorize. */
export function touchesFactoryChecks(
  brief: Pick<
    ProjectBrief,
    "title" | "goal" | "acceptanceCriteria" | "constraints" | "decisions" | "openQuestions"
  >,
): boolean {
  const text = [
    brief.title ?? "",
    brief.goal,
    ...brief.acceptanceCriteria,
    ...brief.constraints,
    ...(brief.decisions ?? []),
    ...brief.openQuestions,
  ].join("\n");
  const words = `${text}\n${text.replace(/([a-z0-9])([A-Z])/g, "$1 $2")}`;
  return FACTORY_CHECK_PATTERNS.some((pattern) => pattern.test(words));
}

/**
 * Whether automatic intake authorizes this unauthorized brief now, or why the owner must. `hold`
 * is what holds the project's next Factory start (its caps), null when nothing does.
 */
export function intakeDecision(
  brief: ProjectBrief,
  project: { readonly intake: "owner" | "automatic"; readonly hold: string | null },
): { readonly authorize: true } | { readonly authorize: false; readonly reason: string } {
  if (brief.proposedBy === undefined)
    return {
      authorize: false,
      reason: "The rater did not propose this brief, so only the owner can authorize it.",
    };
  if (project.intake !== "automatic")
    return {
      authorize: false,
      reason:
        "This project's Factory intake is set to the owner, so the owner authorizes the rater's briefs.",
    };
  if (touchesFactoryChecks(brief))
    return {
      authorize: false,
      reason:
        "This brief changes Factory's own checks, settings or the rater's rubric, so the owner authorizes it whatever the intake.",
    };
  if (project.hold !== null)
    return {
      authorize: false,
      reason: `The project is at its Factory caps (${project.hold}), so automatic intake authorized nothing. Assign it again once that clears, or ask the owner.`,
    };
  return { authorize: true };
}

/**
 * Who proposed a brief and who authorized it, as clients show them. An authorization saved before
 * its authorizer was recorded was the owner's.
 */
export const provenanceOf = (
  brief: ProjectBrief,
): {
  readonly origin: "owner" | "rater";
  readonly authorizedBy?: "owner" | "intake";
} => ({
  origin: brief.proposedBy === undefined ? "owner" : "rater",
  ...(brief.executionAuthorized ? { authorizedBy: brief.authorizedBy ?? "owner" } : {}),
});

export const AssignmentState = Schema.Literals([
  "draft",
  "queued",
  "launching",
  "launch-uncertain",
  "running",
  "awaiting-verification",
  "needs-input",
  "stopping",
  "stopped",
  "failed",
  "completed",
  "cancelled",
]);
export type AssignmentState = typeof AssignmentState.Type;

export const ExecutorKind = Schema.Literals(["foredeck", "looper", "factory"]);
export type ExecutorKind = typeof ExecutorKind.Type;

/** An exact identifier the executor returned for this attempt. */
export const WorkerRef = Schema.Struct({
  kind: Schema.Literals(["thread", "run", "looper-run", "factory-delivery", "work-item"]),
  id: TrimmedNonEmptyString,
});
export type WorkerRef = typeof WorkerRef.Type;

export const ProgressNote = Schema.Struct({ at: IsoDateTime, text: Schema.String });
export type ProgressNote = typeof ProgressNote.Type;

export const Assignment = Schema.Struct({
  assignmentId: TrimmedNonEmptyString,
  projectId: ProjectId,
  ideaId: Schema.optionalKey(Schema.String),
  executor: ExecutorKind,
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  state: AssignmentState,
  workerRefs: Schema.Array(WorkerRef),
  progress: Schema.Array(ProgressNote),
  evidence: Schema.Array(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Assignment = typeof Assignment.Type;

/** Progress is a recent window; older notes fall off so manager context stays bounded. */
export const MAX_PROGRESS_NOTES = 20;

export function newAssignment(input: {
  readonly assignmentId: string;
  readonly projectId: ProjectId;
  readonly executor: ExecutorKind;
  readonly ideaId?: string;
  readonly at: string;
}): Assignment {
  return {
    assignmentId: input.assignmentId,
    projectId: input.projectId,
    ideaId: input.ideaId ?? "legacy",
    executor: input.executor,
    attempt: 1,
    state: "draft",
    workerRefs: [],
    progress: [],
    evidence: [],
    createdAt: input.at,
    updatedAt: input.at,
  };
}

/** Every event may carry a progress note recorded with the move. */
export type AssignmentEvent = { readonly note?: string } & (
  | { readonly type: "record-notice" }
  | { readonly type: "queue" }
  | { readonly type: "claim" }
  | { readonly type: "uncertain" }
  | { readonly type: "finish" }
  | { readonly type: "start"; readonly workerRefs: ReadonlyArray<WorkerRef> }
  | { readonly type: "request-input" }
  | { readonly type: "provide-input" }
  | {
      readonly type: "record-progress";
      readonly workerRefs?: ReadonlyArray<WorkerRef>;
      readonly evidence?: ReadonlyArray<string>;
    }
  | { readonly type: "stop" }
  | { readonly type: "confirm-stopped" }
  | { readonly type: "resume" }
  | { readonly type: "fail" }
  | { readonly type: "retry" }
  | { readonly type: "retry-delivery" }
  | { readonly type: "complete"; readonly evidence: ReadonlyArray<string> }
  | { readonly type: "cancel" }
  | {
      readonly type: "mirror";
      readonly to: MirroredState;
      readonly evidence?: ReadonlyArray<string>;
      readonly workerRefs?: ReadonlyArray<WorkerRef>;
    }
);

/**
 * The states a Factory delivery's assignment shows, which `mirror` moves it into. Its assignment
 * is a projection of the delivery Factory runs, so it moves where the delivery is rather than by
 * the moves an ordinary worker's assignment takes; only the project assistant's admission of a
 * managed root writes it.
 */
const MIRRORED_STATES = [
  "running",
  "needs-input",
  "stopping",
  "stopped",
  "failed",
  "completed",
  "cancelled",
] as const satisfies ReadonlyArray<AssignmentState>;
export type MirroredState = (typeof MIRRORED_STATES)[number];
export type AssignmentEventType = AssignmentEvent["type"];

const AssignmentRejectionReason = Schema.Literals([
  "invalid-transition",
  "not-authorized",
  "missing-worker-reference",
  "missing-evidence",
]);
export type AssignmentRejectionReason = typeof AssignmentRejectionReason.Type;

const rejectionText: Record<AssignmentRejectionReason, string> = {
  "invalid-transition": "that move is not valid from this state",
  "not-authorized": "the project brief is not authorized for execution",
  "missing-worker-reference": "no exact worker reference was recorded",
  "missing-evidence": "no completion evidence was recorded",
};

export class AssignmentTransitionRejected extends Schema.TaggedError<AssignmentTransitionRejected>()(
  "AssignmentTransitionRejected",
  {
    assignmentId: Schema.String,
    from: AssignmentState,
    event: Schema.String,
    reason: AssignmentRejectionReason,
  },
) {
  override get message(): string {
    return `Assignment ${this.assignmentId} cannot ${this.event} while ${this.from}: ${rejectionText[this.reason]}.`;
  }
}

// `to` absent keeps the state. Stopping active work is its own explicit event; cancel only
// applies to work that is not running.
const MOVES: {
  readonly [Type in AssignmentEventType]: {
    readonly from: ReadonlyArray<AssignmentState>;
    readonly to?: AssignmentState;
    readonly requiresAuthorization?: true;
  };
} = {
  "record-notice": { from: AssignmentState.literals },
  queue: { from: ["draft"], to: "queued", requiresAuthorization: true },
  claim: { from: ["queued"], to: "launching", requiresAuthorization: true },
  uncertain: { from: ["launching"], to: "launch-uncertain" },
  finish: { from: ["running"], to: "awaiting-verification" },
  start: {
    from: ["queued", "launching", "launch-uncertain"],
    to: "running",
    requiresAuthorization: true,
  },
  "request-input": { from: ["running"], to: "needs-input" },
  "provide-input": { from: ["needs-input"], to: "running" },
  "record-progress": {
    from: [
      "running",
      "needs-input",
      "stopping",
      "launching",
      "launch-uncertain",
      "awaiting-verification",
    ],
  },
  stop: { from: ["running", "needs-input"], to: "stopping" },
  "confirm-stopped": { from: ["stopping"], to: "stopped" },
  resume: { from: ["stopped"], to: "queued", requiresAuthorization: true },
  fail: {
    from: [
      "queued",
      "launching",
      "launch-uncertain",
      "running",
      "needs-input",
      "stopping",
      "awaiting-verification",
    ],
    to: "failed",
  },
  retry: { from: ["failed"], to: "queued", requiresAuthorization: true },
  // A Factory assignment's retry, for a new delivery once its root has ended; an ordinary worker's
  // cancelled assignment stays cancelled.
  "retry-delivery": { from: ["failed", "cancelled"], to: "queued", requiresAuthorization: true },
  complete: { from: ["running", "stopping", "awaiting-verification"], to: "completed" },
  // An uncertain launch is cancelled by the owner once its recorded identity is inspected.
  cancel: {
    from: ["draft", "queued", "launch-uncertain", "stopped", "failed", "awaiting-verification"],
    to: "cancelled",
  },
  // `to` is the event's own, for a Factory delivery's assignment that has not ended.
  mirror: {
    from: [
      "queued",
      "launching",
      "launch-uncertain",
      "running",
      "needs-input",
      "stopping",
      "stopped",
    ],
  },
};

function appendNote(progress: ReadonlyArray<ProgressNote>, note: string | undefined, at: string) {
  const text = note?.trim();
  if (!text) return progress;
  return [...progress, { at, text }].slice(-MAX_PROGRESS_NOTES);
}

function uniqueRefs(refs: ReadonlyArray<WorkerRef>): ReadonlyArray<WorkerRef> {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.kind}:${ref.id}`;
    if (ref.id.trim() === "" || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Decide one lifecycle move. Dispatch (queue, start, resume, retry) requires the project's
 * current execution authorization, start requires the executor's exact reference, and
 * completion requires evidence from the current attempt. Retry starts a new attempt without
 * the failed attempt's references or evidence.
 */
export function transitionAssignment(
  assignment: Assignment,
  event: AssignmentEvent,
  context: { readonly executionAuthorized: boolean; readonly at: string },
): Result.Result<Assignment, AssignmentTransitionRejected> {
  const move = MOVES[event.type];
  const reject = (reason: AssignmentRejectionReason) =>
    Result.fail(
      new AssignmentTransitionRejected({
        assignmentId: assignment.assignmentId,
        from: assignment.state,
        event: event.type,
        reason,
      }),
    );
  if (!move.from.includes(assignment.state)) return reject("invalid-transition");
  if (
    move.requiresAuthorization &&
    !context.executionAuthorized &&
    !(event.type === "start" && ["launching", "launch-uncertain"].includes(assignment.state))
  )
    return reject("not-authorized");

  const next: Assignment = {
    ...assignment,
    state: event.type === "mirror" ? event.to : (move.to ?? assignment.state),
    progress: appendNote(assignment.progress, event.note, context.at),
    updatedAt: context.at,
  };
  switch (event.type) {
    case "start": {
      const workerRefs = uniqueRefs(event.workerRefs);
      if (workerRefs.length === 0) return reject("missing-worker-reference");
      return Result.succeed({ ...next, workerRefs });
    }
    case "record-progress":
      return Result.succeed({
        ...next,
        evidence: [...assignment.evidence, ...normalizeList(event.evidence ?? [])],
        workerRefs: uniqueRefs([...assignment.workerRefs, ...(event.workerRefs ?? [])]),
      });
    case "complete": {
      const evidence = [...assignment.evidence, ...normalizeList(event.evidence)];
      if (evidence.length === 0) return reject("missing-evidence");
      return Result.succeed({ ...next, evidence });
    }
    case "mirror": {
      const evidence = [...assignment.evidence, ...normalizeList(event.evidence ?? [])];
      if (event.to === "completed" && evidence.length === 0) return reject("missing-evidence");
      return Result.succeed({
        ...next,
        evidence,
        workerRefs: uniqueRefs([...assignment.workerRefs, ...(event.workerRefs ?? [])]),
      });
    }
    case "resume":
    case "retry":
    case "retry-delivery":
      return Result.succeed({
        ...next,
        attempt: assignment.attempt + 1,
        workerRefs: [],
        evidence: [],
      });
    default:
      return Result.succeed(next);
  }
}

const renderList = (
  title: string,
  items: ReadonlyArray<string>,
  marker: (index: number) => string,
) =>
  `${title}:\n${
    items.length === 0
      ? "(none recorded)"
      : items.map((item, index) => `${marker(index)} ${item}`).join("\n")
  }`;

/**
 * The text a worker receives: one project's agreed goal, acceptance criteria, constraints and
 * open questions. Priority and its reason are portfolio-relative and often mention other
 * projects, and conversation notes are not scope, so they all stay with the manager.
 */
export function renderAssignmentBrief(brief: ProjectBrief): string {
  return [
    `Project brief for ${brief.projectId}, idea ${brief.ideaId ?? "legacy"}. This is the complete agreed scope for this assignment.`,
    ...(brief.title === undefined ? [] : [`Title:\n${brief.title}`]),
    `Goal:\n${brief.goal || "(none recorded)"}`,
    renderList("Acceptance criteria", brief.acceptanceCriteria, (index) => `${index + 1}.`),
    renderList("Constraints", brief.constraints, () => "-"),
    renderList("Decisions", brief.decisions ?? [], () => "-"),
    ...(brief.openQuestions.length === 0
      ? []
      : [renderList("Open questions (ask instead of assuming)", brief.openQuestions, () => "-")]),
  ].join("\n\n");
}

/**
 * The hash a capture records of the brief it was made from: of what a worker is told, so a change
 * of priority, authorization or conversation notes alone never changes it.
 */
export const briefScopeHash = (brief: ProjectBrief): string =>
  NodeCrypto.createHash("sha256").update(renderAssignmentBrief(brief)).digest("hex");

/**
 * A short title for a goal: its first line, cut at the last word boundary that fits (or, for one
 * long word, wherever fits), never through a surrogate pair. The goal keeps every word.
 */
export function shortTitleOf(goal: string): string {
  const line = goal.split(/\r?\n/).find((candidate) => candidate.trim() !== "") ?? "";
  const whole = line.trim();
  if (whole.length <= ASSISTANT_TITLE_MAX) return whole;
  const window = whole.slice(0, ASSISTANT_TITLE_MAX - 1);
  // A word that ends just where the window does fits whole.
  const boundary = /\s/.test(whole.charAt(window.length)) ? window.length : window.search(/\s\S*$/);
  let end = boundary > 0 ? boundary : window.length;
  const last = whole.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${whole.slice(0, end).trimEnd()}…`;
}

export const MANAGER_SUMMARY_LIMITS = { projects: 8, charactersPerProject: 600 } as const;

const TERMINAL_STATES: ReadonlySet<AssignmentState> = new Set(["completed", "cancelled"]);

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** At most `limit` characters, the cut marked, and never through a surrogate pair. */
export function truncate(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = Math.max(0, limit - 1);
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

function summarizeAssignment(assignment: Assignment): string {
  const refs = assignment.workerRefs.map((ref) => `${ref.kind}:${ref.id}`).join(", ");
  const latest = assignment.progress.at(-1)?.text;
  const detail = [assignment.executor, `attempt ${assignment.attempt}`, ...(refs ? [refs] : [])];
  return [
    `${assignment.assignmentId} ${assignment.state} (${detail.join(", ")})`,
    ...(latest ? [`latest: ${oneLine(latest)}`] : []),
  ].join(", ");
}

function summarizeProject(brief: ProjectBrief, assignments: ReadonlyArray<Assignment>): string {
  const recent = assignments
    .toSorted(
      (left, right) =>
        Number(TERMINAL_STATES.has(left.state)) - Number(TERMINAL_STATES.has(right.state)) ||
        right.updatedAt.localeCompare(left.updatedAt),
    )
    .slice(0, 3);
  const priority =
    brief.priority === null
      ? "unranked"
      : [brief.priority.rank, ...(brief.priority.reason ? [oneLine(brief.priority.reason)] : [])]
          .map(String)
          .join(": ");
  return [
    `## ${brief.projectId} / ${brief.ideaId ?? "legacy"}`,
    `Priority: ${priority}`,
    `Execution: ${brief.executionAuthorized ? `authorized by ${brief.authorizedBy === "intake" ? "automatic intake" : "the owner"}` : "not authorized"}`,
    ...(brief.proposedBy === undefined ? [] : ["Proposed by: the rater"]),
    `Goal: ${oneLine(brief.goal) || "(not agreed yet)"}`,
    ...(brief.openQuestions.length === 0
      ? []
      : [
          `Open questions (${brief.openQuestions.length}): ${brief.openQuestions.map(oneLine).join("; ")}`,
        ]),
    ...(recent.length === 0 ? [] : [`Assignments: ${recent.map(summarizeAssignment).join("; ")}`]),
  ].join("\n");
}

/**
 * Bounded per-project summaries for the manager's context. Projects waiting on input lead,
 * then priority order. Each project is cut to a fixed size and at most a fixed number of
 * projects appear; the rest are counted so the manager can ask for them by id.
 */
export function renderManagerSummary(
  briefs: ReadonlyArray<ProjectBrief>,
  assignments: ReadonlyArray<Assignment>,
  limits: {
    readonly projects: number;
    readonly charactersPerProject: number;
  } = MANAGER_SUMMARY_LIMITS,
): string {
  const byProject = new Map<string, Array<Assignment>>();
  for (const assignment of assignments) {
    const list = byProject.get(assignment.projectId) ?? [];
    list.push(assignment);
    byProject.set(assignment.projectId, list);
  }
  const needsInput = (brief: ProjectBrief) =>
    byProject.get(brief.projectId)?.some((assignment) => assignment.state === "needs-input") ===
    true;
  const unranked = Number.MAX_SAFE_INTEGER;
  const ordered = briefs.toSorted(
    (left, right) =>
      Number(needsInput(right)) - Number(needsInput(left)) ||
      (left.priority?.rank ?? unranked) - (right.priority?.rank ?? unranked) ||
      left.projectId.localeCompare(right.projectId),
  );
  const shown = ordered.slice(0, Math.max(0, limits.projects));
  const sections = shown.map((brief) =>
    truncate(
      summarizeProject(
        brief,
        (byProject.get(brief.projectId) ?? []).filter(
          (a) => (a.ideaId ?? "legacy") === (brief.ideaId ?? "legacy"),
        ),
      ),
      limits.charactersPerProject,
    ),
  );
  const omitted = ordered.length - shown.length;
  if (omitted > 0) {
    sections.push(`(${omitted} more ${omitted === 1 ? "project" : "projects"} not shown.)`);
  }
  return sections.join("\n\n");
}
