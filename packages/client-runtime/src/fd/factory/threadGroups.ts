import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import {
  type FactoryDelivery,
  FactoryDeliveryId,
  type FactoryDeliveryList,
  type FactoryDeliveryListInput,
  type FactoryDeliveryRefInput,
  type FactoryReviewSummary,
} from "@t3tools/contracts/fd/factory";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { mSource, msg, part, plural, type M } from "gt-i18n";

import type { EnvironmentConnectionPhase } from "../../connection/presentation.ts";
import { threadKey } from "../../state/entities.ts";
import { FACTORY_FLEET_INPUT } from "./fleet.ts";
import { FACTORY_STAGE_LABELS, type FactoryStage, shortCommit } from "./model.ts";
import {
  scheduledRunGroups,
  scheduledRunOf,
  type ScheduledRunThread,
} from "./scheduledRunGroups.ts";

/** What a thread under an author's row says of itself; worded by `factoryGroupedThreadLabel`. */
export type FactoryGroupedThreadLabel =
  | {
      readonly kind: "review";
      /** The project reviewer's name; null for the built-in review. */
      readonly reviewer: string | null;
      readonly number: number;
      readonly commit: string;
      readonly ending: "approved" | "blocking" | "replaced";
      /** Blocking findings, when the review's details say; null when they do not. */
      readonly blockingFindings: number | null;
    }
  | {
      readonly kind: "attempt";
      readonly stage: FactoryStage;
      readonly attempt: number;
      readonly running: boolean;
    }
  /** The delivery's reviewer thread before any stage attempt it holds names it. */
  | { readonly kind: "reviewer" }
  /** An older run of a scheduled task, started at `createdAt` (epoch milliseconds). */
  | { readonly kind: "run"; readonly createdAt: number };

export interface FactoryGroupedThread {
  readonly threadId: ThreadId;
  readonly label: FactoryGroupedThreadLabel;
  /** The thread asks its owner something, so the group stays open. */
  readonly waitsOnOwner: boolean;
}

/**
 * A row's thread and the threads that sit under it: a single delivery's author thread and the
 * delivery's other threads, or a scheduled task's newest run and its older runs.
 */
export interface FactoryThreadGroup {
  readonly kind: "delivery" | "scheduledTask";
  readonly environmentId: EnvironmentId;
  readonly authorThreadId: ThreadId;
  readonly threads: ReadonlyArray<FactoryGroupedThread>;
}

/** What the grouping reads of a thread the delivery names. */
export interface FactoryGroupThreadState {
  /** The thread is in the thread list: known, not archived, not hidden. */
  readonly listed: boolean;
  readonly waitsOnOwner: boolean;
}

const sameReviewer = (left: FactoryReviewSummary, right: FactoryReviewSummary) =>
  (left.reviewer?.id ?? null) === (right.reviewer?.id ?? null);

const reviewLabel = (
  delivery: FactoryDelivery,
  review: FactoryReviewSummary,
  number: number,
): FactoryGroupedThreadLabel => {
  const replaced = delivery.reviews.some(
    (other) =>
      other !== review && sameReviewer(other, review) && other.reviewedAt > review.reviewedAt,
  );
  return {
    kind: "review",
    reviewer: review.reviewer?.name ?? null,
    number,
    commit: shortCommit(review.headSha),
    ending: replaced ? "replaced" : review.blocking ? "blocking" : "approved",
    blockingFindings:
      review.details === undefined
        ? null
        : review.details.findings.filter((finding) => finding.blocking).length,
  };
};

const runLabel = (
  delivery: FactoryDelivery,
  run: FactoryDelivery["stageRuns"][number],
): FactoryGroupedThreadLabel => {
  const review =
    run.reviewNumber === undefined
      ? undefined
      : delivery.reviews.find((candidate) => candidate.number === run.reviewNumber);
  return review !== undefined && run.reviewNumber !== undefined
    ? reviewLabel(delivery, review, run.reviewNumber)
    : { kind: "attempt", stage: run.stage, attempt: run.attempt, running: run.outcome === null };
};

