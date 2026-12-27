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
  factorySettingsDraftChangeKeys,
  factorySettingsDraftChanges,
  factorySettingsDraftEdited,
  factorySettingsSaveReach,
  factoryScheduledStartNotice,
  factoryStartingScheduledTasks,
  rebaseFactorySettingsDraft,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  type FactoryCommandDiscovery,
  type FactoryCommandProposal,
  type FactoryCommandValidation,
  type FactoryProjectSettings,
  factoryMainCheckCommand,
  isFactoryEffortOptionId,
} from "@t3tools/contracts/fd/factory";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerConfig } from "@t3tools/contracts/server";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useLocale, useMessages, Var } from "gt-react";
import { type ReactNode, useEffect, useId, useState } from "react";

import { scheduleLabel } from "../../components/settings/scheduledTasksSettings.logic";
import {
  SettingResetButton,
  SettingsRow,
  SettingsSection,
  useSettingsSearchTarget,
} from "../../components/settings/settingsLayout";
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
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { SettingHelp } from "../setting-help";
import { SettingsModelPicker, useProjectDefaultModel } from "../settings-model-picker";
import { FdFailure, FdInlineError, FdNotice, FdSectionLoading } from "../states";
import { BranchesEditor } from "./BranchesEditor";
import { DeliveryEndEditor } from "./DeliveryEndEditor";
import { CheckMainNow } from "./CheckMainNow";
import { factoryErrorText } from "./deliver";
import { useClearFactorySetupRefusal } from "./hooks";
import { keepFactorySettingsDraft, takeFactorySettingsDraft } from "./keptSettingsDraft";
import { PipelineEditor } from "./PipelineEditor";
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
  factoryRoleDescriptors,
  factoryRoleDroppedOptionsText,
  factorySettingsMode,
  factorySettingsSave,
  factorySetupHelp,
  factorySetupPlaceholder,
  factoryVerifyHelp,
} from "./settingsSection";
import { factoryEnvironment } from "./state";

const COMMAND_ROWS = {
  verifyCommand: "factory-verify",
  setupCommand: "factory-setup",
  mainCheckCommand: "factory-main-check",
} as const;

interface LimitField {
  readonly limit: FactoryLimitName;
  readonly label: string;
  readonly help: string;
  /** What an empty field means; absent where it must hold a number. */
  readonly placeholder?: string;
}

