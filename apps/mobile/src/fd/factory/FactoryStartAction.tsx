import { useAtomValue } from "@effect/atom-react";
import {
  chooseFactoryCommandProposal,
  FACTORY_START_SETUP_TEXT,
  FACTORY_START_TEXT,
  factoryDeliverable,
  type FactoryDeliveryKind,
  factoryFieldProposals,
  factoryParentDeliverable,
  factoryProjectProviders,
  type FactorySettingsDraft,
  factoryStartSetupDraft,
  type FactoryStartSetupFix,
  factoryStartSetupMissing,
  factoryStartSetupNeeded,
  factoryStartSetupSave,
  factoryStartSetupText,
  restoreFactoryCustomCommand,
} from "@t3tools/client-runtime/fd/factory";
import {
  type EnvironmentId,
  type ProjectId,
  resolveProjectProviderInstanceEnabled,
  type ServerProvider,
} from "@t3tools/contracts";
import type { FactoryCommandDiscovery } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { useProject, useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { CommandEditor, RoleEditor } from "./FactorySettingsScreen";
import { factoryEnvironment } from "./state";
import {
  useFactoryDeliverState,
  useFactorySetupRefusal,
  useFactorySetupStart,
  useFactoryStart,
} from "./useFactoryDeliver";

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

export interface FactoryStartActionProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: { readonly ref: WorkItemRef };
  /** The sheet that offers it is busy. */
  readonly disabled: boolean;
  /** Runs a start under the sheet's pending state: null closes the sheet, a text is shown by it. */
  readonly run: (action: () => Promise<string | null>) => Promise<void>;
}

/**
 * Factory's path in the Work start sheet: Deliver, and Deliver as parent where it plans. A missing
 * verify command or author model gets its fields here with "Save and deliver", or Factory settings
 * without the grant; after a server refusal for that it reads the settings again and, where they
 * still look complete, shows the server's words. The app's Stack passes it in.
 */