/**
 * Which threads sit under which author's row in one environment. Only a single delivery groups:
 * a parent and its children stay listed as they are. Its author thread keeps its row while it is
 * listed; every other listed thread its reviewer role or a stage attempt names sits under it.
 * A thread no role or known attempt names, or whose author is not listed, keeps its own row.
 */
export const factoryThreadGroups = (
  environmentId: EnvironmentId,
  deliveries: ReadonlyArray<FactoryDelivery>,
  stateOf: (threadId: ThreadId) => FactoryGroupThreadState | undefined,
): ReadonlyArray<FactoryThreadGroup> => {
  const single = deliveries.filter(
    (delivery) =>
      delivery.parentId === undefined &&
      delivery.childIds.length === 0 &&
      delivery.threads.author !== undefined &&
      stateOf(delivery.threads.author)?.listed === true,
  );
  const claimed = new Set<ThreadId>(single.map((delivery) => delivery.threads.author!));
  const groups: Array<FactoryThreadGroup> = [];
  for (const delivery of single) {
    const labels = new Map<ThreadId, FactoryGroupedThreadLabel>();
    for (const run of delivery.stageRuns) {
      if (run.threadId === undefined || claimed.has(run.threadId)) continue;
      // The newest attempt a thread holds says how it stands.
      labels.delete(run.threadId);
      labels.set(run.threadId, runLabel(delivery, run));
    }
    const reviewer = delivery.threads.reviewer;
    if (reviewer !== undefined && !claimed.has(reviewer) && !labels.has(reviewer)) {
      labels.set(reviewer, { kind: "reviewer" });
    }
    const threads: Array<FactoryGroupedThread> = [];
    for (const [threadId, label] of labels) {
      const state = stateOf(threadId);
      if (state?.listed !== true) continue;
      claimed.add(threadId);
      threads.push({ threadId, label, waitsOnOwner: state.waitsOnOwner });
    }
    if (threads.length > 0) {
      groups.push({
        kind: "delivery",
        environmentId,
        authorThreadId: delivery.threads.author!,
        threads,
      });
    }
  }
  return groups;
};

/** Every environment's groups, looked up by thread key (`threadKey`). */
export interface FactoryThreadGroups {
  readonly byAuthor: ReadonlyMap<string, FactoryThreadGroup>;
  /** Each grouped thread's author thread key. */
  readonly authorOf: ReadonlyMap<string, string>;
  /** Each grouped thread's label, which it keeps wherever it is listed on its own. */
  readonly labelOf: ReadonlyMap<string, FactoryGroupedThreadLabel>;
}

const NO_FACTORY_THREAD_GROUPS: FactoryThreadGroups = {
  byAuthor: new Map(),
  authorOf: new Map(),
  labelOf: new Map(),
};

/** `groups` looked up by thread key. */
export const indexFactoryThreadGroups = (
  groups: ReadonlyArray<FactoryThreadGroup>,
): FactoryThreadGroups => {
  if (groups.length === 0) return NO_FACTORY_THREAD_GROUPS;
  const byAuthor = new Map<string, FactoryThreadGroup>();
  const authorOf = new Map<string, string>();
  const labelOf = new Map<string, FactoryGroupedThreadLabel>();
  for (const group of groups) {
    const { environmentId } = group;
    const author = threadKey({ environmentId, threadId: group.authorThreadId });
    byAuthor.set(author, group);
    for (const { threadId, label } of group.threads) {
      const key = threadKey({ environmentId, threadId });
      authorOf.set(key, author);
      labelOf.set(key, label);
    }
  }
  return { byAuthor, authorOf, labelOf };
};

/**
 * Whether an author row shows the threads under it: closed until the owner opens it, and held
 * open, whatever the owner chose, while one of them is the open thread or waits on the owner.
 */
