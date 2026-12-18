import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import {
  createRepositoryCommands,
  repositoryDraft,
  repositoryMembershipHelp,
  supportsRepositories,
  validRepositoryDraft,
} from "@t3tools/client-runtime/fd/multirepo";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ProjectRepositoryInputs, ServerConfig } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";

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
    >
      <div className="space-y-4 p-4">
        <p className="text-sm text-muted-foreground">{m(repositoryMembershipHelp)}</p>
        {!supported ? (
          <p className="text-sm text-muted-foreground">
            <T>Connect to an updated server to configure repositories.</T>
          </p>
        ) : null}
        {!permitted ? (
          <p className="text-sm text-muted-foreground">
            <T>
              This connection needs settings and conversation permissions to change repositories.
            </T>
          </p>
        ) : null}
        {repositories.map((repository, index) => (
          <div key={repository.id ?? index} className="space-y-2">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Input
                  aria-label={gt`Repository ${{ number: index + 1 }} name`}
                  value={repository.name}
                  disabled={disabled}
                  placeholder={gt`Repository name`}
                  onChange={(event) => update(index, { name: event.target.value })}
                />
              </div>
              {index === 0 ? (
                <span className="text-xs text-muted-foreground">
                  {gt({ context: "the first, main repository of a project" })`Primary`}
                </span>
              ) : (
                <>
                  {index > 1 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() =>
                        setDraft(
                          repositories.map((entry, i) =>
                            i === index - 1
                              ? repositories[index]!
                              : i === index
                                ? repositories[index - 1]!
                                : entry,
                          ),
                        )
                      }
                    >
                      <T>Move up</T>
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => setDraft(repositories.filter((_, i) => i !== index))}
                  >
                    <T>Remove</T>
                  </Button>
                </>
              )}
            </div>
            <Input
              aria-label={gt`Repository ${{ number: index + 1 }} path on ${{ environment: environmentLabel }}`}
              value={repository.rootPath}
              readOnly={repository.id !== undefined || index === 0}
              disabled={disabled}
              placeholder={gt`Absolute path on this environment`}
              onChange={(event) => update(index, { rootPath: event.target.value })}
            />
          </div>
        ))}
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || repositories.length >= 16}
            onClick={() => setDraft([...repositories, { name: "", rootPath: "" }])}
          >
            <T>Add repository</T>
          </Button>
          <Button
            size="sm"
            disabled={disabled || draft === null || !validRepositoryDraft(repositories)}
            onClick={() => void saveRepositories()}
          >
            {saving ? gt`Saving…` : gt`Save repositories`}
          </Button>
          {draft !== null ? (
            <Button size="sm" variant="outline" disabled={saving} onClick={() => setDraft(null)}>
              <T>Cancel</T>
            </Button>
          ) : null}
        </div>
      </div>
    </SettingsSection>
  );
}
