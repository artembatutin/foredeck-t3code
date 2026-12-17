import { useAtomValue } from "@effect/atom-react";
import {
  chooseFactoryRoleModel,
  factoryBlockedOnVerifyText,
  type FactoryCommandDraft,
  factoryCommandFromLine,
  factoryCommandLine,
  type FactoryCommandName,
  factoryCommandToCheck,
  type FactoryLimitName,
  type FactoryRoleName,
  factoryRoleOptionControls,
  type FactorySettingsDraft,
  type FactorySettingsErrors,
  factorySettingsDraft,
  factorySettingsDraftAdvanced,
  factorySettingsDraftChangeKeys,
  factorySettingsDraftChanges,
  factorySettingsDraftEdited,
  factorySettingsSaveReach,
  factoryScheduledStartNotice,
  factoryStartingScheduledTasks,
  rebaseFactorySettingsDraft,
  setFactoryRoleOption,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  type FactoryCommandDiscovery,
  type FactoryCommandProposal,
  type FactoryCommandValidation,
  type FactoryProjectSettings,
  factoryMainCheckCommand,
} from "@t3tools/contracts/fd/factory";
import type { ServerConfig } from "@t3tools/contracts";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useLocale, useMessages, Var, type Msg } from "gt-react";
import { useEffect, useId, useState } from "react";

import { scheduleLabel } from "../../components/settings/scheduledTasksSettings.logic";
import { scrollToSettingsTarget, SettingsSection } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useClientSettings } from "../../hooks/useSettings";
import { filesystemEnvironment } from "../../state/filesystem";
import { cn } from "../../lib/utils";
import { useServerConfigs } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { FdFold } from "../list-rows";
import { FdFailure, FdInlineError, FdNotice, FdSectionLoading } from "../states";
import { BRANCHES_ID, BRANCHES_LABEL, BranchesEditor } from "./BranchesEditor";
import { DELIVERY_END_ID, DELIVERY_END_LABEL, DeliveryEndEditor } from "./DeliveryEndEditor";
import { CheckMainNow } from "./CheckMainNow";
import { factoryErrorText } from "./deliver";
import { FactorySettingsHeading } from "./FactorySettingsHeading";
import { useClearFactorySetupRefusal } from "./hooks";
import { keepFactorySettingsDraft, takeFactorySettingsDraft } from "./keptSettingsDraft";
import { PIPELINE_LABEL, PipelineEditor } from "./PipelineEditor";
import {
  type FactorySettingsAccess,
  type FactorySettingsForm,
  type FactorySettingsTarget,
  factoryDiscoveryNote,
  factoryFieldProposals,
  factoryMainCheckOnHold,
  factoryMainCheckPlaceholder,
  factoryMainCheckText,
  factoryProjectProviders,
  factoryRoleChoice,
  factoryRoleDescriptors,
  factoryRoleDroppedOptionsText,
  factorySettingsMode,
  factorySettingsSave,
  factorySetupHelp,
  factorySetupPlaceholder,
  factoryVerifyHelp,
} from "./settingsSection";
import { factoryEnvironment } from "./state";

const ROLES: ReadonlyArray<{ readonly role: FactoryRoleName; readonly label: string | Msg }> = [
  { role: "author", label: msg({ context: "Factory agent role" })`Author` },
  { role: "reviewer", label: msg({ context: "Factory agent role" })`Reviewer` },
];

const COMMAND_HEADINGS = {
  verifyCommand: "factory-verify",
  setupCommand: "factory-setup",
  mainCheckCommand: "factory-main-check",
} as const;

interface LimitField {
  readonly limit: FactoryLimitName;
  readonly label: string;
  /** What an empty field means; absent where it must hold a number. */
  readonly placeholder?: string;
}

const LIMITS: ReadonlyArray<LimitField> = [
  { limit: "maxActiveDeliveries", label: msg("Deliveries at once"), placeholder: msg("No limit") },
  { limit: "maxFixRounds", label: msg("Fix rounds") },
  { limit: "maxReviewRounds", label: msg("Review rounds") },
];

const VERIFY_TIMEOUT: LimitField = {
  limit: "verifyTimeoutMinutes",
  label: msg("Verify timeout (minutes)"),
};

const ADVANCED_ID = "factory-advanced";
const ADVANCED_LABEL = msg({ context: "Factory settings block" })`Advanced`;

/** The fields under Advanced that can hold an error, which opens it. */
const ADVANCED_ERROR_FIELDS = ["limits.verifyTimeoutMinutes", "highRiskEffort"] as const;

