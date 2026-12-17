import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { FactoryFleetRow } from "./fleet.ts";

/** One part of a fleet row's meta line; the elapsed part carries what it counts from for a `<time>`. */
export type FactoryFleetMetaPart =
  | { readonly kind: "project" | "environment" | "stage"; readonly text: string }
  | { readonly kind: "elapsed"; readonly text: string; readonly since: string }
  | { readonly kind: "reason" | "reply"; readonly text: string };

type FleetRowFacts = Pick<
  FactoryFleetRow,
  | "stage"
  | "stages"
  | "stageStartedAt"
  | "deliveryStatus"
  | "startedAt"
  | "updatedAt"
  | "needsYou"
  | "capacityNote"
> &
  Partial<Pick<FactoryFleetRow, "pullRequestLine" | "answer" | "blockedLine">>;

/** The step of its pipeline a delivery is at, or blocked at; undefined before one starts. */
const atStep = (row: Pick<FactoryFleetRow, "stages">) =>
  row.stages.find((step) => step.state === "current" || step.state === "failed");

/** The current stage by the name its strip gives it, else the server's stage name. */
export const factoryFleetRowStage = (row: Pick<FactoryFleetRow, "stage" | "stages">) =>
  atStep(row)?.label ?? row.stage;

/** A row's badge: a running delivery's current stage, where every other keeps its status word. */
export const factoryFleetRowPresentation = (
  row: Pick<FactoryFleetRow, "presentation" | "deliveryStatus" | "stage" | "stages">,
): FactoryFleetRow["presentation"] => {
  if (row.deliveryStatus !== "running" || row.presentation.tone !== "working") {
    return row.presentation;
  }
  const word = factoryFleetRowStage(row);
  return word === undefined ? row.presentation : { ...row.presentation, word };
};

const ERROR_TAG = /[A-Z][a-zA-Z]+Error/;

/**
 * A block reason as a sentence a person reads: a parenthesised error tag after a sentence is
 * dropped, and a reason that is little more than a tag says which stage failed and where to look.
 */
export const factoryFleetRowReason = (
  reason: string,
  stage: string | undefined,
  resolve: M = mFallback,
): string => {
  if (!ERROR_TAG.test(reason)) return reason;
  const said = reason
    .replace(/\s*\(\s*[A-Z][a-zA-Z]+Error\s*\)/g, "")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
  if (!ERROR_TAG.test(said) && said.split(/\s+/).filter((word) => /[a-z]/.test(word)).length >= 3) {
    return said;
  }
  return stage === undefined
    ? resolve(msg`A step failed. Open the item for details.`)
    : resolve(msg`${{ stage }} failed. Open the item for details.`);
};

/**
 * A row's line under its title, for both clients: a pull request waiting for its owner, else who
 * asks and what (`answer`), else why it waits on its owner, else its slot wait, cleaned as
 * `factoryFleetRowReason` says. A block that asks nothing puts its action on the line before.
 */
export const factoryFleetRowLine = (
  row: Pick<FactoryFleetRow, "stage" | "stages" | "needsYou" | "capacityNote"> &
    Partial<Pick<FactoryFleetRow, "pullRequestLine" | "answer" | "blockedLine">>,
  resolve: M = mFallback,
): string | undefined => {
  const lead = row.pullRequestLine ?? row.answer?.asks;
  const line = lead ?? row.needsYou ?? row.capacityNote;
  const said =
    line === undefined
      ? undefined
      : factoryFleetRowReason(line, factoryFleetRowStage(row), resolve);
  const blocked = row.blockedLine;
  if (lead !== undefined || blocked === undefined || blocked.ask) return said;
  return said === undefined ? blocked.text : `${blocked.text}\n${said.replace(/\s*\n\s*/g, " ")}`;
};

/** What a row's time counts from: when it blocked, else when its newest stage attempt started. */
export const factoryFleetRowSince = (
  row: Pick<FactoryFleetRow, "deliveryStatus" | "updatedAt" | "stageStartedAt" | "startedAt">,
) => (row.deliveryStatus === "blocked" ? row.updatedAt : (row.stageStartedAt ?? row.startedAt));

/** How long since a time, compactly: "just now", "40s", "5m", "3h" or "2d"; empty when unreadable. */
export const factoryElapsedLabel = (
  since: string,
  nowMs: number,
  resolve: M = mFallback,
): string => {
  const sinceMs = Date.parse(since);
  if (!Number.isFinite(sinceMs)) return "";
  const seconds = Math.floor((nowMs - sinceMs) / 1000);
  if (seconds < 5) return resolve(msg("just now"));
  if (seconds < 60)
    return resolve(msg({ context: "seconds, abbreviated" })`${{ count: seconds }}s`);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return resolve(msg({ context: "minutes, abbreviated" })`${{ count: minutes }}m`);
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return resolve(msg({ context: "hours, abbreviated" })`${{ count: hours }}h`);
  return resolve(msg({ context: "days, abbreviated" })`${{ count: Math.floor(hours / 24) }}d`);
};

/**
 * How long a row's current stage has run or, blocked, "blocked 3h"; with the time it counts from.
 * A blocked delivery last changed when it blocked.
 */
export const factoryFleetRowElapsed = (
  row: Pick<FactoryFleetRow, "deliveryStatus" | "updatedAt" | "stageStartedAt" | "startedAt">,
  nowMs: number,
  resolve: M = mFallback,
): { readonly text: string; readonly since: string } => {
  const since = factoryFleetRowSince(row);
  const elapsed = factoryElapsedLabel(since, nowMs, resolve);
  return {
    text: row.deliveryStatus === "blocked" ? resolve(msg`blocked ${{ elapsed }}`) : elapsed,
    since,
  };
};