export const factoryThreadGroupDisclosure = (
  group: FactoryThreadGroup,
  chosen: boolean,
  openThread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null,
): { readonly open: boolean; readonly held: boolean } => {
  const openThreadId =
    openThread !== null && openThread.environmentId === group.environmentId
      ? openThread.threadId
      : null;
  const held = group.threads.some(
    (thread) => thread.waitsOnOwner || thread.threadId === openThreadId,
  );
  return { open: held || chosen, held };
};

/**
 * The threads a thread list leaves out of its top level: those already shown under a parent
 * (`underParent`, by thread key) and those that sit under a delivery's author.
 */
export const factoryListUnderParent = (
  underParent: ReadonlySet<string>,
  groups: FactoryThreadGroups,
): ReadonlySet<string> =>
  groups.authorOf.size === 0 ? underParent : new Set([...underParent, ...groups.authorOf.keys()]);

/** `threads` without those that sit under a delivery's author, for a list's top level. */
export const factoryTopLevelThreads = <
  T extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(
  threads: ReadonlyArray<T>,
  groups: FactoryThreadGroups,
): ReadonlyArray<T> =>
  groups.authorOf.size === 0
    ? threads
    : threads.filter(
        (thread) =>
          !groups.authorOf.has(
            threadKey({ environmentId: thread.environmentId, threadId: thread.id }),
          ),
      );

const LAUNCH_THREAD = /^factory-thread:(.+):\d+$/;

/**
 * The delivery whose launch made the thread, read from its id as the server makes it
 * (`factory-thread:<deliveryId>:<effect>`, see its `launchThreadId`); null for any other thread.
 */
export const factoryLaunchDeliveryId = (threadId: ThreadId): FactoryDeliveryId | null => {
  if (!threadId.startsWith("factory-thread:")) return null;
  const deliveryId = LAUNCH_THREAD.exec(threadId)?.[1];
  return deliveryId === undefined ? null : FactoryDeliveryId.make(deliveryId);
};

/**
 * The most ended deliveries the grouping reads per environment. Each is read in full once, so a
 * project's delivery history never crosses the wire; past these, threads keep their own rows.
 */
export const FACTORY_GROUPED_ENDED_MAX = 20;

/**
 * The ended deliveries whose threads the list holds, at most `max`: those a listed thread was
 * launched for (`launched`, with the thread's creation in epoch milliseconds and whether it is
 * settled) that are not among the `active` ones. Those with a thread outside Settled come first,
 * so newer settled history never pushes out a group the active list shows; each part newest first.
 */
export const factoryEndedDeliveryIds = (
  launched: ReadonlyArray<{
    readonly deliveryId: FactoryDeliveryId;
    readonly createdAt: number;
    readonly settled: boolean;
  }>,
  active: ReadonlySet<FactoryDeliveryId>,
  max: number,
): ReadonlyArray<FactoryDeliveryId> => {
  const ended = new Map<FactoryDeliveryId, { newest: number; unsettled: boolean }>();
  for (const { deliveryId, createdAt, settled } of launched) {
    if (active.has(deliveryId)) continue;
    const seen = ended.get(deliveryId);
    ended.set(deliveryId, {
      newest: Math.max(createdAt, seen?.newest ?? createdAt),
      unsettled: !settled || seen?.unsettled === true,
    });
  }
  return [...ended]
    .sort(
      ([, left], [, right]) =>
        Number(right.unsettled) - Number(left.unsettled) || right.newest - left.newest,
    )
    .slice(0, max)
    .map(([deliveryId]) => deliveryId);
};

/** The threads the grouping reads the state of: each single delivery's author and the others it names. */
const namedThreadIds = (deliveries: ReadonlyArray<FactoryDelivery>): ReadonlyArray<ThreadId> => {
  const named = new Set<ThreadId>();
  for (const delivery of deliveries) {
    if (delivery.parentId !== undefined || delivery.childIds.length > 0) continue;
    const { author, reviewer } = delivery.threads;
    if (author === undefined) continue;
    named.add(author);
    if (reviewer !== undefined) named.add(reviewer);
    for (const run of delivery.stageRuns) if (run.threadId !== undefined) named.add(run.threadId);
  }
  return [...named];
};

