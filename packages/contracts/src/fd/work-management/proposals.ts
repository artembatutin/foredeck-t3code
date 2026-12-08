import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../baseSchemas.ts";
import { WorkItemId, WorkItemRef, WorkItemTitle, WorkPriority, WorkSourceId } from "./schemas.ts";

/**
 * Items an agent proposed for a thread, waiting for the owner to edit them and create the ones
 * they choose. Nothing reaches the source until the owner creates.
 */

export const WORK_PROPOSAL_ENTRIES_MAX = 30;

const ProposalKey = Schema.String.check(Schema.isBetweenLength(1, 64));

export const WorkProposalId = ProposalKey.pipe(Schema.brand("WorkProposalId"));
export type WorkProposalId = typeof WorkProposalId.Type;

export const WorkProposalEntryId = ProposalKey.pipe(Schema.brand("WorkProposalEntryId"));
export type WorkProposalEntryId = typeof WorkProposalEntryId.Type;

export const WorkProposalState = Schema.Literals(["open", "closed"]);
export type WorkProposalState = typeof WorkProposalState.Type;

/** What happened when the entry was last tried: the item it made, or why it was not made. */
export const WorkProposalOutcome = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("created"),
    ref: WorkItemRef,
    key: Schema.String,
    url: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("failed"), message: Schema.String }),
]);
export type WorkProposalOutcome = typeof WorkProposalOutcome.Type;

const editableEntry = {
  id: WorkProposalEntryId,
  title: WorkItemTitle,
  body: Schema.String.check(Schema.isMaxLength(65_536)),
  /** The tracker's issue type by name; a source without types refuses it on create. */
  type: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(255))),
  labels: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMaxLength(32))),
  priority: Schema.optionalKey(WorkPriority),
  /** The entries this one depends on; their items become its blockers. */
  after: Schema.Array(WorkProposalEntryId).check(Schema.isMaxLength(WORK_PROPOSAL_ENTRIES_MAX)),
  selected: Schema.Boolean,
};

const Estimate = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

/** An entry as the owner edits it. Order is the entry's place in the list. */
export const WorkProposalEntryEdit = Schema.Struct({
  ...editableEntry,
  /** A Jira duration such as `1d 4h`. Null clears it; a save that leaves it out keeps the stored one. */
  estimate: Schema.optionalKey(Schema.NullOr(Estimate)),
});
export type WorkProposalEntryEdit = typeof WorkProposalEntryEdit.Type;

export const WorkProposalEntry = Schema.Struct({
  ...editableEntry,
  /** A Jira duration such as `1d 4h`, the created item's original estimate. */
  estimate: Schema.optionalKey(Estimate),
  /** Absent until a create tries the entry. An entry with an item is never tried again. */
  outcome: Schema.optionalKey(WorkProposalOutcome),
});
export type WorkProposalEntry = typeof WorkProposalEntry.Type;

export const WorkProposal = Schema.Struct({
  id: WorkProposalId,
  threadId: ThreadId,
  projectId: ProjectId,
  sourceId: WorkSourceId,
  /** Every created item is made a child of this one. */
  parent: Schema.optionalKey(WorkItemId),
  /** What the agent said about the list as a whole. */
  note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4_000))),
  /** Moves on every change; a save names the one it was based on. */
  revision: NonNegativeInt,
  state: WorkProposalState,
  entries: Schema.Array(WorkProposalEntry).check(Schema.isMaxLength(WORK_PROPOSAL_ENTRIES_MAX)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type WorkProposal = typeof WorkProposal.Type;

export const WorkProposalGetInput = Schema.Struct({ threadId: ThreadId });
export type WorkProposalGetInput = typeof WorkProposalGetInput.Type;

/** The thread's open proposal, else its latest closed one, else null. */
export const WorkProposalGetResult = Schema.Struct({ proposal: Schema.NullOr(WorkProposal) });
export type WorkProposalGetResult = typeof WorkProposalGetResult.Type;

/**
 * Replaces the entries' edits and order. It lists the proposal's own entries, each once; one left
 * out that has no item is removed, and every created one must stay.
 */
export const WorkProposalSaveInput = Schema.Struct({
  proposalId: WorkProposalId,
  expectedRevision: NonNegativeInt,
  entries: Schema.Array(WorkProposalEntryEdit).check(
    Schema.isBetweenLength(1, WORK_PROPOSAL_ENTRIES_MAX),
  ),
});
export type WorkProposalSaveInput = typeof WorkProposalSaveInput.Type;

/** Creates the selected entries that have no item yet, as the owner last saw them. */
export const WorkProposalCreateInput = Schema.Struct({
  proposalId: WorkProposalId,
  expectedRevision: NonNegativeInt,
});
export type WorkProposalCreateInput = typeof WorkProposalCreateInput.Type;

export const WorkProposalCloseInput = Schema.Struct({ proposalId: WorkProposalId });
export type WorkProposalCloseInput = typeof WorkProposalCloseInput.Type;

/**
 * A save or create. `stale` says the expected revision was not the current one: nothing was
 * written and `proposal` is the proposal as it is now.
 */
export const WorkProposalWriteResult = Schema.Struct({
  proposal: WorkProposal,
  stale: Schema.Boolean,
});
export type WorkProposalWriteResult = typeof WorkProposalWriteResult.Type;
