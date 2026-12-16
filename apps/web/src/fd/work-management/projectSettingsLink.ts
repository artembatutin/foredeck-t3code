import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useNavigate } from "@tanstack/react-router";

import { useClientSettings } from "~/hooks/useSettings";
import { buildPhysicalToLogicalProjectKeyMap } from "~/sidebarProjectGrouping";
import { readProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";

/** The project settings sections a link can open at; a Factory block's heading is its own one. */
export type ProjectSettingsSection =
  | "work-sources"
  | "factory"
  | "factory-commands"
  | "factory-verify"
  | "factory-setup"
  | "factory-main-check"
  | "factory-models"
  | "factory-pipeline"
  | "factory-branches"
  | "factory-after-delivery"
  | "factory-limits";

/**
 * Opens a project's settings at one section. Settings key a project by its sidebar group, which
 * for a checkout with a known remote is the repository, not the checkout's path.
 */
export function useOpenProjectSettings() {
  const navigate = useNavigate();
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  return (project: EnvironmentProject, section: ProjectSettingsSection) => {
    const projectKey =
      buildPhysicalToLogicalProjectKeyMap({
        projects: readProjects(),
        settings: grouping,
        primaryEnvironmentId,
      }).get(derivePhysicalProjectKey(project)) ??
      deriveLogicalProjectKeyFromSettings(project, grouping);
    void navigate({
      to: "/settings/projects",
      search: { project: projectKey } as never,
      hash: section,
    });
  };
}
