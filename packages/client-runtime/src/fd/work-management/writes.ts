import {
  isWorkNativeStatus,
  WorkItemId,
  type WorkItemRef,
  type WorkItemSummary,
  type WorkNativeStatus,
  type WorkSetStatusInput,
  type WorkStatus,
  type WorkTransition,
} from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/**
 * Write rules shared by web and mobile: drafts that keep the revision they were started from,
 * stale handling that never drops a draft, revision-guarded status changes and an Undo that only
 * reverses its own action.
 */

/** What a Work write came back with, in the terms the surfaces act on. */
export type WorkWriteOutcome<A> =
  | { readonly _tag: "success"; readonly value: A }
  | { readonly _tag: "stale"; readonly current: WorkItemSummary | null; readonly message: string }
  | { readonly _tag: "candidates"; readonly candidates: ReadonlyArray<WorkTransition> }
  | { readonly _tag: "failed"; readonly message: string };

const FALLBACK_MESSAGE = "The Work request failed.";

/** A settled command result, as `workWriteOutcome` reads it. */
export type WorkCommandResult<A> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> };

/** Reads a settled command result. Non-Work failures keep their own message. */
export function workWriteOutcome<A>(result: WorkCommandResult<A>): WorkWriteOutcome<A> {
  if (result._tag === "Success") return { _tag: "success", value: result.value };
  const error = Option.getOrNull(Cause.findErrorOption(result.cause)) as {
    readonly _tag?: unknown;
    readonly reason?: unknown;
    readonly message?: unknown;
    readonly current?: WorkItemSummary;
    readonly candidates?: ReadonlyArray<WorkTransition>;
  } | null;
  if (error !== null && typeof error === "object" && error._tag === "WorkError") {
    if (error.reason === "stale") {
      return {
        _tag: "stale",
        current: error.current ?? null,
        message: typeof error.message === "string" ? error.message : FALLBACK_MESSAGE,
      };
    }
    if (error.candidates !== undefined) return { _tag: "candidates", candidates: error.candidates };
  }
  const squashed = Cause.squash(result.cause);
  return {
    _tag: "failed",
    message:
      squashed instanceof Error && squashed.message.trim().length > 0
        ? squashed.message
        : FALLBACK_MESSAGE,
  };
}

export type WorkDraftField = "title" | "body";

/**
 * An unsaved title or body edit. `baseRevision` is the item revision when editing began; a
 * background refresh changes the item but never this, so saving refuses to overwrite a change
 * the owner has not seen. `conflict` is set when a save came back stale.
 */
export interface WorkDraft {
  readonly field: WorkDraftField;
  readonly value: string;
  readonly baseRevision: string;
  readonly conflict: { readonly current: WorkItemSummary | null } | null;
}

export const beginWorkDraft = (
  field: WorkDraftField,
  item: Pick<WorkItemSummary, "revision" | "title"> & { readonly body?: string },
): WorkDraft => ({
  field,
  value: field === "title" ? item.title : (item.body ?? ""),
  baseRevision: item.revision,
  conflict: null,
});

export const editWorkDraft = (draft: WorkDraft, value: string): WorkDraft => ({ ...draft, value });

/** The update a draft saves: only its field, guarded by the revision it started from. */
export const workDraftPatch = (ref: WorkItemRef, draft: WorkDraft) =>
  draft.field === "title"
    ? { ref, title: draft.value.trim(), expectedRevision: draft.baseRevision }
    : { ref, body: draft.value, expectedRevision: draft.baseRevision };

/**
 * The draft after a save: gone on success, marked conflicting on stale (the text is kept), and
 * unchanged on any other failure so the owner can retry.
 */
export const settleWorkDraft = (
  draft: WorkDraft,
  outcome: WorkWriteOutcome<unknown>,
): WorkDraft | null => {
  switch (outcome._tag) {
    case "success":
      return null;
    case "stale":
      return { ...draft, conflict: { current: outcome.current } };
    default:
      return draft;
  }
};

/**
 * "Reapply my edit": keep the owner's text and move its base to the item as it is now, so the
 * next save deliberately replaces the newer version the owner has just been shown.
 */
export const rebaseWorkDraft = (draft: WorkDraft, currentRevision: string): WorkDraft => ({
  ...draft,
  baseRevision: currentRevision,
  conflict: null,
});

/**
 * Whether a conflicting draft can be reapplied: the item on screen is newer than the draft's
 * base. Any newer revision will do, not only the one the stale answer named, since another edit
 * may land before the reload; reapplying then overwrites exactly the version on screen.
 */
export const workDraftConflictReady = (draft: WorkDraft, shownRevision: string): boolean =>
  draft.conflict !== null && shownRevision !== draft.baseRevision;