const COMMANDS_ID = "factory-commands";
const COMMANDS_LABEL = msg({ context: "Factory settings block" })`Commands`;
const MODELS_LABEL = msg({ context: "Factory settings block" })`Role models`;
const LIMITS_LABEL = msg("Limits");

/** Each link reads as the heading it jumps to: both render the same label. */
const SECTION_LINKS: ReadonlyArray<{
  readonly id: string;
  readonly label: string | Msg;
  /** Shown only when the server serves the pipeline. */
  readonly pipeline?: true;
  /** Shown only when the server cleans up after a delivery. */
  readonly cleanup?: true;
}> = [
  { id: COMMANDS_ID, label: COMMANDS_LABEL },
  { id: "factory-models", label: MODELS_LABEL },
  { id: "factory-pipeline", label: PIPELINE_LABEL, pipeline: true },
  { id: BRANCHES_ID, label: BRANCHES_LABEL },
  { id: DELIVERY_END_ID, label: DELIVERY_END_LABEL, cleanup: true },
  { id: "factory-limits", label: LIMITS_LABEL },
  { id: ADVANCED_ID, label: ADVANCED_LABEL },
];

const SEVERITIES = [
  {
    severity: "high",
    label: msg({ context: "review finding severity" })`High`,
    blocks: msg("high blocks review"),
  },
  {
    severity: "medium",
    label: msg({ context: "review finding severity" })`Medium`,
    blocks: msg("medium blocks review"),
  },
  {
    severity: "low",
    label: msg({ context: "review finding severity" })`Low`,
    blocks: msg("low blocks review"),
  },
] as const;

/**
 * Factory settings of one project member on its owning environment: verify and setup commands,
 * role models and their options, the pipeline, limits and review policy, all defaults for future
 * deliveries. Renders nothing on a server without Factory, and shows the values read-only without
 * a live connection holding settings:write.
 */
export function FactorySettings({
  project,
  environmentLabel,
}: {
  project: EnvironmentProject;
  environmentLabel: string;
}) {
  const gt = useGT();
  const target: FactorySettingsTarget = {
    environmentId: project.environmentId,
    projectId: project.id,
  };
  const providers = factoryProjectProviders(
    useAtomValue(providersIgnoringCheckedAtAtom(target.environmentId)),
    useServerConfigs().get(target.environmentId)?.settings,
    target.projectId,
  );
  const connectedIds = useConnectedEnvironmentIds();
  const access: FactorySettingsAccess = {
    supported: useAtomValue(factoryEnvironment.supported(target.environmentId)),
    connected: connectedIds.some((id) => id === target.environmentId),
    writePermitted: useAtomValue(
      factoryEnvironment.setSettings.permissionAtom(target.environmentId),
    ),
  };
  if (factorySettingsMode(access) === "hidden") return null;
  return (
    <SettingsSection
      id="factory"
      title={
        connectedIds.length > 1
          ? gt`Factory · ${{ environment: environmentLabel }}`
          : gt({ context: "settings section title" })`Factory`
      }
    >
      {/* A draft belongs to one destination; another one starts from its own settings. */}
      <SettingsEditor
        key={JSON.stringify([target.environmentId, target.projectId])}
        target={target}
        workspaceRoot={project.workspaceRoot}
        access={access}
        providers={providers}
      />
    </SettingsSection>
  );
}

/** One line when the server's build lacks Factory changes on the project's base branch. */
function BuildBehindNotice({ target }: { target: FactorySettingsTarget }) {
  const { environmentId, projectId } = target;
  const query = useEnvironmentQuery(
    factoryEnvironment.buildBehind({ environmentId, input: { projectId } }),
  );
  const count = query.data ?? 0;
  if (query.error !== null || count === 0) return null;
  return (
    <p className="text-warning-foreground text-xs">
      <T>
        This app is <Var>{count}</Var> Factory changes behind main. Reinstall to use them.
      </T>
    </p>
  );
}

/**
 * The project's last main check, or the one running, and Check main now, which starts the saved
 * main check. A server from before main checks fails the read, and shows nothing here; one from
 * before the running read shows none running.
 */
