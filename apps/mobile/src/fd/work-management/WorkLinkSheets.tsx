import { workItemStatus, workLinkCandidates } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkItemSummary, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { ListFilterMenu } from "../../features/layout/workspace/ListFilterMenu";
import { useThreadShells } from "../../state/entities";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Field, Rows, STATUS_LABELS, workCommandError, WorkSheet } from "./shared";
import { useWorkStatusWorkflows, WorkStatusMark } from "./WorkStatusMark";
import {
  useWorkItem,
  useWorkWritable,
  workCommands,
  workEnvironment,
  type WorkItemParams,
} from "./state";

const CANNOT_LINK = msg(
  "This connection cannot link Work items right now. Reconnect, or pair this device again with Work access.",
);

/** Links one of the project's threads to a Work item. */
export function WorkLinkThreadSheet({ route }: StaticScreenProps<WorkItemParams>) {
  const { environmentId, projectId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { ref, item } = useWorkItem(route.params);
  const shells = useThreadShells();
  const setLink = useAtomCommand(workCommands.setLink);
  const canLink = useWorkWritable(environmentId, workCommands.setLink, "links");
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = workLinkCandidates(shells, {
    environmentId,
    projectId,
    linked: (item?.links ?? []).map((link) => link.threadId),
    query,
    limit: 30,
  });
  const link = async (threadId: ThreadId) => {
    if (ref === undefined) return;
    setPending(true);
    const result = await setLink({ environmentId, input: { ref, threadId, action: "link" } });
    setPending(false);
    if (result._tag === "Success") navigation.goBack();
    else setError(workCommandError(result));
  };
  return (
    <WorkSheet title={gt`Link a thread`} subtitle={item?.key} busy={pending}>
      <Field label={gt`Search threads`}>
        <AppTextInput
          accessibilityLabel={gt`Search threads`}
          placeholder={gt`Thread title`}
          value={query}
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setQuery}
        />
      </Field>
      {!canLink ? <Notice message={m(CANNOT_LINK)} /> : null}
      {error ? <ErrorBanner message={error} /> : null}
      {candidates.length === 0 ? (
        <Text className="px-1 text-sm text-foreground-muted">
          {query.trim().length === 0
            ? gt`This project has no other threads to link.`
            : gt`No thread in this project matches.`}
        </Text>
      ) : (
        <ListSection>
          <Rows>
            {candidates.map((shell) => (
              <ListActionRow
                key={shell.id}
                icon="link"
                label={shell.title}
                disabled={!canLink}
                onPress={() => void link(shell.id)}
              />
            ))}
          </Rows>
        </ListSection>
      )}
    </WorkSheet>
  );
}

export type WorkLinkItemParams = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
};

/** Links a Work item of the thread's project to the thread. */
export function WorkLinkItemSheet({ route }: StaticScreenProps<WorkLinkItemParams>) {
  const { environmentId, projectId, threadId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const sourcesQuery = useEnvironmentQuery(
    workEnvironment.sources({ environmentId, input: { projectId, includeDisconnected: false } }),
  );
  const sources = sourcesQuery.data?.sources ?? [];
  const [sourceId, setSourceId] = useState<WorkSourceId | null>(null);
  const source = sources.find((entry) => entry.sourceId === sourceId) ?? sources[0];
  const [search, setSearch] = useState("");
  const term = useDebouncedValue(search.trim(), 250);
  const list = useEnvironmentQuery(
    source === undefined
      ? null
      : workEnvironment.list({
          environmentId,
          input: {
            sourceId: source.sourceId,
            limit: 30,
            ...(term.length === 0 ? {} : { search: term }),
          },
        }),
  );
  const workflows = useWorkStatusWorkflows(
    environmentId,
    source === undefined ? [] : [source.sourceId],
  );
  const statusWorkflow = source === undefined ? null : (workflows.get(source.sourceId) ?? null);
  const linked = useEnvironmentQuery(workEnvironment.links({ environmentId, input: { threadId } }));
  const taken = new Set(
    (linked.data?.links ?? []).map((link) => `${link.ref.sourceId}:${link.ref.itemId}`),
  );
  const items = (list.data?.items ?? []).filter(
    (item) => !taken.has(`${item.ref.sourceId}:${item.ref.itemId}`),
  );
  const setLink = useAtomCommand(workCommands.setLink);
  const canLink = useWorkWritable(environmentId, workCommands.setLink, "links");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = async (item: WorkItemSummary) => {
    setPending(true);
    const result = await setLink({
      environmentId,
      input: { ref: item.ref, threadId, action: "link" },
    });
    setPending(false);
    if (result._tag === "Success") navigation.goBack();
    else setError(workCommandError(result));
  };
  return (
    <WorkSheet
      title={gt`Link a Work item`}
      subtitle={gt`Attach an item of this project`}
      busy={pending}
    >
      {sourcesQuery.data !== null && sources.length === 0 ? (
        <Text className="px-1 text-sm text-foreground-muted">
          <T>This project has no Work sources. Add one in Settings, under Projects.</T>
        </Text>
      ) : (
        <>
          <Field label={gt`Search items`}>
            <AppTextInput
              accessibilityLabel={gt`Search items`}
              placeholder={gt`Title or key`}
              value={search}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setSearch}
            />
          </Field>
          {sources.length > 1 && source !== undefined ? (
            <View className="flex-row">
              <ListFilterMenu
                label={source.label}
                accessibilityLabel={gt`Choose a source`}
                actions={sources.map((entry) => ({
                  id: entry.sourceId,
                  title: entry.label,
                  state: entry.sourceId === source.sourceId ? ("on" as const) : ("off" as const),
                }))}
                onSelect={(id) =>
                  setSourceId(sources.find((entry) => entry.sourceId === id)?.sourceId ?? null)
                }
              />
            </View>
          ) : null}
        </>
      )}
      {!canLink ? <Notice message={m(CANNOT_LINK)} /> : null}
      {sourcesQuery.error ? <ErrorBanner message={sourcesQuery.error} /> : null}
      {list.error ? (
        <ErrorBanner message={gt`Couldn't read items: ${{ error: list.error }}`} />
      ) : null}
      {error ? <ErrorBanner message={error} /> : null}
      {items.length > 0 ? (
        <ListSection>
          <Rows>
            {items.map((item) => (
              <ListActionRow
                key={item.ref.itemId}
                leading={
                  <WorkStatusMark
                    status={workItemStatus(item)}
                    workflow={statusWorkflow}
                    size={20}
                  />
                }
                label={item.title}
                description={`${item.key} · ${item.nativeStatus?.name ?? m(STATUS_LABELS[item.status])}`}
                disabled={!canLink}
                onPress={() => void link(item)}
              />
            ))}
          </Rows>
        </ListSection>
      ) : source !== undefined && list.error === null ? (
        <Text className="px-1 text-sm text-foreground-muted">
          {list.data === null ? gt`Loading items…` : gt`No item matches.`}
        </Text>
      ) : null}
    </WorkSheet>
  );
}
