import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  type FactoryDelivery,
  type FactoryDeliveryId,
  factoryDeliveryItemSummary,
  type FactoryDeliveryListInput,
  type FactoryFinishedDelivery,
} from "@t3tools/contracts/fd/factory";
import type { WorkItemRef, WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { DateTime } from "effect";
import { mFallback, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  factoryAgoLabel,
  factoryBlockedByReview,
  factoryBlockedLine,
  type FactoryBlockedLine,
  factoryStageStepLabel,
  factoryStepInput,
  factoryCapacityNote,
  factoryRunsOnAnotherModel,
  type FactoryControls,
  factoryControls,
  type FactoryItemFact,
  factoryItemFacts,
  factoryNeedsYou,
  factoryNextAction,
  type FactoryNextAction,
  factoryResumeMoves,
  factoryStatusPresentation,
  type FactoryStatusPresentation,
  factoryStatusWord,
  factoryThreadWait,
} from "./model.ts";
import type { WorkListGroup, WorkListGroupHint } from "../work-management/index.ts";
import {
  factoryDeliveryRepositories,
  factoryRepositoriesLine,
  type FactoryRepositoryRow,
} from "./repositories.ts";
import {
  factoryDeliveryFamily,
  type FactoryDeliveryFamily,
  factoryPullRequestLine,
  factoryQueueState,
  factoryStageStrip,
  type FactoryStageStep,
} from "./section.ts";

/**
 * What the fleet reads of each environment: only deliveries not done or cancelled, so ended ones
 * with their receipts, reviews and attempts never cross the wire. A server older than the filter
 * lists every delivery, and `factoryFleet` drops the ended ones itself.
 */
export const FACTORY_FLEET_INPUT: FactoryDeliveryListInput = { activeOnly: true };

/** One environment's part of the fleet: whether it serves Factory, and its deliveries once read. */
export interface FactoryFleetEnvironment {
  readonly environmentId: EnvironmentId;
  readonly supported: boolean;
  /** Every delivery of the environment, as the server lists them; null until they load. */
  readonly deliveries: ReadonlyArray<FactoryDelivery> | null;
}

/** One active delivery of the fleet, on the environment that owns it. */
export interface FactoryFleetRow {
  /** Unique across environments: `<environmentId>:<deliveryId>`. */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly deliveryId: FactoryDeliveryId;
  readonly projectId: ProjectId;
  readonly itemRef: WorkItemRef;
  /** Its Work item's title, or its id when its source could not be read. */
  readonly title: string;
  /** Its Work item's key; undefined when its source could not be read. */
  readonly itemKey: string | undefined;
  /** Its Work item as a Work row draws and edits it; undefined as `itemKey` is, and from older servers. */
  readonly item: WorkItemSummary | undefined;
  /** What it comes to now, read from its current state. */
  readonly nextAction: FactoryNextAction;
  /** The item's status, queue priority, assignee and delivery, each labelled as itself. */
  readonly facts: ReadonlyArray<FactoryItemFact>;
  /** Its status word, the same as `presentation.word`. */
  readonly status: string;
  /** Its status word, tone and whether its next move is the owner's. */
  readonly presentation: FactoryStatusPresentation;
  /** The delivery's status as the server reports it. */
  readonly deliveryStatus: FactoryDelivery["status"];
  /** The current stage; undefined before the first stage starts. */
  readonly stage: string | undefined;
  /** Its pipeline's stages, as its item's panel draws them; see `factoryStageStrip`. */
  readonly stages: ReadonlyArray<FactoryStageStep>;
  /** When its newest stage attempt started; undefined before the first one. */
  readonly stageStartedAt: string | undefined;
  /**
   * Why it is blocked or waiting, the server's reason when it sent one, or what a decision asked on
   * one of its threads is; undefined otherwise.
   */
  readonly needsYou: string | undefined;
  /** What a blocked one leads with: the owner's ask, or that Factory stopped; see `factoryBlockedLine`. */
  readonly blockedLine: FactoryBlockedLine | undefined;
  /** The thread where a decision asked on it is made, while one holds it; see `factoryThreadWait`. */
  readonly waitsOnThreadId: ThreadId | undefined;
  /** That it waits for a project assistant slot, which asks nothing of its owner. */
  readonly capacityNote: string | undefined;
  /**
   * The model whose usage limit its stage waits for, while it offers "Run on another model";
   * see `factoryRunsOnAnotherModel`.
   */
  readonly limitedModel: { readonly instanceId: string; readonly model: string } | undefined;
  /**
   * A pull request waiting for its owner, as its item's card says it; see `factoryPullRequestLine`.
   * Across several repositories, their pull requests together; see `factoryRepositoriesLine`.
   */
  readonly pullRequestLine: string | undefined;
  /** The delivery's branch, once it has one. */
  readonly branch: string | undefined;
  /** Its pull request, once one opened. */
  readonly pullRequest: FactoryDelivery["pullRequest"];
  /** Whether it spans several repositories, whose pull requests Factory merges together. */
  readonly severalRepositories: boolean;
  /**
   * Each repository it changed, by path until a surface orders them by its project's merge order;
   * see `factoryDeliveryRepositories`.
   */
  readonly repositories: ReadonlyArray<FactoryRepositoryRow>;
  /** The threads it runs or links: its planner, author and reviewer, and its pull request's. */
  readonly threadIds: ReadonlyArray<ThreadId>;
  /** Its author's thread, once one started. */
  readonly authorThreadId: ThreadId | undefined;
  /** For a delivery blocked on its owner's decision, the thread that asked; see `answer`. */
  readonly askingThreadId: ThreadId | undefined;
  /** For a row whose move is Answer, its two short lines; see `factoryFleetRowAnswer`. */
  readonly answer: FactoryFleetRowAnswer | undefined;
  /** When the delivery started, as the server reports it. */
  readonly startedAt: string;
  /** When the delivery last changed, as the server reports it. */
  readonly updatedAt: string;
  /** A status or stage this build does not know: shown, but nothing is offered on it. */
  readonly readOnly: boolean;
  /** The one move the row offers its owner, or null. */
  readonly action: FactoryFleetRowAction | null;
  /** Stop, resume and cancel as its item's panel offers them; none while read-only. */
  readonly controls: FactoryControls;
  /** What cancelling it ends; see `FACTORY_CANCEL_TEXT`. */
  readonly family: FactoryDeliveryFamily;
}

/**
 * The owner's move a fleet row carries: resume it, answer the thread that asked its owner (a reply
 * there resumes it), review its plan, merge its pull request, or decide what one of its threads
 * asks.
 */
export type FactoryFleetRowAction = "resume" | "answer" | "review_plan" | "merge" | "decide";

const deliveryState = (delivery: FactoryDelivery) => ({
  status: delivery.status,
  needsYou: delivery.needsYou,
  blockReason: delivery.blockReason,
  child: delivery.parentId !== undefined,
  pullRequest: delivery.pullRequest,
  proceeding: delivery.proceeding,
  capacityWait: delivery.capacityWait,
  limitWait: delivery.limitWait,
  waitsOn: factoryThreadWait(delivery),
});

const readOnly = (delivery: Pick<FactoryDelivery, "status" | "stage">) =>
  delivery.status === "unknown" ||
  delivery.stage?.name === "unknown" ||
  delivery.stage?.kind === "unknown";

/**
 * The owner's move a fleet row offers, when this build can read it: answer the thread that asked
 * its owner, resume a blocked or stopped one that Resume can move, review a plan at its gate, merge
 * a pull request ready for review, or open the thread where a decision is asked. Null otherwise, a
 * stopping delivery included. An older server names no asking thread, and Resume stays the move.
 */
export const factoryFleetRowAction = (
  delivery: FactoryDelivery,
  resolve: M = mFallback,
): FactoryFleetRowAction | null => {
  if (readOnly(delivery)) return null;
  const nextAction = factoryNextAction(deliveryState(delivery), resolve);
  if (!nextAction.forYou) return null;
  if (
    delivery.status === "blocked" &&
    delivery.blockReason === "owner_decision" &&
    delivery.askingThreadId !== undefined
  ) {
    return "answer";
  }
  if (
    (delivery.status === "blocked" || delivery.status === "stopped") &&
    factoryControls(delivery).resume
  ) {
    return factoryResumeMoves(delivery.blockReason) ? "resume" : null;
  }
  if (delivery.status === "waiting") return "review_plan";
  if (nextAction.readyForReview) return "merge";
  if (factoryThreadWait(delivery) !== undefined) return "decide";
  return null;
};

/** What a row whose move is Answer says, each a line of its own so neither is cut off. */
export interface FactoryFleetRowAnswer {
  /** Who asks and what: its first question. */
  readonly asks: string;
  /** That a reply in the asking thread answers it. */
  readonly reply: string;
}

/**
 * The lines of a row whose move is Answer: who asks and its first question, then that a reply in
 * the asking thread answers it. The server's `needsYou` lists every question before that, so a
 * row clamped to a line or two would never show the reply line. Undefined for any other row.
 */
const factoryFleetRowAnswer = (
  delivery: FactoryDelivery,
  action: FactoryFleetRowAction | null,
  resolve: M = mFallback,
): FactoryFleetRowAnswer | undefined => {
  if (action !== "answer") return undefined;
  const asked = factoryBlockedLine(delivery, resolve);
  const question = asked?.ask === true ? asked.text : undefined;
  const reviewer = factoryBlockedByReview(delivery);
  const asks =
    question === undefined
      ? reviewer
        ? resolve(msg("The reviewer needs your decision."))
        : resolve(msg("The author needs your decision."))
      : reviewer
        ? resolve(msg`The reviewer asks: ${{ question }}`)
        : resolve(msg`The author asks: ${{ question }}`);
  return { asks, reply: resolve(msg("A reply in its thread answers it.")) };
};

interface Listed {
  readonly environmentId: EnvironmentId;
  readonly delivery: FactoryDelivery;
}

/** Newest first, then the greater id as the server lists them, then the environment. */
const compare = (left: Listed, right: Listed) => {
  const newer = Date.parse(right.delivery.createdAt) - Date.parse(left.delivery.createdAt);
  if (newer !== 0) return newer;
  if (left.delivery.deliveryId !== right.delivery.deliveryId) {
    return left.delivery.deliveryId > right.delivery.deliveryId ? -1 : 1;
  }
  return left.environmentId < right.environmentId
    ? -1
    : left.environmentId > right.environmentId
      ? 1
      : 0;
};

const row =
  (resolve: M) =>
  ({ environmentId, delivery }: Listed): FactoryFleetRow => {
    const state = deliveryState(delivery);
    const presentation = factoryStatusPresentation(state, resolve);
    const pullRequestLine = factoryPullRequestLine(delivery, resolve);
    const repositories = factoryDeliveryRepositories(delivery, [], resolve);
    const repositoriesLine = factoryRepositoriesLine(repositories, resolve);
    return {
      key: `${environmentId}:${delivery.deliveryId}`,
      environmentId,
      deliveryId: delivery.deliveryId,
      projectId: delivery.projectId,
      itemRef: delivery.itemRef,
      title: delivery.source?.title ?? delivery.itemRef.itemId,
      itemKey: delivery.source?.key,
      item:
        delivery.item === undefined
          ? undefined
          : factoryDeliveryItemSummary(delivery.itemRef, delivery.item),
      nextAction: factoryNextAction(state, resolve),
      facts: factoryItemFacts(
        {
          source: delivery.source,
          queuePriority: delivery.queuePriority,
          delivery: {
            status: delivery.status,
            stage: delivery.stage?.name,
            stageRuns: delivery.stageRuns,
            hasPullRequest: delivery.pullRequest !== undefined,
            capacityWait: delivery.capacityWait,
            limitWait: delivery.limitWait,
          },
        },
        resolve,
      ),
      status: presentation.word,
      presentation,
      deliveryStatus: delivery.status,
      stage: factoryStageStepLabel(factoryStepInput(delivery), resolve),
      stages: factoryStageStrip(delivery, resolve),
      stageStartedAt: delivery.stageRuns.at(-1)?.startedAt,
      needsYou: factoryNeedsYou(delivery) ?? state.waitsOn?.label,
      blockedLine: factoryBlockedLine(delivery, resolve),
      waitsOnThreadId: state.waitsOn?.threadId ?? undefined,
      capacityNote: factoryCapacityNote(delivery, resolve),
      limitedModel:
        delivery.limitWait !== undefined && factoryRunsOnAnotherModel(delivery)
          ? { instanceId: delivery.limitWait.instanceId, model: delivery.limitWait.model }
          : undefined,
      // Across several repositories, a pull request waiting for its owner reads as all of them.
      pullRequestLine:
        pullRequestLine === undefined ? undefined : (repositoriesLine ?? pullRequestLine),
      branch: delivery.branch,
      pullRequest: delivery.pullRequest,
      severalRepositories: delivery.repositories !== undefined,
      repositories,
      threadIds: [
        delivery.threads.planner,
        delivery.threads.author,
        delivery.threads.reviewer,
        delivery.pullRequest?.threadId,
      ].filter((threadId) => threadId !== undefined),
      authorThreadId: delivery.threads.author,
      askingThreadId: delivery.askingThreadId,
      answer: factoryFleetRowAnswer(delivery, factoryFleetRowAction(delivery, resolve), resolve),
      startedAt: delivery.createdAt,
      updatedAt: delivery.updatedAt,
      readOnly: readOnly(delivery),
      action: factoryFleetRowAction(delivery, resolve),
      controls: factoryControls(delivery),
      family: factoryDeliveryFamily(delivery),
    };
  };

/**
 * Every delivery not done or cancelled across the environments that serve Factory, the ones whose
 * next move is their owner's first and the rest after, each group newest first. The order never
 * depends on the order environments or deliveries arrive in. A delivery this build cannot fully read stays
 * listed, read-only, since it may still be running.
 */
export function factoryFleet(
  environments: ReadonlyArray<FactoryFleetEnvironment>,
  resolve: M = mFallback,
): ReadonlyArray<FactoryFleetRow> {
  const listed: Array<Listed> = [];
  for (const { environmentId, supported, deliveries } of environments) {
    if (!supported || deliveries === null) continue;
    for (const delivery of deliveries) {
      // Older servers ignore `FACTORY_FLEET_INPUT`'s filter.
      if (delivery.status === "done" || delivery.status === "cancelled") continue;
      listed.push({ environmentId, delivery });
    }
  }
  const rows = listed.sort(compare).map(row(resolve));
  return [
    ...rows.filter((entry) => entry.presentation.yours),
    ...rows.filter((entry) => !entry.presentation.yours),
  ];
}

/** The fleet as the Factory view heads it: whose move each delivery is. */
export interface FactoryFleetGroups<Row> {
  /** Deliveries whose next move is the owner's, the longest waiting first. */
  readonly needsYou: ReadonlyArray<Row>;
  /** Every other active delivery, the most recently started first. */
  readonly running: ReadonlyArray<Row>;
}

const byKey = (left: { readonly key: string }, right: { readonly key: string }) =>
  left.key < right.key ? -1 : left.key > right.key ? 1 : 0;

/**
 * Splits the fleet's rows by whose move they are. A delivery waiting on its owner last changed
 * when it began to wait, so the oldest change leads; ties fall to the key, so the order never
 * depends on the order rows arrive in.
 */
export function factoryFleetGroups<
  Row extends Pick<FactoryFleetRow, "key" | "presentation" | "startedAt" | "updatedAt">,
>(rows: ReadonlyArray<Row>): FactoryFleetGroups<Row> {
  const needsYou = rows
    .filter((row) => row.presentation.yours)
    .sort((left, right) => {
      const older = Date.parse(left.updatedAt) - Date.parse(right.updatedAt);
      return older !== 0 ? older : byKey(left, right);
    });
  const running = rows
    .filter((row) => !row.presentation.yours)
    .sort((left, right) => {
      const newer = Date.parse(right.startedAt) - Date.parse(left.startedAt);
      return newer !== 0 ? newer : byKey(left, right);
    });
  return { needsYou, running };
}

const NEEDS_YOU_WORD = msg({ context: "delivery status" })`Needs you`;

/** A delivery's status word, where a blocked one that names the owner's ask says Needs you. */
const workRowWord = (
  row: Pick<FactoryFleetRow, "presentation" | "blockedLine">,
  resolve: M,
): string => (row.blockedLine?.ask === true ? resolve(NEEDS_YOU_WORD) : row.presentation.word);

/**
 * What a Work row says of an item's delivery: its status word when its next move is the owner's,
 * else null, so a delivery that moves on by itself adds nothing to the row. Reads the fleet's
 * active rows, which list the owner's first. A string, so a row re-renders only when it changes.
 */
export const factoryWorkRowSignal = (
  rows: ReadonlyArray<
    Pick<FactoryFleetRow, "environmentId" | "itemRef" | "presentation" | "blockedLine">
  >,
  item: { readonly environmentId: EnvironmentId; readonly ref: WorkItemRef },
  resolve: M = mFallback,
): string | null => {
  for (const row of rows) {
    if (
      row.presentation.yours &&
      row.environmentId === item.environmentId &&
      row.itemRef.sourceId === item.ref.sourceId &&
      row.itemRef.itemId === item.ref.itemId
    ) {
      return workRowWord(row, resolve);
    }
  }
  return null;
};

/**
 * A Work row's Factory badge: its delivery's status, a running one's with its stage, else Queued;
 * a blocked one says Needs you only when it names the owner's ask, else Blocked. Under a group
 * header it drops what the header says, a running delivery showing its stage alone; `"header"`
 * means the header says all of it, so the row shows no badge; null that Factory has none.
 */
export const factoryWorkRowStatus = (
  rows: ReadonlyArray<
    Pick<
      FactoryFleetRow,
      "environmentId" | "itemRef" | "presentation" | "deliveryStatus" | "stage" | "blockedLine"
    >
  >,
  item: {
    readonly environmentId: EnvironmentId;
    readonly ref: WorkItemRef;
    /** The item and its project's settings; omitted where the row cannot read them. */
    readonly queue?: Omit<Parameters<typeof factoryQueueState>[0], "deliveryInProgress">;
    /** The group header the row sits under; omitted in a flat list. */
    readonly group?: WorkListGroup | undefined;
  },
  resolve: M = mFallback,
): Pick<FactoryStatusPresentation, "word" | "tone"> | "header" | null => {
  const row = itemRow(rows, item);
  if (row !== undefined) {
    const { word, tone } = row.presentation;
    const status = row.deliveryStatus;
    // A running delivery waiting for a slot or a limit says so in its own word, which stays.
    const plain = status === "running" && word === factoryStatusWord("running", resolve);
    if (plain && item.group === "in-progress") {
      return row.stage === undefined ? "header" : { word: row.stage, tone };
    }
    if (status === "blocked") return { word: workRowWord(row, resolve), tone };
    return status === "running" && row.stage !== undefined
      ? { word: `${word} · ${row.stage}`, tone }
      : { word, tone };
  }
  if (
    item.queue !== undefined &&
    factoryQueueState({ ...item.queue, deliveryInProgress: false }) === "queued"
  ) {
    return item.group === "queued"
      ? "header"
      : { word: factoryStatusWord("queued", resolve), tone: "idle" };
  }
  return null;
};

/**
 * What a Work row's meta line leads with while its item's delivery waits on the owner: a blocked
 * one's ask, or the action that clears its block with why it stopped on the next line (see
 * `factoryBlockedLine`), else its pull request's line, else the first line of why it waits.
 */
export const factoryWorkRowLine = (
  row: Pick<FactoryFleetRow, "presentation" | "pullRequestLine" | "needsYou" | "blockedLine">,
): string | undefined => {
  if (!row.presentation.yours) return undefined;
  const blocked = row.blockedLine;
  if (blocked !== undefined) {
    return blocked.reason === undefined ? blocked.text : `${blocked.text}\n${blocked.reason}`;
  }
  if (row.pullRequestLine !== undefined) return row.pullRequestLine;
  return row.needsYou
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
};

const itemRow = <Row extends Pick<FactoryFleetRow, "environmentId" | "itemRef">>(
  rows: ReadonlyArray<Row>,
  item: { readonly environmentId: EnvironmentId; readonly ref: WorkItemRef },
): Row | undefined =>
  rows.find(
    (entry) =>
      entry.environmentId === item.environmentId &&
      entry.itemRef.sourceId === item.ref.sourceId &&
      entry.itemRef.itemId === item.ref.itemId,
  );

/**
 * Whose move a Work item is by Factory, for the Work list's headers, by the rule its row badge
 * shows: a delivery in progress is the owner's or under way, else the item may be queued. Null
 * when Factory says nothing, so the item's own threads decide.
 */
export const factoryWorkListGroupHint = (
  rows: ReadonlyArray<Pick<FactoryFleetRow, "environmentId" | "itemRef" | "presentation">>,
  item: Parameters<typeof factoryWorkRowStatus>[1],
): WorkListGroupHint | null => {
  const row = itemRow(rows, item);
  if (row !== undefined) {
    if (row.presentation.yours) return "yours";
    return row.presentation.tone === "finished" ? null : "working";
  }
  return item.queue !== undefined &&
    factoryQueueState({ ...item.queue, deliveryInProgress: false }) === "queued"
    ? "queued"
    : null;
};

/**
 * What a thread says of its delivery: the delivery's status word in its tone, on any of its
 * threads, while a row of the thread's environment lists it and its next move is the owner's;
 * else, on its author's thread while it runs, its stage in the neutral tone; else null. The fleet
 * holds active deliveries only, so the threads of an ended delivery read as their own state.
 */
export const factoryThreadStatus = (
  rows: ReadonlyArray<
    Pick<
      FactoryFleetRow,
      "environmentId" | "threadIds" | "authorThreadId" | "presentation" | "deliveryStatus" | "stage"
    >
  >,
  thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
): Pick<FactoryStatusPresentation, "word" | "tone"> | null => {
  let stage: string | undefined;
  for (const row of rows) {
    if (row.environmentId !== thread.environmentId) continue;
    if (row.presentation.yours && row.threadIds.includes(thread.threadId)) {
      return { word: row.presentation.word, tone: row.presentation.tone };
    }
    if (
      stage === undefined &&
      row.authorThreadId === thread.threadId &&
      row.deliveryStatus === "running"
    ) {
      stage = row.stage;
    }
  }
  return stage === undefined ? null : { word: stage, tone: "idle" };
};

/** How many of the fleet's deliveries have their owner's move next. */
export const factoryNeedsYouCount = (rows: ReadonlyArray<Pick<FactoryFleetRow, "presentation">>) =>
  rows.filter((row) => row.presentation.yours).length;

/** One part of the Factory screen's summary line; `needsYou` shows in the warning tone. */
export interface FactorySummaryPart {
  readonly kind: "running" | "needsYou" | "queued" | "merged";
  readonly text: string;
}

/**
 * The Factory screen's summary line, "3 running · 2 need you · 40 queued · 27 merged today", from
 * what the screen shows: its active rows, its Up next lists and its merged count. A zero part is
 * left out; a list whose source has a further page makes the queued count a floor.
 */
export const factorySummaryParts = (
  shown: {
    readonly rows: ReadonlyArray<Pick<FactoryFleetRow, "presentation">>;
    readonly upNext: ReadonlyArray<{
      readonly rows: ReadonlyArray<unknown>;
      readonly more: boolean;
    }>;
    readonly merged: number;
  },
  resolve: M = mFallback,
): ReadonlyArray<FactorySummaryPart> => {
  const needsYou = factoryNeedsYouCount(shown.rows);
  const running = shown.rows.length - needsYou;
  const queued = shown.upNext.reduce((total, list) => total + list.rows.length, 0);
  const queuedMore = shown.upNext.some((list) => list.more);
  const { merged } = shown;
  const parts: Array<FactorySummaryPart> = [];
  if (running > 0) {
    parts.push({
      kind: "running",
      text: resolve(msg({ context: "deliveries" })`${{ running }} running`),
    });
  }
  if (needsYou > 0) {
    parts.push({
      kind: "needsYou",
      text: resolve(
        msg({
          context: "deliveries waiting on the owner",
        })`${plural({ count: needsYou }, { one: part`${{ needsYou }} needs you`, other: part`${{ needsYou }} need you` })}`,
      ),
    });
  }
  if (queued > 0) {
    parts.push({
      kind: "queued",
      text: queuedMore
        ? resolve(msg({ context: "work items" })`${{ queued }}+ queued`)
        : resolve(msg({ context: "work items" })`${{ queued }} queued`),
    });
  }
  if (merged > 0) {
    parts.push({
      kind: "merged",
      text: resolve(msg({ context: "deliveries" })`${{ merged }} merged today`),
    });
  }
  return parts;
};

/**
 * One environment's deliveries that ended in the window; null until they load. `done` and
 * `cancelled` are its server's uncapped counts, absent from a server older than them.
 */
export interface FactoryFinishedEnvironment {
  readonly environmentId: EnvironmentId;
  readonly deliveries: ReadonlyArray<FactoryFinishedDelivery> | null;
  readonly done?: number | undefined;
  readonly cancelled?: number | undefined;
}

/** How far back the Factory view lists what finished. */
const FACTORY_FINISHED_WINDOW_MS = 24 * 60 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;

/**
 * Where the finished window starts at `nowMs`, on the hour, so every reader shares one read that is
 * not keyed anew, refetched and blanked every minute.
 */
export const factoryFinishedSince = (nowMs: number): string =>
  DateTime.formatIso(
    DateTime.makeUnsafe(Math.floor((nowMs - FACTORY_FINISHED_WINDOW_MS) / HOUR_MS) * HOUR_MS),
  );

/** How many finished rows the Factory view shows before "Show all". */
export const FACTORY_FINISHED_SHOWN = 8;

/**
 * How a finished delivery ended. A cancelled one whose item is done since was merged by hand: its
 * pull request merged, or the work was finished, after Factory stopped.
 */
export type FactoryFinishedOutcome = "merged" | "mergedByHand" | "cancelled";

/** One part of a finished row's meta line; a part with a url links there. */
export interface FactoryFinishedMetaPart {
  readonly text: string;
  readonly url?: string;
}

/** One delivery that ended, done or cancelled, as the Factory view's finished list shows it. */
export interface FactoryFinishedRow {
  /** Unique across environments: `<environmentId>:<deliveryId>`. */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly deliveryId: FactoryDeliveryId;
  readonly projectId: ProjectId;
  readonly itemRef: WorkItemRef;
  /** Its Work item's title, or its id when its source could not be read. */
  readonly title: string;
  readonly itemKey: string | undefined;
  /** Its Work item as a Work row draws and edits it; undefined as `itemKey` is, and from older servers. */
  readonly item: WorkItemSummary | undefined;
  readonly outcome: FactoryFinishedOutcome;
  /** "Merged", "Merged by hand" or "Cancelled": what its mark says. */
  readonly outcomeLabel: string;
  readonly endedAt: string;
  readonly pullRequest: { readonly number: number; readonly url: string } | undefined;
  /**
   * Its pull request, when it ended and how long it took, or the stage it stopped at, after its
   * project's name when the list spans projects; joined with " · ".
   */
  readonly meta: ReadonlyArray<FactoryFinishedMetaPart>;
  /** How long it took, or the stage it stopped at, for a row that says the rest on its own. */
  readonly note: string | undefined;
}

/** Options for a finished list that spans projects. */
export interface FactoryFinishedOptions {
  /** The project's name, given only when the list spans projects; each row then names its own. */
  readonly projectTitle?: (environmentId: EnvironmentId, projectId: ProjectId) => string;
}

/** A duration to the minute: "26m", "1h", "2h 5m"; never under a minute. */
export const factoryMinutesLabel = (durationMs: number, resolve: M = mFallback) => {
  const total = Math.max(1, Math.round(durationMs / 60_000));
  if (total < 60) return resolve(msg`${{ minutes: total }}m`);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return minutes === 0 ? resolve(msg`${{ hours }}h`) : resolve(msg`${{ hours }}h ${{ minutes }}m`);
};

/**
 * How each of one environment's ended deliveries ended. An item can be delivered again after a
 * cancel, and `itemDone` is the item's status now, so only the item's newest ended delivery, with
 * none of its listed deliveries done, reads as merged by hand: an earlier cancel of an item Factory
 * merged later, or an older of two cancels, stays cancelled.
 */
const finishedOutcomes = (
  deliveries: ReadonlyArray<FactoryFinishedDelivery>,
): ReadonlyMap<FactoryDeliveryId, FactoryFinishedOutcome> => {
  const itemKey = (delivery: FactoryFinishedDelivery) =>
    `${delivery.itemRef.sourceId}:${delivery.itemRef.itemId}`;
  const shipped = new Set<string>();
  const newest = new Map<string, FactoryFinishedDelivery>();
  for (const delivery of deliveries) {
    if (delivery.status === "unknown") continue;
    const key = itemKey(delivery);
    if (delivery.status === "done") shipped.add(key);
    const current = newest.get(key);
    if (
      current === undefined ||
      Date.parse(delivery.endedAt) > Date.parse(current.endedAt) ||
      (delivery.endedAt === current.endedAt && delivery.deliveryId > current.deliveryId)
    ) {
      newest.set(key, delivery);
    }
  }
  return new Map(
    deliveries.map((delivery) => {
      const key = itemKey(delivery);
      const outcome: FactoryFinishedOutcome =
        delivery.status === "done"
          ? "merged"
          : delivery.itemDone === true && !shipped.has(key) && newest.get(key) === delivery
            ? "mergedByHand"
            : "cancelled";
      return [delivery.deliveryId, outcome] as const;
    }),
  );
};

const finishedOutcomeLabel = (outcome: FactoryFinishedOutcome, resolve: M) =>
  outcome === "merged"
    ? resolve(msg({ context: "a delivery that ended" })`Merged`)
    : outcome === "mergedByHand"
      ? resolve(msg({ context: "a delivery that ended" })`Merged by hand`)
      : resolve(msg({ context: "a delivery that ended" })`Cancelled`);

const finishedMeta = (
  delivery: FactoryFinishedDelivery,
  outcome: FactoryFinishedOutcome,
  nowMs: number,
  resolve: M,
): { readonly parts: Array<FactoryFinishedMetaPart>; readonly note: string | undefined } => {
  const endedMs = Date.parse(delivery.endedAt);
  const ago = { text: factoryAgoLabel(Math.max(0, nowMs - endedMs), resolve) };
  const pullRequest =
    delivery.pullRequest === undefined
      ? []
      : [
          {
            text: resolve(
              msg({ context: "a pull request" })`PR #${{ number: delivery.pullRequest.number }}`,
            ),
            url: delivery.pullRequest.url,
          },
        ];
  if (outcome === "merged") {
    const took = factoryMinutesLabel(
      Math.max(0, endedMs - Date.parse(delivery.startedAt)),
      resolve,
    );
    const note = resolve(msg({ context: "a delivery's duration" })`took ${{ duration: took }}`);
    return { parts: [...pullRequest, ago, { text: note }], note };
  }
  if (outcome === "mergedByHand") {
    return {
      parts: [
        ...pullRequest,
        { text: resolve(msg({ context: "a pull request" })`merged by hand`) },
        ago,
      ],
      note: undefined,
    };
  }
  const stage =
    delivery.stage === undefined || delivery.stage === "unknown"
      ? undefined
      : factoryStageStepLabel(
          {
            status: delivery.status,
            stage: delivery.stage,
            stageRuns: [],
            hasPullRequest: delivery.pullRequest !== undefined,
          },
          resolve,
        );
  const note =
    stage === undefined
      ? resolve(msg({ context: "a cancelled delivery" })`Stopped`)
      : resolve(msg({ context: "a cancelled delivery, in a stage" })`Stopped at ${{ stage }}`);
  return { parts: [{ text: note }, ago], note };
};

/**
 * The deliveries that ended, across environments, newest ended first: what the Factory view lists
 * as finished. A status this build does not know is left out.
 */
export function factoryFinishedRows(
  environments: ReadonlyArray<FactoryFinishedEnvironment>,
  nowMs: number,
  resolve: M = mFallback,
  options: FactoryFinishedOptions = {},
): ReadonlyArray<FactoryFinishedRow> {
  const rows: Array<FactoryFinishedRow> = [];
  for (const { environmentId, deliveries } of environments) {
    const outcomes = finishedOutcomes(deliveries ?? []);
    for (const delivery of deliveries ?? []) {
      if (delivery.status === "unknown") continue;
      const outcome = outcomes.get(delivery.deliveryId) ?? "cancelled";
      const { parts: meta, note } = finishedMeta(delivery, outcome, nowMs, resolve);
      rows.push({
        key: `${environmentId}:${delivery.deliveryId}`,
        environmentId,
        deliveryId: delivery.deliveryId,
        projectId: delivery.projectId,
        itemRef: delivery.itemRef,
        title: delivery.title ?? delivery.itemRef.itemId,
        itemKey: delivery.key,
        item:
          delivery.item === undefined
            ? undefined
            : factoryDeliveryItemSummary(delivery.itemRef, delivery.item),
        outcome,
        outcomeLabel: finishedOutcomeLabel(outcome, resolve),
        endedAt: delivery.endedAt,
        pullRequest: delivery.pullRequest,
        meta:
          options.projectTitle === undefined
            ? meta
            : [{ text: options.projectTitle(environmentId, delivery.projectId) }, ...meta],
        note,
      });
    }
  }
  return rows.sort((left, right) =>
    left.endedAt === right.endedAt
      ? left.key < right.key
        ? -1
        : left.key > right.key
          ? 1
          : 0
      : Date.parse(right.endedAt) - Date.parse(left.endedAt),
  );
}

/**
 * Where and when a Work item's newest cancelled delivery in the window stopped, as its finished
 * row's meta says it: "Stopped at Review, 6h ago"; null when none of its deliveries is listed.
 */
export function factoryCancelledDeliveryNote(
  environments: ReadonlyArray<FactoryFinishedEnvironment>,
  target: { readonly environmentId: EnvironmentId; readonly ref: WorkItemRef },
  nowMs: number,
  resolve: M = mFallback,
): string | null {
  const row = factoryFinishedRows(
    environments.filter((environment) => environment.environmentId === target.environmentId),
    nowMs,
    resolve,
  ).find(
    (entry) =>
      entry.itemRef.sourceId === target.ref.sourceId && entry.itemRef.itemId === target.ref.itemId,
  );
  return row?.outcome === "cancelled" ? row.meta.map((part) => part.text).join(", ") : null;
}

/** What finished in the window, across environments, as one list. */
export interface FactoryFinished {
  /** Merged and not merged together, newest ended first. */
  readonly rows: ReadonlyArray<FactoryFinishedRow>;
  /** "53 merged · 1 cancelled", a zero part left out; empty when nothing finished. */
  readonly counts: string;
  /**
   * "newest PR #9, 8m ago", or "newest PR #9 in app, 8m ago" when the list spans projects; null
   * without a merged row that has a pull request.
   */
  readonly newestMerged: string | null;
  /** "Showing the newest 50 of 61." when the server's cap cut the list; null otherwise. */
  readonly truncated: string | null;
}

/**
 * The finished deliveries as the Factory view shows them. Counts are the servers' own, uncapped,
 * less the cancelled ones merged by hand, which count as merged; an environment whose server gives
 * none counts its rows. Every cancelled delivery is listed before the cap drops any, so the rows
 * hold each one merged by hand.
 */
export function factoryFinished(
  environments: ReadonlyArray<FactoryFinishedEnvironment>,
  nowMs: number,
  resolve: M = mFallback,
  options: FactoryFinishedOptions = {},
): FactoryFinished {
  const rows = factoryFinishedRows(environments, nowMs, resolve, options);
  let merged = 0;
  let cancelled = 0;
  for (const environment of environments) {
    const ended = (environment.deliveries ?? []).filter(
      (delivery) => delivery.status !== "unknown",
    );
    const outcomes = finishedOutcomes(ended);
    const outcomeOf = (delivery: FactoryFinishedDelivery) =>
      outcomes.get(delivery.deliveryId) ?? "cancelled";
    const byHand = ended.filter((delivery) => outcomeOf(delivery) === "mergedByHand").length;
    if (environment.done !== undefined && environment.cancelled !== undefined) {
      const movable = Math.min(byHand, environment.cancelled);
      merged += environment.done + movable;
      cancelled += environment.cancelled - movable;
    } else {
      merged += ended.filter((delivery) => outcomeOf(delivery) !== "cancelled").length;
      cancelled += ended.filter((delivery) => outcomeOf(delivery) === "cancelled").length;
    }
  }
  const counts = [
    merged === 0 ? null : resolve(msg({ context: "deliveries" })`${{ done: merged }} merged`),
    cancelled === 0 ? null : resolve(msg({ context: "deliveries" })`${{ cancelled }} cancelled`),
  ]
    .filter((part) => part !== null)
    .join(" · ");
  const newest = rows.find((row) => row.outcome !== "cancelled" && row.pullRequest !== undefined);
  const newestAgo =
    newest === undefined
      ? ""
      : factoryAgoLabel(Math.max(0, nowMs - Date.parse(newest.endedAt)), resolve);
  const newestMerged =
    newest?.pullRequest === undefined
      ? null
      : options.projectTitle === undefined
        ? resolve(
            msg({
              context: "the newest merged pull request",
            })`newest PR #${{ number: newest.pullRequest.number }}, ${{ ago: newestAgo }}`,
          )
        : resolve(
            msg({
              context: "the newest merged pull request, in a project",
            })`newest PR #${{ number: newest.pullRequest.number }} in ${{
              project: options.projectTitle(newest.environmentId, newest.projectId),
            }}, ${{ ago: newestAgo }}`,
          );
  const total = merged + cancelled;
  return {
    rows,
    counts,
    newestMerged,
    truncated:
      rows.length < total
        ? resolve(msg`Showing the newest ${{ shown: rows.length }} of ${{ total }}.`)
        : null,
  };
}
