import {
  isWorkEstimate,
  type WorkItemRef,
  type WorkProposal,
  type WorkProposalEntry,
  type WorkProposalEntryEdit,
  type WorkProposalEntryId,
  type WorkProposalId,
  type WorkProposalSaveInput,
  type WorkProposalWriteResult,
  type WorkSourceKind,
} from "@t3tools/contracts/fd/work-management";
import { mFallback, msg, plural, part } from "gt-i18n";
import type { M } from "gt-i18n";

/**
 * A thread's proposed items as the owner edits them, shared by web and mobile. Like Factory's plan
 * gate, the draft is pinned to the proposal revision it was made over: a refetch of that revision
 * keeps the edits, and a newer one is held as `current` until the owner keeps or drops them.
 */

export interface WorkProposalDraft {
  /** The proposal the edits were made over; a save names its revision. */
  readonly base: WorkProposal;
  /** Every entry in the owner's order, with the owner's edits. */
  readonly entries: ReadonlyArray<WorkProposalEntryEdit>;
  /** A newer revision of the proposal that arrived under edits, else null. */
  readonly current: WorkProposal | null;
}

export type WorkProposalDraftState = "unedited" | "edited" | "changed";

const editOf = ({ outcome: _outcome, ...entry }: WorkProposalEntry): WorkProposalEntryEdit => entry;

const hasItem = (entry: WorkProposalEntry | undefined) => entry?.outcome?.type === "created";

const sameIds = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((id, index) => id === right[index]);

const sameEntry = (left: WorkProposalEntryEdit, right: WorkProposalEntryEdit) =>
  left.id === right.id &&
  left.title === right.title &&
  left.body === right.body &&
  left.type === right.type &&
  left.estimate === right.estimate &&
  left.selected === right.selected &&
  sameIds(left.after, right.after);

export const workProposalDraft = (proposal: WorkProposal): WorkProposalDraft => ({
  base: proposal,
  entries: proposal.entries.map(editOf),
  current: null,
});

/** Whether the draft differs from its base in order, membership or any edited field. */
const workProposalDraftEdited = (draft: WorkProposalDraft): boolean =>
  draft.entries.length !== draft.base.entries.length ||
  draft.entries.some((entry, index) => !sameEntry(entry, editOf(draft.base.entries[index]!)));

export const workProposalDraftState = (draft: WorkProposalDraft): WorkProposalDraftState =>
  draft.current !== null ? "changed" : workProposalDraftEdited(draft) ? "edited" : "unedited";

/**
 * The draft once the server's proposal for the thread is read again. Another proposal starts a
 * fresh draft; the same or an older revision keeps the draft; a newer one replaces an unedited
 * draft and is held as `current` under edits.
 */
export const followWorkProposal = (
  draft: WorkProposalDraft | null,
  proposal: WorkProposal | null,
): WorkProposalDraft | null => {
  if (proposal === null) return null;
  if (draft === null || draft.base.id !== proposal.id) return workProposalDraft(proposal);
  if (proposal.revision <= draft.base.revision) return draft;
  if (!workProposalDraftEdited(draft)) return workProposalDraft(proposal);
  if (draft.current !== null && draft.current.revision >= proposal.revision) return draft;
  return { ...draft, current: proposal };
};

/** The draft after a save or create: a stale answer is followed like a refetch. */
export const settleWorkProposalWrite = (
  draft: WorkProposalDraft | null,
  result: WorkProposalWriteResult,
): WorkProposalDraft | null =>
  result.stale ? followWorkProposal(draft, result.proposal) : workProposalDraft(result.proposal);

/** Drops the owner's edits for the proposal that changed under them. */
export const takeWorkProposal = (draft: WorkProposalDraft): WorkProposalDraft =>
  draft.current === null ? draft : workProposalDraft(draft.current);

/**
 * The base entry each new entry replaces. Proposing again renews every uncreated id, so past ids
 * an entry pairs by title, as the agent first wrote it or as the owner edited it; the rest pair in
 * order only when as many remain on both sides, since a split or merge leaves nothing to tie them.
 */