function MainCheckStatus({
  target,
  saved,
}: {
  target: FactorySettingsTarget;
  saved: Pick<FactoryProjectSettings, "mainCheckCommand" | "verifyCommand">;
}) {
  const { environmentId, projectId } = target;
  const query = useEnvironmentQuery(
    factoryEnvironment.mainCheck({ environmentId, input: { projectId } }),
  );
  const runningQuery = useEnvironmentQuery(
    factoryEnvironment.mainCheckRunning({ environmentId, input: { projectId } }),
  );
  const messages = useMessages();
  if (query.error !== null) return null;
  const last = query.data ?? null;
  const running = runningQuery.error === null ? (runningQuery.data ?? null) : null;
  const held = running === null && factoryMainCheckOnHold(saved, last);
  return (
    <CheckMainNow
      environmentId={environmentId}
      projectId={projectId}
      running={running !== null}
      noCommand={factoryMainCheckCommand(saved) === null}
      className="text-xs"
    >
      <p
        className={cn("min-w-0 flex-1", held ? "text-warning-foreground" : "text-muted-foreground")}
      >
        {factoryMainCheckText(
          last,
          (at) => formatRelativeTimeLabel(at, undefined, messages),
          held,
          messages,
          running,
        )}
      </p>
    </CheckMainNow>
  );
}

