import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";

import { useClientSettings, useEnvironmentSettings } from "~/hooks/useSettings";
import { buildPhysicalToLogicalProjectKeyMap } from "~/sidebarProjectGrouping";
import { readProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";

import { savedPromptsSettingsLink } from "./savedPrompts";

/** The project's saved prompts and a way to open the settings that edit them. */
export function useSavedPrompts(project: EnvironmentProject) {
  const navigate = useNavigate();
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const prompts = useEnvironmentSettings(
    project.environmentId,
    (settings) => resolveProjectSettings(settings, project.id).settings.savedPrompts,
  );

  // Settings are opened by the sidebar's project row, which may group several checkouts.
  const openSettings = () => {
    const projectKey =
      buildPhysicalToLogicalProjectKeyMap({
        projects: readProjects(),
        settings: grouping,
        primaryEnvironmentId,
      }).get(derivePhysicalProjectKey(project)) ??
      deriveLogicalProjectKeyFromSettings(project, grouping);
    const { to, search, hash } = savedPromptsSettingsLink(projectKey);
    void navigate({ to, search: search as never, hash });
  };

  return { prompts, openSettings };
}
