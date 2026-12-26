import { AuthWorkReadScope, AuthWorkWriteScope } from "@t3tools/contracts/auth";
import { type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WORK_PROPOSAL_ENTRIES_MAX,
  type WorkItemCreateInput,
  type WorkItemDetail,
  type WorkItemId,
  type WorkItemPatch,
  type WorkItemRef,
  type WorkItemSummary,
  type WorkPriority,
  type WorkProposal,
  type WorkProposalCloseInput,
  type WorkProposalCreateInput,
  type WorkProposalEntry,
  WorkProposalEntryId,
  type WorkProposalGetInput,
  type WorkProposalGetResult,
  WorkProposalId,
  type WorkProposalOutcome,
  type WorkProposalSaveInput,
  type WorkProposalWriteResult,
  type WorkSourceId,
  workEstimateProblem,
} from "@t3tools/contracts/fd/work-management";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import { requireGrants, type WorkActor } from "./authority.ts";
import {
  toWorkError,
  WorkConflict,
  type WorkDomainError,
  WorkInvalid,
  WorkUnavailable,
  WorkUnsupported,
} from "./errors.ts";
import { dependencyOrder, dependencyProblem, isItemTitle } from "./model/proposal.ts";
import type * as WorkProposalStore from "./persistence/WorkProposalStore.ts";

/** One proposed item as an agent hands it over; `after` holds 1-based positions in the list. */
export interface WorkProposedItem {
  readonly title: string;
  readonly body: string;
  readonly type?: string | undefined;
  /** A Jira duration such as `1d 4h`, the created item's original estimate. */
  readonly estimate?: string | undefined;
  readonly labels?: ReadonlyArray<string> | undefined;
  readonly priority?: WorkPriority | undefined;
  readonly after?: ReadonlyArray<number> | undefined;
}

export interface WorkProposeItemsInput {
  readonly threadId: ThreadId;
  readonly sourceId: WorkSourceId;
  readonly parent?: WorkItemId | undefined;
  readonly note?: string | undefined;
  readonly items: ReadonlyArray<WorkProposedItem>;
}

export interface WorkProposeItemsResult {
  readonly proposal: WorkProposal;
  /** Entries kept from the open proposal because they already have an item. */
  readonly kept: number;
}

export interface WorkProposalMethods {
  /** An agent's list for its thread; replaces the open proposal's entries that have no item. */
  readonly proposeItems: (
    actor: WorkActor,
    input: WorkProposeItemsInput,
  ) => Effect.Effect<WorkProposeItemsResult, WorkDomainError>;
  readonly readProposal: (
    actor: WorkActor,
    input: WorkProposalGetInput,
  ) => Effect.Effect<WorkProposalGetResult, WorkDomainError>;
  readonly saveProposal: (
    actor: WorkActor,
    input: WorkProposalSaveInput,
  ) => Effect.Effect<WorkProposalWriteResult, WorkDomainError>;
  readonly createProposalItems: (
    actor: WorkActor,
    input: WorkProposalCreateInput,
  ) => Effect.Effect<WorkProposalWriteResult, WorkDomainError>;
  readonly closeProposal: (
    actor: WorkActor,
    input: WorkProposalCloseInput,
  ) => Effect.Effect<WorkProposal, WorkDomainError>;
  /** Removes the thread's proposals, when the thread is deleted. */
  readonly deleteThreadProposals: (threadId: ThreadId) => Effect.Effect<void, WorkDomainError>;
  /** The threads that have a proposal, for the sweep that finds deleted ones. */
  readonly proposalThreads: Effect.Effect<ReadonlyArray<ThreadId>, WorkDomainError>;
}

const MAX_BODY = 65_536;

/**
 * Labels a feature composed above Work declares as its own, such as Factory's queue label: a
 * proposed item never takes one from its parent, since Work cannot know what it sets off.
 */
export class WorkOwnedLabels extends Context.Reference<ReadonlyArray<string>>(
  "t3/fd/work-management/WorkProposals/WorkOwnedLabels",
  { defaultValue: () => [] },
) {}

const storeFailure = (cause: unknown) =>
  new WorkUnavailable({ detail: "Work storage is unavailable.", cause });

const hasItem = (entry: WorkProposalEntry) => entry.outcome?.type === "created";

const missingProposal = () => new WorkInvalid({ detail: "This proposal no longer exists." });
const closedProposal = () =>
  new WorkConflict({ detail: "This proposal is closed; ask the agent for a new one." });

