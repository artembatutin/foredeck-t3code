import { useAtomValue } from "@effect/atom-react";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { CodeQualityConnectionState } from "@t3tools/contracts/fd/code-quality";
import { msg, T, useGT } from "gt-react";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { SecretInput } from "../../components/settings/SecretInput";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { m } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { codeQualityCommands, codeQualityEnvironment } from "./state";

interface Notice {
  readonly text: string;
  readonly ok: boolean;
}

const failureText = (result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : m(msg("The SonarQube request failed."));
};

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

/**
 * One project member's SonarQube connection on one environment. Hidden while the environment has
 * not answered, and on one whose server does not know SonarQube, so nothing appears there.
 */
export function CodeQualitySettings({
  project,
  environmentLabel,
}: {
  project: EnvironmentProject;
  environmentLabel: string;
}) {
  const query = useEnvironmentQuery(
    codeQualityEnvironment.connection({
      environmentId: project.environmentId,
      input: { projectId: project.id },
    }),
  );
  if (query.data === null) return null;
  return (
    // oxlint-disable-next-line t3code/no-untranslated-copy -- a product name and an environment's own label
    <SettingsSection id="code-quality" title={`SonarQube · ${environmentLabel}`}>
      <ConnectionEditor project={project} state={query.data} onChanged={query.refresh} />
    </SettingsSection>
  );
}

