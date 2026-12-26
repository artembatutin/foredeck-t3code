import {
  WORK_CLOSE_ON_MERGE_LABEL,
  WORK_DEFAULT_MARKDOWN_SOURCE,
  WORK_JIRA_MOVE_LABELS,
  WORK_READ_SCOPE,
  workCloseOnMerge,
  workCloseOnMergeSave,
  workItemTemplateDraft,
  workItemTemplateSave,
  workSupport,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  WORK_ITEM_TEMPLATE_MAX_CHARS,
  WORK_JIRA_MOVE_MOMENTS,
  type WorkSource,
  type WorkSourceConfig,
  type WorkSourceKind,
  workSourceClosesOnMerge,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { Alert, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { RowPressable } from "../../components/ui/RowPressable";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { StatusPill } from "../../components/StatusPill";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Action, Field, workCommandError } from "./shared";
import { useWorkWritable, workCommands, workEnvironment } from "./state";

const KIND_LABELS: Record<WorkSourceKind, string> = {
  markdown: "Markdown",
  github: "GitHub",
  jira: "Jira",
  sentry: "Sentry",
  "code-quality": "SonarQube",
};

/** A SonarQube backlog is added in the web client, beside the connection it reads through. */
type AddableKind = Exclude<WorkSourceKind, "code-quality">;
const isAddable = (kind: WorkSourceKind): kind is AddableKind => kind !== "code-quality";

const tokened = (source: WorkSource) => source.kind === "jira" || source.kind === "sentry";

/** A project member's Work sources: view, test, disconnect, restore, remove token and add. */
export function WorkSources(props: {
  readonly project: EnvironmentProject;
  readonly serverConfig: Pick<ServerConfig, "environment"> | null;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const support = workSupport(props.serverConfig);
  const readable = useEnvironmentScope(props.project.environmentId, WORK_READ_SCOPE);
  if (support === undefined) return null;
  return (
    <ListSection title={gt`Work sources · ${{ environment: props.environmentLabel }}`}>
      {readable ? (
        <Editor
          project={props.project}
          kinds={[...support.sourceKinds]}
          closeOnMergeKinds={support.closeOnMergeKinds}
        />
      ) : (
        <ListRowLayout
          label={gt`Can't manage Work sources`}
          description={gt`This device was paired before Work existed. Pair it again to manage Work sources.`}
        />
      )}
    </ListSection>
  );
}

function Editor({
  project,
  kinds,
  closeOnMergeKinds,
}: {
  project: EnvironmentProject;
  kinds: ReadonlyArray<WorkSourceKind>;
  closeOnMergeKinds: ReadonlySet<WorkSourceKind>;
}) {
  const gt = useGT();
  const m = useMessages();
  const environmentId = project.environmentId;
  const query = useEnvironmentQuery(
    workEnvironment.sources({
      environmentId,
      input: { projectId: project.id, includeDisconnected: true },
    }),
  );
  const permitted = useWorkWritable(environmentId, workCommands.saveSource, "sources");
  const disconnect = useAtomCommand(workCommands.disconnectSource);
  const restore = useAtomCommand(workCommands.restoreSource);
  const save = useAtomCommand(workCommands.saveSource);
  const test = useAtomCommand(workCommands.testSource);
  // The last result of an action on one source, shown under that source.
  const [result, setResult] = useState<{
    readonly sourceId: string;
    readonly message: string;
    readonly failed: boolean;
  } | null>(null);
  const [adding, setAdding] = useState(false);
  const [replacing, setReplacing] = useState<string | null>(null);
  const sources = query.data?.sources ?? [];

  const report = (
    sourceId: string,
    outcome:
      | { readonly _tag: "Success" }
      | ({ readonly _tag: "Failure" } & Parameters<typeof workCommandError>[0]),
    success: string,
  ) =>
    setResult({
      sourceId,
      message: outcome._tag === "Success" ? success : workCommandError(outcome),
      failed: outcome._tag !== "Success",
    });

  const toggle = async (source: WorkSource) => {
    const input = { sourceId: source.sourceId, expectedVersion: source.version };
    report(
      source.sourceId,
      source.state === "active"
        ? await disconnect({ environmentId, input })
        : await restore({ environmentId, input }),
      source.state === "active"
        ? gt`${{ source: source.label }} is disconnected. Restore it to read its items again.`
        : gt`${{ source: source.label }} is connected again.`,
    );
  };

  return (
    <>
      {query.error !== null && query.data === null ? (
        <View className="p-4">
          <ErrorBanner message={query.error} />
        </View>
      ) : sources.length === 0 && query.data !== null ? (
        <ListRowLayout
          label={gt`No Work sources`}
          description={gt`Add a Markdown folder, GitHub repository, Jira project or Sentry issues to read its items.`}
        />
      ) : null}
      {sources.map((source, index) => {
        const unhealthy = source.state === "active" && source.health.status !== "ok";
        const closing =
          source.state === "active"
            ? workCloseOnMerge({ kind: source.kind, kinds: closeOnMergeKinds, source }, m)
            : null;
        return (
          <View
            key={source.sourceId}
            className={index === 0 ? undefined : "border-t border-border-subtle"}
          >
            <ListRowLayout
              label={source.label}
              description={`${KIND_LABELS[source.kind]} · ${source.identity}${unhealthy ? ` · ${source.health.message ?? source.health.status.replaceAll("_", " ")}` : ""}`}
              disabled={source.state === "disconnected"}
              accessory={
                source.state === "disconnected" ? (
                  <StatusPill
                    label={gt({ context: "work source state" })`Disconnected`}
                    pillClassName="bg-subtle"
                    textClassName="text-foreground-secondary"
                    size="compact"
                  />
                ) : unhealthy ? (
                  <StatusPill
                    label={gt`Needs attention`}
                    pillClassName="bg-warning"
                    textClassName="text-warning-foreground"
                    size="compact"
                  />
                ) : null
              }
            />
            <View className="gap-2 px-4 pb-3">
              <View className="flex-row flex-wrap gap-2">
                {source.state === "active" ? (
                  <Action
                    label={gt({ context: "verb, tests a work source connection" })`Test`}
                    disabled={!permitted}
                    onPress={async () => {
                      const tested = await test({
                        environmentId,
                        input: {
                          projectId: project.id,
                          sourceId: source.sourceId,
                          config: source.config,
                        },
                      });
                      const ok = tested._tag === "Success" && tested.value.ok;
                      setResult({
                        sourceId: source.sourceId,
                        failed: !ok,
                        message:
                          tested._tag === "Success"
                            ? ok
                              ? gt`The connection works.`
                              : (tested.value.message ?? gt`The source could not be read.`)
                            : workCommandError(tested),
                      });
                    }}
                  />
                ) : null}
                {tokened(source) && source.state === "active" ? (
                  <Action
                    label={source.credential.configured ? gt`Replace token` : gt`Set token`}
                    disabled={!permitted}
                    onPress={() =>
                      setReplacing((current) =>
                        current === source.sourceId ? null : source.sourceId,
                      )
                    }
                  />
                ) : null}
                {tokened(source) && source.credential.configured && source.state === "active" ? (
                  <Action
                    label={gt`Remove token`}
                    disabled={!permitted}
                    onPress={() =>
                      Alert.alert(
                        gt`Remove the ${{ kind: KIND_LABELS[source.kind] }} token?`,
                        gt`Every ${{ kind: KIND_LABELS[source.kind] }} source sharing it stops reading until a new token is set.`,
                        [
                          { text: gt`Cancel`, style: "cancel" },
                          {
                            text: gt`Remove token`,
                            style: "destructive",
                            onPress: async () =>
                              report(
                                source.sourceId,
                                await save({
                                  environmentId,
                                  input: {
                                    sourceId: source.sourceId,
                                    projectId: project.id,
                                    label: source.label,
                                    config: source.config,
                                    credential: "clear",
                                    expectedVersion: source.version,
                                  },
                                }),
                                gt`Token removed for every source on this site and account.`,
                              ),
                          },
                        ],
                      )
                    }
                  />
                ) : null}
                <Action
                  label={source.state === "active" ? gt`Disconnect` : gt`Restore`}
                  disabled={!permitted}
                  onPress={() => void toggle(source)}
                />
              </View>
              {closing !== null ? (
                <CloseOnMerge
                  closing={closing}
                  value={workSourceClosesOnMerge(source.config)}
                  disabled={!permitted}
                  onChange={async (closeOnMerge) => {
                    const input = workCloseOnMergeSave(source, closeOnMerge);
                    if (input === null) return;
                    report(
                      source.sourceId,
                      await save({ environmentId, input }),
                      closeOnMerge
                        ? gt`${{ source: source.label }} closes its items when their pull request merges.`
                        : gt`${{ source: source.label }} no longer closes its items on merge.`,
                    );
                  }}
                />
              ) : null}
              {source.state === "active" ? <JiraStatusMoves config={source.config} /> : null}
              {source.state === "active" && workItemTemplateDraft(source) !== null ? (
                <ItemTemplate
                  key={source.version}
                  source={source}
                  disabled={!permitted}
                  onSave={async (input) =>
                    report(source.sourceId, await save({ environmentId, input }), gt`Saved.`)
                  }
                />
              ) : null}
              {source.config.kind === "jira" && source.state === "active" ? (
                <Text className="text-xs text-foreground-muted">
                  <T>
                    The token is shared by every Jira source for <Var>{source.config.email}</Var> on{" "}
                    <Var>{source.config.siteUrl}</Var>; replacing or removing it applies to all of
                    them.
                  </T>
                </Text>
              ) : null}
              {source.config.kind === "sentry" && source.state === "active" ? (
                <Text className="text-xs text-foreground-muted">
                  <T>
                    The token is shared by every Sentry source for{" "}
                    <Var>{source.config.organization}</Var> on <Var>{source.config.baseUrl}</Var>;
                    replacing or removing it applies to all of them.
                  </T>
                </Text>
              ) : null}
              {replacing === source.sourceId && permitted ? (
                <ReplaceToken
                  project={project}
                  source={source}
                  onDone={(message) => {
                    setReplacing(null);
                    if (message !== null) {
                      setResult({ sourceId: source.sourceId, message, failed: false });
                    }
                  }}
                />
              ) : null}
              {result?.sourceId === source.sourceId ? (
                <Notice
                  tone={result.failed ? "danger" : "default"}
                  message={result.message}
                  onDismiss={() => setResult(null)}
                />
              ) : null}
            </View>
          </View>
        );
      })}
      {!permitted ? (
        <Text className="border-t border-border-subtle px-4 py-3 text-sm text-foreground-muted">
          <T>Changing Work sources needs a live connection with the settings permission.</T>
        </Text>
      ) : adding ? (
        <View className="border-t border-border-subtle">
          <AddSource
            project={project}
            kinds={kinds.filter(isAddable)}
            closeOnMergeKinds={closeOnMergeKinds}
            onDone={(saved) => {
              setAdding(false);
              if (saved !== undefined) {
                setResult({
                  sourceId: saved.sourceId,
                  message: gt`${{ source: saved.label }} is saved.`,
                  failed: false,
                });
              }
            }}
          />
        </View>
      ) : (
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={gt`Add source`}
          className="border-t border-border-subtle bg-grouped-card"
          onPress={() => setAdding(true)}
        >
          <ListRowLayout icon="plus" label={gt`Add source`} />
        </RowPressable>
      )}
    </>
  );
}

/** The statuses a Jira source moves its issues to; they are set in the web client's settings. */
function JiraStatusMoves({ config }: { config: WorkSourceConfig }) {
  const m = useMessages();
  if (config.kind !== "jira") return null;
  const named = WORK_JIRA_MOVE_MOMENTS.flatMap((moment) => {
    const status = config[moment];
    return status === undefined || status === null ? [] : [{ moment, status }];
  });
  if (named.length === 0) return null;
  return (
    <View className="gap-0.5">
      {named.map(({ moment, status }) => (
        <Text key={moment} className="text-sm text-foreground">
          {m(WORK_JIRA_MOVE_LABELS[moment])}: <Text className="font-medium">{status}</Text>
        </Text>
      ))}
    </View>
  );
}

/** The ticket format a source's Break down and New item follow. */
function ItemTemplate({
  source,
  disabled,
  onSave,
}: {
  source: WorkSource;
  disabled: boolean;
  onSave: (input: NonNullable<ReturnType<typeof workItemTemplateSave>>) => Promise<void>;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(() => workItemTemplateDraft(source) ?? "");
  const [saving, setSaving] = useState(false);
  const input = workItemTemplateSave(source, draft);
  const submit = async () => {
    if (input === null) return;
    setSaving(true);
    await onSave(input);
    setSaving(false);
  };
  return (
    <View className="gap-2">
      <Field
        label={gt`Item template`}
        hint={gt`Break down writes each proposed item in this format, and New item starts its description with it.`}
      >
        <AppTextInput
          accessibilityLabel={gt`Item template`}
          className="min-h-24"
          multiline
          textAlignVertical="top"
          maxLength={WORK_ITEM_TEMPLATE_MAX_CHARS}
          placeholder={gt({ context: "no item template set" })`None`}
          value={draft}
          editable={!disabled}
          onChangeText={setDraft}
        />
      </Field>
      <View className="flex-row justify-end">
        <Action
          label={gt({ context: "verb, saves the item template" })`Save`}
          disabled={disabled || saving || input === null}
          onPress={() => void submit()}
        />
      </View>
    </View>
  );
}

/** The close-on-merge switch with what closing means for the source, or the reason it has none. */
function CloseOnMerge({
  closing,
  value,
  disabled,
  onChange,
}: {
  closing: NonNullable<ReturnType<typeof workCloseOnMerge>>;
  value: boolean;
  disabled: boolean;
  onChange: (closeOnMerge: boolean) => void;
}) {
  const m = useMessages();
  const label = m(WORK_CLOSE_ON_MERGE_LABEL);
  return (
    <View className="gap-1">
      {closing.offered ? (
        <View className="flex-row items-center gap-3">
          <Text className="flex-1 text-base text-foreground">{label}</Text>
          <ThemedSwitch
            accessibilityLabel={label}
            accessibilityHint={closing.text}
            value={value}
            disabled={disabled}
            onValueChange={onChange}
          />
        </View>
      ) : null}
      <Text className="text-xs text-foreground-muted">{closing.text}</Text>
    </View>
  );
}

function AddSource({
  project,
  kinds,
  closeOnMergeKinds,
  onDone,
}: {
  project: EnvironmentProject;
  kinds: ReadonlyArray<AddableKind>;
  closeOnMergeKinds: ReadonlySet<WorkSourceKind>;
  /** The source once saved; none when the form was cancelled. */
  onDone: (saved?: WorkSource) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const save = useAtomCommand(workCommands.saveSource);
  const [kind, setKind] = useState<AddableKind>(kinds[0] ?? "markdown");
  const [closeOnMerge, setCloseOnMerge] = useState(false);
  const [directory, setDirectory] = useState<string>(WORK_DEFAULT_MARKDOWN_SOURCE.config.directory);
  const [autoStart, setAutoStart] = useState<boolean>(
    WORK_DEFAULT_MARKDOWN_SOURCE.config.autoStart,
  );
  const [owner, setOwner] = useState(project.repositoryIdentity?.owner ?? "");
  const [name, setName] = useState(project.repositoryIdentity?.name ?? "");
  const [host, setHost] = useState("github.com");
  const [siteUrl, setSiteUrl] = useState("");
  const [projectKey, setProjectKey] = useState("");
  const [email, setEmail] = useState("");
  const [sentryUrl, setSentryUrl] = useState("https://sentry.io");
  const [organization, setOrganization] = useState("");
  const [sentryProjects, setSentryProjects] = useState("");
  const [sentryQuery, setSentryQuery] = useState("is:unresolved");
  const [environment, setEnvironment] = useState("");
  const [stripPathPrefix, setStripPathPrefix] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const projects = sentryProjects
    .split(/[\s,]+/)
    .map((slug) => slug.trim().toLowerCase())
    .filter((slug) => slug.length > 0);
  const closing = workCloseOnMerge({ kind, kinds: closeOnMergeKinds }, m);
  // Left out when off, so a new source reads as off and an older server is sent nothing new.
  const closes = closing?.offered === true && closeOnMerge ? { closeOnMerge: true } : {};
  const config: WorkSourceConfig | null =
    kind === "markdown"
      ? directory.trim()
        ? { kind, directory: directory.trim().replace(/\/+$/, ""), autoStart, ...closes }
        : null
      : kind === "github"
        ? owner.trim() && name.trim() && host.trim()
          ? { kind, host: host.trim(), owner: owner.trim(), name: name.trim(), ...closes }
          : null
        : kind === "jira"
          ? siteUrl.trim() && projectKey.trim() && email.trim()
            ? {
                kind,
                siteUrl: siteUrl.trim(),
                projectKey: projectKey.trim().toUpperCase(),
                email: email.trim(),
                ...closes,
              }
            : null
          : sentryUrl.trim() && organization.trim() && projects.length > 0
            ? {
                kind,
                baseUrl: sentryUrl.trim(),
                organization: organization.trim().toLowerCase(),
                projects,
                query: sentryQuery.trim(),
                ...(environment.trim() ? { environment: environment.trim() } : {}),
                ...(stripPathPrefix.trim() ? { stripPathPrefix: stripPathPrefix.trim() } : {}),
                ...closes,
              }
            : null;

  const submit = async () => {
    if (config === null) return;
    setPending(true);
    const label =
      config.kind === "markdown"
        ? WORK_DEFAULT_MARKDOWN_SOURCE.label
        : config.kind === "github"
          ? `${config.owner}/${config.name}`
          : config.kind === "jira"
            ? config.projectKey
            : `${config.organization}/${config.projects.join(", ")}`;
    const result = await save({
      environmentId: project.environmentId,
      input: {
        projectId: project.id,
        label,
        config,
        ...((config.kind === "jira" || config.kind === "sentry") && token.length > 0
          ? { apiToken: token }
          : {}),
      },
    });
    setPending(false);
    // The token is sent once and never kept on the device.
    setToken("");
    if (result._tag === "Success") onDone(result.value);
    else setError(workCommandError(result));
  };

  return (
    <View className="gap-3 p-4">
      {kinds.length > 1 ? (
        <SegmentedControl
          options={kinds.map((entry) => ({ value: entry, label: KIND_LABELS[entry] }))}
          selected={kind}
          onSelect={setKind}
        />
      ) : null}
      {kind === "markdown" ? (
        <>
          <Field
            label={gt`Task folder`}
            hint={gt`A folder of the project's main checkout. It is created if missing; commit task files like any other change.`}
          >
            <AppTextInput
              accessibilityLabel={gt`Task folder`}
              value={directory}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setDirectory}
            />
          </Field>
          <View className="flex-row items-center gap-3 px-1">
            <Text className="flex-1 text-base text-foreground">
              <T>Mark as in progress on start</T>
            </Text>
            <ThemedSwitch
              accessibilityLabel={gt`Mark as in progress on start`}
              value={autoStart}
              onValueChange={setAutoStart}
            />
          </View>
        </>
      ) : null}
      {kind === "github" ? (
        <>
          <Field label={gt({ context: "repository owner field" })`Owner`}>
            <AppTextInput
              accessibilityLabel={gt({ context: "repository owner field" })`Owner`}
              value={owner}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={gt({ context: "placeholder for a repository owner" })`owner`}
              onChangeText={setOwner}
            />
          </Field>
          <Field label={gt({ context: "field label" })`Repository`}>
            <AppTextInput
              accessibilityLabel={gt({ context: "field label" })`Repository`}
              value={name}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={gt({ context: "placeholder for a repository name" })`repository`}
              onChangeText={setName}
            />
          </Field>
          <Field
            label={gt`GitHub host`}
            hint={gt`Uses the GitHub token from Source Control settings; it needs Issues read and write.`}
          >
            <AppTextInput
              accessibilityLabel={gt`GitHub host`}
              value={host}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder="github.com"
              onChangeText={setHost}
            />
          </Field>
        </>
      ) : null}
      {kind === "jira" ? (
        <>
          <Field label={gt`Jira site`}>
            <AppTextInput
              accessibilityLabel={gt`Jira site`}
              value={siteUrl}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder="https://your-site.atlassian.net"
              onChangeText={setSiteUrl}
            />
          </Field>
          <Field label={gt`Project key`}>
            <AppTextInput
              accessibilityLabel={gt`Project key`}
              value={projectKey}
              autoCapitalize="characters"
              autoCorrect={false}
              placeholder="PROJ"
              onChangeText={setProjectKey}
            />
          </Field>
          <Field label={gt`Atlassian email`}>
            <AppTextInput
              accessibilityLabel={gt`Atlassian email`}
              value={email}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              placeholder="you@company.com"
              onChangeText={setEmail}
            />
          </Field>
          <Field
            label={gt`API token`}
            hint={gt`An unscoped Atlassian API token. It stays on the server and is shared by every source on this site and account.`}
          >
            <AppTextInput
              accessibilityLabel={gt`API token`}
              value={token}
              secureTextEntry
              autoCapitalize="none"
              placeholder={gt`Unscoped API token`}
              onChangeText={setToken}
            />
          </Field>
        </>
      ) : null}
      {kind === "sentry" ? (
        <>
          <Field
            label={gt`Sentry site`}
            hint={gt`A regional organization uses its region's URL, such as https://de.sentry.io; a self-hosted site uses its own.`}
          >
            <AppTextInput
              accessibilityLabel={gt`Sentry site`}
              value={sentryUrl}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder="https://sentry.io"
              onChangeText={setSentryUrl}
            />
          </Field>
          <Field label={gt`Organization slug`}>
            <AppTextInput
              accessibilityLabel={gt`Organization slug`}
              value={organization}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={gt({ context: "placeholder for an organization slug" })`organization`}
              onChangeText={setOrganization}
            />
          </Field>
          <Field label={gt`Project slugs`} hint={gt`One or more, separated by commas.`}>
            <AppTextInput
              accessibilityLabel={gt`Project slugs`}
              value={sentryProjects}
              autoCapitalize="none"
              autoCorrect={false}
              // oxlint-disable-next-line t3code/no-untranslated-copy -- example project slugs
              placeholder="web, api"
              onChangeText={setSentryProjects}
            />
          </Field>
          <Field label={gt`Issue search`}>
            <AppTextInput
              accessibilityLabel={gt`Issue search`}
              value={sentryQuery}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="is:unresolved"
              onChangeText={setSentryQuery}
            />
          </Field>
          <Field
            label={gt({ context: "Sentry environment field" })`Environment`}
            hint={gt`Optional.`}
          >
            <AppTextInput
              accessibilityLabel={gt({ context: "Sentry environment field" })`Environment`}
              value={environment}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="production"
              onChangeText={setEnvironment}
            />
          </Field>
          <Field
            label={gt`Stack frame path prefix`}
            hint={gt`Optional. Removed from the front of stack frame paths, so they name files of this repository.`}
          >
            <AppTextInput
              accessibilityLabel={gt`Stack frame path prefix`}
              value={stripPathPrefix}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="/app/"
              onChangeText={setStripPathPrefix}
            />
          </Field>
          <Field
            label={gt`Auth token`}
            hint={gt`A personal token with org:read, project:read and event:read, plus event:write to resolve issues and add notes. It stays on the server and is shared by every source on this site and organization.`}
          >
            <AppTextInput
              accessibilityLabel={gt`Auth token`}
              value={token}
              secureTextEntry
              autoCapitalize="none"
              placeholder={gt`Auth token`}
              onChangeText={setToken}
            />
          </Field>
        </>
      ) : null}
      {closing !== null ? (
        <View className="px-1">
          <CloseOnMerge
            closing={closing}
            value={closeOnMerge}
            disabled={pending}
            onChange={setCloseOnMerge}
          />
        </View>
      ) : null}
      {error ? <ErrorBanner message={error} /> : null}
      <View className="flex-row justify-end gap-2">
        <Action label={gt`Cancel`} disabled={pending} onPress={() => onDone()} />
        <Action
          label={pending ? gt`Adding…` : gt`Add source`}
          primary
          disabled={pending || config === null}
          onPress={() => void submit()}
        />
      </View>
    </View>
  );
}

/**
 * Repairs an expired or cleared Jira token in place. The server tests the token before storing
 * it and applies it to every source sharing the site and account.
 */
function ReplaceToken({
  project,
  source,
  onDone,
}: {
  project: EnvironmentProject;
  source: WorkSource;
  onDone: (message: string | null) => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(workCommands.saveSource);
  const [token, setToken] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const apiToken = token.trim();
    if (apiToken.length === 0 || pending) return;
    setPending(true);
    const result = await save({
      environmentId: project.environmentId,
      input: {
        sourceId: source.sourceId,
        projectId: project.id,
        label: source.label,
        config: source.config,
        apiToken,
        expectedVersion: source.version,
      },
    });
    setPending(false);
    // The token is sent once and never kept on the device.
    setToken("");
    if (result._tag === "Success")
      onDone(gt`Token replaced for every source on this site and account.`);
    else setError(workCommandError(result));
  };
  return (
    <View className="gap-3 pt-1">
      <Field label={gt`New API token`}>
        <AppTextInput
          accessibilityLabel={gt`New API token`}
          value={token}
          secureTextEntry
          autoCapitalize="none"
          placeholder={gt`Unscoped API token`}
          onChangeText={setToken}
        />
      </Field>
      {error ? <ErrorBanner message={error} /> : null}
      <View className="flex-row justify-end gap-2">
        <Action label={gt`Cancel`} disabled={pending} onPress={() => onDone(null)} />
        <Action
          label={pending ? gt`Testing…` : gt`Save token`}
          primary
          disabled={pending || token.trim().length === 0}
          onPress={() => void submit()}
        />
      </View>
    </View>
  );
}
