import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  addFactoryReviewer,
  chooseFactoryCommandProposal,
  chooseFactoryRoleModel,
  clearSetupRefusal,
  factoryAddReviewerBlocked,
  type FactoryCommandDraft,
  type FactoryCommandName,
  factoryCommandToCheck,
  factoryDiscoveryNote,
  factoryErrorText,
  factoryFieldProposals,
  factoryMainCheckOnHold,
  factoryMainCheckText,
  type FactoryLimitName,
  factoryPendingModelView,
  factoryProjectProviders,
  type FactoryPipelineDraft,
  type FactoryReviewerDraft,
  factoryReviewerModelChoice,
  factoryRoleChoice,
  factoryRoleDescriptors,
  type FactoryRoleName,
  factoryRoleOptionControls,
  type FactorySettingsAccess,
  factorySettingsDraft,
  type FactorySettingsDraft,
  factorySettingsDraftAfterSave,
  factorySettingsDraftEdited,
  type FactorySettingsErrors,
  factorySettingsMode,
  factorySettingsSave,
  factorySetupSuggestion,
  type FactorySettingsTarget,
  matchingFactoryProposal,
  moveFactoryReviewer,
  rebaseFactorySettingsDraft,
  removeFactoryReviewer,
  restoreFactoryCustomCommand,
  setFactoryRoleOption,
  settleFactoryRoleModel,
  updateFactoryReviewer,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId, ServerProvider } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import type {
  FactoryCommandDiscovery,
  FactoryCommandProposal,
  FactoryCommandValidation,
  FactoryProjectSettings,
} from "@t3tools/contracts/fd/factory";
import type { StaticScreenProps } from "@react-navigation/native";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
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
import { relativeTime } from "../../lib/time";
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
  { role: "planner", label: msg({ context: "Factory agent role" })`Planner` },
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

const PLAN_APPROVAL: ReadonlyArray<{
  readonly value: FactoryPipelineDraft["planApproval"];
  readonly label: string | Msg;
  readonly detail: string;
}> = [
  {
    value: "owner",
    label: msg({ context: "who approves a Factory plan" })`Owner`,
    detail: msg("Waits for you to approve the plan."),
  },
  {
    value: "automatic",
    label: msg({ context: "who approves a Factory plan" })`Automatic`,
    detail: msg("Starts the tasks as soon as the plan is ready."),
  },
];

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
  readonly saved: Pick<FactoryProjectSettings, "mainCheckCommand">;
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
          (at) => gt`${{ time: relativeTime(at, undefined, messages) }} ago`,
          running === null && factoryMainCheckOnHold(saved, last),
          messages,
          running,
        )}
      >
        <ListActionRow
          icon="checkmark.circle"
          label={running !== null ? gt`Checking main…` : gt`Check main now`}
          loading={running !== null}
          disabled={saved.mainCheckCommand === null || !permitted}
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
      setDraft(factorySettingsDraftAfterSave(draft, result.value));
      setSaved(JSON.stringify(result.value));
    }
  };

  const commandEditor = (name: FactoryCommandName, title: string, description: string) => (
    <CommandEditor
      name={name}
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
  const discoveryNote = factoryDiscoveryNote(discovery, messages);
  const setupSuggestion = factorySetupSuggestion(discovery, draft);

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
      {commandEditor(
        "verifyCommand",
        gt`Verify command`,
        gt`Runs in the delivery's worktree after each change. Required before delivering.`,
      )}
      {setupSuggestion !== undefined ? (
        <View className="gap-2">
          <Notice
            message={gt`No setup command is saved, so each delivery's worktree starts without dependencies. This project has ${{ lockfiles: setupSuggestion.lockfiles }}: use ${{ command: setupSuggestion.command }}?`}
          />
          <Button
            size="compact"
            label={gt`Apply`}
            disabled={disabled}
            onPress={() =>
              setDraft(
                chooseFactoryCommandProposal(
                  draft,
                  "setupCommand",
                  setupSuggestion.proposal,
                  factoryFieldProposals(discovery, "setupCommand"),
                ),
              )
            }
          />
        </View>
      ) : null}
      {commandEditor(
        "setupCommand",
        gt`Setup command`,
        gt`Optional. Runs in the delivery's worktree before each author starts.`,
      )}
      {commandEditor(
        "mainCheckCommand",
        gt`Main check`,
        gt`Optional. Runs on the base branch's latest commit after each merge, after the setup command. While it fails, automatic and scheduled starts are on hold.`,
      )}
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
              ? gt`Models come from this environment's providers. Default uses the project's model; the planner's and reviewer's default is the author's. An option is a request: the provider decides what it runs and how it bills.`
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
          onDraft={setDraft}
        />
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
 * listed and flagged until the owner changes it, and a model change on a role with saved options
 * waits here for their choice, so nothing saved disappears.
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
  const choice = factoryRoleChoice(providers, stored, draft.pendingRoles[role], messages);
  const selected = choice.options.find((option) => option.value === choice.value);
  const pending = factoryPendingModelView(providers, draft, role, messages);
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
          if (option !== undefined) onDraft(chooseFactoryRoleModel(draft, role, option.selection));
        }}
      />
      {pending !== null ? (
        <View
          className="border-t border-border-subtle"
          accessibilityLabel={gt`${{ role: label }} saved options`}
        >
          <View className="gap-1 px-4 py-3">
            <Text className="text-sm text-foreground">
              <T>
                <Var>{pending.nextLabel}</Var> is not applied yet. <Var>{pending.currentLabel}</Var>{" "}
                stays until you choose what happens to its saved options:
              </T>
            </Text>
            {pending.options.map((option) => (
              <Text key={option.id} className="text-sm text-foreground-muted">
                {option.id}: {option.value}
                {option.offered ? "" : ` ${gt`(the new model does not offer this)`}`}
              </Text>
            ))}
          </View>
          {pending.canKeepOptions ? (
            <View className="border-t border-border-subtle">
              <ListActionRow
                label={gt`Keep these options`}
                disabled={disabled}
                onPress={() => onDraft(settleFactoryRoleModel(draft, role, "keep_options"))}
              />
            </View>
          ) : null}
          <View className="border-t border-border-subtle">
            <ListActionRow
              label={gt`Remove them`}
              disabled={disabled}
              onPress={() => onDraft(settleFactoryRoleModel(draft, role, "clear_options"))}
            />
          </View>
          <View className="border-t border-border-subtle">
            <ListActionRow
              label={gt`Keep the old model`}
              disabled={disabled}
              onPress={() => onDraft(settleFactoryRoleModel(draft, role, "keep_model"))}
            />
          </View>
        </View>
      ) : null}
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