function ConnectionEditor({
  project,
  state,
  onChanged,
}: {
  project: EnvironmentProject;
  state: CodeQualityConnectionState;
  onChanged: () => void;
}) {
  const { connection, detected } = state;
  const gt = useGT();
  const save = useAtomCommand(codeQualityCommands.saveConnection);
  const test = useAtomCommand(codeQualityCommands.testConnection);
  const remove = useAtomCommand(codeQualityCommands.removeConnection);
  const writable = useAtomValue(
    codeQualityCommands.saveConnection.permissionAtom(project.environmentId),
  );
  const [editing, setEditing] = useState(false);
  const [serverUrl, setServerUrl] = useState(connection?.serverUrl ?? detected.serverUrl ?? "");
  const [organization, setOrganization] = useState(
    connection?.organization ?? detected.organization ?? "",
  );
  const [projectKey, setProjectKey] = useState(connection?.projectKey ?? "");
  const [token, setToken] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const entered = {
    projectId: project.id,
    serverUrl: serverUrl.trim(),
    organization: organization.trim(),
    projectKey: projectKey.trim(),
    ...(token.length > 0 ? { apiToken: token } : {}),
  };
  const complete = entered.serverUrl.length > 0;

  const run = async <A, E>(
    request: Promise<AtomCommandResult<A, E>>,
    done: (value: A) => Notice | null,
  ) => {
    setPending(true);
    const result = await request;
    setPending(false);
    setNotice(
      result._tag === "Success" ? done(result.value) : { ok: false, text: failureText(result) },
    );
    return result._tag === "Success";
  };

  const submit = async () => {
    const saved = await run(save({ environmentId: project.environmentId, input: entered }), () => ({
      ok: true,
      text: gt("Connected."),
    }));
    if (!saved) return;
    setToken("");
    setEditing(false);
    onChanged();
  };

  const check = (input: typeof entered) =>
    run(
      test({ environmentId: project.environmentId, input: { ...input, triage: true } }),
      (result) => ({ ok: result.ok, text: result.message }),
    );

  const setBlocks = async (gateBlocksDelivery: boolean) => {
    if (connection === null) return;
    const saved = await run(
      save({
        environmentId: project.environmentId,
        input: {
          projectId: project.id,
          serverUrl: connection.serverUrl,
          organization: connection.organization,
          projectKey: connection.projectKey,
          gateBlocksDelivery,
        },
      }),
      () => null,
    );
    if (saved) onChanged();
  };

  return (
    <>
      <SettingsRow
        title={gt("Connection")}
        description={
          connection === null
            ? gt(
                "Show a pull request's quality gate, new issues and uncovered lines from SonarQube.",
              )
            : connection.hasToken
              ? gt("{projectKey} on {serverUrl}", {
                  projectKey: connection.projectKey,
                  serverUrl: connection.serverUrl,
                })
              : gt("{projectKey} on {serverUrl} · no token stored", {
                  projectKey: connection.projectKey,
                  serverUrl: connection.serverUrl,
                })
        }
        control={
          editing ? null : (
            <div className="flex items-center gap-1.5">
              {connection === null ? null : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pending || !writable}
                  onClick={() =>
                    void check({
                      projectId: project.id,
                      serverUrl: connection.serverUrl,
                      organization: connection.organization ?? "",
                      projectKey: connection.projectKey,
                    })
                  }
                >
                  <T>Test connection</T>
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={!writable}
                onClick={() => {
                  setNotice(null);
                  setEditing(true);
                }}
              >
                {connection === null
                  ? gt("Connect", { $context: "verb, connects a project to SonarQube" })
                  : gt("Edit", { $context: "verb, edits a connection" })}
              </Button>
              {connection === null ? null : (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={pending || !writable}
                  onClick={async () => {
                    const removed = await run(
                      remove({
                        environmentId: project.environmentId,
                        input: { projectId: project.id },
                      }),
                      () => null,
                    );
                    if (removed) onChanged();
                  }}
                >
                  <T context="verb, removes a connection">Remove</T>
                </Button>
              )}
            </div>
          )
        }
      >
        {editing ? (
          <form
            className="mt-3 max-w-2xl space-y-3 pb-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Field
              label={gt("Server URL")}
              hint={gt("SonarQube Server, or {url} for SonarQube Cloud.", {
                url: "https://sonarcloud.io",
              })}
            >
              <Input
                size="sm"
                placeholder="https://sonarqube.example.com"
                value={serverUrl}
                onChange={(event) => setServerUrl(event.target.value)}
              />
            </Field>
            <div className="flex flex-wrap gap-3">
              <Field
                label={gt("Project key")}
                hint={
                  detected.projectKey === null
                    ? gt("Or set {property} in {file}.", {
                        property: "sonar.projectKey",
                        file: "sonar-project.properties",
                      })
                    : gt("Leave empty to use {projectKey} from {file}.", {
                        projectKey: detected.projectKey,
                        file: "sonar-project.properties",
                      })
                }
              >
                <Input
                  size="sm"
                  placeholder={detected.projectKey ?? "my_project"}
                  value={projectKey}
                  onChange={(event) => setProjectKey(event.target.value)}
                />
              </Field>
              <Field label={gt("Organization")} hint={gt("SonarQube Cloud only.")}>
                <Input
                  size="sm"
                  value={organization}
                  onChange={(event) => setOrganization(event.target.value)}
                />
              </Field>
            </div>
            <Field
              label={gt("Token", { $context: "an API token" })}
              hint={gt(
                "Stored on this environment once per server; every project on the server uses it. It needs Browse, and Administer Issues to accept or dismiss issues.",
              )}
            >
              <SecretInput
                size="sm"
                configured={connection?.hasToken === true}
                value={token}
                onChange={(event) => setToken(event.target.value)}
              />
            </Field>
            <div className="flex items-center gap-2">
              <Button type="submit" size="xs" disabled={pending || !complete}>
                {pending ? gt("Checking...") : gt("Save", { $context: "verb, saves a connection" })}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={pending || !complete}
                onClick={() => void check(entered)}
              >
                <T>Test connection</T>
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(false)}>
                <T>Cancel</T>
              </Button>
            </div>
          </form>
        ) : null}
        {notice === null ? null : (
          <Alert variant={notice.ok ? "success" : "error"}>
            {notice.ok ? <CircleCheckIcon /> : <CircleAlertIcon />}
            <AlertDescription>{notice.text}</AlertDescription>
          </Alert>
        )}
      </SettingsRow>
      {connection === null ? null : (
        <SettingsRow
          title={gt("Quality gate blocks delivery")}
          description={gt(
            "A failed quality gate counts as a failing check, so Factory and threads watching the pull request act on it. Off reports the gate without holding anything.",
          )}
          control={
            <Switch
              size="sm"
              aria-label={gt("Quality gate blocks delivery")}
              disabled={pending || !writable}
              checked={connection.gateBlocksDelivery}
              onCheckedChange={(checked) => void setBlocks(Boolean(checked))}
            />
          }
        />
      )}
    </>
  );
}
