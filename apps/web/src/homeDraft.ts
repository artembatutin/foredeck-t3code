import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { sortScopedProjectsForSidebar } from "./components/Sidebar.logic";

/** The project whose draft the home page opens. */
export function pickHomeProject(input: {
  projects: ReadonlyArray<EnvironmentProject>;
  threads: ReadonlyArray<EnvironmentThreadShell>;
  connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  primary: {
    readonly environmentId: EnvironmentId;
    readonly connection: { readonly phase: string };
  } | null;
}): EnvironmentProject | null {
  const recentProjects = sortScopedProjectsForSidebar(
    input.projects.filter((project) => project.archivedAt == null),
    input.threads,
    "updated_at",
  );
  const phase = input.primary?.connection.phase ?? "available";
  const starting = phase === "available" || phase === "connecting";
  // Keep the primary's cached projects usable while it connects. If every
  // machine is offline, preserve the existing recency order.
  const availableProject = recentProjects.find(
    (project) =>
      input.connectedEnvironmentIds.includes(project.environmentId) ||
      (starting && project.environmentId === input.primary?.environmentId),
  );
  return availableProject ?? recentProjects[0] ?? null;
}