const pairWorkProposalEntries = (
  base: WorkProposal,
  mine: ReadonlyMap<WorkProposalEntryId, WorkProposalEntryEdit>,
  next: WorkProposal,
): ReadonlyMap<WorkProposalEntryId, WorkProposalEntry> => {
  const byId = new Map(base.entries.map((entry) => [entry.id, entry]));
  const pairs = new Map<WorkProposalEntryId, WorkProposalEntry>();
  for (const entry of next.entries) {
    const old = byId.get(entry.id);
    if (old !== undefined) pairs.set(entry.id, old);
  }
  const used = new Set([...pairs.values()].map((old) => old.id));
  const unpaired = () => next.entries.filter((entry) => !pairs.has(entry.id) && !hasItem(entry));
  const titles = (old: WorkProposalEntry) =>
    [old.title, mine.get(old.id)?.title ?? old.title].map((title) => title.trim());
  for (const entry of unpaired()) {
    const old = base.entries.find(
      (each) => !used.has(each.id) && !hasItem(each) && titles(each).includes(entry.title.trim()),
    );
    if (old === undefined) continue;
    pairs.set(entry.id, old);
    used.add(old.id);
  }
  const left = base.entries.filter((each) => !used.has(each.id) && !hasItem(each));
  const rest = unpaired();
  if (left.length === rest.length) {
    for (const [index, entry] of rest.entries()) pairs.set(entry.id, left[index]!);
  }
  return pairs;
};

/**
 * Moves the owner's edits onto the proposal that changed under them, each onto the entry that
 * replaced the edited one: an edited field keeps the owner's value, the rest take the new one's.
 * Removed entries stay removed and unpaired ones arrive unedited. The owner's reorder holds, with
 * new entries after it; otherwise the new order does.
 */
export const keepWorkProposalEdits = (draft: WorkProposalDraft): WorkProposalDraft => {
  const next = draft.current;
  if (next === null) return draft;
  const mine = new Map(draft.entries.map((entry) => [entry.id, entry]));
  const pairs = pairWorkProposalEntries(draft.base, mine, next);
  const renamed = new Map([...pairs].map(([id, old]) => [old.id, id]));
  const nextById = new Map(next.entries.map((entry) => [entry.id, entry]));
  const keptOrder = draft.base.entries.filter((entry) => mine.has(entry.id));
  const reordered = draft.entries.some((entry, index) => entry.id !== keptOrder[index]?.id);
  const placed = draft.entries.flatMap((entry) => {
    const id = renamed.get(entry.id);
    const replacement = id === undefined ? undefined : nextById.get(id);
    return replacement === undefined ? [] : [replacement];
  });
  const order = reordered
    ? [...placed, ...next.entries.filter((entry) => !placed.includes(entry))]
    : next.entries;
  const merged = order.flatMap((entry): ReadonlyArray<WorkProposalEntryEdit> => {
    const fresh = editOf(entry);
    const paired = pairs.get(entry.id);
    if (paired === undefined || hasItem(entry)) return [fresh];
    const old = editOf(paired);
    const edited = mine.get(paired.id);
    if (edited === undefined) return [];
    const pick = <K extends keyof WorkProposalEntryEdit>(key: K) =>
      edited[key] === old[key] ? fresh[key] : edited[key];
    const type = pick("type");
    const estimate = pick("estimate");
    const { type: _type, estimate: _estimate, ...rest } = fresh;
    return [
      {
        ...rest,
        title: pick("title"),
        body: pick("body"),
        ...(type === undefined ? {} : { type }),
        ...(estimate === undefined || estimate === null ? {} : { estimate }),
        selected: pick("selected"),
        after: sameIds(edited.after, old.after)
          ? fresh.after
          : edited.after.flatMap((id) => renamed.get(id) ?? []),
      },
    ];
  });
  const present = new Set(merged.map((entry) => entry.id));
  return {
    base: next,
    entries: merged.map((entry) => ({
      ...entry,
      after: entry.after.filter((id) => present.has(id)),
    })),
    current: null,
  };
};

