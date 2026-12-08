import {
  WORK_JIRA_MOVE_MOMENTS,
  type WorkJiraMoveMoment,
  type WorkSource,
  type WorkSourceSaveInput,
} from "@t3tools/contracts/fd/work-management";

/** The status names typed for a Jira source's moves; blank for none. */
export type JiraStatusMoveDraft = Record<WorkJiraMoveMoment, string>;

export const jiraStatusMoveDraft = (source: Pick<WorkSource, "config">): JiraStatusMoveDraft => {
  const { config } = source;
  return Object.fromEntries(
    WORK_JIRA_MOVE_MOMENTS.map((moment) => [
      moment,
      config.kind === "jira" ? (config[moment] ?? "") : "",
    ]),
  ) as JiraStatusMoveDraft;
};

/**
 * The save for the names typed, spelled as the project spells them, or the names the project does
 * not have. A blank name clears that move. Null for a source that is not Jira.
 */
export const jiraStatusMovesSave = (
  source: Pick<WorkSource, "sourceId" | "projectId" | "label" | "config" | "version">,
  draft: JiraStatusMoveDraft,
  statusNames: ReadonlyArray<string>,
): { readonly missing: ReadonlyArray<string> } | { readonly input: WorkSourceSaveInput } | null => {
  if (source.config.kind !== "jira") return null;
  const missing: Array<string> = [];
  const named = WORK_JIRA_MOVE_MOMENTS.map((moment) => {
    const typed = draft[moment].trim();
    if (typed.length === 0) return [moment, null] as const;
    const known = statusNames.find((name) => name.toLowerCase() === typed.toLowerCase());
    if (known === undefined) missing.push(typed);
    return [moment, known ?? typed] as const;
  });
  if (missing.length > 0) return { missing };
  return {
    input: {
      sourceId: source.sourceId,
      projectId: source.projectId,
      label: source.label,
      config: { ...source.config, ...Object.fromEntries(named) },
      expectedVersion: source.version,
    },
  };
};
