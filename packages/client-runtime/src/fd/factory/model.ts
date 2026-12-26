import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  classifyPendingAction,
  PENDING_ACTION_LABELS,
  pendingActionProvenance,
  pendingActionReason,
} from "@t3tools/shared/fd/approvals";
import {
  type FactoryCommand,
  type FactoryDelivery,
  type FactoryPendingAction,
  type FactoryPendingActions,
  type FactoryFindingSeverity,
  type FactoryReviewSummary,
  type FactoryStageRunSummary,
  type FactoryStageRunUsage,
  type FactorySupport,
  type FactoryVerifyReceiptSummary,
  factorySupport,
} from "@t3tools/contracts/fd/factory";
import type { AgentReviewSeverity } from "@t3tools/contracts/fd/agent-review";
import type { WorkItemRef, WorkStatus } from "@t3tools/contracts/fd/work-management";
import { mSource, msg, plural, part, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { WORK_SETTINGS_LINK_TEXT } from "../work-management/index.ts";
import { factoryFindingSeverity } from "./findingSeverity.ts";

/**
 * Pure Factory presentation rules shared by web and mobile, so both surfaces agree on what a
 * delivery's status means, when it needs its owner, which controls it offers and how its stage
 * attempts read as a timeline.
 */

/** How long ago, compactly: "just now", "8m ago", "3h ago" or "2d ago". */
export const factoryAgoLabel = (elapsedMs: number, resolve: M) => {
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return resolve(msg("just now"));
  if (minutes < 60) return resolve(msg`${{ count: minutes }}m ago`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return resolve(msg`${{ count: hours }}h ago`);
  return resolve(msg`${{ count: Math.floor(hours / 24) }}d ago`);
};

/** The Factory an environment's server advertises, or undefined. */
export const serverFactorySupport = (
  serverConfig: Pick<ServerConfig, "environment"> | null | undefined,
): FactorySupport | undefined =>
  serverConfig === null || serverConfig === undefined
    ? undefined
    : factorySupport(serverConfig.environment.capabilities);

export type FactoryStatus = FactoryDelivery["status"];

const FACTORY_STATUS_WORDS: Record<FactoryStatus, string | Msg> = {
  queued: msg({ context: "delivery status" })`Queued`,
  running: msg({ context: "delivery status" })`Running`,
  waiting: msg({ context: "delivery status" })`Waiting for you`,
  blocked: msg({ context: "delivery status" })`Blocked`,
  stopping: msg({ context: "delivery status" })`Stopping`,
  stopped: msg({ context: "delivery status" })`Stopped`,
  approved: msg({ context: "delivery status" })`Approved`,
  pr_open: msg({ context: "delivery status" })`PR open`,
  done: msg({ context: "delivery status" })`Done`,
  cancelled: msg({ context: "delivery status" })`Cancelled`,
  unknown: msg({ context: "delivery status" })`Unknown`,
};

export const factoryStatusWord = (status: FactoryStatus, resolve: M) =>
  resolve(FACTORY_STATUS_WORDS[status]);

/**
 * A delivery's status word, where a running one whose next step waits for a project assistant slot
 * says so; every other status keeps its own word. An older server sends no `capacityWait`.
 */
const factoryDeliveryWord = (
  delivery: {
    readonly status: FactoryStatus;
    readonly capacityWait?: boolean | undefined;
    readonly limitWait?: FactoryLimitWait | undefined;
  },
  resolve: M,
) =>
  waitsOnLimit(delivery)
    ? resolve(msg({ context: "delivery status" })`Waiting for usage limit`)
    : delivery.status === "running" && delivery.capacityWait === true
      ? resolve(msg({ context: "delivery status" })`Waiting for a slot`)
      : factoryStatusWord(delivery.status, resolve);

type FactoryLimitWait = Pick<NonNullable<FactoryDelivery["limitWait"]>, "resetAt">;

/** Whether its stage waits for its model's usage limit; an older server sends no `limitWait`. */
const waitsOnLimit = (delivery: {
  readonly status?: FactoryStatus | undefined;
  readonly limitWait?: FactoryLimitWait | undefined;
}) =>
  delivery.limitWait !== undefined &&
  (delivery.status === undefined ||
    delivery.status === "running" ||
    delivery.status === "stopping");

export type FactoryStage = FactoryStageRunSummary["stage"];

export const FACTORY_STAGE_LABELS: Record<FactoryStage, string> = {
  plan: "Plan",
  approve_plan: "Plan approval",
  author: "Author",
  verify: "Verify",
  review: "Review",
  repair: "Repair",
  record: "Record",
  integrate: "Integrate",
  pr: "Pull request",
  follow_through: "Follow-through",
  refresh: "Base update",
  unknown: "Unknown stage",
};

/** A step of a delivery's stage strip; see `factoryStageStrip`. */
export type FactoryStageStepKey =
  | "plan"
  | "approve_plan"
  | "author"
  | "verify"
  | "review"
  | "pr"
  | "merge";

/** Every strip step in run order; a delivery's strip shows the ones its shape and pipeline run. */
export const FACTORY_STAGE_STEP_KEYS: ReadonlyArray<FactoryStageStepKey> = [
  "plan",
  "approve_plan",
  "author",
  "verify",
  "review",
  "pr",
  "merge",
];

const FACTORY_STEP_LABELS: Record<FactoryStageStepKey, string | Msg> = {
  plan: msg({ context: "a step of a delivery's pipeline" })`Plan`,
  approve_plan: msg({ context: "a step of a delivery's pipeline" })`Plan approval`,
  author: msg({ context: "a step of a delivery's pipeline" })`Author`,
  verify: msg({ context: "a step of a delivery's pipeline" })`Verify`,
  review: msg({ context: "a step of a delivery's pipeline" })`Review`,
  pr: msg({ context: "a step of a delivery's pipeline" })`Pull request`,
  merge: msg({ context: "a delivery's last stage" })`Merge`,
};

export const factoryStepLabel = (key: FactoryStageStepKey, resolve: M = mSource) =>
  resolve(FACTORY_STEP_LABELS[key]);

/**
 * The strip step a stage belongs to. A repair is an author turn answering the verify or review
 * before it, record and integrate settle what review admitted, and follow-through waits on the merge,
 * as a refresh (the base merged in and verified again) and the record after it do.
 */
export const factoryStripStepOf = (
  stage: FactoryStage,
  previous: FactoryStageStepKey | undefined,
): FactoryStageStepKey | undefined => {
  switch (stage) {
    case "plan":
    case "approve_plan":
    case "author":
    case "verify":
    case "review":
    case "pr":
      return stage;
    case "repair":
      return previous === "review" ? "review" : "verify";
    case "record":
      return previous === "verify" || previous === "merge" ? previous : "review";
    case "integrate":
      return "review";
    case "follow_through":
    case "refresh":
      return "merge";
    case "unknown":
      return previous;
  }
};

/** What says which strip step a delivery is at. */
export interface FactoryStepInput {
  readonly status: FactoryStatus;
  readonly stage: FactoryStage | undefined;
  readonly stageRuns: FactoryDelivery["stageRuns"];
  readonly hasPullRequest: boolean;
}

export const factoryStepInput = (
  delivery: Pick<FactoryDelivery, "status" | "stage" | "stageRuns" | "pullRequest">,
): FactoryStepInput => ({
  status: delivery.status,
  stage: delivery.stage?.name,
  stageRuns: delivery.stageRuns,
  hasPullRequest: delivery.pullRequest !== undefined,
});

/**
 * The strip step a delivery is at, read after the attempts it has run. An open pull request waits
 * on its merge, whatever stage last ran.
 */
export const factoryCurrentStep = (delivery: FactoryStepInput): FactoryStageStepKey | undefined => {
  const { stage, hasPullRequest } = delivery;
  if ((delivery.status === "pr_open" && hasPullRequest) || stage === undefined) {
    return hasPullRequest ? "merge" : undefined;
  }
  let previous: FactoryStageStepKey | undefined;
  const runs = factoryTimeline({ stageRuns: delivery.stageRuns, receipts: [], reviews: [] });
  for (const entry of runs.entries) {
    previous = factoryStripStepOf(entry.stage, previous) ?? previous;
  }
  return factoryStripStepOf(stage, previous);
};

/**
 * A delivery's stage as every surface names it: the strip step it is at; undefined before a stage
 * starts. A stage this build does not know keeps its own name. Its stage history still names each.
 */
export const factoryStageStepLabel = (
  delivery: FactoryStepInput,
  resolve: M = mSource,
): string | undefined => {
  if (delivery.stage === undefined) return undefined;
  const key = factoryCurrentStep(delivery);
  return delivery.stage === "unknown" && key !== "merge"
    ? FACTORY_STAGE_LABELS.unknown
    : key === undefined
      ? undefined
      : factoryStepLabel(key, resolve);
};

const NEEDS_YOU_FALLBACK: Partial<Record<FactoryStatus, string>> = {
  blocked: "Factory blocked this delivery.",
  waiting: "Factory is waiting for your decision.",
};

/**
 * Why a delivery waits on its owner, or undefined when it does not: only a blocked delivery or
 * one waiting at a gate does, with the server's reason when it sent one.
 */
export const factoryNeedsYou = (
  delivery: Pick<FactoryDelivery, "status" | "needsYou">,
): string | undefined => {
  const fallback = NEEDS_YOU_FALLBACK[delivery.status];
  if (fallback === undefined) return undefined;
  return delivery.needsYou?.trim() || fallback;
};

/**
 * What a blocked delivery's Work row, Factory row and card lead with. `text` is the owner's
 * question when `ask` is set, otherwise the short action that clears the block; `reason` then
 * follows it with why Factory stopped. `command` is a command the action names, whole, to copy.
 */
export interface FactoryBlockedLine {
  readonly ask: boolean;
  readonly text: string;
  readonly reason?: string;
  readonly command?: string;
}

/** The prefix the server puts on a reviewer's owner question: `Criterion 2 (its requirement): `. */
const CRITERION_PREFIX = /^Criterion \d+(?: \((?:[^()]|\([^()]*\))*\))?: /;

/**
 * The one short line that says what clears a block, for each reason: what the owner runs or does,
 * then what Resume does where it moves the delivery. A command the block names is shown whole.
 */
export const factoryBlockedAction = (
  code: FactoryBlockReason | null | undefined,
  command: string | undefined,
  resolve: M = mSource,
): string => {
  switch (code) {
    case "credential_scope":
      return command === undefined
        ? resolve(msg("Run the command it names, then Resume"))
        : resolve(msg`Run \`${{ command }}\`, then Resume`);
    case "owner_decision":
      return resolve(msg("Reply to answer"));
    case "merge_conflict":
      return resolve(msg("Resolve the conflicts or Resume to let the author try"));
    case "effect_failed":
      return resolve(msg("Resume to try again"));
    case "run_ended":
    case "unsettled":
      return resolve(msg("Open its thread to see why, then Resume"));
    case "thread_deleted":
      return resolve(msg("Resume to go on without that thread"));
    case "unsupported_stage":
      return resolve(msg("Cancel it: this server cannot run that stage"));
    case "verify_failed":
      return resolve(msg("Fix what verify reports, then Resume"));
    case "repeated_failure":
      return resolve(msg("Resume to start again from verify"));
    case "receipt_refused":
    case "code_changed":
    case "record_mismatch":
      return resolve(msg("Commit or discard the worktree's changes, then Resume"));
    case "review_changes_required":
      return resolve(msg("Read the review, then Resume to verify and review again"));
    case "done_refused":
      return resolve(msg("Resume to review the author's report again"));
    case "invalid_submission":
      return resolve(msg("Resume to ask for a new submission"));
    case "plan_empty":
      return resolve(msg("Resume to plan again, or cancel it"));
    case "follow_through_exhausted":
      return resolve(msg("Resume to allow more follow-through rounds"));
    case "allowance_exhausted":
      return resolve(msg("Cancel it, or deliver the item again for more rounds"));
    case "reviewed_refused":
      return resolve(msg("Fix what it names, then Resume"));
    case "watch_ended":
      return resolve(msg("Resume to follow the pull request again"));
    case "pull_request_closed":
      return resolve(msg("Resume to open the closed pull request again"));
    case "unknown":
    case null:
    case undefined:
      return resolve(msg("Fix what it names, then Resume or cancel it"));
  }
};

/**
 * What a blocked delivery leads with: what only the owner can decide, read from what its last
 * review left to them (`ownerDecision`) when its review blocked it, else from an owner decision's
 * first question; otherwise the action that clears its block (see `factoryBlockedAction`), then
 * the first line of its reason. Undefined unless it is blocked.
 */
export const factoryBlockedLine = (
  delivery: Pick<FactoryDelivery, "status" | "needsYou" | "blockReason" | "stage"> & {
    readonly reviews?: FactoryDelivery["reviews"] | undefined;
    readonly blockCommand?: string | undefined;
  },
  resolve: M = mSource,
): FactoryBlockedLine | undefined => {
  if (delivery.status !== "blocked") return undefined;
  if (factoryBlockedByReview(delivery)) {
    const decision = delivery.reviews
      ?.at(-1)
      ?.details?.criteria.map((criterion) => criterion.ownerDecision?.trim())
      .find((text) => text !== undefined && text !== "");
    if (decision !== undefined) return { ask: true, text: decision };
  }
  const lines = (delivery.needsYou ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (delivery.blockReason === "owner_decision") {
    // The server lists the asker's questions one to a line, each after "- ".
    const question = lines
      .find((line) => line.startsWith("- "))
      ?.slice(2)
      .replace(CRITERION_PREFIX, "")
      .trim();
    if (question !== undefined && question !== "") return { ask: true, text: question };
  }
  const command = delivery.blockCommand?.trim() || undefined;
  const reason = lines[0];
  return {
    ask: false,
    text: factoryBlockedAction(delivery.blockReason, command, resolve),
    reason:
      reason === undefined
        ? resolve(msg("Factory stopped."))
        : resolve(msg`Factory stopped: ${{ reason }}`),
    ...(command === undefined ? {} : { command }),
  };
};

/** What a delivery says while its next step waits for a project assistant slot. */
export const FACTORY_CAPACITY_WAIT_NOTE = "Waiting for a project assistant slot";

/**
 * The note of a delivery waiting for a project assistant slot or its model's usage limit, else
 * the server's own note on it, or undefined. Nothing is asked of the owner, so it is never a
 * reason the delivery needs them and changes no ordering.
 */
export const factoryCapacityNote = (
  delivery: Pick<FactoryDelivery, "capacityWait" | "limitWait"> & {
    readonly note?: string | undefined;
    readonly status?: FactoryStatus | undefined;
  },
  resolve: M = mSource,
  formatTime: (iso: string) => string = factoryLocalTime,
): string | undefined =>
  waitsOnLimit(delivery) && delivery.limitWait !== undefined
    ? factoryLimitWaitNote(delivery.limitWait.resetAt, resolve, formatTime)
    : delivery.capacityWait === true
      ? FACTORY_CAPACITY_WAIT_NOTE
      : delivery.note;

/** A time as this device shows it: its weekday and clock time, in its own zone and locale. */
export const factoryLocalTime = (iso: string): string =>
  new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(Date.parse(iso));

/** What a delivery whose stage waits for its model's usage limit says, with when it resumes. */
export const factoryLimitWaitNote = (
  resetAt: string,
  resolve: M = mSource,
  formatTime: (iso: string) => string = factoryLocalTime,
): string => {
  const time = formatTime(resetAt);
  return resolve(msg`Waiting for the model's usage limit · resumes ${{ time }}`);
};

/**
 * Whether a delivery offers "Run on another model": its stage waits for its model's usage limit,
 * and this build can read it. The owner's explicit choice; Factory never switches by itself.
 */
export const factoryRunsOnAnotherModel = (
  delivery: Pick<FactoryDelivery, "status" | "stage" | "limitWait">,
): boolean => waitsOnLimit(delivery) && factoryControls(delivery).cancel;

/** A link only a browser should open; `new URL` cannot judge this on React Native. */
export const factoryLinkableUrl = (url: string | null | undefined): string | null =>
  url !== null && url !== undefined && /^https?:\/\/\S+$/i.test(url.trim()) ? url.trim() : null;

/** A commit as every Factory surface writes it. */
export const shortCommit = (sha: string): string => sha.slice(0, 7);

/** What a delivery comes to now, and what if anything it asks of its owner. */
export interface FactoryNextAction {
  readonly title: string;
  readonly detail: string;
  /** A blocked delivery's step alone, without its reason, for a surface that shows the reason. */
  readonly step?: string;
  /** Whether it waits on the owner; everything else moves on, or is over, by itself. */
  readonly forYou: boolean;
  /** Its pull request is open with nothing else under way, so it waits for the owner's review. */
  readonly readyForReview: boolean;
}

const nothingFromYou = (title: string, detail: string): FactoryNextAction => ({
  title,
  detail,
  forYou: false,
  readyForReview: false,
});

const fromYou = (title: string, detail: string): FactoryNextAction => ({
  title,
  detail,
  forYou: true,
  readyForReview: false,
});

const followingUp = (resolve: M) =>
  nothingFromYou(
    resolve(msg("Following up on the pull request")),
    resolve(
      msg(
        "Factory is working on its feedback, and pushes only what passes verify and review. Nothing is needed from you.",
      ),
    ),
  );

type FactoryBlockReason = NonNullable<FactoryDelivery["blockReason"]>;

/**
 * Whether Resume can move a delivery blocked for this reason. It cannot for a stage this server
 * does not run, nor once its review allowance is spent: Resume blocks it again.
 */
export const factoryResumeMoves = (code: FactoryBlockReason | null | undefined): boolean =>
  code !== "unsupported_stage" && code !== "allowance_exhausted";

/**
 * What to do about a blocked delivery's reason, without the reason itself. Each sentence says only
 * what Resume does in the server's engine for it; a reason whose server text ends in its own
 * instruction gets none (null), and one this build does not know, or an older server's, the
 * general one.
 */
export const factoryBlockedNextStep = (
  code: FactoryBlockReason | null | undefined,
  resolve: M = mSource,
): string | null => {
  switch (code) {
    // The server's text ends in how to answer: a reply in the thread that asked, or a comment
    // on the item and Resume.
    case "allowance_exhausted":
    case "owner_decision":
      return null;
    case "reviewed_refused":
      return resolve(
        msg("Resume once that is fixed (a new review resumes it for you), or cancel it."),
      );
    case "effect_failed":
      // A refusal ends in its own next step; a failure that only names its error has none.
      return resolve(msg("If that names no next step, resume to try again, or cancel it."));
    case "run_ended":
      return resolve(
        msg(
          "Open that thread to see why. Resume picks the delivery up from the work it has so far, or cancel it.",
        ),
      );
    case "thread_deleted":
      return resolve(
        msg(
          "Resume goes on without it where it can, such as with a fresh reviewer; if it blocks again on this thread, cancel it and deliver the item again.",
        ),
      );
    case "unsupported_stage":
      return resolve(
        msg(
          "Resume reaches that stage and blocks again. Cancel it; delivering the item again needs a server that runs this stage.",
        ),
      );
    case "unsettled":
      return resolve(
        msg(
          "Resume checks the branch again and, if a new commit can fix it and a turn is left for that, asks for one more; it blocks again if the branch still does not settle. Open the delivery's thread to see why, or cancel it.",
        ),
      );
    case "verify_failed":
      return resolve(
        msg(
          "Resume runs verify again on the branch as it is now with the verify command saved now. Check its last verify receipt for what failed, or cancel it.",
        ),
      );
    case "repeated_failure":
      return resolve(
        msg(
          "Resume forgets the repeat and starts again from verify on the branch as it is now with the verify command saved now. It keeps the reviewers and round limits it started with; to use changed ones, cancel it and deliver the item again.",
        ),
      );
    case "receipt_refused":
      return resolve(
        msg(
          "Commit or discard anything uncommitted in the worktree and leave it alone while verify runs. Resume then verifies again; with changes still uncommitted it first asks its thread to commit them, where a turn is left for that. Or cancel it.",
        ),
      );
    case "review_changes_required":
      return resolve(
        msg(
          "Resume starts again from verify, then reviews the branch as it is now. It keeps the reviewers and round limits it started with; to use changed ones, cancel it and deliver the item again.",
        ),
      );
    case "done_refused":
      return resolve(
        msg(
          "Resume verifies and reviews the author's already-done report again; if the review refuses it, the author gets a round to do the work. Or cancel it.",
        ),
      );
    case "code_changed":
      return resolve(
        msg(
          "Commit or discard anything uncommitted in the worktree and leave it alone while it is reviewed. Resume then verifies and reviews again; with changes still uncommitted it first asks its thread to commit them, where a turn is left for that. Or cancel it.",
        ),
      );
    case "invalid_submission":
      return resolve(
        msg(
          "Resume asks for a new one, after verifying the branch again where it must, or cancel it.",
        ),
      );
    case "plan_empty":
      return resolve(
        msg("Resume asks the planner for a plan again; cancel it if the item needs no work."),
      );
    case "record_mismatch":
      return resolve(
        msg(
          "Commit or discard anything uncommitted in the worktree. Resume then starts again from verify unless the branch holds the verified, reviewed commit again; with changes still uncommitted it first asks its thread to commit them, where a turn is left for that. Or cancel it.",
        ),
      );
    case "follow_through_exhausted":
      return resolve(
        msg(
          "Resume allows as many follow-through rounds again, or cancel it. A new comment from a person on the pull request still starts a round.",
        ),
      );
    case "merge_conflict":
      return resolve(
        msg(
          "Resume allows as many follow-through rounds again: the pull request's thread merges its base and resolves the conflicts, and Factory verifies and reviews the branch before it merges. Or merge it yourself, or cancel it.",
        ),
      );
    case "credential_scope":
      return resolve(
        msg(
          "Run the command it names to add the scope, then Resume. Resume checks the scope first and pushes only once it is there; while it is still missing, the delivery stays blocked. Or cancel it.",
        ),
      );
    case "watch_ended":
      return resolve(
        msg(
          "Resume has Factory follow the pull request again, verifying and reviewing the branch first where it must, or cancel it.",
        ),
      );
    case "pull_request_closed":
      return resolve(
        msg(
          "Resume verifies and reviews the workspace again, then opens a pull request again in each repository whose pull request closed. Or finish the rest yourself and cancel it.",
        ),
      );
    case "unknown":
    case null:
    case undefined:
      return generalStep(resolve);
  }
};

const generalStep = (resolve: M) =>
  resolve(msg("Fix what it names if needed, then resume or cancel it."));

type FactoryVerifyBlockDelivery = Pick<FactoryDelivery, "status" | "blockReason" | "stage">;

/**
 * Whether a delivery is blocked by its review: one that required changes, one that failed at
 * review as before, or one whose reviewer asked the owner to decide. Its card shows that review's
 * notes.
 */
export const factoryBlockedByReview = (delivery: FactoryVerifyBlockDelivery): boolean =>
  delivery.status === "blocked" &&
  (delivery.blockReason === "review_changes_required" ||
    delivery.blockReason === "done_refused" ||
    ((delivery.blockReason === "repeated_failure" || delivery.blockReason === "owner_decision") &&
      delivery.stage?.name === "review"));

/** Whether a delivery is blocked at its verify stage: a failed verify, or one that failed as before. */
export const factoryBlockedAtVerify = (delivery: FactoryVerifyBlockDelivery): boolean =>
  delivery.status === "blocked" &&
  (delivery.blockReason === "verify_failed" ||
    (delivery.blockReason === "repeated_failure" && delivery.stage?.name === "verify"));

/**
 * After a save that changed the verify command, how many of the project's deliveries are blocked
 * at verify, whose Resume runs the command saved now; null when none is.
 */
export const factoryBlockedOnVerifyText = (
  deliveries: ReadonlyArray<FactoryVerifyBlockDelivery> | null | undefined,
  resolve: M = mSource,
): string | null => {
  const count = (deliveries ?? []).filter(factoryBlockedAtVerify).length;
  if (count === 0) return null;
  return resolve(
    msg`${plural({ count }, { one: part`${{ count }} delivery is blocked on verify; Resume will run the new command.`, other: part`${{ count }} deliveries are blocked on verify; Resume will run the new command.` })}`,
  );
};

/** A command as the owner wrote it in the settings: its executable, then its arguments. */
const commandText = ({ executable, args }: FactoryCommand) => [executable, ...args].join(" ");

/** What a card blocked at verify leads with, and the one line that says why. */
export interface FactoryVerifyBlockCard {
  /** "settings" while Resume would run the command it ran; "resume" once that command changed. */
  readonly lead: "settings" | "resume";
  /** Null when there is nothing to add to the reason. */
  readonly line: string | null;
}

export const FACTORY_VERIFY_SETTINGS_TEXT = WORK_SETTINGS_LINK_TEXT["factory-verify"];

/**
 * Whether Resume can change anything for a delivery blocked at verify, from the facts the server
 * read: the verify command unchanged leads with its settings, and a changed one with Resume. Null
 * for any other delivery, and when the server did not say.
 */
export const factoryVerifyBlockCard = (
  delivery: FactoryVerifyBlockDelivery & Pick<FactoryDelivery, "verifyBlock">,
  saved: {
    /** The verify command in the project settings the client loaded; undefined until they load. */
    readonly verifyCommand: FactoryCommand | null | undefined;
    readonly nowMs: number;
  },
  resolve: M = mSource,
): FactoryVerifyBlockCard | null => {
  const facts = delivery.verifyBlock;
  if (facts === undefined || !factoryBlockedAtVerify(delivery)) return null;
  if (!facts.commandChanged) {
    return {
      lead: "settings",
      line: facts.sameHead
        ? resolve(msg("Resume would run the same command on the same commit."))
        : null,
    };
  }
  const { verifyCommand, nowMs } = saved;
  if (verifyCommand === null || verifyCommand === undefined || facts.savedAt === undefined) {
    return { lead: "resume", line: null };
  }
  const ago = factoryAgoLabel(Math.max(0, nowMs - Date.parse(facts.savedAt)), resolve);
  return {
    lead: "resume",
    line: resolve(
      msg`The verify command changed ${{ ago }}. Resume runs ${{ command: commandText(verifyCommand) }}.`,
    ),
  };
};

/** Whether a server's reason already closes on what to do, so the card says it once. */
const endsInOwnStep = (reason: string): boolean =>
  /\b(resume|cancel|retry|try again)\b/i.test(
    reason
      .trim()
      .split(/(?<=[.!?])\s+/)
      .at(-1) ?? "",
  );

/** A blocked delivery's reason, then the step for it alone; without a reason, the general step. */
const blocked = (
  reason: string | undefined,
  code: FactoryBlockReason | null | undefined,
  resolve: M,
): FactoryNextAction => {
  const step =
    reason === undefined
      ? generalStep(resolve)
      : code === "effect_failed" && endsInOwnStep(reason)
        ? null
        : factoryBlockedNextStep(code, resolve);
  const said = reason ?? resolve(msg("Factory blocked this delivery."));
  return {
    ...fromYou(
      resolve(msg({ context: "delivery status" })`Blocked`),
      step === null ? said : `${said} ${step}`,
    ),
    ...(step === null ? {} : { step }),
  };
};

const APPROVED_TITLE = msg({ context: "delivery status" })`Approved`;

/**
 * What a delivery comes to now, from its status alone, on every surface. An open pull request is
 * never completed: it reads as ready for review only with nothing else under way, and only a merge
 * Factory has closed out reads as done. `pullRequest` and `proceeding` are absent from a server
 * from before they were reported, and nothing here claims more than that server said.
 */
export const factoryNextAction = (
  delivery: Parameters<typeof statusNextAction>[0] & {
    /** A decision asked on one of its threads; see `factoryThreadWait`. */
    readonly waitsOn?: Pick<FactoryPendingActionRow, "label" | "reason"> | undefined;
  },
  resolve: M = mSource,
): FactoryNextAction => {
  const next = statusNextAction(delivery, resolve);
  const { waitsOn } = delivery;
  // A thread stopped on an approval or a question holds the delivery until its owner answers.
  return next.forYou || waitsOn === undefined || factoryEnded(delivery.status)
    ? next
    : fromYou(waitsOn.label, waitsOn.reason);
};

const statusNextAction = (
  delivery: {
    readonly status: FactoryStatus;
    readonly needsYou?: string | null | undefined;
    /** Absent from an older server and from a caller that has only the sentence. */
    readonly blockReason?: FactoryBlockReason | null | undefined;
    /** A child ends approved, since its parent's pull request carries its work. */
    readonly child?: boolean;
    readonly pullRequest?: { readonly outcome?: string | undefined } | undefined;
    readonly proceeding?: boolean | undefined;
  },
  resolve: M = mSource,
): FactoryNextAction => {
  const { status, pullRequest, proceeding } = delivery;
  const outcome = pullRequest?.outcome;
  const reason = delivery.needsYou?.trim() || undefined;
  const nothingNeeded = () => resolve(msg("Nothing is needed from you."));
  switch (status) {
    case "queued":
      return nothingFromYou(
        resolve(msg("Waiting to start")),
        resolve(msg("Factory starts it when it can. Nothing is needed from you.")),
      );
    case "running":
      return pullRequest !== undefined && outcome === undefined
        ? followingUp(resolve)
        : nothingFromYou(resolve(msg("Factory is working")), nothingNeeded());
    case "stopping":
      return nothingFromYou(
        resolve(msg("Stopping after this stage")),
        resolve(msg("The step under way finishes first. Resume takes the stop back.")),
      );
    case "stopped":
      return fromYou(
        resolve(msg({ context: "delivery status" })`Stopped`),
        resolve(msg("Resume when you want it to go on, or cancel it.")),
      );
    case "blocked":
      return blocked(reason, delivery.blockReason, resolve);
    case "waiting":
      return fromYou(
        resolve(msg("Waiting for your decision")),
        reason ?? resolve(msg("Factory is waiting for your decision.")),
      );
    case "approved":
      if (delivery.child === true) {
        return nothingFromYou(
          resolve(APPROVED_TITLE),
          resolve(msg("Its parent's pull request carries this work.")),
        );
      }
      if (pullRequest !== undefined) return followingUp(resolve);
      if (proceeding === false) {
        return fromYou(
          resolve(msg("Approved, with no pull request")),
          resolve(
            msg(
              "It was approved before Factory opened pull requests, so nothing opens one on its own. Cancel it, then deliver the item again to start a new one on its own branch.",
            ),
          ),
        );
      }
      return proceeding === true
        ? nothingFromYou(resolve(msg("Opening the pull request")), nothingNeeded())
        : nothingFromYou(
            resolve(APPROVED_TITLE),
            resolve(msg("This server does not say what comes next.")),
          );
    case "pr_open":
      if (outcome === "merged") {
        return nothingFromYou(
          resolve(msg("Merged, finishing up")),
          resolve(msg("Factory is finishing the delivery and removing its worktree.")),
        );
      }
      if (proceeding === true) return followingUp(resolve);
      return {
        title: resolve(msg("Ready for your review")),
        detail: resolve(
          msg(
            "Its pull request is open and nothing else is running. Merge it when you are satisfied.",
          ),
        ),
        forYou: true,
        readyForReview: true,
      };
    case "done":
      return nothingFromYou(
        resolve(msg({ context: "delivery status" })`Done`),
        outcome === "merged"
          ? resolve(msg("Its pull request merged."))
          : resolve(msg("This delivery has finished.")),
      );
    case "cancelled":
      return nothingFromYou(
        resolve(msg({ context: "delivery status" })`Cancelled`),
        outcome === "closed"
          ? resolve(
              msg(
                "Its pull request closed without merging. The project's Factory settings say whether its branch and worktree stay; commits that were never pushed always do.",
              ),
            )
          : resolve(
              msg(
                "The project's Factory settings say whether its branch and worktree stay; commits that were never pushed always do.",
              ),
            ),
      );
    case "unknown":
      return nothingFromYou(
        resolve(msg("Unknown status")),
        resolve(
          msg("This build cannot read this delivery's status. Update the app to control it."),
        ),
      );
  }
};

/** How a status badge reads: the owner's move, under way, at rest, or finished. */
export type FactoryStatusTone = "yours" | "working" | "idle" | "finished";

/** A delivery's status as every surface shows it: one word, one tone, and whether it is yours. */
export interface FactoryStatusPresentation {
  readonly word: string;
  readonly tone: FactoryStatusTone;
  /** Exactly `factoryNextAction(...).forYou`. */
  readonly yours: boolean;
}

export const factoryStatusPresentation = (
  delivery: Parameters<typeof factoryNextAction>[0] & {
    readonly capacityWait?: boolean | undefined;
    readonly limitWait?: FactoryLimitWait | undefined;
  },
  resolve: M = mSource,
): FactoryStatusPresentation => {
  const { status } = delivery;
  const yours = factoryNextAction(delivery, resolve).forYou;
  const tone: FactoryStatusTone = yours
    ? "yours"
    : status === "done"
      ? "finished"
      : status === "cancelled" ||
          status === "unknown" ||
          (status === "running" && delivery.capacityWait === true) ||
          waitsOnLimit(delivery) ||
          (status === "approved" && delivery.child === true)
        ? "idle"
        : "working";
  return { word: factoryDeliveryWord(delivery, resolve), tone, yours };
};

/** Whether a delivery is over: done or cancelled, the two statuses nothing leaves. */
export const factoryEnded = (status: FactoryStatus) => status === "done" || status === "cancelled";

const TITLE_RESTATES_STATUS: ReadonlySet<FactoryStatus> = new Set([
  "stopped",
  "blocked",
  "waiting",
  "done",
  "cancelled",
  "unknown",
]);

/**
 * Whether the next action's title only says what the status badge beside it already does, so a
 * surface showing both shows the badge alone. Approved restates it only under its plain title.
 */
export const factoryTitleRestatesStatus = (
  status: FactoryStatus,
  title: string,
  resolve: M = mSource,
): boolean =>
  TITLE_RESTATES_STATUS.has(status) || (status === "approved" && title === resolve(APPROVED_TITLE));

/** One labelled fact about a delivered item. */
export interface FactoryItemFact {
  readonly key: "source" | "queue" | "assignee" | "delivery";
  readonly label: string;
  readonly value: string;
}

const WORK_STATUS_LABELS: Record<WorkStatus, string | Msg> = {
  todo: msg({ context: "Work item status" })`To do`,
  in_progress: msg({ context: "Work item status" })`In progress`,
  done: msg({ context: "Work item status" })`Done`,
  cancelled: msg({ context: "Work item status" })`Cancelled`,
  unknown: msg({ context: "Work item status" })`Unknown`,
};

/** What an item fact reads while the item's source could not be read. */
export const FACTORY_FACT_NOT_READ = msg("Not available");
const NOT_READ = FACTORY_FACT_NOT_READ;

/**
 * What every surface says of a delivered item, as separate facts, since they are: its Work source's
 * status and human assignee, the assistant's queue priority when it set one, which is not the item's
 * own priority, and Factory's delivery status, which never moves the item's status until its pull
 * request merges. A fact that could not be read says so, rather than reading as unassigned.
 */
export const factoryItemFacts = (
  input: {
    /** What the source says; null or undefined when it was not read. */
    readonly source:
      | {
          readonly status: WorkStatus;
          readonly statusName?: string | null | undefined;
          readonly assignee: string | null;
        }
      | null
      | undefined;
    readonly queuePriority: number | null | undefined;
    /** Null until a delivery row exists. */
    readonly delivery:
      | {
          readonly status: FactoryStatus;
          readonly stage?: FactoryStage | null | undefined;
          /** The attempts it ran, which say whether a repair answers Verify or Review. */
          readonly stageRuns?: FactoryDelivery["stageRuns"] | undefined;
          /** Whether it has a pull request, whose merge an open one waits on. */
          readonly hasPullRequest?: boolean | undefined;
          readonly capacityWait?: boolean | undefined;
          readonly limitWait?: FactoryLimitWait | undefined;
        }
      | null
      | undefined;
  },
  resolve: M = mSource,
): ReadonlyArray<FactoryItemFact> => {
  const { source, queuePriority, delivery } = input;
  // An ended delivery is at no stage; the one it ended at is in its stage history.
  const stage =
    delivery === null || delivery === undefined || factoryEnded(delivery.status)
      ? undefined
      : factoryStageStepLabel(
          {
            status: delivery.status,
            stage: delivery.stage ?? undefined,
            stageRuns: delivery.stageRuns ?? [],
            hasPullRequest: delivery.hasPullRequest === true,
          },
          resolve,
        );
  return [
    {
      key: "source",
      label: resolve(msg("Work status")),
      value:
        source === null || source === undefined
          ? resolve(NOT_READ)
          : (source.statusName ?? resolve(WORK_STATUS_LABELS[source.status])),
    },
    ...(queuePriority === null || queuePriority === undefined
      ? []
      : [
          {
            key: "queue" as const,
            label: resolve(msg("Queue priority")),
            value: `P${queuePriority}`,
          },
        ]),
    {
      key: "assignee",
      label: resolve(msg("Human assignee")),
      value:
        source === null || source === undefined
          ? resolve(NOT_READ)
          : (source.assignee ?? resolve(msg("Unassigned"))),
    },
    {
      key: "delivery",
      label: resolve(msg("Factory delivery")),
      value:
        delivery === null || delivery === undefined
          ? resolve(msg({ context: "Factory delivery" })`Not started`)
          : `${factoryDeliveryWord(delivery, resolve)}${stage === undefined ? "" : ` · ${stage}`}`,
    },
  ];
};

export interface FactoryControls {
  readonly stop: boolean;
  readonly resume: boolean;
  readonly cancel: boolean;
}

const NO_CONTROLS: FactoryControls = { stop: false, resume: false, cancel: false };

/**
 * The controls a delivery offers, as the server's engine accepts them: stop only while running,
 * resume while stopping, stopped or blocked, and cancel until the delivery ends. A delivery this
 * build cannot fully read, with a status or a current stage name or kind it does not know, is
 * read-only and offers none.
 */
export const factoryControls = (
  delivery: Pick<FactoryDelivery, "status" | "stage">,
): FactoryControls => {
  const { status, stage } = delivery;
  if (status === "unknown" || stage?.name === "unknown" || stage?.kind === "unknown") {
    return NO_CONTROLS;
  }
  return {
    stop: status === "running",
    resume: status === "stopping" || status === "stopped" || status === "blocked",
    cancel: !factoryEnded(status),
  };
};

/** Whether the server lists `delivery` before `other`: newer first, then the greater id. */
const listsBefore = (delivery: FactoryDelivery, other: FactoryDelivery) => {
  const newer = Date.parse(delivery.createdAt) - Date.parse(other.createdAt);
  return newer === 0 ? delivery.deliveryId > other.deliveryId : newer > 0;
};

/**
 * The delivery an item's surfaces show: the one not done or cancelled (the server allows one),
 * otherwise the newest; undefined when the item has none. Ties go the way the server lists
 * deliveries, so the choice never depends on the order they arrive in.
 */
export const currentDelivery = (
  deliveries: ReadonlyArray<FactoryDelivery>,
  itemRef: WorkItemRef,
): FactoryDelivery | undefined => {
  let current: FactoryDelivery | undefined;
  for (const delivery of deliveries) {
    if (
      delivery.itemRef.sourceId !== itemRef.sourceId ||
      delivery.itemRef.itemId !== itemRef.itemId
    ) {
      continue;
    }
    if (current === undefined) {
      current = delivery;
      continue;
    }
    const active = !factoryEnded(delivery.status);
    const currentActive = !factoryEnded(current.status);
    if (active !== currentActive) {
      if (active) current = delivery;
      continue;
    }
    if (listsBefore(delivery, current)) current = delivery;
  }
  return current;
};

export interface FactoryTimelineEntry {
  readonly stage: FactoryStage;
  /** The attempt's 1-based number within its stage; null when the server sent no attempts. */
  readonly round: number | null;
  /** Null while the attempt is active, and for a stage reconstructed without attempts. */
  readonly outcome: FactoryStageRunSummary["outcome"];
  readonly threadId: ThreadId | undefined;
  readonly startedAt: string | undefined;
  readonly finishedAt: string | undefined;
  /** The receipt the attempt's command produced, as the server names it. */
  readonly receipts: ReadonlyArray<FactoryVerifyReceiptSummary>;
  /** The review the attempt accepted, as the server names it. */
  readonly reviews: ReadonlyArray<FactoryReviewSummary>;
  /** What the attempt's own run used; absent without usage. */
  readonly usage?: FactoryStageRunUsage;
}

export interface FactoryTimeline {
  readonly entries: ReadonlyArray<FactoryTimelineEntry>;
  /**
   * The receipts and reviews no entry holds, oldest first: from a server that does not name the
   * attempt that produced them, while that attempt is active, or once it is older than the
   * snapshot's attempts. Each receipt and review is in exactly one place.
   */
  readonly receipts: ReadonlyArray<FactoryVerifyReceiptSummary>;
  readonly reviews: ReadonlyArray<FactoryReviewSummary>;
}

/** Hands each piece of evidence to the first attempt that names its number, and only to it. */
const claimer = <A extends { readonly number?: number }>(evidence: ReadonlyArray<A>) => {
  const claimed = new Set<number>();
  return {
    claim: (number: number | undefined): ReadonlyArray<A> => {
      if (number === undefined) return [];
      const index = evidence.findIndex(
        (piece, position) => piece.number === number && !claimed.has(position),
      );
      const piece = evidence[index];
      if (piece === undefined) return [];
      claimed.add(index);
      return [piece];
    },
    unclaimed: () => evidence.filter((_, position) => !claimed.has(position)),
  };
};

/**
 * A delivery's stage attempts in start order, each holding the receipt or review the server says
 * it produced. Times never decide it: an attempt can end in the millisecond its successor starts
 * and its receipt finishes, so a time window would show that receipt under both. A snapshot from
 * a server that sends no attempts reads as its current stage holding every receipt and review.
 */
export const factoryTimeline = (
  delivery: Pick<FactoryDelivery, "stage" | "stageRuns" | "receipts" | "reviews">,
): FactoryTimeline => {
  if (delivery.stageRuns.length === 0) {
    if (delivery.stage === undefined) {
      return { entries: [], receipts: delivery.receipts, reviews: delivery.reviews };
    }
    return {
      entries: [
        {
          stage: delivery.stage.name,
          round: null,
          outcome: null,
          threadId: undefined,
          startedAt: undefined,
          finishedAt: undefined,
          receipts: delivery.receipts,
          reviews: delivery.reviews,
        },
      ],
      receipts: [],
      reviews: [],
    };
  }
  const receipts = claimer(delivery.receipts);
  const reviews = claimer(delivery.reviews);
  // `map` returned a new array; Hermes has no `toSorted`.
  const entries = delivery.stageRuns
    .map((run, index) => ({ run, index }))
    .sort(
      (left, right) =>
        Date.parse(left.run.startedAt) - Date.parse(right.run.startedAt) ||
        left.index - right.index,
    )
    .map(({ run }) => ({
      stage: run.stage,
      round: run.attempt,
      outcome: run.outcome,
      threadId: run.threadId,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      receipts: receipts.claim(run.receiptNumber),
      reviews: reviews.claim(run.reviewNumber),
      ...(run.usage === undefined ? {} : { usage: run.usage }),
    }));
  return { entries, receipts: receipts.unclaimed(), reviews: reviews.unclaimed() };
};

const SEVERITY_LABELS: Record<FactoryFindingSeverity, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

/** One thing a review raised: a finding, a criterion it did not verify, or missing evidence. */
export interface FactoryReviewNote {
  readonly key: string;
  /**
   * A finding's severity, "Criterion 2 failed", "Criterion 3 untested", "Criterion 4 left for you
   * to check" or "Missing evidence".
   */
  readonly label: string;
  /**
   * The severity a finding is shown at, Blocking whenever it blocked the commit; undefined for
   * other notes.
   */
  readonly severity: AgentReviewSeverity | undefined;
  /** Whether it blocks the commit: a finding at a blocking severity, or any other note. */
  readonly blocking: boolean;
  /** Where a finding points, `file:line` or the file alone; undefined for other notes. */
  readonly location: string | undefined;
  /** The reviewer's words as the server bounded them. Plain text: never render it as markup. */
  readonly detail: string;
}

export interface FactoryReviewNotes {
  /** Findings first, as the server ordered them, then criteria, then missing evidence. */
  readonly notes: ReadonlyArray<FactoryReviewNote>;
  /** What the server left out of the lists, as a sentence; undefined when it left none out. */
  readonly omitted: string | undefined;
}

/**
 * `file:line`, or the file alone; in a workspace of several repositories, after the repository
 * it is in, as `web: src/app.ts:12`.
 */
const findingLocation = (
  finding: NonNullable<FactoryReviewSummary["details"]>["findings"][number],
  resolve: M,
) => {
  const at = finding.line === null ? finding.file : `${finding.file}:${finding.line}`;
  if (finding.repository === undefined) return at;
  const repository =
    finding.repository === ""
      ? resolve(
          msg({ context: "the repository that is the project folder itself" })`project folder`,
        )
      : finding.repository;
  return `${repository}: ${at}`;
};

/** "a", "a and b", "a, b and c". */
const listed = (parts: ReadonlyArray<string>) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

const more = (count: number, one: string, many: string) =>
  count === 0 ? [] : [`${count} more ${count === 1 ? one : many}`];

/**
 * What a review raised, as both surfaces list it under the review. A review from a server that
 * keeps no details, or one that raised nothing, has no notes.
 */
export const factoryReviewNotes = (
  review: FactoryReviewSummary,
  resolve: M = mSource,
): FactoryReviewNotes => {
  const { details } = review;
  if (details === undefined) return { notes: [], omitted: undefined };
  const notes: Array<FactoryReviewNote> = [
    ...details.findings.map((finding) => ({
      key: `finding:${finding.id}`,
      label: SEVERITY_LABELS[finding.severity],
      severity: factoryFindingSeverity(finding),
      blocking: finding.blocking,
      location: findingLocation(finding, resolve),
      detail: finding.detail,
    })),
    ...details.criteria.map((criterion) => ({
      key: `criterion:${criterion.criterion}`,
      label: resolve(
        criterion.leftFor === "owner"
          ? msg`Criterion ${{ criterion: criterion.criterion }} left for you to check`
          : criterion.leftFor === "pull_request"
            ? msg`Criterion ${{ criterion: criterion.criterion }} checked in the pull request`
            : msg`Criterion ${{ criterion: criterion.criterion }} ${{ status: criterion.status }}`,
      ),
      severity: undefined,
      // Review leaves these to the pull request or the owner; they never block the commit.
      blocking: criterion.leftFor === undefined,
      location: undefined,
      detail: criterion.detail,
    })),
    ...details.missingEvidence.map((detail, index) => ({
      key: `missing:${index}`,
      label: resolve(msg("Missing evidence")),
      severity: undefined,
      blocking: true,
      location: undefined,
      detail,
    })),
  ];
  const { omitted } = details;
  const left = [
    ...more(omitted.findings, "finding", "findings"),
    ...more(omitted.criteria, "criterion", "criteria"),
    ...more(omitted.missingEvidence, "missing evidence entry", "missing evidence entries"),
  ];
  return { notes, omitted: left.length === 0 ? undefined : `Not shown: ${listed(left)}.` };
};

/** One thing a delivery waits on someone for, as every surface lists it. */
export interface FactoryPendingActionRow {
  readonly key: string;
  /** What deciding it amounts to, such as a provider or session permission. */
  readonly label: string;
  readonly reason: string;
  /** Who is asking. */
  readonly provenance: string;
  readonly projectId: ProjectId;
  /** The thread it is decided on; null when it is decided on a delivery. */
  readonly threadId: ThreadId | null;
  /** The Work item whose delivery decides it, when a delivery does. */
  readonly item: WorkItemRef | null;
}

export interface FactoryPendingActionsView {
  readonly rows: ReadonlyArray<FactoryPendingActionRow>;
  /** What the rows do not say: how many more, or that the requests could not be read. */
  readonly note: string | undefined;
}

const pendingActionRow = (
  action: FactoryPendingAction,
  index: number,
): FactoryPendingActionRow => ({
  key: `${action.kind}:${action.threadId ?? "delivery"}:${action.requestId ?? index}`,
  label: PENDING_ACTION_LABELS[classifyPendingAction(action)],
  reason: pendingActionReason(action),
  provenance: pendingActionProvenance(action),
  projectId: action.projectId,
  threadId: action.threadId,
  item: action.item ?? null,
});

/**
 * The first decision asked on one of a delivery's own threads (its planner, author, reviewer or
 * pull request thread), which holds it until its owner answers; undefined when none is, or once it
 * ended. A parent also lists what its children's threads ask, but each child counts its own, and
 * its plan gate is counted by its status.
 */
export const factoryThreadWait = (
  delivery: Pick<FactoryDelivery, "status" | "threads" | "pullRequest" | "pendingActions">,
): FactoryPendingActionRow | undefined => {
  if (factoryEnded(delivery.status)) return undefined;
  const { planner, author, reviewer } = delivery.threads;
  const own = [planner, author, reviewer, delivery.pullRequest?.threadId];
  const items = delivery.pendingActions?.items ?? [];
  const index = items.findIndex(
    (action) => action.threadId !== null && own.includes(action.threadId),
  );
  return index === -1 ? undefined : pendingActionRow(items[index]!, index);
};

/**
 * Where a row is decided, from the item a surface already shows, if any: its thread, a delivery's
 * other item such as a parent's awaited child, or nowhere further than this surface.
 */
export const factoryPendingActionDestination = (
  row: Pick<FactoryPendingActionRow, "threadId" | "item">,
  shownItem: WorkItemRef | null,
):
  | { readonly type: "thread"; readonly threadId: ThreadId }
  | { readonly type: "item"; readonly item: WorkItemRef }
  | { readonly type: "here" } => {
  if (row.threadId !== null) return { type: "thread", threadId: row.threadId };
  if (row.item === null) return { type: "here" };
  return shownItem !== null &&
    shownItem.sourceId === row.item.sourceId &&
    shownItem.itemId === row.item.itemId
    ? { type: "here" }
    : { type: "item", item: row.item };
};

/** A row's target by name, or by id where this client does not know the name. */
export const factoryPendingActionTarget = (
  row: Pick<FactoryPendingActionRow, "projectId" | "threadId">,
  names: {
    readonly project: (projectId: ProjectId) => string | undefined;
    readonly thread: (threadId: ThreadId) => string | undefined;
  },
  resolve: M = mSource,
): string => {
  const project = names.project(row.projectId) ?? row.projectId;
  return row.threadId === null
    ? resolve(msg`Project: ${{ project }}`)
    : resolve(
        msg`Project: ${{ project }} · Thread: ${{ thread: names.thread(row.threadId) ?? row.threadId }}`,
      );
};

/**
 * What a delivery waits on someone for, on every client. It only words what the server read, so
 * showing it writes nothing and answers nothing: a decision is made where its row links.
 */
export const factoryPendingActions = (
  pending: FactoryPendingActions | undefined,
  resolve: M = mSource,
): FactoryPendingActionsView => {
  if (pending === undefined) return { rows: [], note: undefined };
  const { omitted } = pending;
  const notes = [
    ...(omitted === 0
      ? []
      : [
          resolve(
            msg`${plural({ omitted }, { one: part`${{ omitted }} more is not listed here.`, other: part`${{ omitted }} more are not listed here.` })}`,
          ),
        ]),
    ...(pending.complete
      ? []
      : [
          resolve(
            msg("The requests on its threads could not all be read, so there may be others."),
          ),
        ]),
  ];
  return {
    rows: pending.items.map(pendingActionRow),
    note: notes.length === 0 ? undefined : notes.join(" "),
  };
};
