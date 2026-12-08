import type { WorkSource, WorkSourceSaveInput } from "@t3tools/contracts/fd/work-management";

/** The label typed for a new Jira source; a blank field adds none. */
export const jiraLabelConfig = (typed: string): { readonly label?: string } => {
  const label = typed.trim();
  return label.length === 0 ? {} : { label };
};

/** The label a Jira source is limited to, blank for none. */
export const jiraLabelDraft = (source: Pick<WorkSource, "config">): string =>
  source.config.kind === "jira" ? (source.config.label ?? "") : "";

/**
 * The save for the label typed on a stored Jira source; an empty label clears it. Null for a
 * source that is not Jira or a label that did not change.
 */
export const jiraLabelSave = (
  source: Pick<WorkSource, "sourceId" | "projectId" | "label" | "config" | "version">,
  typed: string,
): WorkSourceSaveInput | null => {
  const label = typed.trim();
  if (source.config.kind !== "jira" || label === jiraLabelDraft(source)) return null;
  return {
    sourceId: source.sourceId,
    projectId: source.projectId,
    label: source.label,
    config: { ...source.config, label },
    expectedVersion: source.version,
  };
};
