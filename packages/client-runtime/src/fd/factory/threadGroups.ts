import type { EnvironmentId, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import type { FactoryDelivery, FactoryReviewSummary } from "@t3tools/contracts/fd/factory";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { mFallback, msg, part, plural, type M } from "gt-i18n";

import type { EnvironmentConnectionPhase } from "../../connection/presentation.ts";
import { threadKey } from "../../state/entities.ts";
import { FACTORY_STAGE_LABELS, type FactoryStage, shortCommit } from "./model.ts";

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
  | { readonly kind: "reviewer" };

export interface FactoryGroupedThread {
  readonly threadId: ThreadId;
  readonly label: FactoryGroupedThreadLabel;
  /** The thread asks its owner something, so the group stays open. */
  readonly waitsOnOwner: boolean;
}

/** A single delivery's author thread and the delivery's other threads, which sit under it. */
export interface FactoryThreadGroup {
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
      groups.push({ environmentId, authorThreadId: delivery.threads.author!, threads });
    }
  }
  return groups;
};

/** Every environment's groups, looked up by thread key (`threadKey`). */
export interface FactoryThreadGroups {
  readonly byAuthor: ReadonlyMap<string, FactoryThreadGroup>;
  /** Each grouped thread's author thread key. */
  readonly authorOf: ReadonlyMap<string, string>;
}

const NO_FACTORY_THREAD_GROUPS: FactoryThreadGroups = {
  byAuthor: new Map(),
  authorOf: new Map(),
};

/** `groups` looked up by thread key. */
export const indexFactoryThreadGroups = (
  groups: ReadonlyArray<FactoryThreadGroup>,
): FactoryThreadGroups => {
  if (groups.length === 0) return NO_FACTORY_THREAD_GROUPS;
  const byAuthor = new Map<string, FactoryThreadGroup>();
  const authorOf = new Map<string, string>();
  for (const group of groups) {
    const { environmentId } = group;
    const author = threadKey({ environmentId, threadId: group.authorThreadId });
    byAuthor.set(author, group);
    for (const { threadId } of group.threads) {
      authorOf.set(threadKey({ environmentId, threadId }), author);
    }
  }
  return { byAuthor, authorOf };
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

/** What the grouping reads; each client passes its connections, Factory reads and thread index. */
interface FactoryThreadGroupSources {
  readonly environmentsAtom: Atom.Atom<
    ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly connectionState: EnvironmentConnectionPhase;
    }>
  >;
  readonly supported: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
  /** Every delivery of the environment, ended ones included. */
  readonly deliveries: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<
    AsyncResult.AsyncResult<{ readonly deliveries: ReadonlyArray<FactoryDelivery> }, unknown>
  >;
  readonly threadIndex: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>>;
  /** Threads the tag filter hides, by thread key. */
  readonly hiddenThreadKeysAtom: Atom.Atom<ReadonlySet<string>>;
}

/**
 * Every connected environment's groups. Recomputed when a thread shell changes, but the previous
 * value is kept while the groups are the same, so a streaming tick reaches no reader.
 */
export const createFactoryThreadGroupsAtom = (sources: FactoryThreadGroupSources) => {
  let previous: { readonly signature: string; readonly value: FactoryThreadGroups } = {
    signature: "[]",
    value: NO_FACTORY_THREAD_GROUPS,
  };
  return Atom.make((get): FactoryThreadGroups => {
    const groups: Array<FactoryThreadGroup> = [];
    const hidden = get(sources.hiddenThreadKeysAtom);
    for (const { environmentId, connectionState } of get(sources.environmentsAtom)) {
      if (connectionState !== "connected" || !get(sources.supported(environmentId))) continue;
      const deliveries = Option.getOrNull(
        AsyncResult.value(get(sources.deliveries(environmentId))),
      )?.deliveries;
      if (deliveries === undefined || deliveries.length === 0) continue;
      const index = get(sources.threadIndex(environmentId));
      groups.push(
        ...factoryThreadGroups(environmentId, deliveries, (threadId) => {
          const thread = index.get(threadId);
          return thread === undefined
            ? undefined
            : {
                listed:
                  thread.archivedAt === null && !hidden.has(threadKey({ environmentId, threadId })),
                waitsOnOwner: thread.pendingRuntimeRequest != null,
              };
        }),
      );
    }
    const signature = JSON.stringify(groups);
    if (signature !== previous.signature)
      previous = { signature, value: indexFactoryThreadGroups(groups) };
    return previous.value;
  }).pipe(Atom.withLabel("factory:thread-groups"));
};

/** Who reviewed what, of which commit and how it ended; or the stage and attempt it worked. */
export const factoryGroupedThreadLabel = (
  label: FactoryGroupedThreadLabel,
  resolve: M = mFallback,
): string => {
  switch (label.kind) {
    case "review": {
      const reviewer = label.reviewer ?? resolve(msg("Code review"));
      const { number, commit } = label;
      if (label.ending === "replaced") {
        return resolve(
          msg`${{ reviewer }}, review ${{ number }} of ${{ commit }}: replaced by a later review`,
        );
      }
      if (label.ending === "approved") {
        return resolve(msg`${{ reviewer }}, review ${{ number }} of ${{ commit }}: approved`);
      }
      const findings = label.blockingFindings;
      return findings === null || findings === 0
        ? resolve(msg`${{ reviewer }}, review ${{ number }} of ${{ commit }}: blocking`)
        : resolve(
            msg`${{ reviewer }}, review ${{ number }} of ${{ commit }}: ${plural({ findings }, { one: part`${{ findings }} blocking finding`, other: part`${{ findings }} blocking findings` })}`,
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
  }
};

/** What an author row's disclosure says of the threads under it. */
export const factoryThreadGroupCount = (count: number, resolve: M = mFallback): string =>
  resolve(
    msg`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`,
  );