/** Whether a title draft would change anything; a blank title cannot be saved. */
export const workDraftChanged = (
  draft: WorkDraft,
  item: Pick<WorkItemSummary, "title"> & { readonly body?: string },
): boolean =>
  draft.field === "title"
    ? draft.value.trim().length > 0 && draft.value.trim() !== item.title
    : draft.value !== (item.body ?? "");

/**
 * A status change guarded by the revision the owner was looking at. `releaseId` names the
 * result it releases, if one waits on the owner, so its Undo can put that result back;
 * `restoreRelease` makes the change an Undo that puts back the result that release let go.
 */
export const workStatusInput = (
  item: Pick<WorkItemSummary, "ref" | "revision">,
  change:
    | { readonly status: WorkNativeStatus; readonly reason?: string }
    | { readonly transitionId: string },
  release?: { readonly releaseId?: string; readonly restoreRelease?: string },
): WorkSetStatusInput => ({
  ref: item.ref,
  ...change,
  expectedRevision: item.revision,
  ...release,
});

/** Whether two status names are the same, as a tracker compares them: case and edges aside. */
export const sameStatusName = (left: string, right: string) =>
  left.trim().toLowerCase() === right.trim().toLowerCase();

/**
 * What an Undo puts back: the status, guarded by the revision the change itself produced (so a
 * later write by anyone fails it as stale), and the result that change released. The server
 * applies both or neither. `statusName` is the source's own status the item left; the Undo goes
 * back through the transition to it, since a Work status alone may name several.
 */
export interface WorkUndo {
  readonly ref: WorkItemRef;
  readonly status: WorkSetStatusInput | null;
  readonly releaseId: string;
  readonly statusName?: string;
}

/** The Undo for a status change made with `releaseId`, or null when there is nothing to reverse. */
export const workStatusUndo = (
  before: {
    readonly status: WorkStatus;
    readonly nativeStatus?: { readonly name: string } | null;
  },
  after: Pick<WorkItemSummary, "ref" | "revision" | "status"> & {
    readonly nativeStatus?: { readonly name: string } | null;
  },
  releaseId: string,
): WorkUndo | null => {
  const statusName = before.nativeStatus?.name;
  const landedName = after.nativeStatus?.name;
  // A Markdown built-in status has no own name, so a move to a custom status of its kind
  // shows only as the name appearing.
  const left =
    before.status !== after.status ||
    (statusName === undefined
      ? landedName !== undefined
      : landedName === undefined || !sameStatusName(statusName, landedName));
  if (!isWorkNativeStatus(before.status) || !left) return null;
  return {
    ref: after.ref,
    status: workStatusInput(after, { status: before.status }, { restoreRelease: releaseId }),
    releaseId,
    ...(statusName === undefined ? {} : { statusName }),
  };
};

/** The Undo for a Dismiss made with `releaseId`: the result waits on the owner again. */
export const workDismissUndo = (ref: WorkItemRef, releaseId: string): WorkUndo => ({
  ref,
  status: null,
  releaseId,
});

/**
 * How an Undo ended. Several transitions to the status it left come back as `candidates`, for the
 * owner to pick one; none, or only one that needs fields, leaves the item where it is.
 */
export type WorkUndoOutcome =
  | WorkWriteOutcome<unknown>
  | { readonly _tag: "unreachable"; readonly statusName: string }
  | { readonly _tag: "needs-fields"; readonly transition: WorkTransition };

/**
 * Runs an Undo in one write; a status that cannot be put back puts back no result either. An
 * Undo that names the status the item left first reads the item's transitions, as a board move
 * does, and takes the one that leads there.
 */
export const runWorkUndo = async (
  undo: WorkUndo,
  run: {
    readonly setStatus: (input: WorkSetStatusInput) => Promise<WorkCommandResult<unknown>>;
    readonly restoreResult: (input: {
      readonly ref: WorkItemRef;
      readonly releaseId: string;
    }) => Promise<WorkCommandResult<unknown>>;
    readonly loadTransitions: () => Promise<WorkCommandResult<ReadonlyArray<WorkTransition>>>;
  },
): Promise<WorkUndoOutcome> => {
  const { status, statusName } = undo;
  if (status === null) {
    return workWriteOutcome(await run.restoreResult({ ref: undo.ref, releaseId: undo.releaseId }));
  }
  if (statusName === undefined) return workWriteOutcome(await run.setStatus(status));
  const loaded = workWriteOutcome(await run.loadTransitions());
  if (loaded._tag !== "success") return loaded;
  const leading = loaded.value.filter((transition) =>
    sameStatusName(transition.toName, statusName),
  );
  const [only] = leading;
  if (only === undefined) return { _tag: "unreachable", statusName };
  if (leading.length > 1) return { _tag: "candidates", candidates: leading };
  if (only.requiresFields) return { _tag: "needs-fields", transition: only };
  const { status: _status, ...guard } = status;
  return workWriteOutcome(await run.setStatus({ ...guard, transitionId: only.id }));
};

