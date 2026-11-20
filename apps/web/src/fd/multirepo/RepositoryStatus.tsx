import { useState } from "react";
import { type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { vcsEnvironment } from "../../state/vcs";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import type { useRepositoryWorkspace } from "./useRepositoryWorkspace";

export function RepositoryStatus({
  environmentId,
  workspace,
  enabled,
}: {
  environmentId: EnvironmentId | null;
  workspace: ReturnType<typeof useRepositoryWorkspace>;
  enabled: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const query = useEnvironmentQuery(
    open && enabled && environmentId && workspace.isMultiRepository && workspace.repositoryTarget
      ? vcsEnvironment.repositoryStatus({
          environmentId,
          input: { repositories: workspace.repositories, target: workspace.repositoryTarget },
        })
      : null,
  );
  if (!workspace.isMultiRepository || !enabled) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="xs" variant="ghost" />}>
        <T>Repository status</T>
      </PopoverTrigger>
      <PopoverPopup>
        <div className="max-h-80 min-w-64 space-y-3 overflow-y-auto p-3">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium">
              <T>Checkout snapshot</T>
            </span>
            <Button size="xs" variant="ghost" disabled={query.isPending} onClick={query.refresh}>
              <T>Refresh</T>
            </Button>
          </div>
          {query.isPending ? (
            <p className="text-xs text-muted-foreground">
              <T>Reading repositories…</T>
            </p>
          ) : null}
          {query.error ? (
            <p role="alert" className="text-xs text-destructive">
              {query.error}
            </p>
          ) : null}
          {query.data?.map(({ repository, status, error }) => (
            <div key={repository.id} className="space-y-1">
              <Button
                size="xs"
                variant="link"
                onClick={() => {
                  workspace.selectRepository(repository.id);
                  setOpen(false);
                }}
              >
                {repository.name}
              </Button>
              {status ? (
                <p className="text-xs text-muted-foreground">
                  {gt(
                    "{branch} · {files, plural, one {{files} changed file} other {{files} changed files}} · +{insertions} −{deletions}",
                    {
                      branch: status.branch ?? gt("Detached HEAD"),
                      files: status.files,
                      insertions: status.insertions,
                      deletions: status.deletions,
                    },
                  )}
                </p>
              ) : (
                <p role="status" className="text-xs text-destructive">
                  {error ?? gt("Repository status is unavailable.")}
                </p>
              )}
            </div>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
