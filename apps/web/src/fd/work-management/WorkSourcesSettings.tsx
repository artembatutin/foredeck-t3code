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
import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import {
  WORK_CODE_QUALITY_SEVERITIES,
  WORK_CODE_QUALITY_SOFTWARE_QUALITIES,
  WORK_ITEM_TEMPLATE_MAX_CHARS,
  WORK_JIRA_MOVE_MOMENTS,
  type WorkSource,
  type WorkSourceConfig,
  type WorkSourceKind,
  workSourceClosesOnMerge,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages, Var } from "gt-react";
import { CircleAlertIcon, CircleCheckIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { SecretInput } from "../../components/settings/SecretInput";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { jiraLabelConfig, jiraLabelDraft, jiraLabelSave } from "./jiraLabel";
import {
  workBoardColumnsDraft,
  workBoardColumnsOffered,
  workBoardColumnsSave,
} from "./boardColumns";
import { MarkdownStatusesField } from "./MarkdownStatusesField";
import { jiraStatusMoveDraft, jiraStatusMovesSave } from "./jiraStatusMoves";
import {
  NEW_CODE_QUALITY_FILTERS,
  NEW_SENTRY_FILTERS,
  SENTRY_QUERY,
  codeQualityFiltersConfig,
  sentryFiltersConfig,
  sourceFiltersDraft,
  sourceFiltersSave,
  type CodeQualityFiltersDraft,
  type SentryFiltersDraft,
} from "./sourceFilters";
import { SOURCE_KIND_LABELS, WorkRepairNotice, workCommandError } from "./shared";
import { WorkSourceHealthNotice } from "./WorkSourceHealth";
import { useWorkWritable, workCommands, workEnvironment } from "./state";

const SENTRY_URL = "https://sentry.io";

/** Work sources of one project member on one environment: add, test, disconnect and restore. */
export function WorkSourcesSettings({
  project,
  serverConfig,
  environmentLabel,
}: {
  project: EnvironmentProject;
  serverConfig: Pick<ServerConfig, "environment"> | null;
  environmentLabel: string;
}) {
  const gt = useGT();
  const support = workSupport(serverConfig);
  const readable = useEnvironmentScope(project.environmentId, WORK_READ_SCOPE);
  if (support === undefined) return null;
  return (
    <SettingsSection
      id="work-sources"
      title={gt`Work sources · ${{ environment: environmentLabel }}`}
    >
      {readable ? (
        <SourcesEditor
          project={project}
          kinds={[...support.sourceKinds]}
          closeOnMergeKinds={support.closeOnMergeKinds}
          statusMoves={support.features.has("jira.status-moves")}
          boardColumns={
            support.features.has("sources.board-columns") &&
            support.features.has("sources.workflow")
          }
        />
      ) : (
        <div className="px-3 py-3 sm:px-4">
          <WorkRepairNotice />
        </div>
      )}
    </SettingsSection>
  );
}

function SourcesEditor({
  project,
  kinds,
  closeOnMergeKinds,
  statusMoves,
  boardColumns,
}: {
  project: EnvironmentProject;
  kinds: ReadonlyArray<WorkSourceKind>;
  /** Empty on a server that does not know the setting, which then shows nothing about it. */
  closeOnMergeKinds: ReadonlySet<WorkSourceKind>;
  /** The server moves Jira issues to the statuses a source names. */
  statusMoves: boolean;
  /** The server reads a source's workflow and keeps the board columns it chooses. */
  boardColumns: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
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
  const [adding, setAdding] = useState(false);
  const [replacing, setReplacing] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, SourceMessage>>({});
  const sources = query.data?.sources ?? [];
  const note = (sourceId: string, text: string, ok = false) =>
    setMessages((previous) => ({ ...previous, [sourceId]: { text, ok } }));
  const github = kinds.includes("github");
  const jira = kinds.includes("jira");
  const sentry = kinds.includes("sentry");
  const addSourceDescription = github
    ? jira
      ? sentry
        ? gt`Track a folder of Markdown tasks, a GitHub repository, a Jira project or Sentry issues.`
        : gt`Track a folder of Markdown tasks, a GitHub repository or a Jira project.`
      : sentry
        ? gt`Track a folder of Markdown tasks, a GitHub repository or Sentry issues.`
        : gt`Track a folder of Markdown tasks, a GitHub repository.`
    : jira
      ? sentry
        ? gt`Track a folder of Markdown tasks, a Jira project or Sentry issues.`
        : gt`Track a folder of Markdown tasks or a Jira project.`
      : sentry
        ? gt`Track a folder of Markdown tasks or Sentry issues.`
        : gt`Track a folder of Markdown tasks.`;

  const testSource = async (source: WorkSource) => {
    const result = await test({
      environmentId,
      input: { projectId: project.id, sourceId: source.sourceId, config: source.config },
    });
    if (result._tag === "Success" && result.value.ok)
      note(source.sourceId, gt`Connection works.`, true);
    else
      note(
        source.sourceId,
        result._tag === "Success"
          ? (result.value.message ?? gt`The source could not be read.`)
          : workCommandError(result),
      );
  };

  const toggle = async (source: WorkSource) => {
    const input = { sourceId: source.sourceId, expectedVersion: source.version };
    const result =
      source.state === "active"
        ? await disconnect({ environmentId, input })
        : await restore({ environmentId, input });
    if (result._tag === "Failure") note(source.sourceId, workCommandError(result));
  };

  const clearToken = async (source: WorkSource) => {
    const result = await save({
      environmentId,
      input: {
        sourceId: source.sourceId,
        projectId: project.id,
        label: source.label,
        config: source.config,
        credential: "clear",
        expectedVersion: source.version,
      },
    });
    if (result._tag === "Success") {
      note(source.sourceId, gt`Token removed for every source on this site and account.`, true);
    } else note(source.sourceId, workCommandError(result));
  };

  const setCloseOnMerge = async (source: WorkSource, closeOnMerge: boolean) => {
    const input = workCloseOnMergeSave(source, closeOnMerge);
    if (input === null) return;
    const result = await save({ environmentId, input });
    if (result._tag === "Failure") return note(source.sourceId, workCommandError(result));
    // What an earlier failed try left under the source no longer describes it.
    setMessages((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([id]) => id !== source.sourceId)),
    );
  };

  return (
    <>
      {query.error ? (
        <div className="px-3 py-3 sm:px-4">
          <SourceNotice message={{ text: query.error, ok: false }} />
        </div>
      ) : null}
      {sources.length === 0 && !query.isPending && !permitted ? (
        <div className="px-3 py-3 text-muted-foreground text-sm sm:px-4">
          <T>No Work sources yet.</T>
        </div>
      ) : null}
      {sources.map((source) => {
        const active = source.state === "active";
        const tokened = (source.kind === "jira" || source.kind === "sentry") && active;
        const closing = active
          ? workCloseOnMerge({ kind: source.kind, kinds: closeOnMergeKinds, source }, resolve)
          : null;
        const moves = statusMoves && active && source.config.kind === "jira";
        const labelled = active && source.config.kind === "jira";
        const jiraLabel = jiraLabelDraft(source);
        const templated = active && workItemTemplateDraft(source) !== null;
        const statused = active && source.config.kind === "markdown";
        const filtered = active && sourceFiltersDraft(source) !== null;
        const columned =
          boardColumns &&
          active &&
          (source.config.kind === "jira" || source.config.kind === "markdown");
        return (
          <SettingsRow
            key={source.sourceId}
            title={
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="truncate">{source.label}</span>
                <Badge variant="outline">{SOURCE_KIND_LABELS[source.kind]}</Badge>
                {source.state === "disconnected" ? (
                  <Badge variant="secondary">
                    <T context="work source state">Disconnected</T>
                  </Badge>
                ) : null}
                {active && source.health.status !== "ok" ? (
                  <Badge variant="warning">
                    <T context="work source health">Needs attention</T>
                  </Badge>
                ) : null}
              </span>
            }
            description={
              <span className="font-mono">
                {source.identity}
                {jiraLabel ? ` · ${jiraLabel}` : null}
              </span>
            }
            status={
              active &&
              (source.health.status !== "ok" ||
                source.health.message ||
                source.config.kind === "jira" ||
                source.config.kind === "sentry") ? (
                <span className="block max-w-xl space-y-0.5">
                  {source.health.status !== "ok" ? (
                    <span className="block">
                      <WorkSourceHealthNotice source={source} />
                    </span>
                  ) : source.health.message ? (
                    <span className="block">{source.health.message}</span>
                  ) : null}
                  {source.config.kind === "jira" ? (
                    <span className="block">
                      <T>
                        The token is shared by every Jira source for{" "}
                        <Var>{source.config.email}</Var> on <Var>{source.config.siteUrl}</Var>;
                        replacing or removing it applies to all of them.
                      </T>
                    </span>
                  ) : null}
                  {source.config.kind === "sentry" ? (
                    <span className="block">
                      <T>
                        The token is shared by every Sentry source for{" "}
                        <Var>{source.config.organization}</Var> on{" "}
                        <Var>{source.config.baseUrl}</Var>; replacing or removing it applies to all
                        of them.
                      </T>
                    </span>
                  ) : null}
                </span>
              ) : undefined
            }
            control={
              <>
                {active ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!permitted}
                    onClick={() => void testSource(source)}
                  >
                    <T context="verb, tests the source connection">Test</T>
                  </Button>
                ) : null}
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!permitted}
                  onClick={() => void toggle(source)}
                >
                  {active
                    ? gt({ context: "verb, disconnects a work source" })`Disconnect`
                    : gt({ context: "verb, restores a work source" })`Restore`}
                </Button>
                {tokened ? (
                  <Menu>
                    <MenuTrigger
                      disabled={!permitted}
                      aria-label={gt`More actions for ${{ source: source.label }}`}
                      render={<Button size="icon-xs" variant="ghost" />}
                    >
                      <EllipsisIcon />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem
                        onClick={() =>
                          setReplacing((current) =>
                            current === source.sourceId ? null : source.sourceId,
                          )
                        }
                      >
                        {source.credential.configured ? gt`Replace token` : gt`Set token`}
                      </MenuItem>
                      {source.credential.configured ? (
                        <MenuItem onClick={() => void clearToken(source)}>
                          <T>Remove token</T>
                        </MenuItem>
                      ) : null}
                    </MenuPopup>
                  </Menu>
                ) : null}
              </>
            }
          >
            {closing !== null ||
            moves ||
            labelled ||
            filtered ||
            templated ||
            statused ||
            columned ||
            (replacing === source.sourceId && permitted) ||
            messages[source.sourceId] ? (
              <div className="mt-3 max-w-2xl space-y-3 pb-3.5">
                {/* Each field restarts on a new version; siblings sharing a key leave stale copies drawn. */}
                {closing !== null ? (
                  <CloseOnMergeField
                    closing={closing}
                    checked={workSourceClosesOnMerge(source.config)}
                    disabled={!permitted}
                    onChange={(checked) => void setCloseOnMerge(source, checked)}
                  />
                ) : null}
                {labelled ? (
                  <JiraLabelField
                    key={`label:${source.version}`}
                    environmentId={environmentId}
                    source={source}
                    disabled={!permitted}
                    onMessage={(text, ok) => note(source.sourceId, text, ok)}
                  />
                ) : null}
                {moves ? (
                  <JiraStatusMovesField
                    key={`moves:${source.version}`}
                    environmentId={environmentId}
                    source={source}
                    disabled={!permitted}
                    onMessage={(text, ok) => note(source.sourceId, text, ok)}
                  />
                ) : null}
                {filtered ? (
                  <SourceFiltersField
                    key={`filters:${source.version}`}
                    environmentId={environmentId}
                    source={source}
                    disabled={!permitted}
                    onMessage={(text, ok) => note(source.sourceId, text, ok)}
                  />
                ) : null}
                {templated ? (
                  <ItemTemplateField
                    key={`template:${source.version}`}
                    environmentId={environmentId}
                    source={source}
                    disabled={!permitted}
                    onMessage={(text, ok) => note(source.sourceId, text, ok)}
                  />
                ) : null}
                {statused ? (
                  <MarkdownStatusesField
                    key={`statuses:${source.version}`}
                    environmentId={environmentId}
                    source={source}
                    disabled={!permitted}
                    onMessage={(text, ok) => note(source.sourceId, text, ok)}
                  />
                ) : null}
                {columned ? (
                  <BoardColumnsField
                    key={`columns:${source.version}`}
                    environmentId={environmentId}
                    source={source}
                    disabled={!permitted}
                    onMessage={(text, ok) => note(source.sourceId, text, ok)}
                  />
                ) : null}
                {replacing === source.sourceId && permitted ? (
                  <ReplaceTokenForm
                    project={project}
                    source={source}
                    onDone={(message) => {
                      setReplacing(null);
                      if (message !== null) note(source.sourceId, message, true);
                    }}
                  />
                ) : null}
                {messages[source.sourceId] ? (
                  <SourceNotice message={messages[source.sourceId]!} />
                ) : null}
              </div>
            ) : null}
          </SettingsRow>
        );
      })}
      {!permitted ? (
        <div className="px-3 py-3 text-muted-foreground text-xs sm:px-4">
          <T>Changing Work sources needs a live connection with the settings permission.</T>
        </div>
      ) : (
        <SettingsRow
          title={gt`Add a source`}
          description={addSourceDescription}
          control={
            adding ? undefined : (
              <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
                <PlusIcon />
                <T>Add source</T>
              </Button>
            )
          }
        >
          {adding ? (
            <AddSourceForm
              project={project}
              kinds={kinds}
              closeOnMergeKinds={closeOnMergeKinds}
              onDone={(saved) => {
                setAdding(false);
                if (saved !== undefined) note(saved.sourceId, gt`Saved.`, true);
              }}
            />
          ) : null}
        </SettingsRow>
      )}
    </>
  );
}

