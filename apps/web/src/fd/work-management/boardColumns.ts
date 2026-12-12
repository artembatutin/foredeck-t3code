import {
  type WorkSource,
  type WorkSourceSaveInput,
  type WorkWorkflowStatus,
  workSourceBoardColumns,
} from "@t3tools/contracts/fd/work-management";

/** Whether a workflow has statuses of its own, beyond Work's four, for the board to choose from. */
export const workBoardColumnsOffered = (workflow: ReadonlyArray<WorkWorkflowStatus>): boolean =>
  workflow.some((status) => status.id !== status.status);

/** The status ids checked in a source's Board columns: all of its workflow until it chose some. */
export const workBoardColumnsDraft = (
  source: Pick<WorkSource, "config">,
  workflow: ReadonlyArray<WorkWorkflowStatus>,
): ReadonlySet<string> => {
  const stored = workSourceBoardColumns(source.config);
  return new Set(
    workflow.map((status) => status.id).filter((id) => stored === null || stored.includes(id)),
  );
};

/**
 * The save for the statuses checked, in the workflow's order; every one checked goes back to
 * showing them all. Null when nothing changed, nothing is checked, or the kind has no such field.
 */
export const workBoardColumnsSave = (
  source: Pick<WorkSource, "sourceId" | "projectId" | "label" | "config" | "version">,
  workflow: ReadonlyArray<WorkWorkflowStatus>,
  checked: ReadonlySet<string>,
): WorkSourceSaveInput | null => {
  const config = source.config;
  if (config.kind !== "jira" && config.kind !== "markdown") return null;
  const ids = workflow.map((status) => status.id).filter((id) => checked.has(id));
  if (ids.length === 0) return null;
  const before = workBoardColumnsDraft(source, workflow);
  if (ids.length === before.size && ids.every((id) => before.has(id))) return null;
  return {
    sourceId: source.sourceId,
    projectId: source.projectId,
    label: source.label,
    config: { ...config, boardColumns: ids.length === workflow.length ? null : ids },
    expectedVersion: source.version,
  };
};