/** What the owner is told when an Undo did not apply. */
export const workUndoMessage = (
  key: string,
  outcome: WorkUndoOutcome,
  resolve: M = mFallback,
): string | null => {
  switch (outcome._tag) {
    case "success":
      return null;
    case "stale":
      return resolve(
        msg`${{ key }} changed after that action, so Undo was not applied. Review it and change it by hand.`,
      );
    case "candidates":
      return resolve(msg`${{ key }} has several ways back; change its status by hand.`);
    case "unreachable": {
      const status = outcome.statusName;
      return resolve(
        msg`No transition leads ${{ key }} back to ${{ status }}; change its status by hand.`,
      );
    }
    case "needs-fields": {
      const transition = outcome.transition.name;
      return resolve(
        msg`The ${{ transition }} transition back needs fields Work cannot fill; change ${{ key }} by hand.`,
      );
    }
    case "failed":
      return outcome.message;
  }
};

/**
 * Adds text to an unsent composer draft without replacing it. The addition goes after the
 * owner's text; adding the same text twice is a no-op.
 */
export const mergeComposerText = (existing: string, addition: string): string => {
  if (existing.trim().length === 0) return addition;
  if (existing.includes(addition)) return existing;
  return `${existing.trimEnd()}\n\n${addition}`;
};

const isWorkItemId = Schema.is(WorkItemId);

export type WorkRelationshipField = "parent" | "blockedBy";

/**
 * A parent or blocked-by edit. Like a title draft it keeps the revision it started from:
 * blocked-by replaces the whole set, so saving from an older view must not erase a blocker
 * someone added since.
 */
export interface WorkRelationshipDraft {
  readonly field: WorkRelationshipField;
  readonly value: string;
  readonly baseRevision: string;
}

export const workRelationshipText = (
  item: Pick<WorkItemSummary, "parent" | "blockedBy">,
  field: WorkRelationshipField,
): string => (field === "parent" ? (item.parent ?? "") : item.blockedBy.join(", "));

export const beginWorkRelationshipDraft = (
  item: Pick<WorkItemSummary, "parent" | "blockedBy" | "revision">,
  field: WorkRelationshipField,
): WorkRelationshipDraft => ({
  field,
  value: workRelationshipText(item, field),
  baseRevision: item.revision,
});

/** The guarded update a relationship draft saves, or why it cannot be saved. */
export const workRelationshipPatch = (
  draft: WorkRelationshipDraft,
):
  | {
      readonly patch:
        | { readonly parent: WorkItemId | null; readonly expectedRevision: string }
        | { readonly blockedBy: Array<WorkItemId>; readonly expectedRevision: string };
    }
  | { readonly invalid: string } => {
  const parsed = parseWorkItemIds(draft.value);
  if (parsed.invalid.length > 0) return { invalid: `Not item ids: ${parsed.invalid.join(", ")}` };
  if (draft.field === "parent") {
    if (parsed.ids.length > 1) return { invalid: "Enter one item id." };
    return { patch: { parent: parsed.ids[0] ?? null, expectedRevision: draft.baseRevision } };
  }
  return { patch: { blockedBy: [...parsed.ids], expectedRevision: draft.baseRevision } };
};

/**
 * Item ids typed by the owner for parent or blocked-by, separated by commas or spaces. A leading
 * `#` (GitHub's display key) is dropped; anything else that is not an id is returned as invalid.
 */
export const parseWorkItemIds = (
  text: string,
): { readonly ids: ReadonlyArray<WorkItemId>; readonly invalid: ReadonlyArray<string> } => {
  const ids: Array<WorkItemId> = [];
  const invalid: Array<string> = [];
  for (const token of text.split(/[\s,]+/)) {
    const value = token.replace(/^#/, "");
    if (value.length === 0) continue;
    if (!isWorkItemId(value)) invalid.push(token);
    else if (!ids.includes(value)) ids.push(value);
  }
  return { ids, invalid };
};

/** Threads of the item's project the owner can link: open, not yet linked, matching the search. */
export const workLinkCandidates = <
  Shell extends {
    readonly environmentId: string;
    readonly projectId: string;
    readonly id: string;
    readonly title: string;
    readonly archivedAt: string | null;
  },
>(
  shells: ReadonlyArray<Shell>,
  input: {
    readonly environmentId: string;
    readonly projectId: string;
    readonly linked: ReadonlyArray<string>;
    readonly query: string;
    readonly limit?: number;
  },
): ReadonlyArray<Shell> => {
  const needle = input.query.trim().toLowerCase();
  return shells
    .filter(
      (shell) =>
        shell.environmentId === input.environmentId &&
        shell.projectId === input.projectId &&
        shell.archivedAt === null &&
        !input.linked.includes(shell.id) &&
        (needle.length === 0 || shell.title.toLowerCase().includes(needle)),
    )
    .slice(0, input.limit ?? 50);
};