const updateEntry = (
  draft: WorkProposalDraft,
  id: WorkProposalEntryId,
  update: (entry: WorkProposalEntryEdit) => WorkProposalEntryEdit,
): WorkProposalDraft => ({
  ...draft,
  entries: draft.entries.map((entry) => (entry.id === id ? update(entry) : entry)),
});

/** Sets an entry's title, body, type or estimate; a blank type or estimate clears it. */
export const editWorkProposalEntry = (
  draft: WorkProposalDraft,
  id: WorkProposalEntryId,
  edit: {
    readonly title?: string;
    readonly body?: string;
    readonly type?: string;
    readonly estimate?: string;
  },
): WorkProposalDraft =>
  updateEntry(draft, id, (entry) => {
    const { type: _type, estimate: _estimate, ...rest } = entry;
    const type = edit.type ?? entry.type;
    const estimate = edit.estimate ?? entry.estimate;
    return {
      ...rest,
      ...(edit.title === undefined ? {} : { title: edit.title }),
      ...(edit.body === undefined ? {} : { body: edit.body }),
      ...(type === undefined || type.length === 0 ? {} : { type }),
      ...(estimate === undefined || estimate === null || estimate.trim().length === 0
        ? {}
        : { estimate }),
    };
  });

/** Whether an estimate as typed can be saved: blank, or in the form a tracker accepts. */
export const workProposalEstimateValid = (estimate: string | null | undefined): boolean =>
  estimate === undefined ||
  estimate === null ||
  estimate.trim().length === 0 ||
  isWorkEstimate(estimate);

export const workProposalEstimateForm = (resolve: M = mFallback): string =>
  resolve(msg`Use weeks, days, hours and minutes, largest first, such as 1d 4h.`);

export const selectWorkProposalEntry = (
  draft: WorkProposalDraft,
  id: WorkProposalEntryId,
  selected: boolean,
): WorkProposalDraft => updateEntry(draft, id, (entry) => ({ ...entry, selected }));

/** The entries `id` may come after: the others, less any that already come after `id`. */
export const workProposalAfterChoices = (
  draft: WorkProposalDraft,
  id: WorkProposalEntryId,
): ReadonlyArray<WorkProposalEntryId> => {
  const byId = new Map(draft.entries.map((entry) => [entry.id, entry]));
  const dependsOn = (from: WorkProposalEntryId, seen: Set<WorkProposalEntryId>): boolean => {
    if (from === id) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (byId.get(from)?.after ?? []).some((next) => dependsOn(next, seen));
  };
  return draft.entries
    .filter((entry) => entry.id !== id && !dependsOn(entry.id, new Set()))
    .map((entry) => entry.id);
};

/** Adds or drops one dependency; one that would close a cycle is ignored. */
export const toggleWorkProposalAfter = (
  draft: WorkProposalDraft,
  id: WorkProposalEntryId,
  dependency: WorkProposalEntryId,
): WorkProposalDraft =>
  updateEntry(draft, id, (entry) => {
    if (entry.after.includes(dependency)) {
      return { ...entry, after: entry.after.filter((other) => other !== dependency) };
    }
    if (!workProposalAfterChoices(draft, id).includes(dependency)) return entry;
    return { ...entry, after: [...entry.after, dependency] };
  });

export const moveWorkProposalEntry = (
  draft: WorkProposalDraft,
  id: WorkProposalEntryId,
  offset: -1 | 1,
): WorkProposalDraft => {
  const from = draft.entries.findIndex((entry) => entry.id === id);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= draft.entries.length) return draft;
  const entries = [...draft.entries];
  [entries[from], entries[to]] = [entries[to]!, entries[from]!];
  return { ...draft, entries };
};

