import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { SettingsIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { useProjects } from "../../state/entities";
import { useOpenProjectSettings } from "../work-management";
import { FACTORY_NOT_CONFIGURED_TEXT } from "./deliver";

/** Opens the project's Factory settings when a start was refused for a missing verify command. */
export function FactorySettingsLink(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly error: string | null;
  readonly onNavigate?: () => void;
}) {
  const openProjectSettings = useOpenProjectSettings();
  const project = useProjects().find(
    (candidate) =>
      candidate.environmentId === props.environmentId && candidate.id === props.projectId,
  );
  if (props.error !== FACTORY_NOT_CONFIGURED_TEXT || project === undefined) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      onClick={() => {
        props.onNavigate?.();
        openProjectSettings(project, "factory");
      }}
    >
      <SettingsIcon />
      Open Factory settings
    </Button>
  );
}
