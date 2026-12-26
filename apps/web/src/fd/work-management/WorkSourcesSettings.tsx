import { WORK_READ_SCOPE, workSupport } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { WorkSource, WorkSourceKind } from "@t3tools/contracts/fd/work-management";
import { T, useGT, Var } from "gt-react";
import { EllipsisIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { SecretInput } from "../../components/settings/SecretInput";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdFailure, FdNotice } from "../states";
import { jiraLabelDraft } from "./jiraLabel";
import { SOURCE_KIND_LABELS, WorkRepairNotice, workCommandError } from "./shared";
import { WorkSourceHealthNotice } from "./WorkSourceHealth";
import {
  Field,
  NewSourceForm,
  SOURCE_FORM_GRID,
  type SourceMessage,
  SourceNotice,
  StoredSourceForm,
} from "./WorkSourceForm";
import { useWorkWritable, workCommands, workEnvironment } from "./state";
import { WorkNoSourcesText } from "./WorkNoSources";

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
  const namesEnvironment = useConnectedEnvironmentIds().length > 1;
  if (support === undefined) return null;
  return (
    <SettingsSection
      id="work-sources"
      title={
        namesEnvironment
          ? gt`Work sources · ${{ environment: environmentLabel }}`
          : gt`Work sources`
      }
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
          pickupStatus={
            support.features.has("sources.pickup-status") &&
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
  pickupStatus,
}: {
  project: EnvironmentProject;
  kinds: ReadonlyArray<WorkSourceKind>;
  /** Empty on a server that does not know the setting, which then shows nothing about it. */
  closeOnMergeKinds: ReadonlySet<WorkSourceKind>;
  /** The server moves Jira issues to the statuses a source names. */
  statusMoves: boolean;
  /** The server reads a source's workflow and keeps the board columns it chooses. */
  boardColumns: boolean;
  /** The server keeps the status Factory picks a source's items up from. */
  pickupStatus: boolean;
}) {
  const gt = useGT();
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
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set());
  const sources = query.data?.sources ?? [];
  const note = (sourceId: string, text: string, ok = false) =>
    setMessages((previous) => ({ ...previous, [sourceId]: { text, ok } }));
  const markSaved = (sourceId: string) => {
    // What an earlier failed try left under the source no longer describes it.
    setMessages((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([id]) => id !== sourceId)),
    );
    setSaved((previous) => new Set(previous).add(sourceId));
  };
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

  return (
    <>
      {query.error ? (
        <div className="px-3 py-3 sm:px-4">
          <FdFailure message={query.error} onRetry={query.refresh} retrying={query.isPending} />
        </div>
      ) : null}
      {sources.length === 0 && !query.isPending && !permitted ? (
        <div className="px-3 py-3 sm:px-4">
          <FdNotice>
            <WorkNoSourcesText />
          </FdNotice>
        </div>
      ) : null}
      {sources.map((source) => {
        const active = source.state === "active";
        const tokened = (source.kind === "jira" || source.kind === "sentry") && active;
        const jiraLabel = jiraLabelDraft(source);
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
                    size="sm"
                    variant="outline"
                    disabled={!permitted}
                    onClick={() => void testSource(source)}
                  >
                    <T context="verb, tests the source connection">Test</T>
                  </Button>
                ) : null}
                <Button
                  size="sm"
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
                      render={<Button size="icon-sm" variant="ghost" />}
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
            {active || (replacing === source.sourceId && permitted) || messages[source.sourceId] ? (
              <div className="mt-3 space-y-3 pb-3.5">
                {active ? (
                  <StoredSourceForm
                    key={source.version}
                    environmentId={environmentId}
                    source={source}
                    closeOnMergeKinds={closeOnMergeKinds}
                    statusMoves={statusMoves}
                    boardColumns={boardColumns}
                    pickupStatus={pickupStatus}
                    disabled={!permitted}
                    saved={saved.has(source.sourceId)}
                    onSaved={() => markSaved(source.sourceId)}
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
        <div className="px-3 py-3 sm:px-4">
          <FdNotice>
            <T>Changing Work sources needs a live connection with the settings permission.</T>
          </FdNotice>
        </div>
      ) : (
        <SettingsRow
          title={gt`Add a source`}
          description={addSourceDescription}
          control={
            adding ? undefined : (
              <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
                <PlusIcon />
                <T>Add source</T>
              </Button>
            )
          }
        >
          {adding ? (
            <NewSourceForm
              project={project}
              kinds={kinds}
              closeOnMergeKinds={closeOnMergeKinds}
              onDone={(added) => {
                setAdding(false);
                if (added !== undefined) markSaved(added.sourceId);
              }}
            />
          ) : null}
        </SettingsRow>
      )}
    </>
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
      <div className={SOURCE_FORM_GRID}>
        <Field label={gt`New API token`}>
          <SecretInput
            placeholder={gt`New API token`}
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </Field>
      </div>
      {error ? <SourceNotice message={{ text: error, ok: false }} /> : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" disabled={pending} onClick={() => onDone(null)}>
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