interface SourceMessage {
  readonly text: string;
  readonly ok: boolean;
}

/** A source's last result: a test, a token change or a refusal. */
function SourceNotice({ message }: { readonly message: SourceMessage }) {
  return (
    <Alert variant={message.ok ? "success" : "error"}>
      {message.ok ? <CircleCheckIcon /> : <CircleAlertIcon />}
      <AlertDescription>{message.text}</AlertDescription>
    </Alert>
  );
}

/** A form control under its visible name, with the help that explains it. */
function Field({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="min-w-0 flex-1 space-y-1">
      <label className="block space-y-1">
        <span className="block text-muted-foreground text-xs">{label}</span>
        {children}
      </label>
      {hint ? <p className="text-muted-foreground/80 text-xs">{hint}</p> : null}
    </div>
  );
}

/** The close-on-merge switch with what it does for this kind, or only why the kind has none. */
function CloseOnMergeField({
  closing,
  checked,
  disabled,
  onChange,
}: {
  readonly closing: { readonly offered: boolean; readonly text: string };
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const resolve = useMessages();
  return (
    <div className="space-y-1">
      {closing.offered ? (
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} />
          {resolve(WORK_CLOSE_ON_MERGE_LABEL)}
        </label>
      ) : null}
      <p className="text-muted-foreground text-xs">{closing.text}</p>
    </div>
  );
}

