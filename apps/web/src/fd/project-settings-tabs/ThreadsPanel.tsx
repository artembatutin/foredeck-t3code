import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { AgentBrowserAccessSetting } from "../../components/settings/IntegrationsSettings";
import { ProjectActionsSettings } from "../../components/settings/ProjectActionsSettings";
import { ProjectDefaultsSettings } from "../../components/settings/ProjectDefaultsSettings";
import { ScopedSwitch } from "../../components/settings/ScopedSwitch";
import { ThreadUpkeepSettings } from "../../components/settings/SettingsPanels";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "../../components/settings/useScopedSettings";
import { ProjectDictionaryRow } from "../../components/settings/VoiceSettingsPanel";
import { Button } from "../../components/ui/button";
import { SavedPromptsSettings } from "../saved-prompts";

/** How this project's threads start, what their agents may use, and when they end. */
export function ProjectThreadsPanel() {
  const gt = useGT();
  return (
    <>
      <ProjectDefaultsSettings category="general" />
      <SettingsSection id="agent-access" title={gt`Agents`}>
        <SettingsRow
          title={gt`Providers`}
          description={gt`Which coding agents this project may use.`}
          control={
            <Button size="sm" variant="outline" render={<Link to="/settings/providers" />}>
              <T context="verb, opens a page">Open</T>
            </Button>
          }
        />
        <AgentBrowserAccessSetting />
        <AgentDeviceAccessRow />
        <ContinueThreadsRow />
      </SettingsSection>
      <ProjectActionsSettings />
      <SavedPromptsSettings />
      <ThreadUpkeepSettings />
      <SettingsSection title={gt`Dictation`}>
        <ProjectDictionaryRow />
      </SettingsSection>
    </>
  );
}

function AgentDeviceAccessRow() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["enableAgentDeviceAccess"]}
      {...setting("agent-device-access")}
      description={gt`Allow agents in this project to open and drive simulators and devices. Applies when the agent session next starts.`}
      control={
        <ScopedSwitch
          settingKeys={["enableAgentDeviceAccess"]}
          aria-label={gt`Agent device access`}
          checked={settings.enableAgentDeviceAccess}
          onCheckedChange={(enabled) => update({ enableAgentDeviceAccess: Boolean(enabled) })}
        />
      }
    />
  );
}

function ContinueThreadsRow() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      settingKeys={["continueThreadsAfterServerUpdate"]}
      {...setting("continue-threads-after-server-update")}
      description={gt`Resume this project's interrupted threads by themselves after an update, crash or machine restart.`}
      control={
        <ScopedSwitch
          settingKeys={["continueThreadsAfterServerUpdate"]}
          aria-label={gt`Continue threads after restarts`}
          checked={settings.continueThreadsAfterServerUpdate}
          onCheckedChange={(enabled) =>
            update({ continueThreadsAfterServerUpdate: Boolean(enabled) })
          }
        />
      }
    />
  );
}
