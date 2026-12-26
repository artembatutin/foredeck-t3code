import { useAtomValue } from "@effect/atom-react";
import {
  ACCESS_SETTINGS,
  type AccessSettingId,
  accessSettingPresence,
  accessSettingTarget,
  type AccessSettingsEnvironment,
  createAccessSettingsAtom,
  createAccessSettingWriter,
  isAccessSettingSaving,
} from "@t3tools/client-runtime/access-settings";
import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import { environmentWriteFailure } from "@t3tools/client-runtime/environment-matrix";
import { scopedSwitch } from "@t3tools/client-runtime/scoped-switch";
import { msg } from "gt-i18n";
import type { ReactNode } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";
import { accessEnvironmentsAtom } from "./accessClients.ts";
import { ScopedToggleRow } from "./controls.tsx";

const settingsAtom = createAccessSettingsAtom({
  accessEnvironmentsAtom,
  presentationsAtom: environmentPresentations.presentationsAtom,
});

const { save: saveSwitch } = createAccessSettingWriter({
  registry: appAtomRegistry,
  settingsAtom,
  updateSettings: serverEnvironment.updateSettings,
});

const ICONS: Record<AccessSettingId, string> = { preview: "desktopcomputer" };

/** The switches of Sharing & access, each written to every environment in view that can take it. */
export function AccessSettingsSection(props: {
  readonly environments: ReadonlyArray<AccessEnvironment>;
  /** Rows below the switches. */
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const all = useAtomValue(settingsAtom);
  const settings = all.filter(({ environment }) =>
    props.environments.some(({ environmentId }) => environmentId === environment.environmentId),
  );
  return (
    <GroupedSection separated title={m(msg("Settings"))}>
      {ACCESS_SETTINGS.map(({ id, label, description }) =>
        accessSettingPresence(id, settings) === "hidden" ? null : (
          <AccessSwitch
            key={id}
            id={id}
            label={m(label)}
            description={m(description)}
            settings={settings}
          />
        ),
      )}
      {props.children}
    </GroupedSection>
  );
}

function AccessSwitch(props: {
  readonly id: AccessSettingId;
  readonly label: string;
  readonly description: string;
  readonly settings: ReadonlyArray<AccessSettingsEnvironment>;
}) {
  const m = useMessages();
  const { id, label, settings } = props;
  const state = scopedSwitch(
    settings.flatMap((entry) => accessSettingTarget(id, entry) ?? []),
    m,
  );
  const saving = isAccessSettingSaving(id, settings);

  const save = async (environments: ReadonlyArray<AccessEnvironment>, on: boolean) => {
    const outcome = await saveSwitch(id, environments, on);
    const failure = environmentWriteFailure(outcome, mNow);
    if (failure === null) return;
    const pressed = await showAlert(failure.title, failure.message, [
      { title: mNow(msg("Close")), style: "cancel" },
      { title: mNow(msg("Try again")), style: "default" },
    ]);
    if (pressed === 1) {
      await save(
        outcome.failed.map(({ environment }) => environment),
        on,
      );
    }
  };
  return (
    <ScopedToggleRow
      icon={ICONS[id]}
      title={label}
      description={props.description}
      state={state}
      saving={saving}
      onChange={(on) => void save(state.writes(on), on)}
    />
  );
}