const titleProblem = (title: string, label: string) =>
  isItemTitle(title)
    ? null
    : `${label} needs a nonblank single-line title of at most 512 characters.`;

const labelsOf = (inherited: ReadonlyArray<string>, own: ReadonlyArray<string> | undefined) => {
  const labels = [...new Set([...inherited, ...(own ?? [])])];
  return own === undefined && labels.length === 0 ? {} : { labels };
};

/** Proposals over Work's own store; items are made through the service's `createItem`. */
export const makeWorkProposals = (deps: {
  readonly store: WorkProposalStore.WorkProposalStore["Service"];
  readonly sourceProject: (sourceId: WorkSourceId) => Effect.Effect<ProjectId, WorkDomainError>;
  readonly createItem: (
    actor: WorkActor,
    input: WorkItemCreateInput,
  ) => Effect.Effect<WorkItemSummary, WorkDomainError>;
  readonly updateItem: (
    actor: WorkActor,
    input: WorkItemPatch,
  ) => Effect.Effect<WorkItemSummary, WorkDomainError>;
  readonly getItem: (
    actor: WorkActor,
    input: { readonly ref: WorkItemRef },
  ) => Effect.Effect<WorkItemDetail, WorkDomainError>;
  /** Whether an item of `type` takes an estimate; undefined where the source has none. */
  readonly takesEstimate: (
    actor: WorkActor,
    input: {
      readonly sourceId: WorkSourceId;
      readonly type?: string | undefined;
      readonly parent?: WorkItemId | undefined;
    },
  ) => Effect.Effect<boolean | undefined, WorkDomainError>;
  /** Labels no proposed item inherits: those features declare as theirs. */
  readonly ownedLabels: ReadonlyArray<string>;
  /** The source's repository labels, which pick the source an item lands in when it is created. */
  readonly sourceLabels: (
    sourceId: WorkSourceId,
  ) => Effect.Effect<ReadonlyArray<string>, WorkDomainError>;
  readonly notifyChanged: Effect.Effect<void>;
  readonly uuid: Effect.Effect<string>;
  /** Called once the thread's proposal closes; it never fails the close. */
  readonly proposalClosed: (threadId: ThreadId) => Effect.Effect<void>;
}): WorkProposalMethods => {
  const { store, notifyChanged } = deps;
  const now = Effect.map(DateTime.now, DateTime.formatIso);

  // One server owns a T3 home, so an in-process lock per thread serializes its proposal's writes.
  const locks = new Map<ThreadId, Semaphore.Semaphore>();
  const withThreadLock =
    (threadId: ThreadId) =>
    <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
      Effect.suspend(() => {
        let lock = locks.get(threadId);
        if (lock === undefined) {
          lock = Semaphore.makeUnsafe(1);
          locks.set(threadId, lock);
        }
        return lock.withPermits(1)(effect);
      });

  const load = (proposalId: WorkProposalId) =>
    store
      .get(proposalId)
      .pipe(
        Effect.mapError(storeFailure),
        Effect.flatMap(
          Option.match({ onNone: () => Effect.fail(missingProposal()), onSome: Effect.succeed }),
        ),
      );

  /** Writes `next` over `current`, moving the revision, and tells clients to refetch. */
  const write = Effect.fn("WorkProposals.write")(function* (
    current: WorkProposal,
    next: Omit<WorkProposal, "revision" | "updatedAt">,
  ) {
    const written: WorkProposal = {
      ...next,
      revision: current.revision + 1,
      updatedAt: yield* now,
    };
    const replaced = yield* store
      .replace(written, current.revision)
      .pipe(Effect.mapError(storeFailure));
    if (!replaced) {
      return yield* new WorkConflict({ detail: "The proposal changed meanwhile; reload it." });
    }
    yield* notifyChanged;
    return written;
  });

  /** Runs `body` on the proposal under its thread's lock, read again once the lock is held. */
  const withProposal = <A>(
    proposalId: WorkProposalId,
    body: (proposal: WorkProposal) => Effect.Effect<A, WorkDomainError>,
  ) =>
    Effect.flatMap(load(proposalId), (found) =>
      withThreadLock(found.threadId)(Effect.flatMap(load(proposalId), body)),
    );

  const newEntryId = Effect.map(deps.uuid, (uuid) => WorkProposalEntryId.make(uuid.toLowerCase()));

  const proposeItems: WorkProposalMethods["proposeItems"] = Effect.fn("WorkProposals.proposeItems")(
    function* (actor, input) {
      // Proposing writes nothing to a source, so a reader (a plan-mode thread) may propose.
      yield* requireGrants(actor, [AuthWorkReadScope]);
      if (input.items.length < 1 || input.items.length > WORK_PROPOSAL_ENTRIES_MAX) {
        return yield* new WorkInvalid({
          detail: `Propose between 1 and ${WORK_PROPOSAL_ENTRIES_MAX} items.`,
        });
      }
      for (const [index, item] of input.items.entries()) {
        const problem = titleProblem(item.title, `Item ${index + 1}`);
        if (problem !== null) return yield* new WorkInvalid({ detail: problem });
        if (item.body.length > MAX_BODY) {
          return yield* new WorkInvalid({ detail: `Item ${index + 1}'s body is too long.` });
        }
        const estimate =
          item.estimate === undefined
            ? null
            : workEstimateProblem(item.estimate, `Item ${index + 1}'s`);
        if (estimate !== null) return yield* new WorkInvalid({ detail: estimate });
      }
      const problem = dependencyProblem(input.items.map((item) => item.after ?? []));
      if (problem !== null) return yield* new WorkInvalid({ detail: problem });
      const projectId = yield* deps.sourceProject(input.sourceId);
      // Refused here, not on create, so the agent that proposed it sees why in its own turn.
      const takes = new Map<string | undefined, boolean | undefined>();
      for (const [index, item] of input.items.entries()) {
        if (item.estimate === undefined) continue;
        const type = item.type?.trim().toLowerCase();
        if (!takes.has(type)) {
          takes.set(
            type,
            yield* deps.takesEstimate(actor, {
              sourceId: input.sourceId,
              type: item.type,
              parent: input.parent,
            }),
          );
        }
        const taken = takes.get(type);
        if (taken === undefined) {
          return yield* new WorkUnsupported({
            detail: `Item ${index + 1} has an estimate, but this source takes no estimates.`,
          });
        }
        if (!taken) {
          return yield* new WorkUnsupported({
            detail: `Item ${index + 1} has an estimate, but ${item.type === undefined ? "the default issue type" : `its type, ${item.type},`} takes none in this tracker.`,
          });
        }
      }

      return yield* withThreadLock(input.threadId)(
        Effect.gen(function* () {
          const ids = yield* Effect.forEach(input.items, () => newEntryId);
          const proposed = input.items.map((item, index): WorkProposalEntry => ({
            id: ids[index]!,
            title: item.title,
            body: item.body,
            ...(item.type === undefined ? {} : { type: item.type }),
            ...(item.estimate === undefined ? {} : { estimate: item.estimate.trim() }),
            ...(item.labels === undefined ? {} : { labels: item.labels }),
            ...(item.priority === undefined ? {} : { priority: item.priority }),
            after: [...new Set(item.after ?? [])].map((position) => ids[position - 1]!),
            selected: true,
          }));
          const fields = {
            sourceId: input.sourceId,
            ...(input.parent === undefined ? {} : { parent: input.parent }),
            ...(input.note === undefined ? {} : { note: input.note }),
          };
          const latest = yield* store
            .latestForThread(input.threadId)
            .pipe(Effect.mapError(storeFailure));
          const open = Option.filter(latest, (proposal) => proposal.state === "open");
          if (Option.isSome(open)) {
            const current = open.value;
            const created = current.entries.filter(hasItem);
            if (created.length + proposed.length > WORK_PROPOSAL_ENTRIES_MAX) {
              return yield* new WorkInvalid({
                detail: `The open proposal already has ${created.length} created items; propose at most ${WORK_PROPOSAL_ENTRIES_MAX - created.length} more.`,
              });
            }
            const createdIds = new Set(created.map((entry) => entry.id));
            const kept = created.map((entry) => ({
              ...entry,
              after: entry.after.filter((id) => createdIds.has(id)),
            }));
            const { parent: _parent, note: _note, ...rest } = current;
            const proposal = yield* write(current, {
              ...rest,
              ...fields,
              projectId,
              entries: [...kept, ...proposed],
            });
            return { proposal, kept: kept.length };
          }
          const at = yield* now;
          const proposal: WorkProposal = {
            id: WorkProposalId.make((yield* deps.uuid).toLowerCase()),
            threadId: input.threadId,
            projectId,
            ...fields,
            revision: 0,
            state: "open",
            entries: proposed,
            createdAt: at,
            updatedAt: at,
          };
          yield* store.insert(proposal).pipe(Effect.mapError(storeFailure));
          yield* notifyChanged;
          return { proposal, kept: 0 };
        }),
      );
    },
  );

  const readProposal: WorkProposalMethods["readProposal"] = Effect.fn("WorkProposals.readProposal")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkReadScope]);
      const latest = yield* store
        .latestForThread(input.threadId)
        .pipe(Effect.mapError(storeFailure));
      return { proposal: Option.getOrNull(latest) };
    },
  );

  const saveProposal: WorkProposalMethods["saveProposal"] = Effect.fn("WorkProposals.saveProposal")(
    function* (actor, input) {
      yield* requireGrants(actor, [AuthWorkWriteScope]);
      return yield* withProposal(input.proposalId, (current) =>
        Effect.gen(function* () {
          if (current.state !== "open") return yield* closedProposal();
          if (current.revision !== input.expectedRevision) {
            return { proposal: current, stale: true };
          }
          const stored = new Map(current.entries.map((entry) => [entry.id, entry]));
          const edited = new Set(input.entries.map((entry) => entry.id));
          // Leaving out an entry without an item removes it; a created entry always stays.
          if (
            edited.size !== input.entries.length ||
            [...edited].some((id) => !stored.has(id)) ||
            current.entries.some((entry) => hasItem(entry) && !edited.has(entry.id))
          ) {
            return yield* new WorkInvalid({
              detail: "A save lists each entry of the proposal once and keeps every created one.",
            });
          }
          const position = new Map(input.entries.map((entry, index) => [entry.id, index + 1]));
          for (const [index, entry] of input.entries.entries()) {
            const problem = titleProblem(entry.title, `Entry ${index + 1}`);
            if (problem !== null) return yield* new WorkInvalid({ detail: problem });
            const estimate =
              entry.estimate === undefined || entry.estimate === null
                ? null
                : workEstimateProblem(entry.estimate, `Entry ${index + 1}'s`);
            if (estimate !== null) return yield* new WorkInvalid({ detail: estimate });
            const unknown = entry.after.find((id) => !position.has(id));
            if (unknown !== undefined) {
              return yield* new WorkInvalid({
                detail: `Entry ${index + 1} comes after an entry that is not in the proposal.`,
              });
            }
          }
          const problem = dependencyProblem(
            input.entries.map((entry) => entry.after.map((id) => position.get(id)!)),
            (index) => `entry ${index + 1}`,
          );
          if (problem !== null) return yield* new WorkInvalid({ detail: problem });
          // An entry that already has an item is what was created; only its place may change.
          const entries = input.entries.map((edit): WorkProposalEntry => {
            const entry = stored.get(edit.id)!;
            if (hasItem(entry)) return entry;
            // A client that does not know estimates saves without the key; that keeps it. Null clears it.
            const { estimate: edited, ...rest } = edit;
            const estimate = edited === null ? undefined : (edited ?? entry.estimate);
            return {
              ...rest,
              ...(estimate === undefined ? {} : { estimate }),
              ...(entry.outcome === undefined ? {} : { outcome: entry.outcome }),
            };
          });
          return { proposal: yield* write(current, { ...current, entries }), stale: false };
        }),
      );
    },
  );

  /** The parent's labels a child takes; an unreadable parent gives none and is logged. */
  const parentLabels = (actor: WorkActor, proposal: WorkProposal) => {
    const parent = proposal.parent;
    if (parent === undefined) return Effect.succeed<ReadonlyArray<string>>([]);
    return Effect.all([
      deps.getItem(actor, { ref: { sourceId: proposal.sourceId, itemId: parent } }),
      deps.sourceLabels(proposal.sourceId),
    ]).pipe(
      Effect.map(([item, repositories]) => {
        const kept = new Set([...deps.ownedLabels, ...repositories]);
        return item.labels.filter((label) => !kept.has(label));
      }),
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning("proposal parent labels not read", toWorkError(error).message),
          [],
        ),
      ),
    );
  };

  const createProposalItems: WorkProposalMethods["createProposalItems"] = Effect.fn(
    "WorkProposals.createProposalItems",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkWriteScope]);
    return yield* withProposal(input.proposalId, (loaded) =>
      Effect.gen(function* () {
        if (loaded.state !== "open") return yield* closedProposal();
        if (loaded.revision !== input.expectedRevision) {
          return { proposal: loaded, stale: true };
        }
        let current = loaded;
        const pending = loaded.entries.some((entry) => entry.selected && !hasItem(entry));
        const inherited = pending ? yield* parentLabels(actor, loaded) : [];
        const entryOf = (id: WorkProposalEntryId) =>
          current.entries.find((entry) => entry.id === id);
        // Each outcome is stored as it happens, so a create cut short resumes where it stopped.
        const record = (id: WorkProposalEntryId, outcome: WorkProposalOutcome) =>
          Effect.map(
            write(current, {
              ...current,
              entries: current.entries.map((entry) =>
                entry.id === id ? { ...entry, outcome } : entry,
              ),
            }),
            (written) => {
              current = written;
            },
          );

        for (const { id } of dependencyOrder(loaded.entries)) {
          const entry = entryOf(id)!;
          if (!entry.selected || hasItem(entry)) continue;
          // A dependency with an item blocks this one; one not selected and without an item is
          // dropped; one selected that has no item failed, so this one is not tried.
          const dependencies = entry.after.flatMap((dependencyId) => {
            const dependency = entryOf(dependencyId);
            return dependency === undefined ? [] : [dependency];
          });
          const unmade = dependencies.find(
            (dependency) => dependency.selected && !hasItem(dependency),
          );
          if (unmade !== undefined) {
            yield* record(id, {
              type: "failed",
              message: `Not tried: it comes after "${unmade.title}", which was not created.`,
            });
            continue;
          }
          const blockedBy = dependencies.flatMap((dependency) =>
            dependency.outcome?.type === "created" ? [dependency.outcome.ref.itemId] : [],
          );
          // A create and its stored outcome are one step: an interrupt (a dropped client) between
          // them would leave an item the next create cannot see, and it would make a second one.
          const item = yield* Effect.uninterruptible(
            Effect.gen(function* () {
              const created = yield* deps
                .createItem(actor, {
                  sourceId: current.sourceId,
                  title: entry.title,
                  ...(entry.body === "" ? {} : { body: entry.body }),
                  ...(entry.priority === undefined ? {} : { priority: entry.priority }),
                  ...labelsOf(inherited, entry.labels),
                  ...(current.parent === undefined ? {} : { parent: current.parent }),
                  ...(entry.type === undefined ? {} : { type: entry.type }),
                  ...(entry.estimate === undefined ? {} : { estimate: entry.estimate }),
                  ...(blockedBy.length === 0 ? {} : { blockedBy }),
                  clientRequestId: `proposal:${current.id}:${entry.id}`,
                })
                .pipe(Effect.result);
              if (created._tag === "Failure") {
                const message = toWorkError(created.failure).message;
                yield* record(id, { type: "failed", message });
                return undefined;
              }
              const made = created.success;
              yield* record(id, { type: "created", ref: made.ref, key: made.key, url: made.url });
              return made;
            }),
          );
          if (item === undefined) continue;
          // A source that cannot create with blockers leaves them off; they are set right after.
          const set = new Set(item.blockedBy.map((itemId) => itemId.toUpperCase()));
          if (blockedBy.some((itemId) => !set.has(itemId.toUpperCase()))) {
            yield* deps
              .updateItem(actor, { ref: item.ref, blockedBy })
              .pipe(
                Effect.catch((error) =>
                  Effect.logWarning("proposal blockers not set", toWorkError(error).message),
                ),
              );
          }
        }
        if (current.entries.every(hasItem)) {
          current = yield* write(current, { ...current, state: "closed" });
          yield* deps.proposalClosed(current.threadId);
        }
        return { proposal: current, stale: false };
      }),
    );
  });

  const closeProposal: WorkProposalMethods["closeProposal"] = Effect.fn(
    "WorkProposals.closeProposal",
  )(function* (actor, input) {
    yield* requireGrants(actor, [AuthWorkWriteScope]);
    return yield* withProposal(input.proposalId, (current) =>
      current.state === "closed"
        ? Effect.succeed(current)
        : write(current, { ...current, state: "closed" }).pipe(
            Effect.tap((closed) => deps.proposalClosed(closed.threadId)),
          ),
    );
  });

  const deleteThreadProposals: WorkProposalMethods["deleteThreadProposals"] = (threadId) =>
    withThreadLock(threadId)(
      store.deleteByThread(threadId).pipe(
        Effect.mapError(storeFailure),
        Effect.flatMap((removed) => (removed > 0 ? notifyChanged : Effect.void)),
      ),
    );

  return {
    proposeItems,
    readProposal,
    saveProposal,
    createProposalItems,
    closeProposal,
    deleteThreadProposals,
    proposalThreads: store.listThreadIds.pipe(Effect.mapError(storeFailure)),
  };
};