const sameElements = <T>(left: ReadonlyArray<T>, right: ReadonlyArray<T>) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const sameStates = (
  left: ReadonlyMap<ThreadId, FactoryGroupThreadState>,
  right: ReadonlyMap<ThreadId, FactoryGroupThreadState>,
) =>
  left.size === right.size &&
  [...left].every(([threadId, state]) => {
    const other = right.get(threadId);
    return (
      other !== undefined &&
      other.listed === state.listed &&
      other.waitsOnOwner === state.waitsOnOwner
    );
  });

/** The Factory reads the grouping makes; each client passes its own. */
interface FactoryThreadGroupReads {
  readonly supported: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  readonly deliveries: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: FactoryDeliveryListInput;
  }) => Atom.Atom<AsyncResult.AsyncResult<FactoryDeliveryList, unknown>>;
  readonly endedDelivery: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: FactoryDeliveryRefInput;
  }) => Atom.Atom<AsyncResult.AsyncResult<FactoryDelivery, unknown>>;
}

/** What the grouping reads; each client passes its connections, Factory reads and thread index. */
interface FactoryThreadGroupSources {
  readonly environmentsAtom: Atom.Atom<
    ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly connectionState: EnvironmentConnectionPhase;
    }>
  >;
  readonly factory: FactoryThreadGroupReads;
  readonly threadIndex: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>>;
  /** Threads the tag filter hides, by thread key. */
  readonly hiddenThreadKeysAtom: Atom.Atom<ReadonlySet<string>>;
}

const NO_DELIVERIES: ReadonlyArray<FactoryDelivery> = [];
const NO_STATES: ReadonlyMap<ThreadId, FactoryGroupThreadState> = new Map();
const NO_GROUPS: ReadonlyArray<FactoryThreadGroup> = [];

/**
 * Every connected environment's groups, from the fleet's own active read and the newest ended
 * deliveries the list holds threads of, each read once. A shell's tick re-runs only look-ups
 * that keep their previous value while nothing they hold changed, so it walks no delivery.
 */