/** The one label a stored Jira source lists and creates its issues with. */
function JiraLabelField({
  environmentId,
  source,
  disabled,
  onMessage,
}: {
  readonly environmentId: EnvironmentId;
  readonly source: WorkSource;
  readonly disabled: boolean;
  readonly onMessage: (text: string, ok: boolean) => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(workCommands.saveSource);
  const [draft, setDraft] = useState(() => jiraLabelDraft(source));
  const [saving, setSaving] = useState(false);
  const input = jiraLabelSave(source, draft);

  const submit = async () => {
    if (input === null) return;
    setSaving(true);
    const result = await save({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") onMessage(workCommandError(result), false);
    else onMessage(gt`Saved.`, true);
  };

  return (
    <div className="space-y-1">
      <div className="flex items-end gap-2">
        <Field label={gt`Label`}>
          <Input
            size="sm"
            placeholder={gt({ context: "no Jira label chosen" })`None`}
            value={draft}
            disabled={disabled}
            onChange={(event) => setDraft(event.target.value)}
          />
        </Field>
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || saving || input === null}
          onClick={() => void submit()}
        >
          <T context="verb, saves the Jira label">Save</T>
        </Button>
      </div>
      <p className="text-muted-foreground/80 text-xs">
        {gt`Only issues with this label are listed here, and issues created here get it. A Jira project that spans several repositories uses one label per repository.`}
      </p>
    </div>
  );
}

/** The filters of a Sentry source, for a new source and for a stored one. */
function SentryFilterInputs({
  draft,
  disabled = false,
  onChange,
}: {
  readonly draft: SentryFiltersDraft;
  readonly disabled?: boolean;
  readonly onChange: (draft: SentryFiltersDraft) => void;
}) {
  const gt = useGT();
  return (
    <>
      <div className="flex flex-wrap gap-3">
        <Field label={gt`Issue search`}>
          <Input
            size="sm"
            font="mono"
            placeholder={SENTRY_QUERY}
            value={draft.query}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, query: event.target.value })}
          />
        </Field>
        <Field
          label={gt({ context: "Sentry environment filter" })`Environment`}
          hint={gt`Optional.`}
        >
          <Input
            size="sm"
            placeholder="production"
            value={draft.environment}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, environment: event.target.value })}
          />
        </Field>
      </div>
      <Field
        label={gt`Stack frame path prefix`}
        hint={gt`Optional. Removed from the front of stack frame paths, so they name files of this repository.`}
      >
        <Input
          size="sm"
          font="mono"
          placeholder="/app/"
          value={draft.stripPathPrefix}
          disabled={disabled}
          onChange={(event) => onChange({ ...draft, stripPathPrefix: event.target.value })}
        />
      </Field>
    </>
  );
}