/** Whether an entry can be removed: it has no item and is not the last one. */
export const workProposalRemovable = (draft: WorkProposalDraft, id: WorkProposalEntryId): boolean =>
  draft.entries.length > 1 &&
  draft.entries.some((entry) => entry.id === id) &&
  !hasItem(draft.base.entries.find((entry) => entry.id === id));

/** Removes an entry and every dependency on it. */
export const removeWorkProposalEntry = (
  draft: WorkProposalDraft,
  id: WorkProposalEntryId,
): WorkProposalDraft =>
  !workProposalRemovable(draft, id)
    ? draft
    : {
        ...draft,
        entries: draft.entries
          .filter((entry) => entry.id !== id)
          .map((entry) => ({ ...entry, after: entry.after.filter((other) => other !== id) })),
      };

/**
 * The save a draft sends, or why it cannot: every title must be one nonblank line and every
 * estimate in the tracker's form. An estimate the owner cleared is sent as null, since a save
 * without the key keeps the stored one.
 */
export const workProposalSave = (
  draft: WorkProposalDraft,
  resolve: M = mFallback,
):
  | { readonly _tag: "Save"; readonly input: WorkProposalSaveInput }
  | { readonly _tag: "Invalid"; readonly message: string } => {
  const blank = draft.entries.findIndex((entry) => entry.title.trim().length === 0);
  if (blank >= 0) {
    return {
      _tag: "Invalid",
      message: resolve(msg`Item ${{ position: blank + 1 }} needs a title.`),
    };
  }
  const malformed = draft.entries.findIndex((entry) => !workProposalEstimateValid(entry.estimate));
  if (malformed >= 0) {
    return {
      _tag: "Invalid",
      message: resolve(
        msg`Item ${{ position: malformed + 1 }}'s estimate must be weeks, days, hours and minutes, largest first, such as 1d 4h.`,
      ),
    };
  }
  const stored = new Map(draft.base.entries.map((entry) => [entry.id, entry]));
  return {
    _tag: "Save",
    input: {
      proposalId: draft.base.id,
      expectedRevision: draft.base.revision,
      entries: draft.entries.map((entry) => {
        const { type: _type, estimate: _estimate, ...rest } = entry;
        const type = entry.type?.trim();
        const estimate = entry.estimate?.trim();
        const hadEstimate = stored.get(entry.id)?.estimate !== undefined;
        return {
          ...rest,
          title: entry.title.trim(),
          ...(type === undefined || type.length === 0 ? {} : { type }),
          ...(estimate !== undefined && estimate.length > 0
            ? { estimate }
            : hadEstimate
              ? { estimate: null }
              : {}),
        };
      }),
    },
  };
};

export type WorkProposalRowState =
  | { readonly _tag: "pending" }
  | {
      readonly _tag: "created";
      readonly ref: WorkItemRef;
      readonly key: string;
      readonly url: string | null;
    }
  | { readonly _tag: "failed"; readonly message: string }
  /** Not tried because the entry at `dependency` (1-based) was not created. */
  | { readonly _tag: "notTried"; readonly dependency: number };

export interface WorkProposalRow {
  readonly entry: WorkProposalEntryEdit;
  /** 1-based place in the owner's order. */
  readonly position: number;
  /** The places of the entries this one comes after, ascending. */
  readonly after: ReadonlyArray<number>;
  readonly state: WorkProposalRowState;
}

