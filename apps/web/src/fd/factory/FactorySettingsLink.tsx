import { FACTORY_START_SETUP_TEXT } from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { Button } from "../../components/ui/button";
import { useProjects } from "../../state/entities";
import { type ProjectSettingsSection, useOpenProjectSettings } from "../work-management";

/**
 * Opens Settings on the project, at its Factory section or the block of it a reason is about;
 * nothing while the project is unknown.
 */
export function FactorySettingsLink({
  environmentId,
  projectId,
  section = "factory",
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly section?: Extract<ProjectSettingsSection, `factory${string}`>;
}) {
  const messages = useMessages();
  const openProjectSettings = useOpenProjectSettings();
  const project = useProjects().find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
  );
  if (project === undefined) return null;
  return (
    <Button size="xs" variant="outline" onClick={() => openProjectSettings(project, section)}>
      {messages(FACTORY_START_SETUP_TEXT.openSettings)}
    </Button>
  );
}
