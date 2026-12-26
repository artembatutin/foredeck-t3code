import {
  WORK_CLOSE_ON_MERGE_LABEL,
  WORK_JIRA_MOVE_LABELS,
  workCloseOnMerge,
  workItemTemplateDraft,
  workItemTemplateSave,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  WORK_CODE_QUALITY_SEVERITIES,
  WORK_CODE_QUALITY_SOFTWARE_QUALITIES,
  WORK_ITEM_TEMPLATE_MAX_CHARS,
  WORK_JIRA_MOVE_MOMENTS,
  type WorkSource,
  type WorkSourceConfig,
  type WorkSourceKind,
  type WorkSourceSaveInput,
  workSourcePickupStatus,
} from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages } from "gt-react";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { SecretInput } from "../../components/settings/SecretInput";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdSwitchRow } from "../settings-rows";
import {
  workBoardColumnsDraft,
  workBoardColumnsOffered,
  workBoardColumnsSave,
} from "./boardColumns";
import { jiraStatusMoveDraft, jiraStatusMovesSave } from "./jiraStatusMoves";
import { BoardColumnsField } from "./BoardColumnsField";
import { MarkdownStatusesField } from "./MarkdownStatusesField";
import { markdownStatusesDraft, markdownStatusesSave } from "./markdownStatuses";
import { SOURCE_KIND_LABELS, workCommandError } from "./shared";
import {
  newSourceFields,
  newSourceLabel,
  SENTRY_URL,
  type SourceFieldsDraft,
  sourceFieldsConfig,
  storedSourceFields,
} from "./sourceForm";
import {
  SENTRY_QUERY,
  type CodeQualityFiltersDraft,
  type SentryFiltersDraft,
} from "./sourceFilters";
import { workCommands, workEnvironment } from "./state";

export interface SourceMessage {
  readonly text: string;
  readonly ok: boolean;
}

/** A source's last result: a test, a token change or a refusal. */
export function SourceNotice({ message }: { readonly message: SourceMessage }) {
  return (
    <Alert variant={message.ok ? "success" : "error"}>
      {message.ok ? <CircleCheckIcon /> : <CircleAlertIcon />}
      <AlertDescription>{message.text}</AlertDescription>
    </Alert>
  );
}

/** A form control under its visible name, half the form's width unless wide. */
export function Field({
  label,
  hint,
  wide = false,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly wide?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0 space-y-1", wide && "sm:col-span-2")}>
      <label className="block space-y-1">
        <span className="block text-muted-foreground text-xs">{label}</span>
        {children}
      </label>
      {hint ? <p className="text-muted-foreground/80 text-xs">{hint}</p> : null}
    </div>
  );
}

/** The columns every source form lines its fields up in, across the card to its buttons' edge. */
export const SOURCE_FORM_GRID = "grid gap-3 sm:grid-cols-2";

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
    <div className="sm:col-span-2">
      {closing.offered ? (
        <FdSwitchRow
          label={resolve(WORK_CLOSE_ON_MERGE_LABEL)}
          help={closing.text}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onChange}
        />
      ) : (
        <p className="text-muted-foreground text-xs">{closing.text}</p>
      )}
    </div>
  );
}

