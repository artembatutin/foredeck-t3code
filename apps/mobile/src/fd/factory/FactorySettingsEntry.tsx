import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useNavigation } from "@react-navigation/native";

import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { factoryEnvironment } from "./state";

/**
 * A project member's way into its Factory settings, on the project settings page. Renders
 * nothing on a server without Factory.
 */
export function FactorySettingsEntry(props: {
  readonly project: EnvironmentProject;
  readonly environmentLabel: string;
}) {
  const navigation = useNavigation();
  const { environmentId, id: projectId } = props.project;
  const supported = useAtomValue(factoryEnvironment.supported(environmentId));
  if (!supported) return null;
  return (
    <ListSection title={`Factory · ${props.environmentLabel}`}>
      <ListRow
        icon="hammer"
        label="Factory settings"
        description="Verify command, role models, pipeline, limits and review policy."
        onPress={() => navigation.navigate("FactorySettings", { environmentId, projectId })}
      />
    </ListSection>
  );
}
