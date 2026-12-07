import { useAtomValue } from "@effect/atom-react";
import {
  chooseFactoryCommandProposal,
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
  factorySettingsDraftAfterSave,
  factorySettingsDraftChangeKeys,
  factorySettingsDraftChanges,
  factorySettingsDraftEdited,
  factorySettingsSaveReach,
  matchingFactoryProposal,
  rebaseFactorySettingsDraft,
  restoreFactoryCustomCommand,
  setFactoryRoleOption,
  settleFactoryRoleModel,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  FactoryCommandDiscovery,
  FactoryCommandProposal,
  FactoryCommandValidation,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import type { ServerConfig } from "@t3tools/contracts";
import { msg, T, useGT, useLocale, useMessages, Var, type Msg } from "gt-react";
import { useEffect, useState } from "react";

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
import { cn } from "../../lib/utils";
import { useServerConfigs } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { CheckMainNow } from "./CheckMainNow";
import { factoryErrorText } from "./deliver";
import { FactorySettingsHeading } from "./FactorySettingsHeading";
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
  factoryMainCheckText,
  factoryPendingModelView,
  factoryProjectProviders,
  factoryRoleChoice,
  factoryRoleDescriptors,
  factorySettingsMode,
  factorySettingsSave,
  factorySetupSuggestion,
} from "./settingsSection";
import { factoryEnvironment } from "./state";