/**
 * A fleet row's meta line, in order: its project, the server's label when given, its current stage
 * by its strip's name, its elapsed time as `factoryFleetRowElapsed` says it, its line as
 * `factoryFleetRowLine` reads it, and for a row whose move is Answer, its reply line.
 */
export const factoryFleetRowMeta = (
  row: FleetRowFacts,
  context: {
    readonly project: string;
    readonly environment: string | undefined;
    readonly nowMs: number;
    readonly resolve: M;
  },
): ReadonlyArray<FactoryFleetMetaPart> => {
  const { resolve } = context;
  const parts: Array<FactoryFleetMetaPart> = [{ kind: "project", text: context.project }];
  if (context.environment !== undefined) {
    parts.push({ kind: "environment", text: context.environment });
  }
  const stage = factoryFleetRowStage(row);
  if (stage !== undefined) parts.push({ kind: "stage", text: stage });
  parts.push({ kind: "elapsed", ...factoryFleetRowElapsed(row, context.nowMs, resolve) });
  const line = factoryFleetRowLine(row, resolve);
  if (line !== undefined) parts.push({ kind: "reason", text: line });
  if (row.answer !== undefined) parts.push({ kind: "reply", text: row.answer.reply });
  return parts;
};

/** Whose turn a row's state is, or how it ended: what colours its phrase. */
export type FactoryRowStateTone = "yours" | "failed" | "working" | "idle";

/** A delivery's state as a list row says it: one phrase, and why on the same line. */
export interface FactoryRowState {
  readonly phrase: string;
  readonly tone: FactoryRowStateTone;
  /** Why, in one line; undefined when the phrase says it all. */
  readonly reason: string | undefined;
  /** What the line leaves out, such as what clears a block, a line each. */
  readonly detail: ReadonlyArray<string>;
}

const linesOf = (text: string | undefined): ReadonlyArray<string> =>
  (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

const ROW_TONE = {
  yours: "yours",
  working: "working",
  idle: "idle",
  finished: "idle",
} as const satisfies Record<FactoryFleetRow["presentation"]["tone"], FactoryRowStateTone>;

/**
 * The one rule for what a delivery's row says, wherever its item is listed. A row waiting on its
 * owner says what it asks of them; one that broke says which stage did and why.
 */
export const factoryRowState = (
  row: Pick<
    FactoryFleetRow,
    | "stage"
    | "stages"
    | "deliveryStatus"
    | "presentation"
    | "needsYou"
    | "capacityNote"
    | "pullRequestLine"
    | "answer"
    | "blockedLine"
    | "action"
  >,
  resolve: M = mFallback,
): FactoryRowState => {
  const { word, tone, yours } = row.presentation;
  const stage = factoryFleetRowStage(row);
  const why = linesOf(row.needsYou).map((line) => factoryFleetRowReason(line, stage, resolve));
  const asks = (question: string | undefined, detail: ReadonlyArray<string>): FactoryRowState => ({
    phrase: resolve(msg({ context: "a delivery waits for its owner's answer" })`Asks you`),
    tone: "yours",
    reason: question,
    detail,
  });
  if (row.pullRequestLine !== undefined) {
    return {
      phrase: resolve(msg({ context: "a delivery's pull request" })`Ready to merge`),
      tone: "yours",
      reason: undefined,
      detail: [row.pullRequestLine],
    };
  }
  if (row.answer !== undefined) {
    return asks(row.blockedLine?.ask === true ? row.blockedLine.text : row.answer.asks, [
      row.answer.asks,
      row.answer.reply,
    ]);
  }
  if (row.blockedLine?.ask === true) return asks(row.blockedLine.text, [row.blockedLine.text]);
  if (row.action === "decide") return asks(why[0], why);
  if (row.deliveryStatus === "blocked") {
    const phrase =
      stage === undefined
        ? word
        : atStep(row)?.key === "verify"
          ? resolve(msg({ context: "a delivery's checks failed" })`Verify failed`)
          : resolve(msg({ context: "a delivery broke off in this stage" })`${{ stage }} stopped`);
    return {
      phrase,
      tone: "failed",
      // The server's sentence often opens with the phrase, which the row has just said.
      reason: why[0]?.startsWith(`${phrase} `) ? why[0].slice(phrase.length + 1) : why[0],
      detail: [...why, ...(row.blockedLine === undefined ? [] : [row.blockedLine.text])],
    };
  }
  if (row.deliveryStatus === "stopped" && stage !== undefined) {
    return {
      phrase: resolve(msg({ context: "a delivery its owner stopped" })`Stopped in ${{ stage }}`),
      tone: ROW_TONE[tone],
      reason: why[0],
      detail: why,
    };
  }
  if (row.deliveryStatus === "waiting") {
    return {
      phrase: resolve(msg({ context: "a delivery's plan waits for its owner" })`Plan ready`),
      tone: "yours",
      reason: why[0],
      detail: why,
    };
  }
  if (row.deliveryStatus === "running" && tone === "working" && stage !== undefined) {
    return { phrase: stage, tone: "working", reason: undefined, detail: [] };
  }
  const note = row.capacityNote === undefined ? [] : [row.capacityNote];
  return {
    phrase: word,
    tone: ROW_TONE[tone],
    reason: yours ? why[0] : undefined,
    detail: [...why, ...note],
  };
};
