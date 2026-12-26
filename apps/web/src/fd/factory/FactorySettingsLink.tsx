import { workSettingsLinkLabel } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react";

import { Button } from "../../components/ui/button";
import { useProjects } from "../../state/entities";
import { type ProjectSettingsSection, useOpenProjectSettings } from "../work-management";

/**
 * Opens Settings on the project, at its Factory section or the block of it a reason is about,
 * named for the verify block when it opens there; nothing while the project is unknown.
 */
export function FactorySettingsLink({
  environmentId,
  projectId,
  section = "factory",
  leads = false,
  text = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly section?: Extract<ProjectSettingsSection, `factory${string}`>;
  /** Whether it is the step that can work, so it is the filled button. */
  readonly leads?: boolean;
  /** A text link, for a sentence that names the setting it opens. */
  readonly text?: boolean;
}) {
  const messages = useMessages();
  const openProjectSettings = useOpenProjectSettings();
  const project = useProjects().find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
  );
  if (project === undefined) return null;
  return (
    <Button
      size="xs"
      variant={text ? "link" : leads ? "default" : "outline"}
      onClick={() => openProjectSettings(project, section)}
    >
      {workSettingsLinkLabel(section === "factory-verify" ? section : "factory", messages)}
    </Button>
  );
}
