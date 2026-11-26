import { useNavigate } from "@tanstack/react-router";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { T, useGT } from "gt-react";
import { BookmarkIcon, SettingsIcon } from "lucide-react";

import { ComposerControl } from "~/components/chat/ComposerControl";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { useClientSettings, useEnvironmentSettings } from "~/hooks/useSettings";
import { buildPhysicalToLogicalProjectKeyMap } from "~/sidebarProjectGrouping";
import { readProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";

/** Inserts one of the project's saved prompts into the composer. */
export function SavedPromptsMenu(props: {
  project: EnvironmentProject;
  onInsert: (prompt: string) => void;
}) {
  const { project } = props;
  const gt = useGT();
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
    void navigate({ to: "/projects/$projectKey", params: { projectKey } });
  };

  return (
    <Menu>
      <MenuTrigger render={<ComposerControl />} aria-label={gt("Saved prompts")}>
        <BookmarkIcon />
      </MenuTrigger>
      <MenuPopup align="start" className="w-72">
        <MenuGroup>
          <MenuGroupLabel>
            <T>Saved prompts</T>
          </MenuGroupLabel>
          {prompts.length === 0 ? (
            <MenuItem disabled>
              <T>None saved for this project yet</T>
            </MenuItem>
          ) : (
            prompts.map((entry) => (
              <MenuItem key={entry.id} onClick={() => props.onInsert(entry.prompt)}>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate">{entry.name}</span>
                  <span className="truncate text-muted-foreground text-xs">{entry.prompt}</span>
                </span>
              </MenuItem>
            ))
          )}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem onClick={openSettings}>
          <SettingsIcon />
          <T>Edit in project settings</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
