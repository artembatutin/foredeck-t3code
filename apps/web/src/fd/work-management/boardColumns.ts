import {
  type WorkSource,
  type WorkSourceSaveInput,
  type WorkWorkflowStatus,
  workSourceBoardColumns,
} from "@t3tools/contracts/fd/work-management";

/** Whether a workflow has statuses of its own, beyond Work's four, for the board to choose from. */
export const workBoardColumnsOffered = (workflow: ReadonlyArray<WorkWorkflowStatus>): boolean =>
  workflow.some((status) => status.id !== status.status);

/**
 * The status ids a source's board shows, in board order: all of its workflow in the workflow's
 * order until it chose some, else those it chose that the workflow still has, in its order.
 */
export const workBoardColumnsDraft = (
  source: Pick<WorkSource, "config">,
  workflow: ReadonlyArray<WorkWorkflowStatus>,
): ReadonlyArray<string> => {
  const stored = workSourceBoardColumns(source.config);
  const ids = workflow.map((status) => status.id);
  return stored === null ? ids : stored.filter((id) => ids.includes(id));
};

/** `ids` with the one at `from` moved by `steps`, clamped to the ends. */
export const moveBoardColumn = (
  ids: ReadonlyArray<string>,
  from: number,
  steps: number,
): ReadonlyArray<string> => {
  const to = Math.max(0, Math.min(ids.length - 1, from + steps));
  if (from < 0 || from >= ids.length || to === from) return ids;
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
};

/**
 * The save for the columns chosen, in their order; all of the workflow in its own order goes back
 * to showing them all. Null when nothing changed, nothing is chosen, or the kind has no such field.
 */
export const workBoardColumnsSave = (
  source: Pick<WorkSource, "sourceId" | "projectId" | "label" | "config" | "version">,
  workflow: ReadonlyArray<WorkWorkflowStatus>,
  chosen: ReadonlyArray<string>,
): WorkSourceSaveInput | null => {
  const config = source.config;
  if (config.kind !== "jira" && config.kind !== "markdown") return null;
  const known = new Set(workflow.map((status) => status.id));
  const ids = chosen.filter((id) => known.has(id));
  if (ids.length === 0) return null;
  if (sameIds(ids, workBoardColumnsDraft(source, workflow))) return null;
  return {
    sourceId: source.sourceId,
    projectId: source.projectId,
    label: source.label,
    config: {
      ...config,
      boardColumns: sameIds(
        ids,
        workflow.map((status) => status.id),
      )
        ? null
        : ids,
    },
    expectedVersion: source.version,
  };
};

const sameIds = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((id, index) => right[index] === id);
