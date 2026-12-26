import { FOREDECK_PRODUCT_NAME } from "@t3tools/shared/fd/branding";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  saveUsageAccess,
  type UsageAccessAgent,
  usageAccessAgentKeys,
  usageAccessAgents,
  type UsageAccessPrompt,
  usageAccessReadsLabel,
} from "@t3tools/client-runtime/state/usage-access";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProblemRow } from "../settings/components/ProblemRow";
import { SettingsSection } from "../settings/components/SettingsSection";

/** Asks before T3 reads an agent's usage files or sign-in. It stays until every agent is answered. */
export function UsageAccessCard({ prompts }: { readonly prompts: readonly UsageAccessPrompt[] }) {
  const gt = useGT();
  const messages = useMessages();
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const providersByEnvironment = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const [declined, setDeclined] = useState<ReadonlySet<string>>(() => new Set());
  const [savingAnswer, setSavingAnswer] = useState<"allow" | "deny" | null>(null);
  const saving = savingAnswer !== null;
  const [error, setError] = useState<string | null>(null);
  const agents = usageAccessAgents(prompts, providersByEnvironment);
  // One agent leaves nothing to pick, so a decline kept from a longer list no longer applies.
  const single = agents.length === 1;
  const isDeclined = (agent: UsageAccessAgent) =>
    !single && usageAccessAgentKeys(agent).some((key) => declined.has(key));
  const allowed = agents.filter((agent) => !isDeclined(agent));

  const setAllowed = (agent: UsageAccessAgent, allow: boolean) =>
    setDeclined((current) => {
      const next = new Set(current);
      for (const key of usageAccessAgentKeys(agent)) {
        if (allow) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  const answer = async (allowSelected: boolean) => {
    setSavingAnswer(allowSelected ? "allow" : "deny");
    setError(null);
    const failure = await saveUsageAccess(
      prompts,
      (prompt) => allowSelected && allowed.some((agent) => agent.prompts.includes(prompt)),
      (environmentId) => appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId)),
      mutateProviderInstance,
    );
    setSavingAnswer(null);
    if (failure === null) return;
    const { cause } = failure;
    setError(
      cause instanceof Error
        ? (errorDisplayMessage(cause, messages) ?? cause.message)
        : gt`The environment's settings haven't loaded yet.`,
    );
  };

  return (
    <View>
      <EmptyState
        variant="plain"
        title={gt`Show agent usage?`}
        detail={
          single
            ? gt`${{ product: FOREDECK_PRODUCT_NAME }} reads these from each agent, system-wide.`
            : gt`Pick the agents whose usage ${{ product: FOREDECK_PRODUCT_NAME }} may read.`
        }
      />
      <View className="gap-5">
        <SettingsSection separated footer={gt`You can change this in Settings → Providers.`}>
          {agents.map((agent) => (
            <ListRowLayout
              key={agent.key}
              leading={<ProviderIcon provider={agent.driver} iconUrl={agent.iconUrl} size={20} />}
              label={agent.name}
              description={usageAccessReadsLabel(agent.driver, messages)}
              oneLine
              disabled={saving}
              accessory={
                single ? undefined : (
                  <ThemedSwitch
                    accessibilityLabel={agent.name}
                    disabled={saving}
                    style={{ alignSelf: "center" }}
                    value={!isDeclined(agent)}
                    onValueChange={(allow) => setAllowed(agent, allow)}
                  />
                )
              }
            />
          ))}
        </SettingsSection>
        {error === null ? null : (
          <SettingsSection>
            <ProblemRow title={gt`Could not save usage access`} reason={error} />
          </SettingsSection>
        )}
        <View className="flex-row gap-2.5">
          <View className="min-w-0 flex-1">
            <Button
              label={gt`Don't allow`}
              fullWidth
              loading={savingAnswer === "deny"}
              disabled={saving}
              onPress={() => void answer(false)}
            />
          </View>
          <View className="min-w-0 flex-1">
            <Button
              label={gt`Allow`}
              tone="primary"
              fullWidth
              loading={savingAnswer === "allow"}
              disabled={saving || allowed.length === 0}
              onPress={() => void answer(true)}
            />
          </View>
        </View>
      </View>
    </View>
  );
}