export function FactoryStartAction({
  environmentId,
  projectId,
  item,
  disabled,
  run,
}: FactoryStartActionProps) {
  const navigation = useNavigation();
  const gt = useGT();
  const messages = useMessages();
  const target = { environmentId, projectId, itemRef: item.ref };
  const { destination } = useFactoryDeliverState(target);
  const start = useFactoryStart();
  const setupStart = useFactorySetupStart();
  const [pending, setPending] = useState<FactoryDeliveryKind | null>(null);
  // The sheet shows the text of a refusal of its own run; only one from elsewhere is shown here.
  const [ranHere, setRanHere] = useState(false);
  const refused = useFactorySetupRefusal(target);
  const input = { ...destination, environmentId, itemRef: item.ref };
  const deliverable = factoryDeliverable(input);
  const settingsQuery = useEnvironmentQuery(
    deliverable ? factoryEnvironment.settings({ environmentId, input: { projectId } }) : null,
  );
  const project = useProject({ environmentId, projectId });
  const serverSettings = useServerConfigs().get(environmentId)?.settings;
  const providers = factoryProjectProviders(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? NO_PROVIDERS,
    serverSettings,
    projectId,
  );
  const writePermitted = useAtomValue(factoryEnvironment.setSettings.permissionAtom(environmentId));
  const discoverPermitted = useAtomValue(
    factoryEnvironment.discoverCommands.permissionAtom(environmentId),
  );
  const discover = useAtomCommand(factoryEnvironment.discoverCommands, { reportFailure: false });
  const [discovery, setDiscovery] = useState<FactoryCommandDiscovery | null>(null);
  const [edited, setEdited] = useState<FactorySettingsDraft | null>(null);
  const [verifyTouched, setVerifyTouched] = useState(false);

  const refreshSettings = settingsQuery.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the project's Factory settings from the server again once it refused a start for setup, since this device's copy may be stale
  useEffect(() => {
    if (refused !== null) refreshSettings();
  }, [refused, refreshSettings]);

  const settings = settingsQuery.data;
  // Until both are read nothing is called missing: the server refuses a start that lacks one.
  const missing =
    settings === null || serverSettings === undefined || project === null
      ? { verifyCommand: false, model: false }
      : factoryStartSetupMissing(
          settings,
          resolveProjectSettings(serverSettings, project.id, project).settings
            .defaultModelSelection,
          (instanceId) =>
            resolveProjectProviderInstanceEnabled(serverSettings, project.id, instanceId),
        );
  const discovering = deliverable && missing.verifyCommand && writePermitted && discoverPermitted;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the permission-guarded discovery RPC once the open sheet shows the verify field, and drops a reply that lands after the target changes or the sheet closes
  useEffect(() => {
    if (!discovering) return;
    let current = true;
    void discover({ environmentId, input: { projectId } }).then((result) => {
      if (current && result._tag === "Success") setDiscovery(result.value);
    });
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `discover` is a new function each render; the target and grant are what the read depends on
  }, [discovering, environmentId, projectId]);

  if (!deliverable) return null;

  const deliver = (kind: FactoryDeliveryKind, fix?: FactoryStartSetupFix) => {
    setPending(kind);
    setRanHere(true);
    return run(async () => {
      const failure =
        fix === undefined ? await start(target, kind) : await setupStart(target, fix, kind);
      setPending(null);
      return failure?.message ?? null;
    });
  };
  const busy = disabled || pending !== null;
  const parent = factoryParentDeliverable(input);
  const openSettings = (
    <Button
      label={messages(FACTORY_START_SETUP_TEXT.openSettings)}
      icon="gearshape"
      onPress={() => navigation.navigate("FactorySettings", { environmentId, projectId })}
    />
  );

  const heading = (
    <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
      {messages(FACTORY_START_TEXT.title)}
    </Text>
  );

  if (settings !== null && factoryStartSetupNeeded(missing)) {
    const sentence = factoryStartSetupText(missing);
    const text = sentence === null ? "" : messages(sentence);
    if (!writePermitted) {
      return (
        <View className="gap-3">
          {heading}
          <Notice
            icon={{ ios: "lock", android: "lock" }}
            message={`${text} ${messages(FACTORY_START_SETUP_TEXT.readOnly)}`}
          />
          {openSettings}
        </View>
      );
    }
    const draft = factoryStartSetupDraft(
      settings,
      discovery,
      edited === null ? null : { draft: edited, verifyTouched },
    );
    const editVerify = (next: FactorySettingsDraft) => {
      setEdited(next);
      setVerifyTouched(true);
    };
    const save = factoryStartSetupSave(missing, draft);
    return (
      <View className="gap-3">
        {heading}
        <Text textRole="footnote" className="px-2 text-foreground-muted">
          {messages(FACTORY_START_TEXT.body)} {text}
        </Text>
        {missing.verifyCommand ? (
          <CommandEditor
            name="verifyCommand"
            title={messages(FACTORY_START_SETUP_TEXT.verifyTitle)}
            description={messages(FACTORY_START_SETUP_TEXT.verifyDescription)}
            command={draft.verifyCommand}
            errors={save._tag === "Invalid" ? save.errors : {}}
            disabled={busy}
            proposals={factoryFieldProposals(discovery, "verifyCommand")}
            customKept={draft.customCommands.verifyCommand !== undefined}
            commandSetup={discoverPermitted}
            target={target}
            onChange={(verifyCommand) => editVerify({ ...draft, verifyCommand })}
            onPropose={(proposal, offered) =>
              editVerify(chooseFactoryCommandProposal(draft, "verifyCommand", proposal, offered))
            }
            onRestoreCustom={() => editVerify(restoreFactoryCustomCommand(draft, "verifyCommand"))}
          />
        ) : null}
        {missing.model ? (
          <RoleEditor
            role="author"
            label={gt("Author", { $context: "Factory agent role" })}
            draft={draft}
            providers={providers}
            disabled={busy}
            onDraft={setEdited}
            footer={undefined}
          />
        ) : null}
        <Button
          fullWidth
          tone="primary"
          icon="hammer"
          label={messages(FACTORY_START_SETUP_TEXT.save)}
          loading={pending === "single"}
          disabled={busy || save._tag !== "Save"}
          onPress={() => (save._tag === "Save" ? void deliver("single", save.fix) : undefined)}
        />
        {parent ? (
          <Button
            fullWidth
            tone="secondary"
            label={messages(FACTORY_START_SETUP_TEXT.saveParent)}
            loading={pending === "parent"}
            disabled={busy || save._tag !== "Save"}
            onPress={() => (save._tag === "Save" ? void deliver("parent", save.fix) : undefined)}
          />
        ) : null}
      </View>
    );
  }

  return (
    <View className="gap-3">
      <ListSection
        title={messages(FACTORY_START_TEXT.title)}
        footer={messages(FACTORY_START_TEXT.body)}
      >
        <ListActionRow
          icon="hammer"
          label={gt("Deliver", { $context: "verb, start a Factory delivery of this item" })}
          loading={pending === "single"}
          disabled={busy}
          onPress={() => void deliver("single")}
        />
        {parent ? (
          <View className="border-t border-border-subtle">
            <ListActionRow
              icon="flowchart"
              label={gt("Deliver as parent")}
              description={messages(FACTORY_START_TEXT.parent)}
              loading={pending === "parent"}
              disabled={busy}
              onPress={() => void deliver("parent")}
            />
          </View>
        ) : null}
      </ListSection>
      {refused !== null ? (
        // The server refused although these settings look complete: its words, and where to fix it.
        <>
          {ranHere ? null : <Notice message={refused} />}
          {openSettings}
        </>
      ) : null}
    </View>
  );
}
