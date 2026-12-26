import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import { useScratchProject } from "~/hooks/useScratchProject";
import { useProjects } from "~/state/entities";

/**
 * The project whose assistant the sidebar opens: the one in view, else the one a new thread would
 * start in. Null for a conversation without a project, which has no assistant.
 */
type InProject = { readonly environmentId: EnvironmentId; readonly projectId: ProjectId };

export function useAssistantProjectRef(context: {
  readonly activeThread: InProject | null | undefined;
  readonly activeDraftThread: InProject | null;
  readonly defaultProjectRef: ScopedProjectRef | null;
}): ScopedProjectRef | null {
  const projects = useProjects();
  const { scratchWorkspaceRootFor } = useScratchProject();
  const hasAssistant = (ref: ScopedProjectRef | null): ref is ScopedProjectRef => {
    const project = ref
      ? projects.find(
          (entry) => entry.environmentId === ref.environmentId && entry.id === ref.projectId,
        )
      : undefined;
    return (
      project !== undefined &&
      !isScratchProject(project, scratchWorkspaceRootFor(project.environmentId))
    );
  };
  const shown = context.activeThread ?? context.activeDraftThread;
  const inView = shown ? scopeProjectRef(shown.environmentId, shown.projectId) : null;
  if (hasAssistant(inView)) return inView;
  return hasAssistant(context.defaultProjectRef) ? context.defaultProjectRef : null;
}