function SettingsEditor({
  target,
  workspaceRoot,
  access,
  providers,
}: {
  target: FactorySettingsTarget;
  workspaceRoot: string;
  access: FactorySettingsAccess;
  providers: ServerConfig["providers"];
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const query = useEnvironmentQuery(
    factoryEnvironment.settings({
      environmentId: target.environmentId,
      input: { projectId: target.projectId },
    }),
  );
  // The item section's query, read for the deliveries a verify command change reaches on Resume.
  const deliveries = useEnvironmentQuery(
    factoryEnvironment.deliveries({
      environmentId: target.environmentId,
      input: { projectId: target.projectId },
    }),
  ).data?.deliveries;
  const save = useAtomCommand(factoryEnvironment.setSettings);
  const clearSetupRefusal = useClearFactorySetupRefusal();
  // A read as the form opens, which the form reports itself rather than as a failed action.
  const discover = useAtomCommand(factoryEnvironment.discoverCommands, { reportFailure: false });
  const commandSetupPermitted = useAtomValue(
    factoryEnvironment.discoverCommands.permissionAtom(target.environmentId),
  );
  const pipelineServed = useAtomValue(factoryEnvironment.pipeline(target.environmentId));
  const cleanupServed =
    useServerConfigs().get(target.environmentId)?.environment.capabilities.branchHygiene === true;
  const [discovery, setDiscovery] = useState<FactoryCommandDiscovery | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const commandSetup = commandSetupPermitted && factorySettingsMode(access) === "editable";
  const { environmentId, projectId } = target;
  const navigate = useNavigate();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const scheduledTasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  ).data;
  const scheduledStartNotice = factoryScheduledStartNotice(
    factoryStartingScheduledTasks(scheduledTasks?.tasks ?? [], projectId).map((task) => ({
      title: task.title,
      schedule: scheduleLabel(
        task.schedule,
        timestampFormat,
        scheduledTasks?.timeZone,
        task.nextRunAt,
        messages,
        locale,
      ),
    })),
    locale,
    messages,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the permission-guarded discovery RPC for the open target and drops a reply that lands after the target changes or the editor unmounts
  useEffect(() => {
    if (!commandSetup) return;
    let current = true;
    void discover({ environmentId, input: { projectId } }).then((result) => {
      if (!current) return;
      if (result._tag === "Failure") {
        setDiscoveryError(factoryErrorText(result.cause));
      } else {
        setDiscoveryError(null);
        setDiscovery(result.value);
      }
    });
    return () => {
      current = false;
    };
  }, [commandSetup, discover, environmentId, projectId]);
  // The project's repositories by path in its folder; a project of several orders their merges.
  const folders = useEnvironmentQuery(
    access.connected
      ? filesystemEnvironment.listFolders({ environmentId, input: { projectId } })
      : null,
  ).data;
  const repositories =
    folders === null || folders === undefined
      ? null
      : folders.folders.flatMap((folder) => {
          if (folder.state !== "git") return [];
          const relative = workspaceRelativeFilePath(folder.path, workspaceRoot);
          return relative === null ? [] : [relative === "." ? "" : relative];
        });
  const server = query.data;
  const startDraft = (settings: FactoryProjectSettings) => {
    const kept = takeFactorySettingsDraft(target);
    return kept === undefined
      ? factorySettingsDraft(settings)
      : rebaseFactorySettingsDraft(kept, settings);
  };
  // The server value the draft last followed: the change epoch refetches it after any client's
  // save, and an unedited draft then shows the new value.
  const [followed, setFollowed] = useState<FactoryProjectSettings | null>(server);
  const [draft, setDraft] = useState<FactorySettingsDraft | null>(
    server === null ? null : startDraft(server),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The owner's last open or close of Advanced; until then it follows the draft.
  const [advancedChoice, setAdvancedChoice] = useState<boolean | null>(null);
  const [advancedErrorShown, setAdvancedErrorShown] = useState(false);
  // The value this session last saved, with the names and reach of the draft that saved it.
  const [saved, setSaved] = useState<{
    readonly value: string;
    readonly names: ReadonlyArray<string>;
    readonly reach: ReturnType<typeof factorySettingsSaveReach>;
    readonly verifyCommand: boolean;
  } | null>(null);
  if (server !== followed) {
    setFollowed(server);
    if (server !== null) {
      setDraft(draft === null ? startDraft(server) : rebaseFactorySettingsDraft(draft, server));
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the draft into the session's kept drafts so an unsaved edit survives closing Settings
  useEffect(() => {
    if (draft !== null) keepFactorySettingsDraft({ environmentId, projectId }, draft);
  }, [draft, environmentId, projectId]);

  if (draft === null) {
    return (
      <div className="p-4">
        {query.error ? (
          <FdFailure message={query.error} onRetry={query.refresh} />
        ) : (
          <FdSectionLoading label={gt`Loading Factory settings…`} className="h-64" />
        )}
      </div>
    );
  }

  const editable = factorySettingsMode(access) === "editable";
  const form: FactorySettingsForm = { target, draft };
  const outcome = factorySettingsSave(target, access, form);
  const errors: FactorySettingsErrors = outcome._tag === "Invalid" ? outcome.errors : {};
  const edited = factorySettingsDraftEdited(draft);
  const disabled = !editable || pending;
  // "Saved" speaks for this session's last save only while the form still shows that value.
  if (saved !== null && (edited || JSON.stringify(draft.base) !== saved.value)) setSaved(null);
  const savedShown = saved !== null && !edited && !pending;
  const blockedOnVerify =
    savedShown && saved.verifyCommand ? factoryBlockedOnVerifyText(deliveries, messages) : null;
  const showsSaveState = edited || pending || error !== null || savedShown;
  const advancedError = ADVANCED_ERROR_FIELDS.some((field) => errors[field] !== undefined);
  // A new error under Advanced opens it again, even after the owner closed it.
  if (advancedError !== advancedErrorShown) {
    setAdvancedErrorShown(advancedError);
    if (advancedError) setAdvancedChoice(null);
  }
  const advancedOpen = advancedChoice ?? (advancedError || factorySettingsDraftAdvanced(draft));
  const limitField = ({ limit, label, placeholder }: LimitField) => (
    <label key={limit} className="space-y-1 text-xs">
      <span className="text-muted-foreground">{messages(label)}</span>
      <Input
        type="number"
        inputMode="numeric"
        size="sm"
        aria-label={messages(label)}
        aria-invalid={errors[`limits.${limit}`] !== undefined}
        disabled={disabled}
        placeholder={placeholder === undefined ? undefined : messages(placeholder)}
        value={draft.limits[limit]}
        onChange={(event) =>
          setDraft({ ...draft, limits: { ...draft.limits, [limit]: event.target.value } })
        }
      />
      {errors[`limits.${limit}`] ? (
        <span className="block text-destructive">{errors[`limits.${limit}`]}</span>
      ) : null}
    </label>
  );

  const submit = async () => {
    if (outcome._tag !== "Save") return;
    setPending(true);
    setError(null);
    setSaved(null);
    const result = await save(outcome.request);
    setPending(false);
    if (result._tag === "Failure") setError(factoryErrorText(result.cause));
    else {
      clearSetupRefusal(target.environmentId, target.projectId);
      setDraft(factorySettingsDraft(result.value));
      const keys = factorySettingsDraftChangeKeys(draft);
      setSaved({
        value: JSON.stringify(result.value),
        names: factorySettingsDraftChanges(draft, messages),
        reach: factorySettingsSaveReach(keys),
        verifyCommand: keys.includes("verifyCommand"),
      });
    }
  };

  const commandEditor = (
    name: FactoryCommandName,
    title: string,
    help?: string,
    placeholder?: string,
  ) => (
    <CommandEditor
      name={name}
      headingId={COMMAND_HEADINGS[name]}
      title={title}
      help={help}
      placeholder={placeholder}
      command={draft[name]}
      errors={errors}
      disabled={disabled}
      proposals={factoryFieldProposals(discovery, name)}
      commandSetup={commandSetup}
      target={target}
      onChange={(command) => setDraft({ ...draft, [name]: command })}
    />
  );
  const verifyEmpty =
    draft.verifyCommand.executable.length === 0 && draft.verifyCommand.args.length === 0;

  return (
    <div className="space-y-5 p-4">
      <nav
        aria-label={gt`Factory settings`}
        className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground text-xs"
      >
        {SECTION_LINKS.filter(
          (link) =>
            (pipelineServed || link.pipeline !== true) && (cleanupServed || link.cleanup !== true),
        ).map((link) => (
          <a
            key={link.id}
            href={`#${link.id}`}
            className="underline-offset-4 hover:text-foreground hover:underline"
            onClick={(event) => {
              event.preventDefault();
              if (link.id === ADVANCED_ID) setAdvancedChoice(true);
              scrollToSettingsTarget(link.id, { highlight: false });
            }}
          >
            {messages(link.label)}
          </a>
        ))}
      </nav>
      {query.error ? <FdFailure message={query.error} onRetry={query.refresh} /> : null}
      <BuildBehindNotice target={target} />
      <p className="text-muted-foreground text-xs">
        <T>
          These are defaults for future deliveries. A delivery you reviewed keeps what you reviewed.
          Any other delivery reads them again as it runs, except its round limits and pipeline.
        </T>
      </p>
      <div className="space-y-3">
        <FactorySettingsHeading id={COMMANDS_ID}>{messages(COMMANDS_LABEL)}</FactorySettingsHeading>
        {commandEditor(
          "verifyCommand",
          gt({ context: "Factory verify command" })`Verify`,
          verifyEmpty ? factoryVerifyHelp(discovery, messages) : undefined,
        )}
        {commandEditor(
          "setupCommand",
          gt({ context: "Factory setup command" })`Setup`,
          factorySetupHelp(discovery, messages),
          factorySetupPlaceholder(discovery, messages),
        )}
        {commandEditor(
          "mainCheckCommand",
          gt`Main check`,
          undefined,
          factoryMainCheckPlaceholder(draft.verifyCommand, messages),
        )}
        <CommandRule />
      </div>
      <MainCheckStatus target={target} saved={draft.base} />
      {discoveryError !== null ? (
        <FdInlineError>{discoveryError}</FdInlineError>
      ) : factoryDiscoveryNote(discovery, messages) !== undefined ? (
        <p className="text-muted-foreground text-xs">{factoryDiscoveryNote(discovery, messages)}</p>
      ) : null}
      <div className="space-y-2">
        <FactorySettingsHeading id="factory-models">
          {messages(MODELS_LABEL)}
        </FactorySettingsHeading>
        <p className="text-muted-foreground text-xs">
          <T>
            Models from this environment's providers. Default uses the project's model; the
            reviewer's default is the author's. Each model's options are under Advanced.
          </T>
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          {ROLES.map(({ role, label }) => (
            <RoleModelEditor
              key={role}
              role={role}
              label={messages(label)}
              draft={draft}
              providers={providers}
              disabled={disabled}
              onDraft={setDraft}
            />
          ))}
        </div>
      </div>
      {pipelineServed ? (
        <PipelineEditor
          draft={draft}
          errors={errors}
          providers={providers}
          disabled={disabled}
          scheduledStartNotice={scheduledStartNotice}
          onOpenScheduledTasks={() =>
            void navigate({ to: "/settings/scheduled-tasks", search: { environmentId } })
          }
          onDraft={setDraft}
          repositories={repositories}
        />
      ) : null}
      <BranchesEditor draft={draft} errors={errors} disabled={disabled} onDraft={setDraft} />
      {cleanupServed ? (
        <DeliveryEndEditor draft={draft} errors={errors} disabled={disabled} onDraft={setDraft} />
      ) : null}
      <div className="space-y-2">
        <FactorySettingsHeading id="factory-limits">
          {messages(LIMITS_LABEL)}
        </FactorySettingsHeading>
        <div className="grid gap-2 sm:grid-cols-3">{LIMITS.map(limitField)}</div>
        <p className="text-muted-foreground text-xs">
          <T>A delivery keeps the round limits it started with.</T>{" "}
          <T>
            While the project has Deliveries at once in progress, no automatic or scheduled start
            begins a next item. A delivery you start yourself is never limited.
          </T>{" "}
          <T>A blocked delivery does not count.</T>
        </p>
      </div>
      <FdFold
        id={ADVANCED_ID}
        summary={messages(ADVANCED_LABEL)}
        open={advancedOpen}
        onOpenChange={setAdvancedChoice}
      >
        <div className="mt-3 space-y-5">
          <div className="space-y-2">
            <p className="text-muted-foreground text-xs">
              <T>
                The options each role's model describes appear here. An option is a request: the
                provider decides what it runs and how it bills.
              </T>
            </p>
            <div className="grid gap-4 sm:grid-cols-3">
              {ROLES.map(({ role, label }) => (
                <RoleOptionsEditor
                  key={role}
                  titled
                  role={role}
                  label={messages(label)}
                  draft={draft}
                  providers={providers}
                  disabled={disabled}
                  onDraft={setDraft}
                />
              ))}
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">{limitField(VERIFY_TIMEOUT)}</div>
          <fieldset className="space-y-2" disabled={disabled}>
            <legend className="font-medium text-sm">
              <T>Blocking severities</T>
            </legend>
            <p className="text-muted-foreground text-xs">
              <T>Findings at these severities require a fix even when the review verdict passes.</T>
            </p>
            <div className="flex gap-4">
              {SEVERITIES.map(({ severity, label, blocks }) => (
                <label key={severity} className="flex items-center gap-2 text-xs">
                  <Checkbox
                    aria-label={messages(blocks)}
                    disabled={disabled}
                    checked={draft.blockingSeverities.includes(severity)}
                    onCheckedChange={(checked) =>
                      setDraft({
                        ...draft,
                        blockingSeverities: checked
                          ? [...draft.blockingSeverities, severity]
                          : draft.blockingSeverities.filter((value) => value !== severity),
                      })
                    }
                  />
                  {messages(label)}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="block space-y-1 text-xs">
            <span className="text-muted-foreground">
              <T>High-risk effort</T>
            </span>
            <Input
              size="sm"
              aria-label={gt`High-risk effort`}
              aria-invalid={errors.highRiskEffort !== undefined}
              disabled={disabled}
              value={draft.highRiskEffort}
              onChange={(event) => setDraft({ ...draft, highRiskEffort: event.target.value })}
            />
            <span className="block text-muted-foreground">
              <T>
                Used for high-risk tasks and later rounds when the model offers it; never lowers
                effort.
              </T>
            </span>
            {errors.highRiskEffort ? (
              <span className="block text-destructive">{errors.highRiskEffort}</span>
            ) : null}
          </label>
        </div>
      </FdFold>
      {editable ? (
        <div
          className={cn(
            "space-y-2",
            showsSaveState &&
              "sticky bottom-0 z-10 -mx-4 border-t border-border bg-background px-4 py-3",
          )}
        >
          {error ? <FdInlineError>{error}</FdInlineError> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={pending || outcome._tag !== "Save"}
              onClick={() => void submit()}
            >
              {pending ? gt`Saving…` : gt`Save`}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={pending || !edited || server === null}
              onClick={() => {
                if (server !== null) setDraft(factorySettingsDraft(server));
                setError(null);
              }}
            >
              <T>Discard</T>
            </Button>
            {edited ? (
              <span role="status" className="min-w-0 text-muted-foreground text-xs">
                {gt`Unsaved: ${{
                  settings: new Intl.ListFormat(locale).format(
                    factorySettingsDraftChanges(draft, messages),
                  ),
                }}`}
              </span>
            ) : null}
            {savedShown ? (
              <span role="status" className="min-w-0 text-muted-foreground text-xs">
                {gt`Saved: ${{ settings: new Intl.ListFormat(locale).format(saved.names) }}.`}{" "}
                {saved.reach === "new" ? (
                  <T>
                    New deliveries use these. A delivery already running keeps the pipeline and
                    round limits it started with.
                  </T>
                ) : saved.reach === "running" ? (
                  <T>Deliveries use these from their next step, running ones included.</T>
                ) : (
                  <T>
                    Running deliveries use the rest from their next step and keep the pipeline and
                    round limits they started with.
                  </T>
                )}
                {blockedOnVerify === null ? null : <> {blockedOnVerify}</>}
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <FdNotice>
          <T>Changing Factory settings needs a live connection with the settings permission.</T>
        </FdNotice>
      )}
    </div>
  );
}

interface RoleEditorProps {
  role: FactoryRoleName;
  label: string;
  draft: FactorySettingsDraft;
  providers: ServerConfig["providers"];
  disabled: boolean;
  onDraft: (draft: FactorySettingsDraft) => void;
}

/** One role's model and the options that model describes. */
export function RoleEditor(props: RoleEditorProps) {
  return (
    <div className="space-y-2">
      <RoleModelEditor {...props} />
      <RoleOptionsEditor {...props} />
    </div>
  );
}

/**
 * One role's model. A change applies at once, keeping the options the new model offers, and names
 * any it dropped.
 */
function RoleModelEditor({ role, label, draft, providers, disabled, onDraft }: RoleEditorProps) {
  const gt = useGT();
  const messages = useMessages();
  const stored = draft.roles[role];
  const choice = factoryRoleChoice(providers, stored, messages);
  const selected = choice.options.find((option) => option.value === choice.value);
  const dropped = factoryRoleDroppedOptionsText(providers, draft, role, messages);
  return (
    <div className="space-y-2">
      <label className="block space-y-1 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <Select
          value={choice.value}
          disabled={disabled}
          onValueChange={(value) => {
            const option = choice.options.find((entry) => entry.value === value);
            if (option === undefined) return;
            onDraft(
              chooseFactoryRoleModel(
                draft,
                role,
                option.selection,
                factoryRoleDescriptors(providers, option.selection),
              ),
            );
          }}
        >
          <SelectTrigger aria-label={gt`${{ role: label }} model`} size="sm">
            <SelectValue>
              {selected?.label ?? gt({ context: "default model choice" })`Default`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {choice.options.map((option) => (
              <SelectItem key={option.value} value={option.value} disabled={option.unavailable}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {selected?.unavailable ? (
          <span className="block text-warning-foreground">
            <T>This environment no longer offers that model; it stays saved until you change it.</T>
          </span>
        ) : null}
        {dropped !== undefined ? (
          <span className="block text-muted-foreground">{dropped}</span>
        ) : null}
      </label>
    </div>
  );
}

/**
 * The options one role's model describes. A value the model does not offer stays listed and
 * flagged until the owner changes it. Renders nothing for a model without options.
 */
function RoleOptionsEditor({
  role,
  label,
  draft,
  providers,
  disabled,
  onDraft,
  titled = false,
}: RoleEditorProps & { titled?: boolean }) {
  const gt = useGT();
  const messages = useMessages();
  const stored = draft.roles[role];
  const controls = factoryRoleOptionControls(
    stored,
    factoryRoleDescriptors(providers, stored),
    messages,
  );
  if (controls.length === 0) return null;
  return (
    <div className="space-y-2">
      {titled ? <p className="font-medium text-xs">{label}</p> : null}
      {controls.map((control) => (
        <label key={control.id} className="block space-y-1 text-xs">
          <span className="text-muted-foreground">{control.label}</span>
          <Select
            value={control.value}
            disabled={disabled}
            onValueChange={(value) => {
              const next = control.choices.find((entry) => entry.value === value);
              if (next !== undefined) {
                onDraft(setFactoryRoleOption(draft, role, control.id, next.selection));
              }
            }}
          >
            <SelectTrigger
              aria-label={gt`${{ role: label }} ${{ option: control.label }}`}
              size="sm"
            >
              <SelectValue>
                {control.choices.find((entry) => entry.value === control.value)?.label}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {control.choices.map((entry) => (
                <SelectItem key={entry.value} value={entry.value}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {control.description !== undefined ? (
            <span className="block text-muted-foreground">{control.description}</span>
          ) : null}
          {control.unsupported ? (
            <span className="block text-warning-foreground">
              <T>
                This model does not offer that value. It stays saved until you change it, and a
                reviewed delivery will not start with it.
              </T>
            </span>
          ) : null}
        </label>
      ))}
    </div>
  );
}

/** How every command field reads its line; shown once under the fields it applies to. */
export function CommandRule() {
  return (
    <p className="text-muted-foreground text-xs">
      <T>
        One program and its arguments. Pipes, &&, variables and wildcards are not run; put several
        steps in a script.
      </T>
    </p>
  );
}

/**
 * A command row: its label, one line typed as in a terminal that splits into the executable and
 * arguments it saves (nothing runs through a shell), suggesting what the project's checkout offers,
 * and Check, which asks the server what it would resolve. Clearing the line removes the command.
 */
export function CommandEditor({
  name,
  headingId,
  title,
  help,
  placeholder,
  command,
  errors,
  disabled,
  proposals,
  commandSetup,
  target,
  onChange,
}: {
  name: FactoryCommandName;
  /** Where Settings links to this command; absent outside Settings. */
  headingId?: (typeof COMMAND_HEADINGS)[FactoryCommandName];
  title: string;
  help?: string | undefined;
  /** What an empty field shows; an example command when absent. */
  placeholder?: string | undefined;
  command: FactoryCommandDraft;
  errors: FactorySettingsErrors;
  disabled: boolean;
  proposals: ReadonlyArray<FactoryCommandProposal>;
  commandSetup: boolean;
  target: FactorySettingsTarget;
  onChange: (command: FactoryCommandDraft) => void;
}) {
  const gt = useGT();
  const listId = useId();
  const validate = useAtomCommand(factoryEnvironment.validateCommand, { reportFailure: false });
  // What the last check said, with what it checked: an edit makes it say nothing of this command.
  const [check, setCheck] = useState<{
    readonly key: string;
    readonly text: string;
    readonly status: FactoryCommandValidation["status"] | "failed";
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const executableError = errors[`${name}.executable`];
  const argsError = errors[`${name}.args`];
  // The typed text is kept so a trailing space or half-typed quote survives; a command that no
  // longer splits from it (Discard, another client's save) rewrites it.
  const [line, setLine] = useState(() => factoryCommandLine(command));
  const typed = factoryCommandFromLine(line);
  if (
    typed.executable !== command.executable ||
    typed.args.length !== command.args.length ||
    typed.args.some((arg, at) => arg !== command.args[at])
  ) {
    setLine(factoryCommandLine(command));
  }
  const toCheck = factoryCommandToCheck(command, name);
  const checkKey = JSON.stringify(command);
  const shownCheck = check?.key === checkKey ? check : null;
  const suggestions = [
    ...new Set(proposals.map((proposal) => factoryCommandLine(proposal.command))),
  ];
  const runCheck = async () => {
    if (toCheck === null) return;
    setChecking(true);
    const result = await validate({
      environmentId: target.environmentId,
      input: { projectId: target.projectId, command: toCheck },
    });
    setChecking(false);
    setCheck(
      result._tag === "Failure"
        ? { key: checkKey, status: "failed", text: factoryErrorText(result.cause) }
        : { key: checkKey, status: result.value.status, text: result.value.message },
    );
  };
  const below = "text-xs sm:ps-31";
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap">
        <div className="w-full sm:w-28 sm:shrink-0">
          {headingId === undefined ? (
            <h4 className="font-medium text-sm">{title}</h4>
          ) : (
            <FactorySettingsHeading id={headingId}>{title}</FactorySettingsHeading>
          )}
        </div>
        <Input
          size="sm"
          font="mono"
          className="min-w-0 flex-1"
          aria-label={title}
          aria-invalid={executableError !== undefined || argsError !== undefined}
          placeholder={placeholder ?? gt`For example ${{ example: "npm run test" }}`}
          list={suggestions.length > 0 ? listId : undefined}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={line}
          onChange={(event) => {
            setLine(event.target.value);
            onChange(factoryCommandFromLine(event.target.value));
          }}
        />
        {suggestions.length > 0 ? (
          <datalist id={listId}>
            {suggestions.map((suggestion) => (
              <option key={suggestion} value={suggestion} />
            ))}
          </datalist>
        ) : null}
        {commandSetup ? (
          <Button
            size="xs"
            variant="outline"
            disabled={disabled || checking || toCheck === null}
            onClick={() => void runCheck()}
          >
            {checking
              ? gt`Checking…`
              : gt({ context: "checks a command without running it" })`Check`}
          </Button>
        ) : null}
      </div>
      {help !== undefined ? <p className={cn(below, "text-muted-foreground")}>{help}</p> : null}
      {executableError ? (
        <p className={cn(below, "text-destructive")}>{executableError}</p>
      ) : command.executable.length === 0 && command.args.length > 0 ? (
        <p className={cn(below, "text-muted-foreground")}>
          <T>Without an executable, saving removes this command and its arguments.</T>
        </p>
      ) : null}
      {argsError ? <p className={cn(below, "text-destructive")}>{argsError}</p> : null}
      {shownCheck !== null ? (
        <p
          className={cn(
            below,
            shownCheck.status === "found" ? "text-muted-foreground" : "text-destructive",
          )}
        >
          {shownCheck.text}
        </p>
      ) : null}
    </div>
  );
}