const ROLES: ReadonlyArray<{ readonly role: FactoryRoleName; readonly label: string | Msg }> = [
  { role: "planner", label: msg({ context: "Factory agent role" })`Planner` },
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

const SECTION_LINKS: ReadonlyArray<{
  readonly id: string;
  readonly label: string | Msg;
  /** Shown only when the server serves the pipeline. */
  readonly pipeline?: true;
}> = [
  {
    id: COMMAND_HEADINGS.verifyCommand,
    label: msg({ context: "Factory settings block" })`Commands`,
  },
  { id: "factory-models", label: msg({ context: "Factory settings block" })`Models` },
  {
    id: "factory-pipeline",
    label: msg({ context: "the stages a delivery runs through" })`Pipeline`,
    pipeline: true,
  },
  { id: "factory-limits", label: msg("Limits") },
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
  const access: FactorySettingsAccess = {
    supported: useAtomValue(factoryEnvironment.supported(target.environmentId)),
    connected: useConnectedEnvironmentIds().some((id) => id === target.environmentId),
    writePermitted: useAtomValue(
      factoryEnvironment.setSettings.permissionAtom(target.environmentId),
    ),
  };
  if (factorySettingsMode(access) === "hidden") return null;
  return (
    <SettingsSection id="factory" title={gt`Factory · ${{ environment: environmentLabel }}`}>
      {/* A draft belongs to one destination; another one starts from its own settings. */}
      <SettingsEditor
        key={JSON.stringify([target.environmentId, target.projectId])}
        target={target}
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
  saved: Pick<FactoryProjectSettings, "mainCheckCommand">;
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
      noCommand={saved.mainCheckCommand === null}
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
  access,
  providers,
}: {
  target: FactorySettingsTarget;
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
  const [discovery, setDiscovery] = useState<FactoryCommandDiscovery | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const commandSetup = commandSetupPermitted && factorySettingsMode(access) === "editable";
  const { environmentId, projectId } = target;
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
          <p className="text-destructive text-sm">{query.error}</p>
        ) : (
          <p className="text-muted-foreground text-sm">
            <T>Loading Factory settings…</T>
          </p>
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
      setDraft(factorySettingsDraftAfterSave(draft, result.value));
      const keys = factorySettingsDraftChangeKeys(draft);
      setSaved({
        value: JSON.stringify(result.value),
        names: factorySettingsDraftChanges(draft, messages),
        reach: factorySettingsSaveReach(keys),
        verifyCommand: keys.includes("verifyCommand"),
      });
    }
  };

  const commandEditor = (name: FactoryCommandName, title: string, description: string) => (
    <CommandEditor
      name={name}
      headingId={COMMAND_HEADINGS[name]}
      title={title}
      description={description}
      command={draft[name]}
      errors={errors}
      disabled={disabled}
      proposals={factoryFieldProposals(discovery, name)}
      customKept={draft.customCommands[name] !== undefined}
      commandSetup={commandSetup}
      target={target}
      onChange={(command) => setDraft({ ...draft, [name]: command })}
      onPropose={(proposal, proposals) =>
        setDraft(chooseFactoryCommandProposal(draft, name, proposal, proposals))
      }
      onRestoreCustom={() => setDraft(restoreFactoryCustomCommand(draft, name))}
    />
  );
  const setupSuggestion = factorySetupSuggestion(discovery, draft);

  return (
    <div className="space-y-5 p-4">
      <nav
        aria-label={gt`Factory settings`}
        className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground text-xs"
      >
        {SECTION_LINKS.filter((link) => pipelineServed || link.pipeline !== true).map((link) => (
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
      {query.error ? <p className="text-destructive text-sm">{query.error}</p> : null}
      <BuildBehindNotice target={target} />
      <p className="text-muted-foreground text-xs">
        <T>
          These are defaults for future deliveries. A delivery you reviewed keeps what you reviewed.
          Any other delivery reads them again as it runs, except its round limits and pipeline.
        </T>
      </p>
      {commandEditor(
        "verifyCommand",
        gt`Verify command`,
        gt`Runs in the delivery's worktree after each change. Required before delivering.`,
      )}
      {setupSuggestion !== undefined ? (
        <div className="flex items-center gap-2 text-xs">
          <p className="min-w-0 flex-1 text-muted-foreground">
            <T>
              No setup command is saved, so each delivery's worktree starts without dependencies.
              This project has <Var>{setupSuggestion.lockfiles}</Var>: use{" "}
              <code className="font-mono">
                <Var>{setupSuggestion.command}</Var>
              </code>
              ?
            </T>
          </p>
          <Button
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() =>
              setDraft(
                chooseFactoryCommandProposal(
                  draft,
                  "setupCommand",
                  setupSuggestion.proposal,
                  factoryFieldProposals(discovery, "setupCommand"),
                ),
              )
            }
          >
            <T>Apply</T>
          </Button>
        </div>
      ) : null}
      {commandEditor(
        "setupCommand",
        gt`Setup command`,
        gt`Optional. Runs in the delivery's worktree before each author starts.`,
      )}
      {commandEditor(
        "mainCheckCommand",
        gt`Main check`,
        gt`Optional. Runs on the base branch's latest commit after each merge, after the setup command. While it fails, a scheduled delivery starts no next item.`,
      )}
      <MainCheckStatus target={target} saved={draft.base} />
      {discoveryError !== null ? (
        <p className="text-destructive text-xs">{discoveryError}</p>
      ) : factoryDiscoveryNote(discovery, messages) !== undefined ? (
        <p className="text-muted-foreground text-xs">{factoryDiscoveryNote(discovery, messages)}</p>
      ) : null}
      <div className="space-y-2">
        <FactorySettingsHeading id="factory-models">
          <T>Role models</T>
        </FactorySettingsHeading>
        <p className="text-muted-foreground text-xs">
          <T>
            Models from this environment's providers. Default uses the project's model; the
            planner's and reviewer's default is the author's. Each model's options are under
            Advanced.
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
          onDraft={setDraft}
        />
      ) : null}
      <div className="space-y-2">
        <FactorySettingsHeading id="factory-limits">
          <T>Limits</T>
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
      <details
        open={advancedOpen}
        onToggle={(event) => setAdvancedChoice(event.currentTarget.open)}
      >
        <summary
          id={ADVANCED_ID}
          className="cursor-pointer font-medium text-sm outline-none focus-visible:underline"
        >
          {messages(ADVANCED_LABEL)}
        </summary>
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
      </details>
      {editable ? (
        <div
          className={cn(
            "space-y-2",
            showsSaveState &&
              "sticky bottom-0 z-10 -mx-4 border-t border-border bg-background px-4 py-3",
          )}
        >
          {error ? <p className="text-destructive text-xs">{error}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={pending || outcome._tag !== "Save"}
              onClick={() => void submit()}
            >
              {pending ? gt`Saving...` : gt`Save`}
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
        <p className="text-muted-foreground text-sm">
          <T>Changing Factory settings needs a live connection with the settings permission.</T>
        </p>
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
 * One role's model. A model change on a role with saved options waits here for the owner's
 * choice, so nothing saved disappears.
 */
function RoleModelEditor({ role, label, draft, providers, disabled, onDraft }: RoleEditorProps) {
  const gt = useGT();
  const messages = useMessages();
  const stored = draft.roles[role];
  const choice = factoryRoleChoice(providers, stored, draft.pendingRoles[role], messages);
  const selected = choice.options.find((option) => option.value === choice.value);
  const pending = factoryPendingModelView(providers, draft, role, messages);
  return (
    <div className="space-y-2">
      <label className="block space-y-1 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <Select
          value={choice.value}
          disabled={disabled}
          onValueChange={(value) => {
            const option = choice.options.find((entry) => entry.value === value);
            if (option !== undefined)
              onDraft(chooseFactoryRoleModel(draft, role, option.selection));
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
      </label>
      {pending !== null ? (
        <div
          className="space-y-1 rounded-md border p-2 text-xs"
          aria-label={gt`${{ role: label }} saved options`}
        >
          <p>
            <T>
              <Var>{pending.nextLabel}</Var> is not applied yet. <Var>{pending.currentLabel}</Var>{" "}
              stays until you choose what happens to its saved options:
            </T>
          </p>
          <ul className="ps-3">
            {pending.options.map((option) => (
              <li key={option.id}>
                {option.id}: {option.value}
                {option.offered ? "" : ` ${gt`(the new model does not offer this)`}`}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-1">
            {pending.canKeepOptions ? (
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => onDraft(settleFactoryRoleModel(draft, role, "keep_options"))}
              >
                <T>Keep these options</T>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => onDraft(settleFactoryRoleModel(draft, role, "clear_options"))}
            >
              <T>Remove them</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => onDraft(settleFactoryRoleModel(draft, role, "keep_model"))}
            >
              <T>Keep the old model</T>
            </Button>
          </div>
        </div>
      ) : null}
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

/** The choice that stands for a command no proposal matches. */
const CUSTOM_COMMAND_VALUE = "custom";

/**
 * A command field: what the project's checkout offers, then one line typed as in a terminal that
 * splits into the executable and arguments it saves; nothing runs through a shell. Any value can be
 * entered by hand, and one replaced by a proposal is one choice away. Checking asks the server what
 * it would resolve; nothing runs or saves until a delivery runs the saved command.
 */
export function CommandEditor({
  name,
  headingId,
  title,
  description,
  command,
  errors,
  disabled,
  proposals,
  customKept,
  commandSetup,
  target,
  onChange,
  onPropose,
  onRestoreCustom,
}: {
  name: FactoryCommandName;
  /** Where Settings links to this command; absent outside Settings. */
  headingId?: (typeof COMMAND_HEADINGS)[FactoryCommandName];
  title: string;
  description: string;
  command: FactoryCommandDraft;
  errors: FactorySettingsErrors;
  disabled: boolean;
  proposals: ReadonlyArray<FactoryCommandProposal>;
  customKept: boolean;
  commandSetup: boolean;
  target: FactorySettingsTarget;
  onChange: (command: FactoryCommandDraft) => void;
  onPropose: (
    proposal: FactoryCommandProposal,
    proposals: ReadonlyArray<FactoryCommandProposal>,
  ) => void;
  onRestoreCustom: () => void;
}) {
  const gt = useGT();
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
  // longer splits from it (a suggestion, Discard, another client's save) rewrites it.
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
  const matched = matchingFactoryProposal(command, proposals);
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
  return (
    <div className="space-y-2">
      <div>
        {headingId === undefined ? (
          <h4 className="font-medium text-sm">{title}</h4>
        ) : (
          <FactorySettingsHeading id={headingId}>{title}</FactorySettingsHeading>
        )}
        <p className="text-muted-foreground text-xs">{description}</p>
      </div>
      {proposals.length > 0 ? (
        <label className="block space-y-1 text-xs">
          <span className="text-muted-foreground">
            <T>From this project</T>
          </span>
          <Select
            value={matched?.id ?? CUSTOM_COMMAND_VALUE}
            disabled={disabled}
            onValueChange={(value) => {
              if (value === CUSTOM_COMMAND_VALUE) {
                onRestoreCustom();
                return;
              }
              const proposal = proposals.find((entry) => entry.id === value);
              if (proposal !== undefined) onPropose(proposal, proposals);
            }}
          >
            <SelectTrigger aria-label={gt`${{ command: title }} suggestion`} size="sm">
              <SelectValue>{matched?.label ?? gt`Custom command`}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {proposals.map((proposal) => (
                <SelectItem key={proposal.id} value={proposal.id}>
                  {proposal.label}
                </SelectItem>
              ))}
              <SelectItem value={CUSTOM_COMMAND_VALUE}>
                {customKept ? gt`Custom command (the one you had)` : gt`Custom command`}
              </SelectItem>
            </SelectPopup>
          </Select>
        </label>
      ) : null}
      <Input
        size="sm"
        font="mono"
        aria-label={title}
        aria-invalid={executableError !== undefined || argsError !== undefined}
        placeholder={gt`For example ${{ example: "npm run test" }}`}
        disabled={disabled}
        value={line}
        onChange={(event) => {
          setLine(event.target.value);
          onChange(factoryCommandFromLine(event.target.value));
        }}
      />
      <p className="text-muted-foreground text-xs">
        <T>
          One program and its arguments. Pipes, &&, variables and wildcards are not run; put several
          steps in a script.
        </T>
      </p>
      {executableError ? (
        <p className="text-destructive text-xs">{executableError}</p>
      ) : command.executable.length === 0 && command.args.length > 0 ? (
        <p className="text-muted-foreground text-xs">
          <T>Without an executable, saving removes this command and its arguments.</T>
        </p>
      ) : null}
      {argsError ? <p className="text-destructive text-xs">{argsError}</p> : null}
      <div className="flex gap-2">
        {commandSetup ? (
          <Button
            size="xs"
            variant="outline"
            disabled={disabled || checking || toCheck === null}
            onClick={() => void runCheck()}
          >
            {checking ? gt`Checking...` : gt`Check command`}
          </Button>
        ) : null}
        {command.executable.length > 0 || command.args.length > 0 ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange({ executable: "", args: [] })}
          >
            <T>Remove command</T>
          </Button>
        ) : null}
      </div>
      {shownCheck !== null ? (
        <p
          className={
            shownCheck.status === "found"
              ? "text-muted-foreground text-xs"
              : "text-destructive text-xs"
          }
        >
          {shownCheck.text}
        </p>
      ) : null}
    </div>
  );
}
