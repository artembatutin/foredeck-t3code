import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { AssistantOverview } from "@t3tools/contracts/fd/assistant";
import { isProjectAssistantThread } from "@t3tools/shared/fd/assistant";

/**
 * What an assistant thread's row counts and which project it opens. A project's assistant covers
 * its own project; the earlier environment-wide thread spans them all and opens no one project.
 */
export function assistantThreadRow(
  overview: Pick<AssistantOverview, "ideas" | "assignments"> | null,
  threadId: string,
  threadProjectId: ProjectId,
) {
  const projectId = isProjectAssistantThread(threadId) ? threadProjectId : null;
  const own = (rows: ReadonlyArray<{ readonly projectId: ProjectId }>) =>
    projectId === null ? rows.length : rows.filter((row) => row.projectId === projectId).length;
  return {
    projectId,
    counts:
      overview === null
        ? null
        : { ideas: own(overview.ideas), assignments: own(overview.assignments) },
  };
}