/** The filters of a SonarQube backlog, for a new source and for a stored one. */
function CodeQualityFilterInputs({
  draft,
  disabled = false,
  onChange,
}: {
  readonly draft: CodeQualityFiltersDraft;
  readonly disabled?: boolean;
  readonly onChange: (draft: CodeQualityFiltersDraft) => void;
}) {
  const gt = useGT();
  return (
    <>
      <div className="flex flex-wrap gap-3">
        <Field
          label={gt`Severities`}
          hint={gt`Any of ${{ values: WORK_CODE_QUALITY_SEVERITIES.join(", ") }}. Empty lists every severity.`}
        >
          <Input
            size="sm"
            font="mono"
            // oxlint-disable-next-line t3code/no-untranslated-copy -- SonarQube's own severity names
            placeholder="BLOCKER, HIGH"
            value={draft.severities}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, severities: event.target.value })}
          />
        </Field>
        <Field
          label={gt`Software qualities`}
          hint={gt`Any of ${{ values: WORK_CODE_QUALITY_SOFTWARE_QUALITIES.join(", ") }}. Empty lists every quality.`}
        >
          <Input
            size="sm"
            font="mono"
            placeholder="SECURITY"
            value={draft.qualities}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, qualities: event.target.value })}
          />
        </Field>
      </div>
      <div className="flex flex-wrap gap-3">
        <Field label={gt`Rule keys`} hint={gt`Optional. Only these rules, separated by commas.`}>
          <Input
            size="sm"
            font="mono"
            placeholder="java:S2068"
            value={draft.ruleKeys}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, ruleKeys: event.target.value })}
          />
        </Field>
        <Field
          label={gt`Path filter`}
          hint={gt`Optional. A folder, or a glob such as ${{ example: "src/**/*.ts" }}.`}
        >
          <Input
            size="sm"
            font="mono"
            placeholder="src/"
            value={draft.pathFilter}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, pathFilter: event.target.value })}
          />
        </Field>
      </div>
    </>
  );
}

