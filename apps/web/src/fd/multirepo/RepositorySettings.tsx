import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import {
  createRepositoryCommands,
  repositoryDraft,
  repositoryMembershipHelp,
  repositoryPathEditable,
  supportsRepositories,
  validRepositoryDraft,
} from "@t3tools/client-runtime/fd/multirepo";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ProjectRepositoryInputs } from "@t3tools/contracts/project";
import type { ServerConfig } from "@t3tools/contracts/server";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../../components/settings/settingsLayout";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { SettingHelp } from "../setting-help";

const commands = createRepositoryCommands(connectionAtomRuntime, createEnvironmentRpcCommand);

export function RepositorySettings({
  project,
  serverConfig,
  environmentLabel,
}: {
  project: EnvironmentProject;
  serverConfig: Pick<ServerConfig, "environment"> | null;
  environmentLabel: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const permitted = useAtomValue(commands.setRepositories.permissionAtom(project.environmentId));
  const supported =
    serverConfig !== null && supportsRepositories(serverConfig.environment.capabilities);
  const [draft, setDraft] = useState<ProjectRepositoryInputs | null>(null);
  const [saving, setSaving] = useState(false);
  const repositories = draft ?? repositoryDraft(project);
  const disabled = !permitted || !supported || saving;
  const save = useAtomCommand(commands.setRepositories);
  const namesEnvironment = useConnectedEnvironmentIds().length > 1;
  const update = (index: number, patch: { name?: string; rootPath?: string }) =>
    setDraft(
      repositories.map((repository, i) => (i === index ? { ...repository, ...patch } : repository)),
    );
  const saveRepositories = async () => {
    if (disabled || !validRepositoryDraft(repositories)) return;
    setSaving(true);
    await save({
      environmentId: project.environmentId,
      input: { projectId: project.id, repositories },
    })
      .then((result) => {
        if (result._tag === "Success") setDraft(null);
      })
      .finally(() => setSaving(false));
  };
  return (
    <SettingsSection
      title={
        namesEnvironment
          ? gt`Repositories · ${{ environment: environmentLabel }}`
          : gt`Repositories`
      }
      titleAction={
        <SettingHelp about={gt`Repositories`}>{m(repositoryMembershipHelp)}</SettingHelp>
      }
      headerAction={
        <Button
          size="xs"
          variant="ghost"
          disabled={disabled || repositories.length >= 16}
          onClick={() => setDraft([...repositories, { name: "", rootPath: "" }])}
        >
          <PlusIcon />
          <T>Add repository</T>
        </Button>
      }
    >
      {!supported || !permitted ? (
        <p className="px-3 py-3 text-muted-foreground text-xs sm:px-4">
          {supported ? (
            <T>
              This connection needs settings and conversation permissions to change repositories.
            </T>
          ) : (
            <T>Connect to an updated server to configure repositories.</T>
          )}
        </p>
      ) : null}
      {repositories.map((repository, index) => {
        const name = repository.name.trim() || gt`Repository ${{ number: index + 1 }}`;
        return (
          <div
            key={repository.id ?? index}
            className="flex flex-wrap items-center gap-2 px-3 py-2.5 sm:flex-nowrap sm:px-4"
          >
            <Input
              size="sm"
              className="min-w-0 flex-1 sm:max-w-48"
              aria-label={gt`Repository ${{ number: index + 1 }} name`}
              value={repository.name}
              disabled={disabled}
              placeholder={gt`Repository name`}
              onChange={(event) => update(index, { name: event.target.value })}
            />
            <div className="order-last w-full min-w-0 sm:order-none sm:flex-1">
              {!repositoryPathEditable(repository, index) ? (
                <p className="break-all font-mono text-muted-foreground text-xs">
                  {repository.rootPath}
                </p>
              ) : (
                <Input
                  size="sm"
                  font="mono"
                  aria-label={gt`Repository ${{ number: index + 1 }} path on ${{ environment: environmentLabel }}`}
                  value={repository.rootPath}
                  disabled={disabled}
                  placeholder={gt`Absolute path on this environment`}
                  onChange={(event) => update(index, { rootPath: event.target.value })}
                />
              )}
            </div>
            {index === 0 ? (
              <Badge variant="outline">
                {gt({ context: "the first, main repository of a project" })`Primary`}
              </Badge>
            ) : (
              <div className="flex shrink-0 gap-1">
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Move ${{ name }} earlier`}
                  disabled={disabled || index === 1}
                  onClick={() =>
                    setDraft(
                      repositories.map((entry, i) =>
                        i === index - 1
                          ? repository
                          : i === index
                            ? repositories[index - 1]!
                            : entry,
                      ),
                    )
                  }
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  aria-label={gt`Remove ${{ name }}`}
                  disabled={disabled}
                  onClick={() => setDraft(repositories.filter((_, i) => i !== index))}
                >
                  <XIcon />
                </Button>
              </div>
            )}
          </div>
        );
      })}
      {draft !== null ? (
        <div className="flex justify-end gap-2 px-3 py-3 sm:px-4">
          <Button size="sm" variant="ghost" disabled={saving} onClick={() => setDraft(null)}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            disabled={disabled || !validRepositoryDraft(repositories)}
            onClick={() => void saveRepositories()}
          >
            {saving ? gt`Saving…` : gt`Save repositories`}
          </Button>
        </div>
      ) : null}
    </SettingsSection>
  );
}