/** The draft's rows in order, each with its place, dependencies and last create outcome. */
export const workProposalRows = (draft: WorkProposalDraft): ReadonlyArray<WorkProposalRow> => {
  const stored = new Map(draft.base.entries.map((entry) => [entry.id, entry]));
  const position = new Map(draft.entries.map((entry, index) => [entry.id, index + 1]));
  return draft.entries.map((entry, index) => {
    const outcome = stored.get(entry.id)?.outcome;
    const failedDependency =
      outcome?.type === "failed"
        ? entry.after.find((id) => {
            const dependency = stored.get(id);
            return dependency?.selected === true && dependency.outcome?.type === "failed";
          })
        : undefined;
    const state: WorkProposalRowState =
      outcome === undefined
        ? { _tag: "pending" }
        : outcome.type === "created"
          ? { _tag: "created", ref: outcome.ref, key: outcome.key, url: outcome.url }
          : failedDependency !== undefined && position.has(failedDependency)
            ? { _tag: "notTried", dependency: position.get(failedDependency)! }
            : { _tag: "failed", message: outcome.message };
    return {
      entry,
      position: index + 1,
      after: entry.after.flatMap((id) => position.get(id) ?? []).sort((a, b) => a - b),
      state,
    };
  });
};

/** The entries a create would try: selected and without an item. */
export const workProposalToCreate = (draft: WorkProposalDraft): number =>
  workProposalRows(draft).filter((row) => row.entry.selected && row.state._tag !== "created")
    .length;

/**
 * Whether Create can run: something to create, nothing changed underneath, and edits that save,
 * since a create saves them first.
 */
export const workProposalCreateReady = (draft: WorkProposalDraft): boolean => {
  const state = workProposalDraftState(draft);
  if (state === "changed" || workProposalToCreate(draft) === 0) return false;
  return state === "unedited" || workProposalSave(draft)._tag === "Save";
};

export const workProposalAllCreated = (proposal: WorkProposal): boolean =>
  proposal.entries.length > 0 && proposal.entries.every(hasItem);

/** Closing leaves selected entries without an item behind, so it asks first. */
export const workProposalCloseNeedsConfirm = (proposal: WorkProposal): boolean =>
  proposal.state === "open" && proposal.entries.some((entry) => entry.selected && !hasItem(entry));

/**
 * The proposal the card shows: an open one, or one whose create in this session made every item
 * (`finished`), which stays until the owner closes the card.
 */
export const workProposalShown = (
  proposal: WorkProposal | null,
  finished: WorkProposalId | null,
): WorkProposal | null => {
  if (proposal === null) return null;
  if (proposal.state === "open") return proposal;
  return finished === proposal.id && workProposalAllCreated(proposal) ? proposal : null;
};

/** Types are offered for a source whose items have them, or once the agent proposed one. */
export const workProposalShowsTypes = (
  kind: WorkSourceKind | undefined,
  proposal: WorkProposal,
): boolean => kind === "jira" || proposal.entries.some((entry) => entry.type !== undefined);

export const workProposalHeading = (count: number, resolve: M = mFallback): string =>
  resolve(msg`Proposed items · ${{ count }}`);

export const workProposalAfterLabel = (
  positions: ReadonlyArray<number>,
  resolve: M = mFallback,
): string | null =>
  positions.length === 0 ? null : resolve(msg`after ${{ positions: positions.join(", ") }}`);

/** Create names how many it would make; with none left it says so instead of "Create 0". */
export const workProposalCreateLabel = (count: number, resolve: M = mFallback): string =>
  count === 0 ? resolve(msg`Nothing selected`) : resolve(msg`Create ${{ count }}`);

/** What a row's one line shows besides its checkbox: the key once the entry has an item. */
export interface WorkProposalRowLine {
  readonly position: number;
  readonly title: string;
  readonly type: string | null;
  readonly estimate: string | null;
  readonly after: string | null;
  readonly key: string | null;
}

export const workProposalRowLine = (
  row: WorkProposalRow,
  resolve: M = mFallback,
): WorkProposalRowLine => ({
  position: row.position,
  title: row.entry.title,
  type: row.entry.type ?? null,
  estimate: row.entry.estimate ?? null,
  after: workProposalAfterLabel(row.after, resolve),
  key: row.state._tag === "created" ? row.state.key : null,
});