/** The filters of a Sentry source. */
function SentryFilterInputs({
  draft,
  disabled,
  onChange,
}: {
  readonly draft: SentryFiltersDraft;
  readonly disabled: boolean;
  readonly onChange: (draft: SentryFiltersDraft) => void;
}) {
  const gt = useGT();
  return (
    <>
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
      <Field label={gt({ context: "Sentry environment filter" })`Environment`} hint={gt`Optional.`}>
        <Input
          size="sm"
          placeholder="production"
          value={draft.environment}
          disabled={disabled}
          onChange={(event) => onChange({ ...draft, environment: event.target.value })}
        />
      </Field>
      <Field
        wide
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

/** The filters of a SonarQube backlog. */
function CodeQualityFilterInputs({
  draft,
  disabled,
  onChange,
}: {
  readonly draft: CodeQualityFiltersDraft;
  readonly disabled: boolean;
  readonly onChange: (draft: CodeQualityFiltersDraft) => void;
}) {
  const gt = useGT();
  return (
    <>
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
    </>
  );
}

/** The fields Add source sets for a kind; a stored source's card shows the same. */
function SourceKindFields({
  fields,
  disabled,
  token,
  onChange,
}: {
  readonly fields: SourceFieldsDraft;
  readonly disabled: boolean;
  /** The token field of a new source; a stored one replaces its token from its card's menu. */
  readonly token: { readonly value: string; readonly onChange: (value: string) => void } | null;
  readonly onChange: (patch: Partial<SourceFieldsDraft>) => void;
}) {
  const gt = useGT();
  switch (fields.kind) {
    case "markdown":
      return (
        <>
          <Field
            label={gt`Task folder`}
            hint={gt`A folder of the project's main checkout. It is created if missing; commit task files like any other change.`}
          >
            <Input
              size="sm"
              font="mono"
              placeholder={newSourceFields("markdown").directory}
              value={fields.directory}
              disabled={disabled}
              onChange={(event) => onChange({ directory: event.target.value })}
            />
          </Field>
          <FdSwitchRow
            className="sm:col-span-2"
            label={<T>Mark as in progress on start</T>}
            checked={fields.autoStart}
            disabled={disabled}
            onCheckedChange={(autoStart) => onChange({ autoStart })}
          />
        </>
      );
    case "github":
      return (
        <>
          <Field label={gt({ context: "GitHub repository owner" })`Owner`}>
            <Input
              size="sm"
              placeholder="owner"
              value={fields.owner}
              disabled={disabled}
              onChange={(event) => onChange({ owner: event.target.value })}
            />
          </Field>
          <Field label={gt({ context: "GitHub repository name" })`Repository`}>
            <Input
              size="sm"
              placeholder="repository"
              value={fields.name}
              disabled={disabled}
              onChange={(event) => onChange({ name: event.target.value })}
            />
          </Field>
          <Field
            label={gt`GitHub host`}
            hint={gt`Uses the GitHub token from Source Control settings; it needs Issues read and write.`}
          >
            <Input
              size="sm"
              placeholder="github.com"
              value={fields.host}
              disabled={disabled}
              onChange={(event) => onChange({ host: event.target.value })}
            />
          </Field>
        </>
      );
    case "jira":
      return (
        <>
          <Field label={gt`Jira site`}>
            <Input
              size="sm"
              type="url"
              placeholder="https://your-site.atlassian.net"
              value={fields.siteUrl}
              disabled={disabled}
              onChange={(event) => onChange({ siteUrl: event.target.value })}
            />
          </Field>
          <Field label={gt`Project key`}>
            <Input
              size="sm"
              placeholder="PROJ"
              value={fields.projectKey}
              disabled={disabled}
              onChange={(event) => onChange({ projectKey: event.target.value })}
            />
          </Field>
          <Field label={gt`Atlassian email`}>
            <Input
              size="sm"
              type="email"
              autoComplete="email"
              placeholder="you@company.com"
              value={fields.email}
              disabled={disabled}
              onChange={(event) => onChange({ email: event.target.value })}
            />
          </Field>
          <Field
            label={gt`Label`}
            hint={gt`Only issues with this label are listed here, and issues created here get it. A Jira project that spans several repositories uses one label per repository.`}
          >
            <Input
              size="sm"
              placeholder={gt({ context: "no Jira label chosen" })`None`}
              value={fields.jiraLabel}
              disabled={disabled}
              onChange={(event) => onChange({ jiraLabel: event.target.value })}
            />
          </Field>
          {token ? (
            <Field
              wide
              label={gt`API token`}
              hint={gt`An unscoped Atlassian API token. It stays on the server and is shared by every source on this site and account.`}
            >
              <SecretInput
                placeholder={gt`API token`}
                value={token.value}
                onChange={(event) => token.onChange(event.target.value)}
              />
            </Field>
          ) : null}
        </>
      );
    case "sentry":
      return (
        <>
          <Field
            label={gt`Sentry site`}
            hint={gt`A regional organization uses its region's URL, such as https://de.sentry.io; a self-hosted site uses its own.`}
          >
            <Input
              size="sm"
              type="url"
              placeholder={SENTRY_URL}
              value={fields.sentryUrl}
              disabled={disabled}
              onChange={(event) => onChange({ sentryUrl: event.target.value })}
            />
          </Field>
          <Field label={gt`Organization slug`}>
            <Input
              size="sm"
              placeholder="organization"
              value={fields.organization}
              disabled={disabled}
              onChange={(event) => onChange({ organization: event.target.value })}
            />
          </Field>
          <Field label={gt`Project slugs`} hint={gt`One or more, separated by commas.`}>
            <Input
              size="sm"
              // oxlint-disable-next-line t3code/no-untranslated-copy -- example project slugs
              placeholder="web, api"
              value={fields.sentryProjects}
              disabled={disabled}
              onChange={(event) => onChange({ sentryProjects: event.target.value })}
            />
          </Field>
          <SentryFilterInputs
            draft={fields.sentryFilters}
            disabled={disabled}
            onChange={(sentryFilters) => onChange({ sentryFilters })}
          />
          {token ? (
            <Field
              wide
              label={gt`Auth token`}
              hint={gt`A personal token with org:read, project:read and event:read, plus event:write to resolve issues and add notes. It stays on the server and is shared by every source on this site and organization.`}
            >
              <SecretInput
                placeholder={gt`Auth token`}
                value={token.value}
                onChange={(event) => token.onChange(event.target.value)}
              />
            </Field>
          ) : null}
        </>
      );
    case "code-quality":
      return (
        <>
          <CodeQualityFilterInputs
            draft={fields.codeQualityFilters}
            disabled={disabled}
            onChange={(codeQualityFilters) => onChange({ codeQualityFilters })}
          />
          <p className="text-muted-foreground text-xs sm:col-span-2">
            <T>
              Lists the main branch's issues, one item per rule and file, through the SonarQube
              connection in this project's settings. An item is done once an analysis no longer
              finds its issues.
            </T>
          </p>
        </>
      );
  }
}

/** The kind of a new source, or of a stored one, which cannot change. */
function KindField({
  kind,
  kinds,
  onChange,
}: {
  readonly kind: WorkSourceKind;
  readonly kinds: ReadonlyArray<WorkSourceKind> | null;
  readonly onChange: (kind: WorkSourceKind) => void;
}) {
  const gt = useGT();
  return (
    <Field label={gt({ context: "type of work source" })`Kind`}>
      <Select
        value={kind}
        disabled={kinds === null}
        onValueChange={(value) => onChange(value as WorkSourceKind)}
      >
        <SelectTrigger aria-label={gt`Source kind`} size="sm">
          <SelectValue>{SOURCE_KIND_LABELS[kind]}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {(kinds ?? [kind]).map((entry) => (
            <SelectItem key={entry} value={entry}>
              {SOURCE_KIND_LABELS[entry]}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </Field>
  );
}

/** Add source: a new source's fields, saved with Add source. */
export function NewSourceForm({
  project,
  kinds,
  closeOnMergeKinds,
  onDone,
}: {
  readonly project: EnvironmentProject;
  readonly kinds: ReadonlyArray<WorkSourceKind>;
  readonly closeOnMergeKinds: ReadonlySet<WorkSourceKind>;
  /** The source once saved; none when the form was cancelled. */
  readonly onDone: (saved?: WorkSource) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const save = useAtomCommand(workCommands.saveSource);
  const [fields, setFields] = useState(() =>
    newSourceFields(kinds[0] ?? "markdown", project.repositoryIdentity),
  );
  const [token, setToken] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closing = workCloseOnMerge({ kind: fields.kind, kinds: closeOnMergeKinds }, resolve);
  const config = sourceFieldsConfig(fields, closing?.offered === true);

  const submit = async () => {
    if (config === null) return;
    setPending(true);
    const result = await save({
      environmentId: project.environmentId,
      input: {
        projectId: project.id,
        label: newSourceLabel(config, gt`SonarQube backlog`),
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
    <div className="mt-3 space-y-3 pb-3.5">
      <div className={SOURCE_FORM_GRID}>
        {kinds.length > 1 ? (
          <KindField
            kind={fields.kind}
            kinds={kinds}
            onChange={(kind) => setFields((current) => ({ ...current, kind }))}
          />
        ) : null}
        <SourceKindFields
          fields={fields}
          disabled={pending}
          token={{ value: token, onChange: setToken }}
          onChange={(patch) => setFields((current) => ({ ...current, ...patch }))}
        />
        {closing !== null ? (
          <CloseOnMergeField
            closing={closing}
            checked={fields.closeOnMerge}
            disabled={pending}
            onChange={(closeOnMerge) => setFields((current) => ({ ...current, closeOnMerge }))}
          />
        ) : null}
      </div>
      {error ? <SourceNotice message={{ text: error, ok: false }} /> : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" disabled={pending} onClick={() => onDone()}>
          <T>Cancel</T>
        </Button>
        <Button size="sm" disabled={pending || config === null} onClick={() => void submit()}>
          {pending ? gt`Adding…` : gt`Add source`}
        </Button>
      </div>
    </div>
  );
}

const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * A stored source's card: the fields Add source set, with its kind read-only, and the settings a
 * source gains once stored. One Save sends every change together. Remount it on a new version,
 * so the fields start over from what was saved.
 */
export function StoredSourceForm({
  environmentId,
  source,
  closeOnMergeKinds,
  statusMoves,
  boardColumns,
  pickupStatus,
  disabled,
  saved,
  onSaved,
  onMessage,
}: {
  readonly environmentId: EnvironmentId;
  readonly source: WorkSource;
  readonly closeOnMergeKinds: ReadonlySet<WorkSourceKind>;
  /** The server moves Jira issues to the statuses a source names. */
  readonly statusMoves: boolean;
  /** The server reads a source's workflow and keeps the board columns it chooses. */
  readonly boardColumns: boolean;
  /** The server keeps the status Factory picks a source's items up from. */
  readonly pickupStatus: boolean;
  readonly disabled: boolean;
  /** The last save of this source succeeded; shown until a field changes. */
  readonly saved: boolean;
  readonly onSaved: () => void;
  readonly onMessage: (text: string, ok: boolean) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const save = useAtomCommand(workCommands.saveSource);
  const test = useAtomCommand(workCommands.testSource);
  const { config: stored } = source;
  const closing = workCloseOnMerge(
    { kind: source.kind, kinds: closeOnMergeKinds, source },
    resolve,
  );
  const columned = boardColumns && (stored.kind === "jira" || stored.kind === "markdown");
  const workflow =
    useEnvironmentQuery(
      columned
        ? workEnvironment.workflow({ environmentId, input: { sourceId: source.sourceId } })
        : null,
    ).data?.statuses ?? null;
  const shownWorkflow = workflow !== null && workBoardColumnsOffered(workflow) ? workflow : null;

  const [initial] = useState(() => ({
    fields: storedSourceFields(source),
    template: workItemTemplateDraft(source),
    statuses: markdownStatusesDraft(source),
    moves: jiraStatusMoveDraft(source),
  }));
  const [fields, setFields] = useState(initial.fields);
  const [template, setTemplate] = useState(initial.template);
  const [statuses, setStatuses] = useState(initial.statuses);
  const [columns, setColumns] = useState<ReadonlyArray<string> | null>(null);
  const storedPickup = workSourcePickupStatus(stored);
  const [pickup, setPickup] = useState(storedPickup);
  const pickupOffered = pickupStatus && shownWorkflow !== null;
  const pickupChoices = (shownWorkflow ?? []).filter((status) => status.status === "todo");
  const [moves, setMoves] = useState(initial.moves);
  const [statusNames, setStatusNames] = useState<ReadonlyArray<string> | null>(null);
  const [saving, setSaving] = useState(false);
  const moved = statusMoves && stored.kind === "jira";
  const movesChanged =
    moved &&
    WORK_JIRA_MOVE_MOMENTS.some((moment) => moves[moment].trim() !== initial.moves[moment]);

  /** The config every field but the Jira statuses stands for; null while one cannot be saved. */
  const planned = ((): WorkSourceConfig | null => {
    const base = sourceFieldsConfig(fields, closing?.offered === true, stored);
    if (base === null) return null;
    let current = { ...source, config: base };
    const apply = (input: WorkSourceSaveInput | null) => {
      if (input !== null) current = { ...current, config: input.config };
    };
    if (template !== null) apply(workItemTemplateSave(current, template));
    if (statuses !== null) {
      const next = markdownStatusesSave(current, statuses);
      if (next.invalid) return null;
      apply(next.save);
    }
    if (columns !== null && shownWorkflow !== null) {
      if (columns.length === 0) return null;
      apply(workBoardColumnsSave(current, shownWorkflow, columns));
    }
    if (pickupOffered && pickup !== storedPickup) {
      const config = current.config;
      if (config.kind === "jira" || config.kind === "markdown") {
        current = { ...current, config: { ...config, pickupStatus: pickup } };
      }
    }
    return current.config;
  })();
  const changed =
    !sameJson(fields, initial.fields) ||
    template !== initial.template ||
    !sameJson(statuses, initial.statuses) ||
    (columns !== null &&
      shownWorkflow !== null &&
      !sameJson(columns, workBoardColumnsDraft(source, shownWorkflow))) ||
    (pickupOffered && pickup !== storedPickup) ||
    movesChanged;

  /** The Jira project's status names, read once; a string says why they could not be. */
  const loadStatusNames = async (): Promise<ReadonlyArray<string> | string> => {
    if (statusNames !== null) return statusNames;
    // Without the stored names, so a status the project dropped since does not refuse the read.
    const config =
      stored.kind === "jira"
        ? { ...stored, startStatus: null, pullRequestStatus: null, mergeStatus: null }
        : stored;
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

  /** The config to save, or what to tell the owner instead. */
  const finalConfig = async (config: WorkSourceConfig): Promise<WorkSourceConfig | string> => {
    if (!movesChanged) return config;
    const names = await loadStatusNames();
    if (typeof names === "string") return names;
    const next = jiraStatusMovesSave({ ...source, config }, moves, names);
    if (next === null) return gt`The source could not be read.`;
    if ("missing" in next) {
      return gt`This Jira project has no status named ${{ names: next.missing.join(", ") }}.`;
    }
    return next.input.config;
  };

  const submit = async () => {
    if (planned === null) return;
    setSaving(true);
    const config = await finalConfig(planned);
    if (typeof config === "string") {
      setSaving(false);
      return onMessage(config, false);
    }
    // A label Work named after what the source tracks follows it; one the owner chose stays.
    const label =
      source.label === newSourceLabel(stored, gt`SonarQube backlog`)
        ? newSourceLabel(config, gt`SonarQube backlog`)
        : source.label;
    const result = await save({
      environmentId,
      input: {
        sourceId: source.sourceId,
        projectId: source.projectId,
        label,
        config,
        expectedVersion: source.version,
      },
    });
    setSaving(false);
    if (result._tag === "Failure") onMessage(workCommandError(result), false);
    else onSaved();
  };

  const listId = `work-jira-statuses-${source.sourceId}`;
  return (
    <div className="space-y-3">
      <div className={SOURCE_FORM_GRID}>
        <KindField kind={source.kind} kinds={null} onChange={() => undefined} />
        <SourceKindFields
          fields={fields}
          disabled={disabled}
          token={null}
          onChange={(patch) => setFields((current) => ({ ...current, ...patch }))}
        />
        {closing !== null ? (
          <CloseOnMergeField
            closing={closing}
            checked={fields.closeOnMerge}
            disabled={disabled}
            onChange={(closeOnMerge) => setFields((current) => ({ ...current, closeOnMerge }))}
          />
        ) : null}
        {moved ? (
          <div className="space-y-1 sm:col-span-2">
            <div className="grid gap-3 sm:grid-cols-3">
              {WORK_JIRA_MOVE_MOMENTS.map((moment) => (
                <Field key={moment} label={resolve(WORK_JIRA_MOVE_LABELS[moment])}>
                  <Input
                    size="sm"
                    list={listId}
                    placeholder={gt({ context: "no Jira status chosen" })`None`}
                    value={moves[moment]}
                    disabled={disabled}
                    onFocus={() => void loadStatusNames()}
                    onChange={(event) =>
                      setMoves((previous) => ({ ...previous, [moment]: event.target.value }))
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
            <p className="text-muted-foreground/80 text-xs">
              <T>
                Work moves the issue through the one transition to each status named. The merge
                status applies while closing on merge is on.
              </T>
            </p>
          </div>
        ) : null}
        {template !== null ? (
          <Field
            wide
            label={gt`Item template`}
            hint={gt`Break down writes each proposed item in this format, and New item starts its description with it.`}
          >
            {/* A template taller than the window scrolls inside only once focused, so the page wheel passes over it. */}
            <Textarea
              className="[&_textarea]:max-h-[75vh] [&_textarea]:overflow-hidden [&_textarea:focus]:overflow-auto"
              size="sm"
              rows={4}
              maxLength={WORK_ITEM_TEMPLATE_MAX_CHARS}
              placeholder={gt({ context: "no item template set" })`None`}
              value={template}
              disabled={disabled}
              onChange={(event) => setTemplate(event.target.value)}
            />
          </Field>
        ) : null}
        {statuses !== null ? (
          <div className="sm:col-span-2">
            <MarkdownStatusesField
              source={source}
              drafts={statuses}
              disabled={disabled}
              onChange={setStatuses}
            />
          </div>
        ) : null}
        {shownWorkflow !== null ? (
          <div className="sm:col-span-2">
            <BoardColumnsField
              workflow={shownWorkflow}
              chosen={columns ?? workBoardColumnsDraft(source, shownWorkflow)}
              disabled={disabled}
              onChange={setColumns}
            />
          </div>
        ) : null}
        {pickupOffered ? (
          <Field
            label={gt`Factory picks up items in`}
            hint={gt`Factory's queue holds only autopilot items in this status. Move an item here to queue it.`}
          >
            <Select
              value={pickup ?? ""}
              disabled={disabled}
              onValueChange={(value) => setPickup(value === "" || value === null ? null : value)}
            >
              <SelectTrigger aria-label={gt`Factory picks up items in`} size="sm">
                <SelectValue>
                  {pickupChoices.find((status) => status.id === pickup)?.name ??
                    (pickup === null
                      ? gt`Any to-do status`
                      : gt({ context: "a status the source no longer has" })`Unknown status`)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="">{gt`Any to-do status`}</SelectItem>
                {pickupChoices.map((status) => (
                  <SelectItem key={status.id} value={status.id}>
                    {status.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </Field>
        ) : null}
      </div>
      <div className="flex items-center justify-end gap-3">
        {saved && !changed && !saving ? (
          <span className="text-muted-foreground text-xs" role="status">
            {gt({ context: "a work source's changes were saved" })`Saved`}
          </span>
        ) : null}
        <Button
          size="sm"
          disabled={disabled || saving || !changed || planned === null}
          onClick={() => void submit()}
        >
          {saving ? gt`Saving…` : gt({ context: "verb, saves a work source" })`Save`}
        </Button>
      </div>
    </div>
  );
}