/** The delivery's stages in run order, with the ones a project can change editable in place. */
function PipelineSection({
  draft,
  errors,
  providers,
  disabled,
  onDraft,
}: {
  readonly draft: FactorySettingsDraft;
  readonly errors: FactorySettingsErrors;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly disabled: boolean;
  readonly onDraft: (draft: FactorySettingsDraft) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { pipeline } = draft;
  const setPipeline = (change: Partial<FactoryPipelineDraft>) =>
    onDraft({ ...draft, pipeline: { ...pipeline, ...change } });
  const approval = PLAN_APPROVAL.find(({ value }) => value === pipeline.planApproval);
  const addBlocked = factoryAddReviewerBlocked(draft);
  const reviewError = errors["pipeline.review"];
  const last = pipeline.reviewers.length - 1;
  return (
    <View className="gap-3">
      <ListSection
        title={gt({ context: "the ordered stages of a Factory delivery" })`Pipeline`}
        footer={gt`Stages run in this order. Any reviewer's blocking finding goes back to the author, and every reviewer then checks the fix.`}
      >
        <ListToggleRow
          label={gt({ context: "Factory pipeline stage" })`Start automatically`}
          description={
            pipeline.start === "automatic"
              ? gt`Starts Ready items labeled ${{ label: FACTORY_AUTOPILOT_LABEL }} by itself, highest priority first, as soon as one can start.`
              : gt`Waits for you to start each item.`
          }
          disabled={disabled}
          value={pipeline.start === "automatic"}
          onValueChange={(automatic) => setPipeline({ start: automatic ? "automatic" : "owner" })}
        />
        <View className="border-t border-border-subtle">
          <ListRowLayout
            label={gt({ context: "Factory pipeline stage" })`Plan`}
            description={gt`Splits a larger delivery into tasks.`}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ChoiceRow
            label={gt({ context: "Factory pipeline stage" })`Approve plan`}
            value={approval === undefined ? pipeline.planApproval : messages(approval.label)}
            description={approval === undefined ? undefined : messages(approval.detail)}
            disabled={disabled}
            choices={PLAN_APPROVAL.map((entry) => ({
              id: entry.value,
              title: messages(entry.label),
              selected: entry.value === pipeline.planApproval,
            }))}
            onChoose={(value) => {
              const next = PLAN_APPROVAL.find((entry) => entry.value === value);
              if (next !== undefined) setPipeline({ planApproval: next.value });
            }}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListRowLayout
            label={gt({ context: "Factory pipeline stage" })`Author`}
            description={gt`Makes the change.`}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListRowLayout
            label={gt({ context: "Factory pipeline stage" })`Verify`}
            description={gt`Runs the verify command.`}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListToggleRow
            label={gt({ context: "Factory pipeline stage" })`Code review`}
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
            label={gt({ context: "Factory pipeline stage" })`Pull request`}
            description={gt`Opens a pull request with the change.`}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListToggleRow
            label={gt({ context: "Factory pipeline stage" })`Merge automatically`}
            description={
              pipeline.merge === "automatic"
                ? gt`Merges the pull request as soon as it opens, its reviews passed.`
                : gt`Waits for you to merge the pull request.`
            }
            disabled={disabled}
            value={pipeline.merge === "automatic"}
            onValueChange={(automatic) => setPipeline({ merge: automatic ? "automatic" : "owner" })}
          />
        </View>
        <View className="border-t border-border-subtle">
          <ListRowLayout
            label={gt({ context: "Factory pipeline stage" })`Follow-through`}
            description={gt`Watches the pull request until it is merged or closed.`}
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

/** The choice that stands for a command no proposal matches. */
const CUSTOM_COMMAND_VALUE = "custom";

/**
 * A command field: what the project's checkout offers, then the executable and arguments it
 * fills, each argument its own field so none is split or joined. Any value can be entered by
 * hand, and one replaced by a proposal is one choice away. Checking asks the server what it would
 * resolve; nothing runs or saves until a delivery runs the saved command.
 */
export function CommandEditor({
  name,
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
  readonly name: FactoryCommandName;
  readonly title: string;
  readonly description: string;
  readonly command: FactoryCommandDraft;
  readonly errors: FactorySettingsErrors;
  readonly disabled: boolean;
  readonly proposals: ReadonlyArray<FactoryCommandProposal>;
  readonly customKept: boolean;
  readonly commandSetup: boolean;
  readonly target: FactorySettingsTarget;
  readonly onChange: (command: FactoryCommandDraft) => void;
  readonly onPropose: (
    proposal: FactoryCommandProposal,
    proposals: ReadonlyArray<FactoryCommandProposal>,
  ) => void;
  readonly onRestoreCustom: () => void;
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
  const setArg = (index: number, value: string) =>
    onChange({ ...command, args: command.args.map((arg, at) => (at === index ? value : arg)) });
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
  const present = command.executable.length > 0 || command.args.length > 0;
  return (
    <View className="gap-3">
      <View className="gap-1 px-2">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {title}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {description}
        </Text>
      </View>
      {proposals.length > 0 ? (
        <ListSection>
          <ChoiceRow
            label={gt`From this project`}
            value={matched?.label ?? gt`Custom command`}
            disabled={disabled}
            choices={[
              ...proposals.map((proposal) => ({
                id: proposal.id,
                title: proposal.label,
                selected: proposal.id === matched?.id,
              })),
              {
                id: CUSTOM_COMMAND_VALUE,
                title: customKept ? gt`Custom command (the one you had)` : gt`Custom command`,
                selected: matched === undefined,
              },
            ]}
            onChoose={(value) => {
              if (value === CUSTOM_COMMAND_VALUE) return onRestoreCustom();
              const proposal = proposals.find((entry) => entry.id === value);
              if (proposal !== undefined) onPropose(proposal, proposals);
            }}
          />
        </ListSection>
      ) : null}
      <Field
        label={gt({ context: "the program a command runs" })`Executable`}
        error={executableError}
        hint={
          command.executable.length === 0 && command.args.length > 0
            ? gt`Without an executable, saving removes this command and its arguments.`
            : undefined
        }
      >
        <AppTextInput
          accessibilityLabel={gt`${{ command: title }} executable`}
          className="font-mono"
          placeholder={gt`For example ${{ example: "node" }}`}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!disabled}
          value={command.executable}
          onChangeText={(executable) => onChange({ ...command, executable })}
        />
      </Field>
      {command.args.length > 0 ? (
        <Field
          label={gt({ context: "arguments passed to a command" })`Arguments`}
          error={argsError}
          hint={gt`One argument per field, in order.`}
        >
          {command.args.map((arg, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- an argument is its position
            <View key={index} className="flex-row items-center gap-2">
              <AppTextInput
                accessibilityLabel={gt`${{ command: title }} argument ${{ position: index + 1 }}`}
                className="flex-1 font-mono"
                autoCapitalize="none"
                autoCorrect={false}
                editable={!disabled}
                value={arg}
                onChangeText={(value) => setArg(index, value)}
              />
              <IconButton
                accessibilityLabel={gt`Remove argument ${{ position: index + 1 }}`}
                icon="xmark"
                disabled={disabled}
                onPress={() =>
                  onChange({ ...command, args: command.args.filter((_, at) => at !== index) })
                }
              />
            </View>
          ))}
        </Field>
      ) : null}
      <ListSection>
        <ListActionRow
          icon="plus"
          label={gt`Add argument`}
          disabled={disabled}
          onPress={() => onChange({ ...command, args: [...command.args, ""] })}
        />
        {commandSetup ? (
          <View className="border-t border-border-subtle">
            <ListActionRow
              icon="checkmark.circle"
              label={gt`Check command`}
              description={gt`Asks the server what it would resolve. Nothing runs.`}
              loading={checking}
              disabled={disabled || toCheck === null}
              onPress={() => void runCheck()}
            />
          </View>
        ) : null}
        {present ? (
          <View className="border-t border-border-subtle">
            <ListActionRow
              icon="trash"
              tone="danger"
              label={gt`Remove command`}
              disabled={disabled}
              onPress={() => onChange({ executable: "", args: [] })}
            />
          </View>
        ) : null}
      </ListSection>
      {shownCheck !== null ? (
        <Notice
          tone={shownCheck.status === "found" ? "default" : "danger"}
          message={shownCheck.text}
        />
      ) : null}
    </View>
  );
}