export const createFactoryThreadGroupsAtom = (sources: FactoryThreadGroupSources) => {
  const { factory } = sources;
  const activeAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get): ReadonlyArray<FactoryDelivery> | null =>
        Option.getOrNull(
          AsyncResult.value(get(factory.deliveries({ environmentId, input: FACTORY_FLEET_INPUT }))),
        )?.deliveries ?? null,
    ).pipe(Atom.withLabel(`factory:thread-groups:active:${environmentId}`)),
  );

  const endedIdsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<FactoryDeliveryId> = [];
    return Atom.make((get): ReadonlyArray<FactoryDeliveryId> => {
      const active = get(activeAtom(environmentId));
      // Until the active ones are known, any delivery could be one of them.
      if (active === null) return previous;
      const hidden = get(sources.hiddenThreadKeysAtom);
      const launched: Array<{
        deliveryId: FactoryDeliveryId;
        createdAt: number;
        settled: boolean;
      }> = [];
      for (const thread of get(sources.threadIndex(environmentId)).values()) {
        if (thread.archivedAt !== null) continue;
        const deliveryId = factoryLaunchDeliveryId(thread.id);
        if (deliveryId === null || hidden.has(threadKey({ environmentId, threadId: thread.id }))) {
          continue;
        }
        launched.push({
          deliveryId,
          createdAt: DateTime.toEpochMillis(thread.createdAt),
          settled: thread.settledOverride === "settled",
        });
      }
      const next = factoryEndedDeliveryIds(
        launched,
        new Set(active.map((delivery) => delivery.deliveryId)),
        FACTORY_GROUPED_ENDED_MAX,
      );
      if (sameElements(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`factory:thread-groups:ended:${environmentId}`));
  });

  const deliveriesAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous = NO_DELIVERIES;
    return Atom.make((get): ReadonlyArray<FactoryDelivery> => {
      const active = get(activeAtom(environmentId));
      if (active === null) return NO_DELIVERIES;
      const ended = get(endedIdsAtom(environmentId)).flatMap((deliveryId) => {
        const result = get(factory.endedDelivery({ environmentId, input: { deliveryId } }));
        return Option.toArray(AsyncResult.value(result));
      });
      const next = ended.length === 0 ? active : [...active, ...ended];
      if (sameElements(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`factory:thread-groups:deliveries:${environmentId}`));
  });

  const namedAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => namedThreadIds(get(deliveriesAtom(environmentId)))).pipe(
      Atom.withLabel(`factory:thread-groups:named:${environmentId}`),
    ),
  );

  const statesAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous = NO_STATES;
    return Atom.make((get): ReadonlyMap<ThreadId, FactoryGroupThreadState> => {
      const named = get(namedAtom(environmentId));
      if (named.length === 0) return NO_STATES;
      const index = get(sources.threadIndex(environmentId));
      const hidden = get(sources.hiddenThreadKeysAtom);
      const next = new Map<ThreadId, FactoryGroupThreadState>();
      for (const threadId of named) {
        const thread = index.get(threadId);
        if (thread === undefined) continue;
        next.set(threadId, {
          listed: thread.archivedAt === null && !hidden.has(threadKey({ environmentId, threadId })),
          waitsOnOwner: thread.pendingRuntimeRequest != null,
        });
      }
      if (sameStates(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`factory:thread-groups:states:${environmentId}`));
  });

  const environmentGroupsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: {
      readonly signature: string;
      readonly value: ReadonlyArray<FactoryThreadGroup>;
    } = { signature: "[]", value: NO_GROUPS };
    return Atom.make((get): ReadonlyArray<FactoryThreadGroup> => {
      const states = get(statesAtom(environmentId));
      const groups = factoryThreadGroups(environmentId, get(deliveriesAtom(environmentId)), (id) =>
        states.get(id),
      );
      // A Factory change reads the deliveries again; unchanged groups keep the readers' value.
      const signature = JSON.stringify(groups);
      if (signature !== previous.signature) previous = { signature, value: groups };
      return previous.value;
    }).pipe(Atom.withLabel(`factory:thread-groups:environment:${environmentId}`));
  });

  const scheduledRunsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: {
      readonly signature: string;
      readonly value: ReadonlyArray<ScheduledRunThread>;
    } = { signature: "[]", value: [] };
    return Atom.make((get): ReadonlyArray<ScheduledRunThread> => {
      const hidden = get(sources.hiddenThreadKeysAtom);
      const runs: Array<ScheduledRunThread> = [];
      for (const thread of get(sources.threadIndex(environmentId)).values()) {
        if (thread.archivedAt !== null) continue;
        const run = scheduledRunOf(thread);
        if (run === null || hidden.has(threadKey({ environmentId, threadId: thread.id }))) continue;
        runs.push(run);
      }
      const signature = JSON.stringify(runs);
      if (signature !== previous.signature) previous = { signature, value: runs };
      return previous.value;
    }).pipe(Atom.withLabel(`factory:thread-groups:scheduled-runs:${environmentId}`));
  });

  const scheduledGroupsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: {
      readonly signature: string;
      readonly value: ReadonlyArray<FactoryThreadGroup>;
    } = { signature: "[]", value: NO_GROUPS };
    return Atom.make((get): ReadonlyArray<FactoryThreadGroup> => {
      const runs = get(scheduledRunsAtom(environmentId));
      if (runs.length < 2) return NO_GROUPS;
      const claimed = new Set<ThreadId>();
      if (get(factory.supported(environmentId))) {
        for (const group of get(environmentGroupsAtom(environmentId))) {
          claimed.add(group.authorThreadId);
          for (const { threadId } of group.threads) claimed.add(threadId);
        }
      }
      const groups = scheduledRunGroups(environmentId, runs, claimed);
      const signature = JSON.stringify(groups);
      if (signature !== previous.signature) previous = { signature, value: groups };
      return previous.value;
    }).pipe(Atom.withLabel(`factory:thread-groups:scheduled:${environmentId}`));
  });

  let previous: {
    readonly parts: ReadonlyArray<ReadonlyArray<FactoryThreadGroup>>;
    readonly value: FactoryThreadGroups;
  } = { parts: [], value: NO_FACTORY_THREAD_GROUPS };
  return Atom.make((get): FactoryThreadGroups => {
    const parts: Array<ReadonlyArray<FactoryThreadGroup>> = [];
    for (const { environmentId, connectionState } of get(sources.environmentsAtom)) {
      if (connectionState !== "connected") continue;
      if (get(factory.supported(environmentId)))
        parts.push(get(environmentGroupsAtom(environmentId)));
      parts.push(get(scheduledGroupsAtom(environmentId)));
    }
    if (!sameElements(previous.parts, parts)) {
      previous = { parts, value: indexFactoryThreadGroups(parts.flat()) };
    }
    return previous.value;
  }).pipe(Atom.withLabel("factory:thread-groups"));
};

