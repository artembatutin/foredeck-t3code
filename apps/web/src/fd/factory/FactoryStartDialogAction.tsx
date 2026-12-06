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
import {
  type EnvironmentId,
  type ProjectId,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts";
import type { FactoryCommandDiscovery } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { T, useGT, useMessages } from "gt-react";
import { FactoryIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Spinner } from "../../components/ui/spinner";
import { useProjects, useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenProjectSettings } from "../work-management";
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
 * Factory's path in the Work start dialog: Deliver, as parent where the checkbox asks and it plans. A
 * missing verify command or author model gets its fields here with "Save and deliver", or a settings
 * link without the grant; after a server refusal for that it reads the settings again and, where they
 * still look complete, shows the server's words. Work's route passes it in.
 */
export function FactoryStartDialogAction({
  environmentId,
  projectId,
  item,
  disabled,
  run,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: { readonly ref: WorkItemRef };
  readonly disabled: boolean;
  readonly run: (action: () => Promise<string | null>) => Promise<void>;
  readonly children: (
    path: { readonly fields: ReactNode; readonly primary: ReactNode } | null,
  ) => ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const openProjectSettings = useOpenProjectSettings();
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
  const [asParent, setAsParent] = useState(false);
  // The dialog holds every control while a start runs; only the pressed button says so.
  const [starting, setStarting] = useState(false);
  const runStart = async (action: () => Promise<string | null>) => {
    setRanHere(true);
    setStarting(true);
    await run(action);
    setStarting(false);
  };
  const startingLabel = (
    <>
      <Spinner />
      {gt({ context: "a start is in progress" })`Starting…`}
    </>
  );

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

  if (!deliverable) return children(null);
  const parent = factoryParentDeliverable(input);
  const kind: FactoryDeliveryKind = parent && asParent ? "parent" : "single";
  const body = messages(FACTORY_START_TEXT.body);
  const parentChoice = parent ? (
    <label className="flex items-start gap-2 text-sm">
      <Checkbox
        className="mt-0.5"
        disabled={disabled}
        checked={asParent}
        onCheckedChange={(checked) => setAsParent(checked)}
      />
      <span className="space-y-0.5">
        <span className="block">
          <T>Plan child items first (deliver as parent)</T>
        </span>
        <span className="block text-muted-foreground text-xs">
          {messages(FACTORY_START_TEXT.parent)}
        </span>
      </span>
    </label>
  ) : null;
  const openSettings =
    project === undefined ? null : (
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => openProjectSettings(project, "factory")}
      >
        {messages(FACTORY_START_SETUP_TEXT.openSettings)}
      </Button>
    );

  if (settings !== null && factoryStartSetupNeeded(missing)) {
    const sentence = factoryStartSetupText(missing);
    if (!writePermitted) {
      return children({
        fields: (
          <div className="space-y-2">
            <p className="text-muted-foreground text-xs">{body}</p>
            <p className="text-muted-foreground text-xs">
              {sentence === null ? null : messages(sentence)}{" "}
              {messages(FACTORY_START_SETUP_TEXT.readOnly)}
            </p>
            {openSettings}
          </div>
        ),
        primary: null,
      });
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
    const saveAndDeliver = () => {
      if (save._tag !== "Save") return undefined;
      return runStart(async () => (await setupStart(target, save.fix, kind))?.message ?? null);
    };
    return children({
      fields: (
        <div className="space-y-3">
          <p className="text-muted-foreground text-xs">
            {body} {sentence === null ? null : messages(sentence)}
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
              onRestoreCustom={() =>
                editVerify(restoreFactoryCustomCommand(draft, "verifyCommand"))
              }
            />
          ) : null}
          {missing.model ? (
            <RoleEditor
              role="author"
              label={gt({ context: "Factory agent role" })`Author`}
              draft={draft}
              providers={providers}
              disabled={disabled}
              onDraft={setEdited}
            />
          ) : null}
          {parentChoice}
        </div>
      ),
      primary: (
        <Button
          size="sm"
          disabled={disabled || save._tag !== "Save"}
          onClick={() => void saveAndDeliver()}
        >
          {starting ? (
            startingLabel
          ) : (
            <>
              <FactoryIcon />
              {messages(FACTORY_START_SETUP_TEXT.save)}
            </>
          )}
        </Button>
      ),
    });
  }

  return children({
    fields: (
      <div className="space-y-3">
        <p className="text-muted-foreground text-xs">{body}</p>
        {refused !== null ? (
          // The server refused although these settings look complete: its words, and where to fix it.
          <div className="space-y-2">
            {ranHere ? null : <p className="text-warning-foreground text-xs">{refused}</p>}
            {openSettings}
          </div>
        ) : null}
        {parentChoice}
      </div>
    ),
    primary: (
      <Button
        size="sm"
        disabled={disabled}
        onClick={() => void runStart(async () => (await start(target, kind))?.message ?? null)}
      >
        {starting ? (
          startingLabel
        ) : (
          <>
            <FactoryIcon />
            <T>Deliver</T>
          </>
        )}
      </Button>
    ),
  });
}
