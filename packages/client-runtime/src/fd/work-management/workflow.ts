import type {
  WorkManagementSupport,
  WorkSourceId,
  WorkSourceWorkflowInput,
} from "@t3tools/contracts/fd/work-management";

/**
 * What to ask for a source's workflow, or undefined when its server does not serve one: an older
 * server refuses the read, so a surface asks nothing there and draws no status it cannot know.
 */
export const workWorkflowQuery = (
  support: WorkManagementSupport | undefined,
  sourceId: WorkSourceId,
): WorkSourceWorkflowInput | undefined =>
  support?.features.has("sources.workflow") === true ? { sourceId } : undefined;
