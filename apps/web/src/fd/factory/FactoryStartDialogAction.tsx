import { useAtomValue } from "@effect/atom-react";
import {
  chooseFactoryCommandProposal,
  FACTORY_START_SETUP_TEXT,
  factoryProjectProviders,
  type FactorySettingsDraft,
  factoryStartSetupDraft,
  factoryStartSetupMissing,
  factoryStartSetupNeeded,
  factoryStartSetupSave,
  factoryStartSetupText,
  restoreFactoryCustomCommand,
} from "@t3tools/client-runtime/fd/factory";
import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";
import {
  type EnvironmentId,
  type ProjectId,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts";
import type { FactoryCommandDiscovery } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { FactoryIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { useProjects, useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  FACTORY_START_TEXT,
  type FactoryDeliveryKind,
  factoryDeliverable,
  factoryParentDeliverable,
} from "./deliver";
import { CommandEditor, RoleEditor } from "./FactorySettings";
import {
  useFactoryDeliverState,
  useFactorySetupRefusal,
  useFactorySetupStart,
  useFactoryStart,
} from "./hooks";
import { factoryFieldProposals } from "./settingsSection";
import { factoryEnvironment } from "./state";

/**
 * Factory's path in the Work start dialog: Deliver, and Deliver as parent where it plans. A missing
 * verify command or author model gets its fields here with "Save and deliver", or a settings link
 * without the grant; after a server refusal for that it reads the settings again and, where they
 * still look complete, shows the server's words. Work's route passes it in.
 */
export function FactoryStartDialogAction({
  environmentId,
  projectId,
  item,
  disabled,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: { readonly ref: WorkItemRef };
  readonly disabled: boolean;
  readonly run: (action: () => Promise<string | null>) => Promise<void>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const target = { environmentId, projectId, itemRef: item.ref };
  const { destination } = useFactoryDeliverState(target);
  const start = useFactoryStart();
  const setupStart = useFactorySetupStart();
  const input = { ...destination, environmentId, itemRef: item.ref };
  const deliverable = factoryDeliverable(input);
  const settingsQuery = useEnvironmentQuery(
    deliverable ? factoryEnvironment.settings({ environmentId, input: { projectId } }) : null,
  );
  const refused = useFactorySetupRefusal(target);
  const refreshSettings = settingsQuery.refresh;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the project's Factory settings from the server again once it refused a start for setup, since this client's copy may be stale
  useEffect(() => {
    if (refused !== null) refreshSettings();
  }, [refused, refreshSettings]);
  const project = useProjects().find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
  );
  const serverSettings = useServerConfigs().get(environmentId)?.settings;
  const providers = factoryProjectProviders(
    useAtomValue(providersIgnoringCheckedAtAtom(environmentId)),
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
  // The dialog shows the text of a refusal of its own run; only one from elsewhere is shown here.
  const [ranHere, setRanHere] = useState(false);

  const settings = settingsQuery.data;
  // Until both are read nothing is called missing: the server refuses a start that lacks one.
  const missing =
    settings === null || serverSettings === undefined || project === undefined
      ? { verifyCommand: false, model: false }
      : factoryStartSetupMissing(
          settings,
          resolveProjectSettings(serverSettings, project.id, project).settings
            .defaultModelSelection,
          (instanceId) =>
            resolveProjectProviderInstanceEnabled(serverSettings, project.id, instanceId),
        );
  const discovering = deliverable && missing.verifyCommand && writePermitted && discoverPermitted;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the permission-guarded discovery RPC once the open dialog shows the verify field, and drops a reply that lands after the target changes or the dialog closes
  useEffect(() => {
    if (!discovering) return;
    let current = true;
    void discover({ environmentId, input: { projectId } }).then((result) => {
      if (current && result._tag === "Success") setDiscovery(result.value);
    });
    return () => {
      current = false;
    };
  }, [discovering, discover, environmentId, projectId]);

  if (!deliverable) return null;
  const parent = factoryParentDeliverable(input);
  const heading = <h3 className="font-medium text-sm">{messages(FACTORY_START_TEXT.title)}</h3>;
  const openSettings =
    project === undefined ? null : (
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() =>
          void navigate({
            to: "/settings/projects",
            // Settings key projects by checkout, not by id.
            search: { project: derivePhysicalProjectKey(project) } as never,
            hash: "factory",
          })
        }
      >
        {messages(FACTORY_START_SETUP_TEXT.openSettings)}
      </Button>
    );
  const runStart = (kind?: FactoryDeliveryKind) => {
    setRanHere(true);
    return run(async () => (await start(target, kind))?.message ?? null);
  };

  if (settings !== null && factoryStartSetupNeeded(missing)) {
    const sentence = factoryStartSetupText(missing);
    if (!writePermitted) {
      return (
        <section className="space-y-2 border-t pt-4">
          {heading}
          <p className="text-muted-foreground text-xs">
            {sentence === null ? null : messages(sentence)}{" "}
            {messages(FACTORY_START_SETUP_TEXT.readOnly)}
          </p>
          {openSettings}
        </section>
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
    const proposals = factoryFieldProposals(discovery, "verifyCommand");
    const saveAndDeliver = (kind: FactoryDeliveryKind) => {
      if (save._tag !== "Save") return undefined;
      setRanHere(true);
      return run(async () => (await setupStart(target, save.fix, kind))?.message ?? null);
    };
    return (
      <section className="space-y-3 border-t pt-4">
        {heading}
        <p className="text-muted-foreground text-xs">
          {messages(FACTORY_START_TEXT.body)} {sentence === null ? null : messages(sentence)}
        </p>
        {missing.verifyCommand ? (
          <CommandEditor
            name="verifyCommand"
            title={messages(FACTORY_START_SETUP_TEXT.verifyTitle)}
            description={messages(FACTORY_START_SETUP_TEXT.verifyDescription)}
            command={draft.verifyCommand}
            errors={save._tag === "Invalid" ? save.errors : {}}
            disabled={disabled}
            proposals={proposals}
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
            disabled={disabled}
            onDraft={setEdited}
          />
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          {parent ? (
            <Button
              variant="outline"
              size="sm"
              disabled={disabled || save._tag !== "Save"}
              onClick={() => void saveAndDeliver("parent")}
            >
              {messages(FACTORY_START_SETUP_TEXT.saveParent)}
            </Button>
          ) : null}
          <Button
            size="sm"
            disabled={disabled || save._tag !== "Save"}
            onClick={() => void saveAndDeliver("single")}
          >
            <FactoryIcon />
            {messages(FACTORY_START_SETUP_TEXT.save)}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-2 border-t pt-4">
      {heading}
      {refused !== null ? (
        // The server refused although these settings look complete: its words, and where to fix it.
        <div className="space-y-2">
          {ranHere ? null : <p className="text-warning-foreground text-xs">{refused}</p>}
          {openSettings}
        </div>
      ) : null}
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-muted-foreground text-xs">
          {messages(FACTORY_START_TEXT.body)}
        </p>
        <Button size="sm" disabled={disabled} onClick={() => void runStart()}>
          <FactoryIcon />
          <T>Deliver</T>
        </Button>
      </div>
      {parent ? (
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-muted-foreground text-xs">
            {messages(FACTORY_START_TEXT.parent)}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => void runStart("parent")}
          >
            <FactoryIcon />
            <T>Deliver as parent</T>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