/** Where an entry sits among the rows and its neighbours, which stop at the ends; null if gone. */
export const workProposalNeighbors = (
  rows: ReadonlyArray<WorkProposalRow>,
  id: WorkProposalEntryId,
): {
  readonly position: number;
  readonly count: number;
  readonly previous: WorkProposalEntryId | null;
  readonly next: WorkProposalEntryId | null;
} | null => {
  const index = rows.findIndex((row) => row.entry.id === id);
  if (index < 0) return null;
  return {
    position: index + 1,
    count: rows.length,
    previous: rows[index - 1]?.entry.id ?? null,
    next: rows[index + 1]?.entry.id ?? null,
  };
};

/** The title of the panel tab that shows one proposed item. */
export const workProposalItemTitle = (position: number, resolve: M = mFallback): string =>
  resolve(msg`Proposed item ${{ position }}`);

export const workProposalPositionLabel = (
  position: number,
  count: number,
  resolve: M = mFallback,
): string => resolve(msg`${{ position }} of ${{ count }}`);

export const workProposalCreatedLabel = (count: number, resolve: M = mFallback): string =>
  resolve(
    msg`${plural({ count }, { one: part`${{ count }} item created`, other: part`${{ count }} items created` })}`,
  );

export const workProposalNotTriedLabel = (dependency: number, resolve: M = mFallback): string =>
  resolve(msg`Not tried: item ${{ dependency }} was not created.`);

/**
 * What Ask for changes adds to the thread's composer: the list as the owner has it now, with
 * selection, created items and what the owner changed, for the agent to propose again.
 */
export const workProposalChangeRequest = (draft: WorkProposalDraft): string => {
  const before = new Map(draft.base.entries.map((entry, index) => [entry.id, { entry, index }]));
  const lines = workProposalRows(draft).map((row) => {
    const original = before.get(row.entry.id);
    const parts = [
      `${row.position}. ${row.state._tag === "created" ? `[${row.state.key}]` : row.entry.selected ? "[x]" : "[ ]"} ${row.entry.title.trim()}`,
    ];
    if (row.entry.type !== undefined) parts.push(`type ${row.entry.type}`);
    if (row.after.length > 0) parts.push(`after ${row.after.join(", ")}`);
    if (original !== undefined) {
      const was = editOf(original.entry);
      const changed = [
        ...(was.title === row.entry.title ? [] : ["title"]),
        ...(was.body === row.entry.body ? [] : ["description"]),
        ...(was.type === row.entry.type ? [] : ["type"]),
        ...(sameIds(was.after, row.entry.after) ? [] : ["dependencies"]),
        ...(original.index + 1 === row.position ? [] : [`moved from ${original.index + 1}`]),
      ];
      if (changed.length > 0) parts.push(`I changed: ${changed.join(", ")}`);
    }
    return parts.join(" · ");
  });
  const removed = draft.base.entries.filter(
    (entry) => !draft.entries.some((mine) => mine.id === entry.id),
  );
  return [
    "Please revise the proposed items and propose them again. My current list ([x] selected, [ ] left out, [KEY] already created):",
    ...lines,
    ...(removed.length === 0
      ? []
      : [`I removed: ${removed.map((entry) => entry.title).join("; ")}`]),
    "What to change:",
  ].join("\n");
};

/** Turns one saved prompt on or off; turned on, it goes after the ones already picked. */
export const toggleWorkProposalChangePick = (
  picked: ReadonlyArray<string>,
  id: string,
): ReadonlyArray<string> =>
  picked.includes(id) ? picked.filter((each) => each !== id) : [...picked, id];

/**
 * The message Ask for changes sends: the list as the owner has it, then under "What to change:"
 * each picked saved prompt as its own paragraph in pick order, then the owner's note. Null when
 * there is nothing to ask for.
 */
export const workProposalChangeMessage = (
  draft: WorkProposalDraft,
  prompts: ReadonlyArray<string>,
  note: string,
): string | null => {
  const asks = [...prompts, note].map((text) => text.trim()).filter((text) => text.length > 0);
  if (asks.length === 0) return null;
  return [workProposalChangeRequest(draft), ...asks].join("\n\n");
};