/**
 * Who reviewed, which review it was and how it ended, then the commit, so a cut-off row still says
 * how it ended; or the stage and attempt it worked.
 */
export const factoryGroupedThreadLabel = (
  label: FactoryGroupedThreadLabel,
  resolve: M = mSource,
): string => {
  switch (label.kind) {
    case "review": {
      const reviewer = label.reviewer ?? resolve(msg("Code review"));
      const { number, commit } = label;
      if (label.ending === "replaced") {
        return resolve(
          msg`${{ reviewer }} ${{ number }}: replaced by a later review · ${{ commit }}`,
        );
      }
      if (label.ending === "approved") {
        return resolve(msg`${{ reviewer }} ${{ number }}: approved · ${{ commit }}`);
      }
      const findings = label.blockingFindings;
      return findings === null || findings === 0
        ? resolve(msg`${{ reviewer }} ${{ number }}: blocking · ${{ commit }}`)
        : resolve(
            msg`${{ reviewer }} ${{ number }}: ${plural({ findings }, { one: part`${{ findings }} blocking finding`, other: part`${{ findings }} blocking findings` })} · ${{ commit }}`,
          );
    }
    case "attempt": {
      const stage = FACTORY_STAGE_LABELS[label.stage];
      const { attempt } = label;
      return label.running
        ? resolve(msg`${{ stage }}, attempt ${{ attempt }}: still running`)
        : resolve(msg`${{ stage }}, attempt ${{ attempt }}`);
    }
    case "reviewer":
      return resolve(msg({ context: "Factory agent role" })`Reviewer`);
    case "run": {
      const when = DateTime.formatLocal(DateTime.makeUnsafe(label.createdAt), {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
      return resolve(msg`Run started ${{ when }}`);
    }
  }
};

/**
 * The number a row's disclosure shows: the threads under a delivery's author, or every run of a
 * scheduled task, the row's own included.
 */
export const factoryThreadGroupShownCount = (group: FactoryThreadGroup): number =>
  group.kind === "scheduledTask" ? group.threads.length + 1 : group.threads.length;

/** What a scheduled task's stacked row says of its runs. */
export const factoryScheduledRunCount = (count: number, resolve: M = mSource): string =>
  resolve(
    msg`${plural({ count }, { one: part`${{ count }} run`, other: part`${{ count }} runs` })}`,
  );

/** What an author row's disclosure says of the threads under it. */
export const factoryThreadGroupCount = (count: number, resolve: M = mSource): string =>
  resolve(
    msg`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`,
  );
