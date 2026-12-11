import {
  isWorkNativeStatus,
  WORK_MARKDOWN_EXTRA_STATUSES_MAX,
  type WorkMarkdownStatus,
  WorkMarkdownStatuses,
  type WorkNativeStatus,
  type WorkSource,
  type WorkSourceSaveInput,
} from "@t3tools/contracts/fd/work-management";
import * as Schema from "effect/Schema";

/** One row of a Markdown source's status list as the owner edits it. */
export interface MarkdownStatusDraft {
  /** Stable while the row is edited, so React keeps its inputs. */
  readonly key: string;
  /** Blank on a new row until the owner types one; the name then stands in for it. */
  readonly id: string;
  readonly name: string;
  readonly status: WorkNativeStatus;
}

const BUILT_IN: ReadonlyArray<WorkMarkdownStatus> = [
  { id: "todo", name: "To do", status: "todo" },
  { id: "in_progress", name: "In progress", status: "in_progress" },
  { id: "done", name: "Done", status: "done" },
  { id: "cancelled", name: "Cancelled", status: "cancelled" },
];

export const isBuiltInStatus = (draft: Pick<MarkdownStatusDraft, "id" | "key">): boolean =>
  draft.key === draft.id && isWorkNativeStatus(draft.id);

/** The source's statuses in board order, Work's own four where it sets none; null off Markdown. */
export const markdownStatusesDraft = (
  source: Pick<WorkSource, "config">,
): ReadonlyArray<MarkdownStatusDraft> | null =>
  source.config.kind === "markdown"
    ? (source.config.statuses ?? BUILT_IN).map((status) => ({ key: status.id, ...status }))
    : null;

/** The id a name gives a status whose id was left blank: lowercase words joined by `_`. */
export const markdownStatusIdOf = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);

const countOwnStatuses = (drafts: ReadonlyArray<MarkdownStatusDraft>): number =>
  drafts.filter((draft) => !isBuiltInStatus(draft)).length;

export const canAddMarkdownStatus = (drafts: ReadonlyArray<MarkdownStatusDraft>): boolean =>
  countOwnStatuses(drafts) < WORK_MARKDOWN_EXTRA_STATUSES_MAX;

/** Moves the row at `index` one place up (-1) or down (1); out of range leaves the list. */
export const moveMarkdownStatus = (
  drafts: ReadonlyArray<MarkdownStatusDraft>,
  index: number,
  by: -1 | 1,
): ReadonlyArray<MarkdownStatusDraft> => {
  const to = index + by;
  if (index < 0 || to < 0 || index >= drafts.length || to >= drafts.length) return drafts;
  const next = [...drafts];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return next;
};

const toStatuses = (
  drafts: ReadonlyArray<MarkdownStatusDraft>,
): ReadonlyArray<WorkMarkdownStatus> =>
  drafts.map((draft) =>
    isBuiltInStatus(draft)
      ? { id: draft.id, name: draft.name, status: draft.status }
      : {
          id: draft.id.trim() === "" ? markdownStatusIdOf(draft.name) : draft.id.trim(),
          name: draft.name.trim(),
          status: draft.status,
        },
  );

const decodeStatuses = Schema.decodeUnknownExit(WorkMarkdownStatuses);

/**
 * The save for the statuses edited on a stored Markdown source: `save` null when nothing changed,
 * `invalid` when a row cannot be saved as typed.
 */
export const markdownStatusesSave = (
  source: Pick<WorkSource, "sourceId" | "projectId" | "label" | "config" | "version">,
  drafts: ReadonlyArray<MarkdownStatusDraft>,
): { readonly save: WorkSourceSaveInput | null; readonly invalid: boolean } => {
  const { config } = source;
  if (config.kind !== "markdown") return { save: null, invalid: false };
  const statuses = toStatuses(drafts);
  if (statuses.some((status) => status.id === "" || status.name === "")) {
    return { save: null, invalid: true };
  }
  if (decodeStatuses(statuses)._tag === "Failure") return { save: null, invalid: true };
  const stored = config.statuses ?? BUILT_IN;
  if (JSON.stringify(stored) === JSON.stringify(statuses)) return { save: null, invalid: false };
  return {
    save: {
      sourceId: source.sourceId,
      projectId: source.projectId,
      label: source.label,
      config: { ...config, statuses },
      expectedVersion: source.version,
    },
    invalid: false,
  };
};
