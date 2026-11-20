import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { vcsEnvironment } from "../../state/vcs";
import { useEnvironmentQuery } from "../../state/query";
import type { useRepositoryWorkspace } from "./useRepositoryWorkspace";

export function RepositoryStatus({
  environmentId,
  workspace,
  enabled,
}: {
  environmentId: EnvironmentId;
  workspace: ReturnType<typeof useRepositoryWorkspace>;
  enabled: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const query = useEnvironmentQuery(
    open && enabled && workspace.isMultiRepository && workspace.repositoryTarget
      ? vcsEnvironment.repositoryStatus({
          environmentId,
          input: { repositories: workspace.repositories, target: workspace.repositoryTarget },
        })
      : null,
  );
  if (!workspace.isMultiRepository || !enabled) return null;
  return (
    <View className="mt-2 gap-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="py-2"
      >
        <Text className="text-sm text-foreground">
          {open ? gt("Hide repository status") : gt("Repository status")}
        </Text>
      </Pressable>
      {open ? (
        <ScrollView style={{ maxHeight: 240 }}>
          <View className="gap-3 pb-3">
            <Pressable
              accessibilityRole="button"
              disabled={query.isPending}
              onPress={query.refresh}
              className="py-2"
            >
              <Text className="text-sm text-muted">
                <T>Refresh checkout snapshot</T>
              </Text>
            </Pressable>
            {query.isPending ? (
              <Text className="text-xs text-muted">
                <T>Reading repositories…</T>
              </Text>
            ) : null}
            {query.error ? (
              <Text accessibilityRole="alert" className="text-xs text-destructive">
                {query.error}
              </Text>
            ) : null}
            {query.data?.map(({ repository, status, error }) => (
              <Pressable
                key={repository.id}
                accessibilityRole="button"
                onPress={() => {
                  workspace.selectRepository(repository.id);
                  setOpen(false);
                }}
                className="gap-1 rounded-lg bg-card p-3"
              >
                <Text className="text-sm text-foreground">{repository.name}</Text>
                <Text className="text-xs text-muted">
                  {status
                    ? gt(
                        "{branch} · {files, plural, one {{files} changed file} other {{files} changed files}} · +{insertions} −{deletions}",
                        {
                          branch: status.branch ?? gt("Detached HEAD"),
                          files: status.files,
                          insertions: status.insertions,
                          deletions: status.deletions,
                        },
                      )
                    : (error ?? gt("Repository status is unavailable."))}
                </Text>
              </Pressable>
            ))}
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
}
