import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  addFactoryReviewer,
  chooseFactoryRoleModel,
  clearSetupRefusal,
  factoryAddReviewerBlocked,
  type FactoryCommandDraft,
  factoryCommandFromLine,
  factoryCommandLine,
  type FactoryCommandName,
  factoryCommandToCheck,
  factoryDiscoveryNote,
  factoryErrorText,
  factoryFieldProposals,
  factoryMainCheckOnHold,
  factoryMainCheckPlaceholder,
  factoryMainCheckText,
  type FactoryLimitName,
  factoryProjectProviders,
  type FactoryBranchesDraft,
  type FactoryCleanupDraft,
  type FactoryPipelineDraft,
  type FactoryReviewerDraft,
  factoryReviewerModelChoice,
  factoryRoleChoice,
  factoryRoleDescriptors,
  factoryRoleDroppedOptionsText,
  type FactoryRoleName,
  factoryRoleOptionControls,
  type FactorySettingsAccess,
  factorySettingsDraft,
  factoryScheduledStartNotice,
  factoryStepLabel,
  factoryStartingScheduledTasks,
  type FactorySettingsDraft,
  factorySettingsDraftEdited,
  type FactorySettingsErrors,
  factorySettingsMode,
  factorySettingsSave,
  factorySetupHelp,
  factorySetupPlaceholder,
  type FactorySettingsTarget,
  factoryVerifyHelp,
  moveFactoryReviewer,
  rebaseFactorySettingsDraft,
  removeFactoryReviewer,
  setFactoryRoleOption,
  updateFactoryReviewer,
} from "@t3tools/client-runtime/fd/factory";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type FactoryCommandDiscovery,
  type FactoryCommandProposal,
  type FactoryCommandValidation,
  type FactoryProjectSettings,
  factoryMainCheckCommand,
} from "@t3tools/contracts/fd/factory";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { msg, T, useGT, useLocale, useMessages, type Msg } from "gt-react-native";
import { type ReactNode, useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { IconButton } from "../../components/ui/IconButton";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../../features/settings/components/SettingsScreen";
import { formatScheduledTaskInterval } from "../../features/settings/scheduledTaskPresentation";
import { openSettings } from "../../features/settings/settings-navigation";
import { useProject, useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { factoryEnvironment, factorySetupRefusalAtom } from "./state";

export type FactorySettingsParams = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
};

const ROLES: ReadonlyArray<{ readonly role: FactoryRoleName; readonly label: string | Msg }> = [
  { role: "author", label: msg({ context: "Factory agent role" })`Author` },
  { role: "reviewer", label: msg({ context: "Factory agent role" })`Reviewer` },
];

const LIMITS: ReadonlyArray<{
  readonly limit: FactoryLimitName;
  readonly label: string;
  /** What an empty field means; absent where it must hold a number. */
  readonly placeholder?: string;
}> = [
  { limit: "maxFixRounds", label: msg("Fix rounds") },
  { limit: "maxReviewRounds", label: msg("Review rounds") },
  { limit: "verifyTimeoutMinutes", label: msg("Verify timeout (minutes)") },
  { limit: "maxActiveDeliveries", label: msg("Deliveries at once"), placeholder: msg("No limit") },
];

const SEVERITIES = [
  { severity: "high", label: msg({ context: "review finding severity" })`High` },
  { severity: "medium", label: msg({ context: "review finding severity" })`Medium` },
  { severity: "low", label: msg({ context: "review finding severity" })`Low` },
] as const;

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

/**
 * Factory settings of one project member on its owning environment: verify and setup commands,
 * role models and their options, the pipeline, limits and review policy, all defaults for future
 * deliveries. Read-only without a live connection holding settings:write. Registered by the app's
 * Stack.
 */
export function FactorySettingsScreen({ route }: StaticScreenProps<FactorySettingsParams>) {
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const target: FactorySettingsTarget = {
    environmentId: route.params.environmentId,
    projectId: route.params.projectId,
  };
  const project = useProject(target);
  const environment = useWorkspaceEnvironments().find(
    (entry) => entry.environmentId === target.environmentId,
  );
  const providers = factoryProjectProviders(
    useAtomValue(serverEnvironment.providersValueAtom(target.environmentId)) ?? NO_PROVIDERS,
    useServerConfigs().get(target.environmentId)?.settings,
    target.projectId,
  );
  const access: FactorySettingsAccess = {
    supported: useAtomValue(factoryEnvironment.supported(target.environmentId)),
    connected: environment?.connectionState === "connected",
    writePermitted: useAtomValue(
      factoryEnvironment.setSettings.permissionAtom(target.environmentId),
    ),
  };
  return (
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Factory is a product name
    <SettingsScreen title="Factory">
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {factorySettingsMode(access) === "hidden" ? (
          <EmptyState
            variant="plain"
            title={gt`Factory isn't available`}
            detail={gt`This project's server does not offer Factory.`}
          />
        ) : (
          <>
            <Text textRole="footnote" className="px-2 text-foreground-muted">
              {[project?.title, environment?.environmentLabel].filter(Boolean).join(" · ")}
              {"\n"}
              <T>
                These are defaults for future deliveries. A delivery you reviewed keeps what you
                reviewed. Any other delivery reads them again as it runs, except its round limits
                and pipeline.
              </T>
            </Text>
            {/* A draft belongs to one destination; another one starts from its own settings. */}
            <SettingsEditor
              key={JSON.stringify([target.environmentId, target.projectId])}
              target={target}
              access={access}
              providers={providers}
            />
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

/** A labelled form field with its hint and error below it. */
function Field({
  label,
  hint,
  error,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly error?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-1.5">
      <Text className="px-1 text-sm font-t3-medium text-foreground-muted">{label}</Text>
      {children}
      {error !== undefined ? (
        <Text className="px-1 text-sm text-danger-foreground">{error}</Text>
      ) : hint !== undefined ? (
        <Text textRole="footnote" className="px-1 text-foreground-muted">
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

/** A row that opens a menu of choices and shows the chosen one. */
function ChoiceRow({
  label,
  value,
  description,
  disabled,
  choices,
  onChoose,
}: {
  readonly label: string;
  readonly value: string;
  readonly description?: string | undefined;
  readonly disabled: boolean;
  readonly choices: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly selected: boolean;
    readonly disabled?: boolean;
  }>;
  readonly onChoose: (id: string) => void;
}) {
  const gt = useGT();
  const row = (
    <ListRowLayout
      label={label}
      description={[value, description].filter(Boolean).join("\n")}
      disabled={disabled}
      accessory={<SymbolView name="chevron.down" size={16} tintColorClassName="accent-chevron" />}
    />
  );
  if (disabled) return row;
  return (
    <Menu
      title={label}
      actions={choices.map((choice) => ({
        id: choice.id,
        title: choice.title,
        state: choice.selected ? ("on" as const) : ("off" as const),
        attributes: { disabled: choice.disabled === true },
      }))}
      onPressAction={({ nativeEvent }) => onChoose(nativeEvent.event)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value}`}
        accessibilityHint={gt`Opens the choices`}
        className="active:bg-row-hover"
      >
        {row}
      </Pressable>
    </Menu>
  );
}

/** One line when the server's build lacks Factory changes on the project's base branch. */
function BuildBehindNotice({ target }: { readonly target: FactorySettingsTarget }) {
  const gt = useGT();
  const { environmentId, projectId } = target;
  const query = useEnvironmentQuery(
    factoryEnvironment.buildBehind({ environmentId, input: { projectId } }),
  );
  const count = query.data ?? 0;
  if (query.error !== null || count === 0) return null;
  return (
    <Notice
      message={gt`This app is ${{ count }} Factory changes behind main. Reinstall to use them.`}
    />
  );
}

/**
 * The last main check's result, or the one running, with Check main now. Hidden when the server
 * serves no main check.
 */
function MainCheckStatus({
  target,
  saved,
}: {
  readonly target: FactorySettingsTarget;
  readonly saved: Pick<FactoryProjectSettings, "mainCheckCommand" | "verifyCommand">;
}) {
  const gt = useGT();
  const { environmentId, projectId } = target;
  const query = useEnvironmentQuery(
    factoryEnvironment.mainCheck({ environmentId, input: { projectId } }),
  );
  const runningQuery = useEnvironmentQuery(
    factoryEnvironment.mainCheckRunning({ environmentId, input: { projectId } }),
  );
  const run = useAtomCommand(factoryEnvironment.runMainCheck, { reportFailure: false });
  const permitted = useAtomValue(factoryEnvironment.runMainCheck.permissionAtom(environmentId));
  const messages = useMessages();
  const [error, setError] = useState<string | null>(null);
  if (query.error !== null) return null;
  const last = query.data ?? null;
  // A server from before the running read fails it: none running.
  const running = runningQuery.error === null ? (runningQuery.data ?? null) : null;
  const check = async () => {
    setError(null);
    const result = await run({ environmentId, input: { projectId } });
    if (result._tag === "Failure") setError(factoryErrorText(result.cause));
  };
  return (
    <>
      <ListSection
        footer={factoryMainCheckText(
          last,
          (at) => formatRelativeTimeLabel(at, messages),
          running === null && factoryMainCheckOnHold(saved, last),
          messages,
          running,
        )}
      >
        <ListActionRow
          icon="checkmark.circle"
          label={running !== null ? gt`Checking main…` : gt`Check main now`}
          loading={running !== null}
          disabled={factoryMainCheckCommand(saved) === null || !permitted}
          onPress={() => void check()}
        />
      </ListSection>
      {error !== null ? <ErrorBanner message={error} /> : null}
    </>
  );
}

function SettingsEditor({
  target,
  access,
  providers,
}: {
  readonly target: FactorySettingsTarget;
  readonly access: FactorySettingsAccess;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const query = useEnvironmentQuery(
    factoryEnvironment.settings({
      environmentId: target.environmentId,
      input: { projectId: target.projectId },
    }),
  );
  const save = useAtomCommand(factoryEnvironment.setSettings, { reportFailure: false });
  const setSetupRefusal = useAtomSet(factorySetupRefusalAtom);
  // A read as the form opens, which the form reports itself rather than as a failed action.
  const discover = useAtomCommand(factoryEnvironment.discoverCommands, { reportFailure: false });
  const commandSetupPermitted = useAtomValue(
    factoryEnvironment.discoverCommands.permissionAtom(target.environmentId),
  );
  const pipelineServed = useAtomValue(factoryEnvironment.pipeline(target.environmentId));
  const cleanupServed =
    useServerConfigs().get(target.environmentId)?.environment.capabilities.branchHygiene === true;
  const navigation = useNavigation();
  const locale = useLocale();
  const scheduledTasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: target.environmentId, input: {} }),
  ).data?.tasks;
  // Only an interval has a shared label here; other schedules are named without one.
  const scheduledStartNotice = factoryScheduledStartNotice(
    factoryStartingScheduledTasks(scheduledTasks ?? [], target.projectId).map((task) => ({
      title: task.title,
      schedule:
        task.schedule.type === "interval"
          ? formatScheduledTaskInterval(task.schedule.everyMs, messages)
          : undefined,
    })),
    locale,
    messages,
  );
  const [discovery, setDiscovery] = useState<FactoryCommandDiscovery | null>(null);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const editable = factorySettingsMode(access) === "editable";
  const commandSetup = commandSetupPermitted && editable;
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
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `discover` is a new function each render; the target and grant are what the read depends on
  }, [commandSetup, environmentId, projectId]);
  const server = query.data;
  // The server value the draft last followed: the change epoch refetches it after any client's
  // save, and an unedited draft then shows the new value.
  const [followed, setFollowed] = useState<FactoryProjectSettings | null>(server);
  const [draft, setDraft] = useState<FactorySettingsDraft | null>(
    server === null ? null : factorySettingsDraft(server),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  if (server !== followed) {
    setFollowed(server);
    if (server !== null) {
      setDraft(
        draft === null ? factorySettingsDraft(server) : rebaseFactorySettingsDraft(draft, server),
      );
    }
  }

  if (draft === null) {
    return query.error !== null ? (
      <EmptyState
        variant="plain"
        title={gt`Couldn't load Factory settings`}
        detail={query.error}
        actionLabel={gt`Try again`}
        onAction={query.refresh}
      />
    ) : (
      <View className="items-center py-12">
        <AppActivityIndicator
          colorClassName="accent-icon"
          accessibilityLabel={gt`Loading Factory settings`}
        />
      </View>
    );
  }

  const outcome = factorySettingsSave(target, access, { target, draft });
  const errors: FactorySettingsErrors = outcome._tag === "Invalid" ? outcome.errors : {};
  const edited = factorySettingsDraftEdited(draft);
  const disabled = !editable || pending;
  // "Saved" speaks for this session's last save only while the form still shows that value.
  if (saved !== null && (edited || JSON.stringify(draft.base) !== saved)) setSaved(null);

  const submit = async () => {
    if (outcome._tag !== "Save") return;
    setPending(true);
    setError(null);
    setSaved(null);
    const result = await save(outcome.request);
    setPending(false);
    if (result._tag === "Failure") setError(factoryErrorText(result.cause));
    else {
      setSetupRefusal((current) =>
        clearSetupRefusal(current, target.environmentId, target.projectId),
      );
      setDraft(factorySettingsDraft(result.value));
      setSaved(JSON.stringify(result.value));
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
  const discoveryNote = factoryDiscoveryNote(discovery, messages);

  return (
    <>
      {!editable ? (
        <Notice
          icon={{ ios: "lock", android: "lock" }}
          message={gt`Read-only. Changing Factory settings needs a live connection with the settings permission.`}
        />
      ) : null}
      {query.error !== null ? <ErrorBanner message={query.error} /> : null}
      <BuildBehindNotice target={target} />
      <View className="gap-4">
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
      </View>
      <MainCheckStatus target={target} saved={draft.base} />
      {discoveryError !== null ? (
        <ErrorBanner message={discoveryError} />
      ) : discoveryNote !== undefined ? (
        <Notice message={discoveryNote} />
      ) : null}
      {ROLES.map(({ role, label }, index) => (
        <RoleEditor
          key={role}
          role={role}
          label={messages(label)}
          draft={draft}
          providers={providers}
          disabled={disabled}
          onDraft={setDraft}
          footer={
            index === ROLES.length - 1
              ? gt`Models come from this environment's providers. Default uses the project's model; the reviewer's default is the author's. An option is a request: the provider decides what it runs and how it bills.`
              : undefined
          }
        />
      ))}
      {pipelineServed ? (
        <PipelineSection
          draft={draft}
          errors={errors}
          providers={providers}
          disabled={disabled}
          scheduledStartNotice={scheduledStartNotice}
          onOpenScheduledTasks={() => openSettings(navigation, "SettingsScheduledTasks")}
          onDraft={setDraft}
        />
      ) : null}
      <BranchesSection draft={draft} errors={errors} disabled={disabled} onDraft={setDraft} />
      {cleanupServed ? (
        <DeliveryEndSection draft={draft} errors={errors} disabled={disabled} onDraft={setDraft} />
      ) : null}
      <View className="gap-3">
        <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
          <T>Limits</T>
        </Text>
        {LIMITS.map(({ limit, label, placeholder }) => (
          <Field key={limit} label={messages(label)} error={errors[`limits.${limit}`]}>
            <AppTextInput
              accessibilityLabel={messages(label)}
              keyboardType="number-pad"
              editable={!disabled}
              placeholder={placeholder === undefined ? undefined : messages(placeholder)}
              value={draft.limits[limit]}
              onChangeText={(value) =>
                setDraft({ ...draft, limits: { ...draft.limits, [limit]: value } })
              }
            />
          </Field>
        ))}
        <Text textRole="footnote" className="px-2 text-foreground-muted">
          <T>A delivery keeps the round limits it started with.</T>{" "}
          <T>
            While the project has Deliveries at once in progress, no automatic or scheduled start
            begins a next item. A delivery you start yourself is never limited.
          </T>{" "}
          <T>A blocked delivery does not count.</T>
        </Text>
      </View>
      <ListSection
        title={gt`Blocking severities`}
        footer={gt`Findings at these severities require a fix even when the review verdict passes.`}
      >
        {SEVERITIES.map(({ severity, label }, index) => (
          <View
            key={severity}
            className={index === 0 ? undefined : "border-t border-border-subtle"}
          >
            <ListToggleRow
              label={messages(label)}
              disabled={disabled}
              value={draft.blockingSeverities.includes(severity)}
              onValueChange={(checked) =>
                setDraft({
                  ...draft,
                  blockingSeverities: checked
                    ? [...draft.blockingSeverities, severity]
                    : draft.blockingSeverities.filter((value) => value !== severity),
                })
              }
            />
          </View>
        ))}
      </ListSection>
      <Field
        label={gt`High-risk effort`}
        hint={gt`Used for high-risk tasks and later rounds when the model offers it; never lowers effort.`}
        error={errors.highRiskEffort}
      >
        <AppTextInput
          accessibilityLabel={gt`High-risk effort`}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!disabled}
          value={draft.highRiskEffort}
          onChangeText={(highRiskEffort) => setDraft({ ...draft, highRiskEffort })}
        />
      </Field>
      {error !== null ? <ErrorBanner message={error} /> : null}
      {editable ? (
        <View className="gap-2">
          <Button
            fullWidth
            tone="primary"
            label={pending ? gt`Saving…` : gt`Save`}
            loading={pending}
            disabled={outcome._tag !== "Save"}
            onPress={() => void submit()}
          />
          {saved !== null && !edited && !pending ? (
            <Text
              textRole="footnote"
              accessibilityLiveRegion="polite"
              className="text-center text-foreground-muted"
            >
              <T context="confirmation after settings were saved">Saved</T>
            </Text>
          ) : null}
          {edited ? (
            <Button
              fullWidth
              tone="text"
              label={gt`Discard changes`}
              disabled={pending || server === null}
              onPress={() => {
                if (server !== null) setDraft(factorySettingsDraft(server));
                setError(null);
              }}
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
}

/**
 * One role's model and the options that model describes. A value the model does not offer stays
 * listed and flagged until the owner changes it. A model change applies at once, keeping the
 * options the new model offers, and names any it dropped.
 */
export function RoleEditor({
  role,
  label,
  draft,
  providers,
  disabled,
  onDraft,
  footer,
}: {
  readonly role: FactoryRoleName;
  readonly label: string;
  readonly draft: FactorySettingsDraft;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly disabled: boolean;
  readonly onDraft: (draft: FactorySettingsDraft) => void;
  readonly footer: string | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const stored = draft.roles[role];
  const choice = factoryRoleChoice(providers, stored, messages);
  const selected = choice.options.find((option) => option.value === choice.value);
  const dropped = factoryRoleDroppedOptionsText(providers, draft, role, messages);
  const controls = factoryRoleOptionControls(
    stored,
    factoryRoleDescriptors(providers, stored),
    messages,
  );
  return (
    <ListSection title={gt`${{ role: label }} model`} footer={footer}>
      <ChoiceRow
        label={gt({ context: "the AI model a Factory role runs on" })`Model`}
        value={selected?.label ?? gt({ context: "default model choice" })`Default`}
        description={
          selected?.unavailable
            ? gt`This environment no longer offers that model; it stays saved until you change it.`
            : dropped
        }
        disabled={disabled}
        choices={choice.options.map((option) => ({
          id: option.value,
          title: option.label,
          selected: option.value === choice.value,
          disabled: option.unavailable,
        }))}
        onChoose={(value) => {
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
      />
      {controls.map((control) => (
        <View key={control.id} className="border-t border-border-subtle">
          <ChoiceRow
            label={control.label}
            value={
              control.choices.find((entry) => entry.value === control.value)?.label ?? control.value
            }
            description={
              control.unsupported
                ? gt`This model does not offer that value. It stays saved until you change it, and a reviewed delivery will not start with it.`
                : control.description
            }
            disabled={disabled}
            choices={control.choices.map((entry) => ({
              id: entry.value,
              title: entry.label,
              selected: entry.value === control.value,
            }))}
            onChoose={(value) => {
              const next = control.choices.find((entry) => entry.value === value);
              if (next !== undefined) {
                onDraft(setFactoryRoleOption(draft, role, control.id, next.selection));
              }
            }}
          />
        </View>
      ))}
    </ListSection>
  );
}

/** Where new work branches start, how a parent's branch is named and how its pull request opens. */
function BranchesSection({
  draft,
  errors,
  disabled,
  onDraft,
}: {
  readonly draft: FactorySettingsDraft;
  readonly errors: FactorySettingsErrors;
  readonly disabled: boolean;
  readonly onDraft: (draft: FactorySettingsDraft) => void;
}) {
  const gt = useGT();
  const { branches } = draft;
  const setBranches = (change: Partial<FactoryBranchesDraft>) =>
    onDraft({ ...draft, branches: { ...branches, ...change } });
  const starts = [
    {
      id: "default",
      title: gt({ context: "where new work branches start" })`Default branch`,
      description: gt`An item with no parent starts from the remote's default branch, freshly fetched.`,
    },
    {
      id: "checkout",
      title: gt({ context: "where new work branches start" })`Checkout`,
      description: gt`An item with no parent starts from what the project folder has checked out.`,
    },
  ] as const;
  const start = starts.find((entry) => entry.id === branches.topLevelStart) ?? starts[0];
  return (
    <View className="gap-3">
      <ListSection title={gt({ context: "Factory settings block" })`Branches`}>
        <ChoiceRow
          label={gt`Top-level items start from`}
          value={start.title}
          description={start.description}
          disabled={disabled}
          choices={starts.map((entry) => ({
            id: entry.id,
            title: entry.title,
            selected: entry.id === branches.topLevelStart,
          }))}
          onChoose={(id) => {
            const chosen = starts.find((entry) => entry.id === id);
            if (chosen !== undefined) setBranches({ topLevelStart: chosen.id });
          }}
        />
        <View className="border-t border-border-subtle">
          <ListToggleRow
            label={gt`Parent pull request as draft`}
            description={gt`Opens a parent branch's pull request as a draft once all its children are done.`}
            disabled={disabled}
            value={branches.parentPullRequestDraft}
            onValueChange={(parentPullRequestDraft) => setBranches({ parentPullRequestDraft })}
          />
        </View>
      </ListSection>
      <Field
        label={gt`Parent branch pattern`}
        hint={gt`The branch a parent item's children build on: ${{ keyToken: "{key}" }} is its key, ${{ slugToken: "{slug}" }} its title.`}
        error={errors["branches.parentBranchPattern"]}
      >
        <AppTextInput
          accessibilityLabel={gt`Parent branch pattern`}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!disabled}
          value={branches.parentBranchPattern}
          onChangeText={(parentBranchPattern) => setBranches({ parentBranchPattern })}
        />
      </Field>
    </View>
  );
}

/** What becomes of a delivery's branch and worktree once it merged or was cancelled. */
function DeliveryEndSection({
  draft,
  errors,
  disabled,
  onDraft,
}: {
  readonly draft: FactorySettingsDraft;
  readonly errors: FactorySettingsErrors;
  readonly disabled: boolean;
  readonly onDraft: (draft: FactorySettingsDraft) => void;
}) {
  const gt = useGT();
  const { cleanup } = draft;
  const set = (change: Partial<FactoryCleanupDraft>) =>
    onDraft({ ...draft, cleanup: { ...cleanup, ...change } });
  const choices = [
    {
      id: "keep_local",
      title: gt({ context: "a cancelled delivery's branch" })`Keep here`,
      description: gt`Stays here and is not pushed. It goes once the item is done and its commits are merged or on the remote.`,
    },
    {
      id: "push",
      title: gt({ context: "a cancelled delivery's branch" })`Push`,
      description: gt`Is pushed and stays. It goes here once the item is done, and on the remote once merged.`,
    },
    {
      id: "delete",
      title: gt({ context: "a cancelled delivery's branch" })`Delete`,
      description: gt`Goes here and on the remote, merged or not. One with commits that were never pushed stays until you delete it.`,
    },
  ] as const;
  const choice = choices.find((entry) => entry.id === cleanup.onCancel) ?? choices[0];
  return (
    <View className="gap-3">
      <ListSection title={gt({ context: "Factory settings block" })`After a delivery`}>
        <ListToggleRow
          label={gt`Delete the remote branch after merge`}
          description={gt`GitHub can do this for every pull request instead: "Automatically delete head branches" in the repository's settings there.`}
          disabled={disabled}
          value={cleanup.deleteRemoteAfterMerge}
          onValueChange={(deleteRemoteAfterMerge) => set({ deleteRemoteAfterMerge })}
        />
        <View className="border-t border-border-subtle">
          <ListToggleRow
            label={gt`Delete the local branch after merge`}
            disabled={disabled}
            value={cleanup.deleteLocalAfterMerge}
            onValueChange={(deleteLocalAfterMerge) => set({ deleteLocalAfterMerge })}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListToggleRow
            label={gt`Remove the worktree`}
            description={gt`One with uncommitted changes, or with a thread working in it, always stays, and so does its branch.`}
            disabled={disabled}
            value={cleanup.removeWorktree}
            onValueChange={(removeWorktree) => set({ removeWorktree })}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ChoiceRow
            label={gt`A cancelled delivery's branch`}
            value={choice.title}
            description={choice.description}
            disabled={disabled}
            choices={choices.map((entry) => ({
              id: entry.id,
              title: entry.title,
              selected: entry.id === cleanup.onCancel,
            }))}
            onChoose={(id) => {
              const chosen = choices.find((entry) => entry.id === id);
              if (chosen !== undefined) set({ onCancel: chosen.id });
            }}
          />
        </View>
      </ListSection>
      <Field
        label={gt`Propose old branches for deletion`}
        hint={gt`Days after which an ended delivery's unmerged branch is listed for cleanup in the web and desktop apps. Nothing is deleted until you confirm. Empty for never.`}
        error={errors["cleanup.proposeAfterDays"]}
      >
        <AppTextInput
          accessibilityLabel={gt`Propose old branches for deletion`}
          keyboardType="number-pad"
          editable={!disabled}
          value={cleanup.proposeAfterDays}
          onChangeText={(proposeAfterDays) => set({ proposeAfterDays })}
        />
      </Field>
    </View>
  );
}

/** The queue's choice, then each stage-strip step under the strip's name; only the steps a project decides hold a control. */
function PipelineSection({
  draft,
  errors,
  providers,
  disabled,
  scheduledStartNotice,
  onOpenScheduledTasks,
  onDraft,
}: {
  readonly draft: FactorySettingsDraft;
  readonly errors: FactorySettingsErrors;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly disabled: boolean;
  readonly scheduledStartNotice: string | null;
  readonly onOpenScheduledTasks: () => void;
  readonly onDraft: (draft: FactorySettingsDraft) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { pipeline } = draft;
  const setPipeline = (change: Partial<FactoryPipelineDraft>) =>
    onDraft({ ...draft, pipeline: { ...pipeline, ...change } });
  const addBlocked = factoryAddReviewerBlocked(draft);
  const reviewError = errors["pipeline.review"];
  const last = pipeline.reviewers.length - 1;
  return (
    <View className="gap-3">
      <ListSection
        title={gt({ context: "the ordered stages of a Factory delivery" })`Pipeline`}
        footer={gt`Steps run in this order, under the names an item's stage strip shows.`}
      >
        <ListToggleRow
          label={gt({
            context: "pipeline choice of who starts queued Work items",
          })`Start queued items`}
          description={
            pipeline.start === "automatic"
              ? gt`Starts queued items by itself, highest priority first.`
              : gt`Waits for you to start each item.`
          }
          disabled={disabled}
          value={pipeline.start === "automatic"}
          onValueChange={(automatic) => setPipeline({ start: automatic ? "automatic" : "owner" })}
        />
        {pipeline.start === "automatic" && scheduledStartNotice !== null ? (
          <View className="border-t border-border-subtle">
            <ListActionRow
              icon="clock"
              label={gt`Open scheduled tasks`}
              description={scheduledStartNotice}
              onPress={onOpenScheduledTasks}
            />
          </View>
        ) : null}
        <View className="border-t border-border-subtle">
          <ListToggleRow
            label={gt({
              context: "pipeline choice of who authorizes work the rater proposes",
            })`Authorize the rater's proposals`}
            description={
              draft.intake === "automatic"
                ? gt`The project assistant authorizes them within the project's limits. A proposal that changes Factory's own checks or settings still waits for you.`
                : gt`Waits for you to authorize each proposal the rater makes.`
            }
            disabled={disabled}
            value={draft.intake === "automatic"}
            onValueChange={(automatic) =>
              onDraft({ ...draft, intake: automatic ? "automatic" : "owner" })
            }
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListRowLayout
            label={factoryStepLabel("author", messages)}
            description={gt`Makes the change.`}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListRowLayout
            label={factoryStepLabel("verify", messages)}
            description={gt`Runs the verify command.`}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListRowLayout
            label={factoryStepLabel("review", messages)}
            description={gt`Any reviewer's blocking finding goes back to the author, and every reviewer then checks the fix.`}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListToggleRow
            label={gt`Code review`}
            description={gt`The built-in review of the change.`}
            disabled={disabled}
            value={pipeline.codeReview}
            onValueChange={(codeReview) => setPipeline({ codeReview })}
          />
        </View>
        {pipeline.reviewers.map((reviewer, index) => (
          <View key={reviewer.id} className="border-t border-border-subtle">
            <ReviewerEditor
              reviewer={reviewer}
              position={index + 1}
              first={index === 0}
              last={index === last}
              errors={errors}
              providers={providers}
              disabled={disabled}
              onChange={(change) => onDraft(updateFactoryReviewer(draft, reviewer.id, change))}
              onMove={(offset) => onDraft(moveFactoryReviewer(draft, reviewer.id, offset))}
              onRemove={() => onDraft(removeFactoryReviewer(draft, reviewer.id))}
            />
          </View>
        ))}
        <View className="border-t border-border-subtle">
          <ListActionRow
            icon="plus"
            label={gt`Add reviewer`}
            {...(addBlocked !== undefined ? { description: addBlocked } : {})}
            disabled={disabled || addBlocked !== undefined}
            onPress={() => onDraft(addFactoryReviewer(draft))}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListRowLayout
            label={factoryStepLabel("pr", messages)}
            description={gt`Opens a pull request with the change.`}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListToggleRow
            label={factoryStepLabel("merge", messages)}
            description={
              pipeline.merge === "automatic"
                ? gt`Merges the pull request once its reviews pass, and marks the item done.`
                : gt`Waits for you to merge the pull request.`
            }
            disabled={disabled}
            value={pipeline.merge === "automatic"}
            onValueChange={(automatic) => setPipeline({ merge: automatic ? "automatic" : "owner" })}
          />
        </View>
      </ListSection>
      {reviewError !== undefined ? <ErrorBanner message={reviewError} /> : null}
    </View>
  );
}

/** One custom reviewer inside the pipeline: its name, instructions, model and place in the order. */
function ReviewerEditor({
  reviewer,
  position,
  first,
  last,
  errors,
  providers,
  disabled,
  onChange,
  onMove,
  onRemove,
}: {
  readonly reviewer: FactoryReviewerDraft;
  readonly position: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly errors: FactorySettingsErrors;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly disabled: boolean;
  readonly onChange: (change: Partial<Omit<FactoryReviewerDraft, "id">>) => void;
  readonly onMove: (offset: -1 | 1) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const title = reviewer.name.trim() || gt`Reviewer ${{ position }}`;
  const choice = factoryReviewerModelChoice(providers, reviewer.model, messages);
  const selected = choice.options.find((option) => option.value === choice.value);
  return (
    <>
      <View className="gap-3 px-4 py-3">
        <View className="flex-row items-center justify-between">
          <Text className="flex-1 text-base font-t3-medium text-foreground">{title}</Text>
          <IconButton
            accessibilityLabel={gt`Move ${{ reviewer: title }} earlier`}
            icon="arrow.up"
            disabled={disabled || first}
            onPress={() => onMove(-1)}
          />
          <IconButton
            accessibilityLabel={gt`Move ${{ reviewer: title }} later`}
            icon="arrow.down"
            disabled={disabled || last}
            onPress={() => onMove(1)}
          />
          <IconButton
            accessibilityLabel={gt`Remove ${{ reviewer: title }}`}
            icon="trash"
            disabled={disabled}
            onPress={onRemove}
          />
        </View>
        <Field
          label={gt({ context: "name of a custom reviewer" })`Name`}
          error={errors[`pipeline.reviewers.${reviewer.id}.name`]}
        >
          <AppTextInput
            accessibilityLabel={gt`${{ reviewer: title }} name`}
            placeholder={gt`For example Security`}
            editable={!disabled}
            value={reviewer.name}
            onChangeText={(name) => onChange({ name })}
          />
        </Field>
        <Field
          label={gt({ context: "what a custom reviewer is told to check" })`Instructions`}
          error={errors[`pipeline.reviewers.${reviewer.id}.instructions`]}
        >
          <AppTextInput
            accessibilityLabel={gt`${{ reviewer: title }} instructions`}
            className="min-h-24"
            multiline
            textAlignVertical="top"
            placeholder={gt`What this reviewer checks`}
            editable={!disabled}
            value={reviewer.instructions}
            onChangeText={(instructions) => onChange({ instructions })}
          />
        </Field>
      </View>
      <View className="border-t border-border-subtle">
        <ChoiceRow
          label={gt({ context: "the AI model a Factory role runs on" })`Model`}
          value={selected?.label ?? choice.value}
          description={
            selected?.unavailable
              ? gt`This environment no longer offers that model; it stays saved until you change it.`
              : undefined
          }
          disabled={disabled}
          choices={choice.options.map((option) => ({
            id: option.value,
            title: option.label,
            selected: option.value === choice.value,
            disabled: option.unavailable,
          }))}
          onChoose={(value) => {
            const option = choice.options.find((entry) => entry.value === value);
            if (option !== undefined) onChange({ model: option.selection });
          }}
        />
      </View>
    </>
  );
}

/**
 * A command row: its label, one line typed as in a terminal that splits into the executable and
 * arguments it saves (nothing runs through a shell), a menu of what the project's checkout offers,
 * and Check, which asks the server what it would resolve. Clearing the line removes the command.
 */
export function CommandEditor({
  name,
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
  readonly name: FactoryCommandName;
  readonly title: string;
  readonly help?: string | undefined;
  /** What an empty field shows; an example command when absent. */
  readonly placeholder?: string | undefined;
  readonly command: FactoryCommandDraft;
  readonly errors: FactorySettingsErrors;
  readonly disabled: boolean;
  readonly proposals: ReadonlyArray<FactoryCommandProposal>;
  readonly commandSetup: boolean;
  readonly target: FactorySettingsTarget;
  readonly onChange: (command: FactoryCommandDraft) => void;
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
  // longer splits from it (a suggestion, another client's save) rewrites it.
  const [line, setLine] = useState(() => factoryCommandLine(command));
  const typed = factoryCommandFromLine(line);
  if (
    typed.executable !== command.executable ||
    typed.args.length !== command.args.length ||
    typed.args.some((arg, at) => arg !== command.args[at])
  ) {
    setLine(factoryCommandLine(command));
  }
  const edit = (text: string) => {
    setLine(text);
    onChange(factoryCommandFromLine(text));
  };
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
  const error =
    executableError ??
    argsError ??
    (command.executable.length === 0 && command.args.length > 0
      ? gt`Without an executable, saving removes this command and its arguments.`
      : undefined);
  return (
    <View className="gap-1.5">
      <Text textRole="footnote" className="px-2 font-t3-medium text-foreground-muted">
        {title}
      </Text>
      <View className="flex-row items-center gap-2">
        <AppTextInput
          accessibilityLabel={title}
          className="flex-1 font-mono"
          placeholder={placeholder ?? gt`For example ${{ example: "npm run test" }}`}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!disabled}
          value={line}
          onChangeText={edit}
        />
        {suggestions.length > 0 && !disabled ? (
          <Menu
            title={gt`From this project`}
            actions={suggestions.map((suggestion) => ({
              id: suggestion,
              title: suggestion,
              state: suggestion === line ? ("on" as const) : ("off" as const),
            }))}
            onPressAction={({ nativeEvent }) => edit(nativeEvent.event)}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`${{ command: title }} suggestion`}
              accessibilityHint={gt`Opens the choices`}
              className="size-10 items-center justify-center"
            >
              <SymbolView name="chevron.down" size={16} tintColorClassName="accent-chevron" />
            </Pressable>
          </Menu>
        ) : null}
        {commandSetup ? (
          <Button
            size="compact"
            tone="secondary"
            label={gt({ context: "checks a command without running it" })`Check`}
            accessibilityHint={gt`Asks the server what it would resolve. Nothing runs.`}
            loading={checking}
            disabled={disabled || checking || toCheck === null}
            onPress={() => void runCheck()}
          />
        ) : null}
      </View>
      {error !== undefined ? (
        <Text className="px-2 text-sm text-danger-foreground">{error}</Text>
      ) : help !== undefined ? (
        <Text textRole="footnote" className="px-2 text-foreground-muted">
          {help}
        </Text>
      ) : null}
      {shownCheck !== null ? (
        <Notice
          tone={shownCheck.status === "found" ? "default" : "danger"}
          message={shownCheck.text}
        />
      ) : null}
    </View>
  );
}

/** How every command field reads its line; shown once under the fields it applies to. */
export function CommandRule() {
  const gt = useGT();
  return (
    <Text textRole="footnote" className="px-2 text-foreground-muted">
      {gt`One program and its arguments. Pipes, &&, variables and wildcards are not run; put several steps in a script.`}
    </Text>
  );
}
