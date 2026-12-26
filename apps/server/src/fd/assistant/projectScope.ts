import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isProjectAssistantThread, projectAssistantThreadId } from "@t3tools/shared/fd/assistant";

type AssistantShell = { readonly id: ThreadId; readonly projectId: ProjectId };

/** The one project this assistant works in; undefined for the earlier environment-wide assistant. */
export const assistantProject = (caller: AssistantShell): ProjectId | undefined =>
  isProjectAssistantThread(caller.id) ? caller.projectId : undefined;

/** Why this assistant may not act on `projectId`, when it is not its own project. */
export const assistantProjectRefusal = (
  caller: AssistantShell,
  projectId: ProjectId,
): string | undefined => {
  const own = assistantProject(caller);
  return own === undefined || own === projectId
    ? undefined
    : `This assistant works only in project ${own}. Tell the owner to open the other project's assistant for work there.`;
};

/**
 * Whether `manager` controls an assignment: the assistant that queued it, or the assistant of its
 * project, which takes over what the earlier environment-wide assistant queued there.
 */
export const managesAssignment = (
  manager: ThreadId,
  assignment: { readonly managerThreadId: ThreadId; readonly projectId: ProjectId },
): boolean =>
  assignment.managerThreadId === manager ||
  manager === projectAssistantThreadId(assignment.projectId);