const LIMITS: ReadonlyArray<LimitField> = [
  {
    limit: "maxActiveDeliveries",
    label: msg("Deliveries at once"),
    help: msg(
      "While this many are in progress, no automatic or scheduled start begins another. Blocked deliveries do not count, and one you start yourself is never limited.",
    ),
    placeholder: msg("No limit"),
  },
  {
    limit: "maxFixRounds",
    label: msg("Fix rounds"),
    help: msg(
      "How often the author may fix a failed verify before the delivery blocks. A delivery keeps the limit it started with.",
    ),
  },
  {
    limit: "maxReviewRounds",
    label: msg("Review rounds"),
    help: msg(
      "How often reviewers may send a change back before the delivery blocks. A delivery keeps the limit it started with.",
    ),
  },
  {
    limit: "verifyTimeoutMinutes",
    label: msg("Verify timeout (minutes)"),
    help: msg("How long the verify command and a main check may run."),
  },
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
  const targetRef = useSettingsSearchTarget<HTMLElement>("factory");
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
    <section
      id="factory"
      ref={targetRef}
      tabIndex={-1}
      aria-label={
        connectedIds.length > 1
          ? gt`Factory · ${{ environment: environmentLabel }}`
          : gt({ context: "settings section title" })`Factory`
      }
      className="flex flex-col gap-8 outline-none"
    >
      {/* A draft belongs to one destination; another one starts from its own settings. */}
      <SettingsEditor
        key={JSON.stringify([target.environmentId, target.projectId])}
        target={target}
        workspaceRoot={project.workspaceRoot}
        access={access}
        providers={providers}
        {...(connectedIds.length > 1 ? { environmentLabel } : {})}
      />
    </section>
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
          (at) => formatRelativeTimeLabel(at, messages),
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
  environmentLabel,
}: {
  target: FactorySettingsTarget;
  workspaceRoot: string;
  access: FactorySettingsAccess;
  providers: ServerConfig["providers"];
  /** Named once several environments are connected. */
  environmentLabel?: string;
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
  const projectDefaultModel = useProjectDefaultModel(environmentId, projectId);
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
      <div>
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
  const limitRow = ({ limit, label, help, placeholder }: LimitField) => (
    <SettingsRow
      key={limit}
      title={messages(label)}
      description={messages(help)}
      status={fieldError(errors[`limits.${limit}`])}
      control={
        <Input
          type="number"
          inputMode="numeric"
          size="sm"
          className="w-full sm:w-24"
          aria-label={messages(label)}
          aria-invalid={errors[`limits.${limit}`] !== undefined}
          disabled={disabled}
          placeholder={placeholder === undefined ? undefined : messages(placeholder)}
          value={draft.limits[limit]}
          onChange={(event) =>
            setDraft({ ...draft, limits: { ...draft.limits, [limit]: event.target.value } })
          }
        />
      }
    />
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

  const commandRow = (name: FactoryCommandName, title: string, row: CommandRowText) => (
    <CommandRow
      name={name}
      title={title}
      {...row}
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
  const discoveryNote = factoryDiscoveryNote(discovery, messages);
  const authorModel = draft.roles.author ?? projectDefaultModel;
  const reviewerModel = draft.roles.reviewer ?? authorModel;
  const efforts = effortChoices(providers, [authorModel, reviewerModel], draft.highRiskEffort);

  return (
    <>
      {query.error ? <FdFailure message={query.error} onRetry={query.refresh} /> : null}
      <BuildBehindNotice target={target} />
      <SettingsSection
        id="factory-commands"
        title={
          environmentLabel === undefined
            ? gt({ context: "Factory settings block" })`Commands`
            : gt`Commands · ${{ environment: environmentLabel }}`
        }
        titleAction={
          <SettingHelp about={gt({ context: "Factory settings block" })`Commands`}>
            <CommandRuleText />
          </SettingHelp>
        }
      >
        {commandRow("verifyCommand", gt({ context: "Factory verify command" })`Verify`, {
          help: gt`Checks each change before it is reviewed. A failure goes back to the author.`,
          note: verifyEmpty ? factoryVerifyHelp(discovery, messages) : undefined,
        })}
        {commandRow("setupCommand", gt({ context: "Factory setup command" })`Setup`, {
          help: factorySetupHelp(discovery, messages),
          placeholder:
            factorySetupPlaceholder(discovery, messages) ??
            gt`For example ${{ example: "npm ci" }}`,
        })}
        {commandRow("mainCheckCommand", gt`Main check`, {
          help: gt`Runs on the base branch after each merge. While its last run failed, nothing starts by itself.`,
          placeholder: factoryMainCheckPlaceholder(draft.verifyCommand, messages),
        })}
        <div className="space-y-2 px-3 py-3 empty:hidden sm:px-4">
          <MainCheckStatus target={target} saved={draft.base} />
          {discoveryError !== null ? (
            <FdInlineError>{discoveryError}</FdInlineError>
          ) : discoveryNote !== undefined ? (
            <p className="text-muted-foreground text-xs">{discoveryNote}</p>
          ) : null}
        </div>
      </SettingsSection>
      <SettingsSection
        id="factory-models"
        title={gt({ context: "Factory settings block" })`Models`}
      >
        <RoleRow
          role="author"
          title={gt({ context: "Factory agent role" })`Author`}
          help={gt`Writes the change and fixes what verify or a reviewer sends back.`}
          defaultLabel={gt`Project default`}
          note={
            authorModel === null
              ? gt`This project has no default model. Factory starts nothing until you choose one here.`
              : undefined
          }
          target={target}
          draft={draft}
          providers={providers}
          disabled={disabled}
          onDraft={setDraft}
        />
        <RoleRow
          role="reviewer"
          title={gt({ context: "Factory agent role" })`Reviewer`}
          help={gt`Reviews each change.`}
          defaultLabel={gt`Same as author`}
          inherited={authorModel}
          target={target}
          draft={draft}
          providers={providers}
          disabled={disabled}
          onDraft={setDraft}
        />
        <SettingsRow
          title={gt`High-risk effort`}
          description={gt`Used for high-risk tasks and later rounds when the model offers it. It never lowers effort.`}
          status={fieldError(errors.highRiskEffort)}
          control={
            <Select
              value={draft.highRiskEffort}
              disabled={disabled}
              onValueChange={(value) => {
                if (value !== null) setDraft({ ...draft, highRiskEffort: value });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`High-risk effort`}>
                <SelectValue>
                  {efforts.find((effort) => effort.id === draft.highRiskEffort)?.label}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {efforts.map((effort) => (
                  <SelectItem key={effort.id} value={effort.id}>
                    {effort.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>
      {pipelineServed ? (
        <PipelineEditor
          target={target}
          reviewerModel={reviewerModel}
          draft={draft}
          errors={errors}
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
      <SettingsSection id="factory-limits" title={gt`Limits`}>
        {LIMITS.map(limitRow)}
        <SettingsRow
          title={gt`Blocking severities`}
          description={gt`Findings at these severities require a fix even when the review verdict passes.`}
          control={
            <div className="flex gap-4">
              {SEVERITIES.map(({ severity, label, blocks }) => (
                <label key={severity} className="flex min-h-6 items-center gap-2 text-sm">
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
          }
        />
      </SettingsSection>
      {!editable ? (
        <FdNotice>
          <T>Changing Factory settings needs a live connection with the settings permission.</T>
        </FdNotice>
      ) : showsSaveState ? (
        <div className="sticky bottom-0 z-10 space-y-2 rounded-xl border border-border bg-background px-4 py-3 shadow-lg">
          {error ? <FdInlineError>{error}</FdInlineError> : null}
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1 text-muted-foreground text-xs" role="status">
              {edited
                ? gt`Unsaved: ${{
                    settings: new Intl.ListFormat(locale).format(
                      factorySettingsDraftChanges(draft, messages),
                    ),
                  }}`
                : null}
              {savedShown ? (
                <>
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
                </>
              ) : null}
            </div>
            {savedShown ? null : (
              <>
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
                <Button
                  size="sm"
                  disabled={pending || outcome._tag !== "Save"}
                  onClick={() => void submit()}
                >
                  {pending ? gt`Saving…` : gt`Save`}
                </Button>
              </>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}

const fieldError = (error: string | undefined) =>
  error === undefined ? undefined : <span className="text-destructive">{error}</span>;

/** The effort levels these models offer, lowest first, with the saved one when none offers it. */
function effortChoices(
  providers: ServerConfig["providers"],
  models: ReadonlyArray<ModelSelection | null>,
  saved: string,
): ReadonlyArray<{ readonly id: string; readonly label: string }> {
  const choices = new Map<string, string>();
  for (const model of models) {
    const effort = factoryRoleDescriptors(providers, model).find(
      (descriptor) => descriptor.type === "select" && isFactoryEffortOptionId(descriptor.id),
    );
    if (effort?.type !== "select") continue;
    for (const { id, label } of effort.options) if (!choices.has(id)) choices.set(id, label);
  }
  if (!choices.has(saved)) choices.set(saved, saved);
  return [...choices].map(([id, label]) => ({ id, label }));
}

interface RoleModelProps {
  role: FactoryRoleName;
  label: string;
  defaultLabel?: string;
  /** The model the default stands for; absent, it is the project's default model. */
  inherited?: ModelSelection | null;
  target: FactorySettingsTarget;
  draft: FactorySettingsDraft;
  providers: ServerConfig["providers"];
  disabled: boolean;
  onDraft: (draft: FactorySettingsDraft) => void;
}

/** A role's model: a new one keeps the options it also offers. */
function RoleModel({
  role,
  label,
  defaultLabel,
  inherited,
  target,
  draft,
  providers,
  disabled,
  onDraft,
}: RoleModelProps) {
  const gt = useGT();
  return (
    <SettingsModelPicker
      environmentId={target.environmentId}
      projectId={target.projectId}
      value={draft.roles[role]}
      inherited={inherited}
      {...(defaultLabel === undefined ? {} : { defaultLabel })}
      ariaLabel={gt`${{ role: label }} model`}
      disabled={disabled}
      onChange={(selection) =>
        onDraft(
          chooseFactoryRoleModel(
            draft,
            role,
            selection,
            factoryRoleDescriptors(providers, selection),
          ),
        )
      }
      onOptionsChange={(selection) =>
        onDraft({ ...draft, roles: { ...draft.roles, [role]: selection } })
      }
    />
  );
}

/** What the owner should know of a role's saved options: dropped with a model, or not offered. */
function useRoleModelNote(
  providers: ServerConfig["providers"],
  draft: FactorySettingsDraft,
  role: FactoryRoleName,
): string | undefined {
  const gt = useGT();
  const messages = useMessages();
  const descriptors = factoryRoleDescriptors(providers, draft.roles[role]);
  const unsupported = factoryRoleOptionControls(draft.roles[role], descriptors, messages).filter(
    (control) => control.unsupported,
  );
  const dropped = factoryRoleDroppedOptionsText(providers, draft, role, messages);
  if (dropped !== undefined) return dropped;
  // A model the environment does not offer describes nothing, and the picker already says so.
  if (unsupported.length === 0 || descriptors.length === 0) return undefined;
  const options = unsupported.map((control) => control.label).join(", ");
  return gt`This model does not offer the saved value of ${{ options }}. A reviewed delivery will not start with it.`;
}

function RoleRow({
  title,
  help,
  note,
  ...props
}: Omit<RoleModelProps, "label"> & { title: string; help: string; note?: string | undefined }) {
  const gt = useGT();
  const { role, draft, providers, disabled, onDraft } = props;
  const modelNote = useRoleModelNote(providers, draft, role);
  return (
    <SettingsRow
      title={title}
      description={help}
      status={note ?? modelNote}
      resetAction={
        draft.roles[role] !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset ${{ title }} to default`}
            disabled={disabled}
            onClick={() => onDraft(chooseFactoryRoleModel(draft, role, null, []))}
          />
        ) : null
      }
      control={<RoleModel {...props} label={title} />}
    />
  );
}

/** One role's model with its options, for a dialog. */
export function RoleEditor(props: RoleModelProps) {
  const note = useRoleModelNote(props.providers, props.draft, props.role);
  return (
    <div className="space-y-1">
      <p className="font-medium text-sm">{props.label}</p>
      <RoleModel {...props} />
      {note === undefined ? null : <p className="text-muted-foreground text-xs">{note}</p>}
    </div>
  );
}

function CommandRuleText() {
  return (
    <T>
      One program and its arguments. Pipes, &&, variables and wildcards are not run; put several
      steps in a script.
    </T>
  );
}

/** How a command field reads its line, under the field it applies to. */
export function CommandRule() {
  return (
    <p className="text-muted-foreground text-xs">
      <CommandRuleText />
    </p>
  );
}

interface CommandFieldProps {
  name: FactoryCommandName;
  title: string;
  /** What an empty field shows; an example command when absent. */
  placeholder?: string | undefined;
  command: FactoryCommandDraft;
  errors: FactorySettingsErrors;
  disabled: boolean;
  proposals: ReadonlyArray<FactoryCommandProposal>;
  commandSetup: boolean;
  target: FactorySettingsTarget;
  onChange: (command: FactoryCommandDraft) => void;
}

interface CommandRowText {
  readonly help: string;
  /** Always shown, for what the owner must know of this field now. */
  readonly note?: string | undefined;
  readonly placeholder?: string | undefined;
}

/**
 * One command's field and what it has to say: one line typed as in a terminal that splits into the
 * executable and arguments it saves (nothing runs through a shell), suggesting what the project's
 * checkout offers, and Check, which asks the server what it would resolve. Clearing the line
 * removes the command.
 */
function useCommandField({
  name,
  title,
  placeholder,
  command,
  errors,
  disabled,
  proposals,
  commandSetup,
  target,
  onChange,
}: CommandFieldProps): { readonly field: ReactNode; readonly notes: ReactNode } {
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
  const field = (
    <>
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
          size="sm"
          variant="outline"
          disabled={disabled || checking || toCheck === null}
          onClick={() => void runCheck()}
        >
          {checking ? gt`Checking…` : gt({ context: "checks a command without running it" })`Check`}
        </Button>
      ) : null}
    </>
  );
  const withoutExecutable = command.executable.length === 0 && command.args.length > 0;
  const notes =
    executableError || withoutExecutable || argsError || shownCheck !== null ? (
      <>
        {executableError ? (
          <p className="text-destructive">{executableError}</p>
        ) : withoutExecutable ? (
          <p>
            <T>Without an executable, saving removes this command and its arguments.</T>
          </p>
        ) : null}
        {argsError ? <p className="text-destructive">{argsError}</p> : null}
        {shownCheck !== null ? (
          <p className={shownCheck.status === "found" ? undefined : "text-destructive"}>
            {shownCheck.text}
          </p>
        ) : null}
      </>
    ) : null;
  return { field, notes };
}

/** A command as a settings row, which a link opens Settings at. */
function CommandRow({ help, note, ...props }: CommandFieldProps & CommandRowText) {
  const { field, notes } = useCommandField(props);
  return (
    <SettingsRow
      id={COMMAND_ROWS[props.name]}
      title={props.title}
      description={help}
      status={
        note !== undefined || notes !== null ? (
          <>
            {note === undefined ? null : <p>{note}</p>}
            {notes}
          </>
        ) : undefined
      }
      control={
        <div className="flex w-full items-center gap-2 @min-[32rem]/settings-row:w-80 @min-[44rem]/settings-row:w-[28rem]">
          {field}
        </div>
      }
    />
  );
}

/** A command's field with its label and help above it, for a dialog. */
export function CommandEditor({ help, ...props }: CommandFieldProps & { help: string }) {
  const { field, notes } = useCommandField(props);
  return (
    <div className="space-y-1">
      <h4 className="font-medium text-sm">{props.title}</h4>
      <p className="text-muted-foreground text-xs">{help}</p>
      <div className="flex items-center gap-2">{field}</div>
      <div className="text-muted-foreground text-xs">{notes}</div>
    </div>
  );
}