/** A stored Sentry or SonarQube source's filters, saved in place. */
function SourceFiltersField({
  environmentId,
  source,
  disabled,
  onMessage,
}: {
  readonly environmentId: EnvironmentId;
  readonly source: WorkSource;
  readonly disabled: boolean;
  readonly onMessage: (text: string, ok: boolean) => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(workCommands.saveSource);
  const [draft, setDraft] = useState(() => sourceFiltersDraft(source));
  const [saving, setSaving] = useState(false);
  if (draft === null) return null;
  const input = sourceFiltersSave(source, draft);

  const submit = async () => {
    if (input === null) return;
    setSaving(true);
    const result = await save({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") onMessage(workCommandError(result), false);
    else onMessage(gt`Saved.`, true);
  };

  return (
    <div className="space-y-3">
      {draft.kind === "sentry" ? (
        <SentryFilterInputs draft={draft} disabled={disabled} onChange={setDraft} />
      ) : (
        <CodeQualityFilterInputs draft={draft} disabled={disabled} onChange={setDraft} />
      )}
      <Button
        size="xs"
        variant="outline"
        disabled={disabled || saving || input === null}
        onClick={() => void submit()}
      >
        <T context="verb, saves a work source's filters">Save filters</T>
      </Button>
    </div>
  );
}

/** The ticket format a source's Break down and New item follow. */
function ItemTemplateField({
  environmentId,
  source,
  disabled,
  onMessage,
}: {
  readonly environmentId: EnvironmentId;
  readonly source: WorkSource;
  readonly disabled: boolean;
  readonly onMessage: (text: string, ok: boolean) => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(workCommands.saveSource);
  const [draft, setDraft] = useState(() => workItemTemplateDraft(source) ?? "");
  const [saving, setSaving] = useState(false);
  const input = workItemTemplateSave(source, draft);

  const submit = async () => {
    if (input === null) return;
    setSaving(true);
    const result = await save({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") onMessage(workCommandError(result), false);
    else onMessage(gt`Saved.`, true);
  };

  return (
    <div className="space-y-1">
      <Field
        label={gt`Item template`}
        hint={gt`Break down writes each proposed item in this format, and New item starts its description with it.`}
      >
        <Textarea
          size="sm"
          rows={4}
          maxLength={WORK_ITEM_TEMPLATE_MAX_CHARS}
          placeholder={gt({ context: "no item template set" })`None`}
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
        />
      </Field>
      <div className="flex justify-end">
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || saving || input === null}
          onClick={() => void submit()}
        >
          <T context="verb, saves the item template">Save</T>
        </Button>
      </div>
    </div>
  );
}

/**
 * The statuses of a source's workflow the Work board shows as columns, in the workflow's order.
 * A workflow of Work's own four statuses has nothing to choose, so it shows nothing.
 */
function BoardColumnsField({
  environmentId,
  source,
  disabled,
  onMessage,
}: {
  readonly environmentId: EnvironmentId;
  readonly source: WorkSource;
  readonly disabled: boolean;
  readonly onMessage: (text: string, ok: boolean) => void;
}) {
  const gt = useGT();
  const save = useAtomCommand(workCommands.saveSource);
  const workflow =
    useEnvironmentQuery(
      workEnvironment.workflow({ environmentId, input: { sourceId: source.sourceId } }),
    ).data?.statuses ?? null;
  const [draft, setDraft] = useState<ReadonlySet<string> | null>(null);
  const [saving, setSaving] = useState(false);
  if (workflow === null || !workBoardColumnsOffered(workflow)) return null;
  const checked = draft ?? workBoardColumnsDraft(source, workflow);
  const input = workBoardColumnsSave(source, workflow, checked);

  const submit = async () => {
    if (input === null) return;
    setSaving(true);
    const result = await save({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") onMessage(workCommandError(result), false);
    else onMessage(gt`Saved.`, true);
  };

  return (
    <div className="space-y-2">
      <fieldset className="space-y-1.5">
        <legend className="mb-1.5 text-muted-foreground text-xs">
          <T>Board columns</T>
        </legend>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-3 gap-y-1.5">
          {workflow.map((status) => (
            <label key={status.id} className="flex min-w-0 items-center gap-2 text-sm">
              <Checkbox
                checked={checked.has(status.id)}
                disabled={disabled}
                onCheckedChange={(on) => {
                  const next = new Set(checked);
                  if (on) next.add(status.id);
                  else next.delete(status.id);
                  setDraft(next);
                }}
              />
              <span className="truncate">{status.name}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex items-center justify-between gap-3">
        <p className="text-muted-foreground text-xs">
          <T>
            The board shows a column for each status checked. An item in another status shows in the
            nearest column of the same kind, or under Other statuses.
          </T>
        </p>
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || saving || input === null}
          onClick={() => void submit()}
        >
          <T context="verb, saves the board columns">Save</T>
        </Button>
      </div>
    </div>
  );
}

/**
 * The statuses a Jira source moves its issues to, each one of the project's status names, which
 * the fields offer once the project's statuses are read.
 */
function JiraStatusMovesField({
  environmentId,
  source,
  disabled,
  onMessage,
}: {
  readonly environmentId: EnvironmentId;
  readonly source: WorkSource;
  readonly disabled: boolean;
  readonly onMessage: (text: string, ok: boolean) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const test = useAtomCommand(workCommands.testSource);
  const save = useAtomCommand(workCommands.saveSource);
  const stored = jiraStatusMoveDraft(source);
  const [draft, setDraft] = useState(stored);
  const [statusNames, setStatusNames] = useState<ReadonlyArray<string> | null>(null);
  const [saving, setSaving] = useState(false);
  const listId = `work-jira-statuses-${source.sourceId}`;
  const changed = WORK_JIRA_MOVE_MOMENTS.some((moment) => draft[moment].trim() !== stored[moment]);

  /** The project's status names, read once; a string says why they could not be. */
  const loadStatusNames = async (): Promise<ReadonlyArray<string> | string> => {
    if (statusNames !== null) return statusNames;
    // Without the stored names, so a status the project dropped since does not refuse the read.
    const config =
      source.config.kind === "jira"
        ? { ...source.config, startStatus: null, pullRequestStatus: null, mergeStatus: null }
        : source.config;
    const result = await test({
      environmentId,
      input: { projectId: source.projectId, sourceId: source.sourceId, config },
    });
    if (result._tag === "Failure") return workCommandError(result);
    if (!result.value.ok) return result.value.message ?? gt`The source could not be read.`;
    const names = result.value.statusNames ?? [];
    setStatusNames(names);
    return names;
  };

  /** Saves the names typed, answering with what to tell the owner. */
  const saveNames = async (): Promise<{ readonly text: string; readonly ok: boolean }> => {
    const names = await loadStatusNames();
    if (typeof names === "string") return { text: names, ok: false };
    const planned = jiraStatusMovesSave(source, draft, names);
    if (planned === null) return { text: gt`The source could not be read.`, ok: false };
    if ("missing" in planned) {
      return {
        text: gt`This Jira project has no status named ${{ names: planned.missing.join(", ") }}.`,
        ok: false,
      };
    }
    const result = await save({ environmentId, input: planned.input });
    return result._tag === "Failure"
      ? { text: workCommandError(result), ok: false }
      : { text: gt`Saved.`, ok: true };
  };

  const submit = async () => {
    setSaving(true);
    const outcome = await saveNames();
    setSaving(false);
    onMessage(outcome.text, outcome.ok);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row">
        {WORK_JIRA_MOVE_MOMENTS.map((moment) => (
          <Field key={moment} label={resolve(WORK_JIRA_MOVE_LABELS[moment])}>
            <Input
              size="sm"
              list={listId}
              placeholder={gt({ context: "no Jira status chosen" })`None`}
              value={draft[moment]}
              disabled={disabled}
              onFocus={() => void loadStatusNames()}
              onChange={(event) =>
                setDraft((previous) => ({ ...previous, [moment]: event.target.value }))
              }
            />
          </Field>
        ))}
      </div>
      <datalist id={listId}>
        {(statusNames ?? []).map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <div className="flex items-center justify-between gap-3">
        <p className="text-muted-foreground text-xs">
          <T>
            Work moves the issue through the one transition to each status named. The merge status
            applies while closing on merge is on.
          </T>
        </p>
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || saving || !changed}
          onClick={() => void submit()}
        >
          <T context="verb, saves the Jira statuses">Save</T>
        </Button>
      </div>
    </div>
  );
}

function AddSourceForm({
  project,
  kinds,
  closeOnMergeKinds,
  onDone,
}: {
  project: EnvironmentProject;
  kinds: ReadonlyArray<WorkSourceKind>;
  closeOnMergeKinds: ReadonlySet<WorkSourceKind>;
  /** The source once saved; none when the form was cancelled. */
  onDone: (saved?: WorkSource) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const save = useAtomCommand(workCommands.saveSource);
  const identity = project.repositoryIdentity;
  const [kind, setKind] = useState<WorkSourceKind>(kinds[0] ?? "markdown");
  const [directory, setDirectory] = useState<string>(WORK_DEFAULT_MARKDOWN_SOURCE.config.directory);
  const [autoStart, setAutoStart] = useState<boolean>(
    WORK_DEFAULT_MARKDOWN_SOURCE.config.autoStart,
  );
  const [closeOnMerge, setCloseOnMerge] = useState(false);
  const [owner, setOwner] = useState(identity?.owner ?? "");
  const [name, setName] = useState(identity?.name ?? "");
  const [host, setHost] = useState("github.com");
  const [siteUrl, setSiteUrl] = useState("");
  const [projectKey, setProjectKey] = useState("");
  const [email, setEmail] = useState("");
  const [jiraLabel, setJiraLabel] = useState("");
  const [sentryUrl, setSentryUrl] = useState(SENTRY_URL);
  const [organization, setOrganization] = useState("");
  const [sentryProjects, setSentryProjects] = useState("");
  const [sentryFilters, setSentryFilters] = useState(NEW_SENTRY_FILTERS);
  const [codeQualityFilters, setCodeQualityFilters] = useState(NEW_CODE_QUALITY_FILTERS);
  const [token, setToken] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const closing = workCloseOnMerge({ kind, kinds: closeOnMergeKinds }, resolve);
  // Left out when off, so a new source reads as off and an older server is sent nothing new.
  const closes = closing?.offered === true && closeOnMerge ? { closeOnMerge: true } : {};
  const projects = sentryProjects
    .split(/[\s,]+/)
    .map((slug) => slug.trim().toLowerCase())
    .filter((slug) => slug.length > 0);
  const config: WorkSourceConfig | null =
    kind === "markdown"
      ? directory.trim().length === 0
        ? null
        : { kind, directory: directory.trim().replace(/\/+$/, ""), autoStart, ...closes }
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
                ...jiraLabelConfig(jiraLabel),
                ...closes,
              }
            : null
          : kind === "code-quality"
            ? { kind, ...codeQualityFiltersConfig(codeQualityFilters) }
            : sentryUrl.trim() && organization.trim() && projects.length > 0
              ? {
                  kind,
                  baseUrl: sentryUrl.trim(),
                  organization: organization.trim().toLowerCase(),
                  projects,
                  ...sentryFiltersConfig(sentryFilters),
                  ...closes,
                }
              : null;
  const label =
    config === null
      ? ""
      : config.kind === "markdown"
        ? WORK_DEFAULT_MARKDOWN_SOURCE.label
        : config.kind === "github"
          ? `${config.owner}/${config.name}`
          : config.kind === "jira"
            ? config.projectKey
            : config.kind === "code-quality"
              ? gt`SonarQube backlog`
              : `${config.organization}/${config.projects.join(", ")}`;

  const submit = async () => {
    if (config === null) return;
    setPending(true);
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
    setToken("");
    if (result._tag === "Success") onDone(result.value);
    else setError(workCommandError(result));
  };

  return (
    <div className="mt-3 max-w-2xl space-y-3 pb-3.5">
      {kinds.length > 1 ? (
        <Field label={gt({ context: "type of work source" })`Kind`}>
          <Select value={kind} onValueChange={(value) => setKind(value as WorkSourceKind)}>
            <SelectTrigger aria-label={gt`Source kind`} className="w-44" size="sm">
              <SelectValue>{SOURCE_KIND_LABELS[kind]}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {kinds.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  {SOURCE_KIND_LABELS[entry]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </Field>
      ) : null}
      {kind === "markdown" ? (
        <>
          <Field
            label={gt`Task folder`}
            hint={gt`A folder of the project's main checkout. It is created if missing; commit task files like any other change.`}
          >
            <Input
              size="sm"
              font="mono"
              placeholder={WORK_DEFAULT_MARKDOWN_SOURCE.config.directory}
              value={directory}
              onChange={(event) => setDirectory(event.target.value)}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={autoStart} onCheckedChange={setAutoStart} />
            <T>Mark as in progress on start</T>
          </label>
        </>
      ) : null}
      {kind === "github" ? (
        <>
          <div className="flex flex-wrap gap-3">
            <Field label={gt({ context: "GitHub repository owner" })`Owner`}>
              <Input
                size="sm"
                placeholder="owner"
                value={owner}
                onChange={(event) => setOwner(event.target.value)}
              />
            </Field>
            <Field label={gt({ context: "GitHub repository name" })`Repository`}>
              <Input
                size="sm"
                placeholder="repository"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          </div>
          <Field
            label={gt`GitHub host`}
            hint={gt`Uses the GitHub token from Source Control settings; it needs Issues read and write.`}
          >
            <Input
              size="sm"
              placeholder="github.com"
              value={host}
              onChange={(event) => setHost(event.target.value)}
            />
          </Field>
        </>
      ) : null}
      {kind === "jira" ? (
        <>
          <Field label={gt`Jira site`}>
            <Input
              size="sm"
              type="url"
              placeholder="https://your-site.atlassian.net"
              value={siteUrl}
              onChange={(event) => setSiteUrl(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-3">
            <Field label={gt`Project key`}>
              <Input
                size="sm"
                placeholder="PROJ"
                value={projectKey}
                onChange={(event) => setProjectKey(event.target.value)}
              />
            </Field>
            <Field label={gt`Atlassian email`}>
              <Input
                size="sm"
                type="email"
                autoComplete="email"
                placeholder="you@company.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </Field>
          </div>
          <Field
            label={gt`Label`}
            hint={gt`Only issues with this label are listed here, and issues created here get it. A Jira project that spans several repositories uses one label per repository.`}
          >
            <Input
              size="sm"
              placeholder={gt({ context: "no Jira label chosen" })`None`}
              value={jiraLabel}
              onChange={(event) => setJiraLabel(event.target.value)}
            />
          </Field>
          <Field
            label={gt`API token`}
            hint={gt`An unscoped Atlassian API token. It stays on the server and is shared by every source on this site and account.`}
          >
            <SecretInput
              placeholder={gt`API token`}
              value={token}
              onChange={(event) => setToken(event.target.value)}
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
            <Input
              size="sm"
              type="url"
              placeholder={SENTRY_URL}
              value={sentryUrl}
              onChange={(event) => setSentryUrl(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap gap-3">
            <Field label={gt`Organization slug`}>
              <Input
                size="sm"
                placeholder="organization"
                value={organization}
                onChange={(event) => setOrganization(event.target.value)}
              />
            </Field>
            <Field label={gt`Project slugs`} hint={gt`One or more, separated by commas.`}>
              <Input
                size="sm"
                // oxlint-disable-next-line t3code/no-untranslated-copy -- example project slugs
                placeholder="web, api"
                value={sentryProjects}
                onChange={(event) => setSentryProjects(event.target.value)}
              />
            </Field>
          </div>
          <SentryFilterInputs draft={sentryFilters} onChange={setSentryFilters} />
          <Field
            label={gt`Auth token`}
            hint={gt`A personal token with org:read, project:read and event:read, plus event:write to resolve issues and add notes. It stays on the server and is shared by every source on this site and organization.`}
          >
            <SecretInput
              placeholder={gt`Auth token`}
              value={token}
              onChange={(event) => setToken(event.target.value)}
            />
          </Field>
        </>
      ) : null}
      {kind === "code-quality" ? (
        <>
          <CodeQualityFilterInputs draft={codeQualityFilters} onChange={setCodeQualityFilters} />
          <p className="text-muted-foreground text-xs">
            <T>
              Lists the main branch's issues, one item per rule and file, through the SonarQube
              connection in this project's settings. An item is done once an analysis no longer
              finds its issues.
            </T>
          </p>
        </>
      ) : null}
      {closing !== null ? (
        <CloseOnMergeField
          closing={closing}
          checked={closeOnMerge}
          disabled={pending}
          onChange={setCloseOnMerge}
        />
      ) : null}
      {error ? <SourceNotice message={{ text: error, ok: false }} /> : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => onDone()}>
          <T>Cancel</T>
        </Button>
        <Button size="sm" disabled={pending || config === null} onClick={() => void submit()}>
          {pending ? gt`Adding…` : gt`Add source`}
        </Button>
      </div>
    </div>
  );
}

/**
 * Repairs an expired or cleared Jira or Sentry token in place. The server tests the token before
 * storing it and applies it to every source sharing the site and account, so nothing is
 * disconnected.
 */
function ReplaceTokenForm({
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
    if (apiToken.length === 0) return;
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
    // The token is sent once and never kept here.
    setToken("");
    if (result._tag === "Success") {
      onDone(gt`Token replaced for every source on this site and account.`);
    } else setError(workCommandError(result));
  };
  return (
    <div className="space-y-3">
      <Field label={gt`New API token`}>
        <SecretInput
          placeholder={gt`New API token`}
          value={token}
          onChange={(event) => setToken(event.target.value)}
        />
      </Field>
      {error ? <SourceNotice message={{ text: error, ok: false }} /> : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => onDone(null)}>
          <T>Cancel</T>
        </Button>
        <Button
          size="sm"
          disabled={pending || token.trim().length === 0}
          onClick={() => void submit()}
        >
          {pending ? gt`Testing…` : gt`Save token`}
        </Button>
      </div>
    </div>
  );
}
