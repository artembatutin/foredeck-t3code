import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  compareWorkItems,
  itemInView,
  linksByItem,
  normalizeWorkLabels,
  parseWorkLabelFilter,
  workFilterSources,
  refreshWork,
  runStateOf,
  selectWorkProject,
  shouldAutoLoadWorkPage,
  WORK_DEFAULT_MARKDOWN_SOURCE,
  WORK_ITEM_SIGNAL_LABELS,
  WORK_VIEWS,
  workEmptyState,
  type WorkItemSignal,
  workItemSignal,
  workItemKeyLabel,
  type WorkPagedSource,
  type WorkRunState,
  workSentryFactsText,
  workShownLabels,
  workListsUnknownStatus,
  workViewStatuses,
  type WorkBreakdownProposal,
  workBreakdownProposalOf,
  workBreakdownThread,
  workRowSignal,
  workWaitingLink,
  workSettingsLinkLabel,
  workWaitsOnLabel,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  type WorkItemRef,
  type WorkItemSummary,
  type WorkSource,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import { type StaticScreenProps, useFocusEffect, useNavigation } from "@react-navigation/native";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react-native";
import {
  type ComponentType,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ListFilterMenu } from "../../features/layout/workspace/ListFilterMenu";
import { relativeTime } from "../../lib/time";
import { useProjects, useThreadShells } from "../../state/entities";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { loadWorkListPreferences, saveWorkListPreferences } from "./preferences";
import { STATUS_LABELS, STATUS_SYMBOLS, WorkRepairNotice, workCommandError } from "./shared";
import {
  useReadableWorkEnvironments,
  useWorkShellsKnown,
  useWorkSupport,
  useWorkWritable,
  workCommands,
  workEnvironment,
} from "./state";

export type WorkListParams = {
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
};

/**
 * A marker another feature adds to each row, beside Work's own. The app's Stack passes it in when
 * registering the screen, so Work never imports the feature. Rows are recycled and compared by
 * Work's own fields, so the component reads its own state to repaint.
 */
export type WorkRowSignal = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly item: WorkItemSummary;
}> & {
  /** Labels the same feature shows as its own state, which the row leaves out. */
  readonly ownedLabels?: ReadonlyArray<string>;
};

interface Row {
  readonly key: string;
  readonly source: WorkSource;
  readonly showSource: boolean;
  readonly item: WorkItemSummary;
  readonly signal: WorkItemSignal | null;
  /** What a held item waits on, as `waits on fd-x`. */
  readonly waitsOn: string | undefined;
}

const sameRow = (left: Row, right: Row) =>
  left.key === right.key &&
  left.item.revision === right.item.revision &&
  left.signal === right.signal &&
  left.showSource === right.showSource &&
  left.waitsOn === right.waitsOn;

const EMPTY_LISTS = Atom.make([] as ReadonlyArray<WorkPagedSource>);
const EMPTY_BREAKDOWN_PROPOSALS = Atom.make(
  new Map() as ReadonlyMap<ThreadId, WorkBreakdownProposal>,
);
const OTHER_LABEL = "\u0000other";
const CLEAR_LABELS = "\u0000clear";
const ALL_SOURCES = "\u0000all";

/** One project's Work items from every source, with filters, search and pull to refresh. */
export function WorkListScreen({
  route,
  rowSignal,
}: StaticScreenProps<WorkListParams> & { readonly rowSignal?: WorkRowSignal | undefined }) {
  const navigation = useNavigation();
  const { width } = useWindowDimensions();
  const gt = useGT();
  const m = useMessages();
  const support = useWorkSupport();
  const readable = useReadableWorkEnvironments();
  const allProjects = useProjects();
  const projects = useMemo(
    () =>
      [...allProjects]
        .filter((project) => readable.includes(project.environmentId) && !project.isScratch)
        .sort((left, right) => left.title.localeCompare(right.title)),
    [allProjects, readable],
  );
  // The project the route names, until the owner picks another; none named reopens the last pick.
  const [selected, setSelected] = useState<string | null>(
    route.params?.environmentId !== undefined && route.params.projectId !== undefined
      ? scopedProjectKey(scopeProjectRef(route.params.environmentId, route.params.projectId))
      : null,
  );
  const [preferences, setPreferences] = useState(loadWorkListPreferences);
  const { project, unavailable: projectUnavailable } = selectWorkProject(
    projects,
    selected ?? undefined,
    preferences.project,
  );
  const view = preferences.view;
  const assignedToMe = preferences.assignedToMe;
  const remember = (next: typeof preferences) => {
    setPreferences(next);
    saveWorkListPreferences(next);
  };
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [labels, setLabels] = useState<ReadonlyArray<string>>([]);
  const [labelText, setLabelText] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounce timer for typed search; Clear filters sets the term at once
  useEffect(() => {
    const timer = setTimeout(() => setTerm(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const sourcesQuery = useEnvironmentQuery(
    project === undefined
      ? null
      : workEnvironment.sources({
          environmentId: project.environmentId,
          input: { projectId: project.id, includeDisconnected: false },
        }),
  );
  const sources = useMemo(() => sourcesQuery.data?.sources ?? [], [sourcesQuery.data]);
  const chosenSource = sources.find((source) => source.sourceId === sourceFilter);
  const selectedSources = useMemo(
    () => (chosenSource === undefined ? sources : [chosenSource]),
    [chosenSource, sources],
  );
  const canFilterAssignee = selectedSources.some((source) => source.capabilities.people);
  const filterAssignedToMe = canFilterAssignee && assignedToMe;
  const shownSources = useMemo(
    () => workFilterSources(selectedSources, filterAssignedToMe),
    [filterAssignedToMe, selectedSources],
  );
  // Pages loaded so far; any change to what the list shows starts again from the first page.
  const listKey = JSON.stringify([
    project?.environmentId,
    project?.id,
    shownSources.map((source) => source.sourceId),
    view,
    term,
    labels,
    filterAssignedToMe,
  ]);
  const [paging, setPaging] = useState({ key: listKey, pageCount: 1 });
  const pageCount = paging.key === listKey ? paging.pageCount : 1;
  const loadMore = useCallback(
    () => setPaging({ key: listKey, pageCount: pageCount + 1 }),
    [listKey, pageCount],
  );
  const listsAtom = useMemo(
    () =>
      project === undefined || shownSources.length === 0
        ? null
        : workEnvironment.pagedList({
            environmentId: project.environmentId,
            sources: shownSources.map((source) => ({
              sourceId: source.sourceId,
              kind: source.kind,
            })),
            search: term.length === 0 ? undefined : term,
            statuses: workViewStatuses(
              view,
              workListsUnknownStatus(support.get(project.environmentId)),
            ),
            labels,
            assignee: filterAssignedToMe ? "me" : undefined,
            pageCount,
          }),
    [filterAssignedToMe, labels, pageCount, project, shownSources, support, term, view],
  );
  const lists = useAtomValue(listsAtom ?? EMPTY_LISTS);
  const refreshLists = useAtomRefresh(listsAtom ?? EMPTY_LISTS);
  const linksQuery = useEnvironmentQuery(
    project === undefined
      ? null
      : workEnvironment.links({
          environmentId: project.environmentId,
          input: { projectId: project.id },
        }),
  );
  const shells = useThreadShells();
  const shellsKnown = useWorkShellsKnown(project?.environmentId);

  const signalRows = useMemo((): ReadonlyArray<
    Omit<Row, "waitsOn"> & { readonly breakdownThread: ThreadId | null }
  > => {
    if (project === undefined) return [];
    const byThread = new Map(
      shells
        .filter((shell) => shell.environmentId === project.environmentId)
        .map((shell) => [shell.id, shell] as const),
    );
    const linksOf = linksQuery.data === null ? null : linksByItem(linksQuery.data.links);
    // Null until the links and the shells are read, so an item in progress is not called
    // unattended meanwhile.
    const signalLinks = shellsKnown ? linksOf : null;
    const shellOf = (threadId: ThreadId) => byThread.get(threadId);
    const states = new Map<string, ReadonlyArray<WorkRunState>>();
    for (const [key, links] of linksOf ?? []) {
      states.set(
        key,
        links.map((link) => runStateOf(byThread.get(link.threadId))),
      );
    }
    const sourceById = new Map(sources.map((source) => [source.sourceId, source] as const));
    return lists
      .flatMap(({ sourceId, pages }) => {
        const source = sourceById.get(sourceId);
        return source === undefined ? [] : pages.items.map((item) => ({ source, item }));
      })
      .filter(({ item }) => itemInView(view, item, states.get(workItemRefString(item.ref)) ?? []))
      .sort((left, right) => compareWorkItems("updated")(left.item, right.item))
      .map(({ source, item }) => {
        const key = workItemRefString(item.ref);
        const links = signalLinks === null ? null : signalLinks.get(key);
        const signal = workItemSignal(item, links, shellOf);
        return {
          key,
          source,
          showSource: sources.length > 1,
          item,
          signal,
          breakdownThread: workBreakdownThread(
            signal,
            workWaitingLink(signal, links ?? [], shellOf),
            item,
          ),
        };
      });
  }, [linksQuery.data, lists, project, shells, shellsKnown, sources, view]);
  const breakdownProposals = useAtomValue(
    project === undefined
      ? EMPTY_BREAKDOWN_PROPOSALS
      : workEnvironment.breakdownProposals({
          environmentId: project.environmentId,
          threadIds: signalRows.flatMap(({ breakdownThread }) =>
            breakdownThread === null ? [] : [breakdownThread],
          ),
        }),
  );
  const rows = useMemo((): ReadonlyArray<Row> => {
    const keys = new Map(signalRows.map(({ key, item }) => [key, item.key]));
    const keyOf = (ref: WorkItemRef) => keys.get(workItemRefString(ref));
    return signalRows.map(({ breakdownThread, ...row }) => ({
      ...row,
      signal: workRowSignal(
        row.signal,
        workBreakdownProposalOf(breakdownProposals, breakdownThread),
      ),
      waitsOn: workWaitsOnLabel(row.item, keyOf, m),
    }));
  }, [breakdownProposals, m, signalRows]);
  const pending = lists.some(({ pages }) => pages.waiting);
  const hasMore = lists.some(({ pages }) => pages.nextCursor !== null);
  const failures = lists.flatMap(({ sourceId, pages }) =>
    pages.failed ? [sources.find((source) => source.sourceId === sourceId)?.label ?? sourceId] : [],
  );
  // A filtered view that came up short reads further pages by itself, within a small budget.
  // Adjusted during render: each step raises the page count, so it settles within the budget.
  if (shouldAutoLoadWorkPage({ visible: rows.length, hasMore, waiting: pending, pageCount })) {
    setPaging({ key: listKey, pageCount: pageCount + 1 });
  }
  // The labels the menu offers: those applied, then those on the items loaded so far.
  const knownLabels = useMemo(
    () =>
      normalizeWorkLabels([
        ...labels,
        ...lists.flatMap(({ pages }) => pages.items.flatMap((item) => item.labels)),
      ]).slice(0, 24),
    [labels, lists],
  );

  const requestRefresh = useAtomCommand(workCommands.refresh);
  const refreshSources = sourcesQuery.refresh;
  const refreshLinks = linksQuery.refresh;
  const refreshQueries = useCallback(() => {
    refreshSources();
    refreshLinks();
    refreshLists();
  }, [refreshLinks, refreshLists, refreshSources]);
  // Pull to refresh drops the server's caches; every client then refetches through the refresh
  // subscription.
  const refresh = useCallback(() => {
    if (project === undefined) return;
    void refreshWork({
      requestServerRefresh: () =>
        requestRefresh({ environmentId: project.environmentId, input: { projectId: project.id } }),
      refreshQueries,
    });
  }, [project, refreshQueries, requestRefresh]);
  // Returning from an item or a sheet rereads what a change there can move; the list itself
  // follows the server's change stream, and rereading it here would refetch on every filter change.
  useFocusEffect(
    useCallback(() => {
      refreshSources();
      refreshLinks();
    }, [refreshLinks, refreshSources]),
  );
  const canCreate =
    useWorkWritable(project?.environmentId ?? null, workCommands.createItem, "items.write") &&
    sources.some((source) => source.capabilities.create);

  const openItem = useCallback(
    (row: Row) =>
      project !== undefined &&
      navigation.navigate("WorkItem", {
        environmentId: project.environmentId,
        projectId: project.id,
        sourceId: row.item.ref.sourceId,
        itemId: row.item.ref.itemId,
      }),
    [navigation, project],
  );

  const bar = (
    <AppBar
      title={gt({ context: "work items screen title" })`Work`}
      subtitle={project?.title ?? null}
      onBack={() => navigation.goBack()}
      {...(project === undefined
        ? {}
        : {
            search: {
              value: query,
              onChangeText: setQuery,
              placeholder: gt`Search work`,
              compactPlaceholder: gt({ context: "short search field placeholder" })`Search`,
              mode: "inline" as const,
              compactToolbar: width < 700,
            },
          })}
      actions={
        canCreate && project !== undefined
          ? [
              {
                accessibilityLabel: gt`New item`,
                icon: "plus",
                onPress: () =>
                  navigation.navigate("WorkCreate", {
                    environmentId: project.environmentId,
                    projectId: project.id,
                    ...(chosenSource?.capabilities.create
                      ? { sourceId: chosenSource.sourceId }
                      : {}),
                  }),
              },
            ]
          : []
      }
    />
  );
  const blank = (state: ReactNode) => (
    <View className="flex-1 bg-screen">
      {bar}
      <ScreenContent surface="screen">
        <View className="flex-1 justify-center">{state}</View>
      </ScreenContent>
    </View>
  );

  if (support.size === 0) {
    return blank(
      <EmptyState
        variant="plain"
        title={gt`Work isn't available`}
        detail={gt`Connect to a server that offers Work to browse its items here.`}
      />,
    );
  }
  if (readable.length === 0) return blank(<WorkRepairNotice />);
  if (projectUnavailable) {
    return blank(
      <EmptyState
        variant="plain"
        title={gt`Project unavailable`}
        detail={gt`This link names a project this device cannot read. Connect to its environment, or open Work for another project.`}
        {...(projects.length > 0
          ? { actionLabel: gt`Open another project`, onAction: () => setSelected(null) }
          : {})}
      />,
    );
  }
  if (project === undefined) {
    return blank(
      <EmptyState
        variant="plain"
        title={gt`No projects`}
        detail={gt`Add a project on a server that offers Work to see its items here.`}
      />,
    );
  }

  const viewLabel = m(WORK_VIEWS.find((entry) => entry.value === view)?.label ?? "Ready");
  const filtered =
    labels.length > 0 || filterAssignedToMe || query.length > 0 || chosenSource !== undefined;
  const empty = workEmptyState({ view, term, labels, assignedToMe: filterAssignedToMe }, m);
  const addLabels = () => {
    const added = parseWorkLabelFilter(labelText ?? "");
    setLabelText(null);
    if (added.length > 0) setLabels(normalizeWorkLabels([...labels, ...added]));
  };
  const clearFilters = () => {
    setQuery("");
    setTerm("");
    setLabelText(null);
    setLabels([]);
    setSourceFilter(null);
    if (assignedToMe) remember({ ...preferences, assignedToMe: false });
  };
  const unhealthy = sources.filter((source) => source.health.status !== "ok");
  return (
    <View className="flex-1 bg-screen">
      {bar}
      <ScreenContent surface="screen">
        <View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="items-center gap-2 px-4 py-2"
          >
            {projects.length > 1 ? (
              <ListFilterMenu
                label={project.title}
                accessibilityLabel={gt`Choose a project`}
                actions={projects.map((entry) => ({
                  id: scopedProjectKey(scopeProjectRef(entry.environmentId, entry.id)),
                  title: entry.title,
                  state: entry === project ? ("on" as const) : ("off" as const),
                }))}
                onSelect={(key) => {
                  setSourceFilter(null);
                  setSelected(key);
                  remember({ ...preferences, project: key });
                }}
              />
            ) : null}
            <ListFilterMenu
              label={viewLabel}
              accessibilityLabel={gt`Choose a view`}
              active={view !== "ready"}
              actions={WORK_VIEWS.map((entry) => ({
                id: entry.value,
                title: m(entry.label),
                state: entry.value === view ? ("on" as const) : ("off" as const),
              }))}
              onSelect={(event) => {
                const next = WORK_VIEWS.find((entry) => entry.value === event);
                if (next) remember({ ...preferences, view: next.value });
              }}
            />
            {sources.length > 1 ? (
              <ListFilterMenu
                label={chosenSource?.label ?? gt`All sources`}
                accessibilityLabel={gt`Filter by source`}
                active={chosenSource !== undefined}
                actions={[
                  {
                    id: ALL_SOURCES,
                    title: gt`All sources`,
                    state: chosenSource === undefined ? ("on" as const) : ("off" as const),
                  },
                  ...sources.map((source) => ({
                    id: source.sourceId as string,
                    title: source.label,
                    state: source === chosenSource ? ("on" as const) : ("off" as const),
                  })),
                ]}
                onSelect={(id) => setSourceFilter(id === ALL_SOURCES ? null : id)}
              />
            ) : null}
            {canFilterAssignee ? (
              <ListFilterMenu
                label={filterAssignedToMe ? gt`Assigned to me` : gt`Anyone`}
                accessibilityLabel={gt`Filter by assignee`}
                active={filterAssignedToMe}
                actions={[
                  { id: "all", title: gt`Anyone`, state: filterAssignedToMe ? "off" : "on" },
                  {
                    id: "me",
                    title: gt`Assigned to me`,
                    state: filterAssignedToMe ? "on" : "off",
                  },
                ]}
                onSelect={(id) => remember({ ...preferences, assignedToMe: id === "me" })}
              />
            ) : null}
            <ListFilterMenu
              label={
                labels.length === 0
                  ? gt({ context: "work label filter" })`Labels`
                  : gt`Labels · ${{ count: labels.length }}`
              }
              accessibilityLabel={gt`Filter by labels`}
              active={labels.length > 0}
              actions={[
                ...knownLabels.map((label) => ({
                  id: label,
                  title: label,
                  state: labels.includes(label) ? ("on" as const) : ("off" as const),
                })),
                { id: OTHER_LABEL, title: gt`Other label…` },
                ...(labels.length > 0 ? [{ id: CLEAR_LABELS, title: gt`Clear labels` }] : []),
              ]}
              onSelect={(id) => {
                if (id === OTHER_LABEL) return setLabelText("");
                if (id === CLEAR_LABELS) return setLabels([]);
                setLabels(
                  labels.includes(id)
                    ? labels.filter((label) => label !== id)
                    : normalizeWorkLabels([...labels, id]),
                );
              }}
            />
            {filtered ? (
              <Chip
                label={gt`Clear filters`}
                icon="xmark"
                accessibilityLabel={gt`Clear filters`}
                onPress={clearFilters}
              />
            ) : null}
          </ScrollView>
          {labelText !== null ? (
            <View className="flex-row items-center gap-2 px-4 pb-2">
              <View className="min-w-0 flex-1">
                <AppTextInput
                  accessibilityLabel={gt`Label to filter by`}
                  placeholder={gt`Label to filter by`}
                  value={labelText}
                  autoFocus
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="done"
                  onChangeText={setLabelText}
                  onSubmitEditing={addLabels}
                />
              </View>
              <Button
                size="compact"
                label={labelText.trim().length === 0 ? gt`Close` : gt`Apply`}
                accessibilityLabel={labelText.trim().length === 0 ? gt`Close` : gt`Apply label`}
                onPress={addLabels}
              />
            </View>
          ) : null}
        </View>
        {sourcesQuery.error !== null && sourcesQuery.data === null ? (
          <View className="flex-1 justify-center">
            <EmptyState
              variant="plain"
              title={gt`Couldn't load Work sources`}
              detail={sourcesQuery.error}
              actionLabel={gt`Try again`}
              onAction={refreshSources}
            />
          </View>
        ) : sources.length === 0 && sourcesQuery.data !== null ? (
          <View className="flex-1 justify-center">
            <NoSourcesState
              project={project}
              onOpenSettings={() => navigation.navigate("SettingsProjectOverview")}
              onAdded={refreshSources}
            />
          </View>
        ) : (
          <LegendList
            renderScrollComponent={NativeScrollView}
            className="flex-1"
            contentContainerStyle={{ paddingBottom: 32 }}
            contentInsetAdjustmentBehavior="automatic"
            keyboardDismissMode="on-drag"
            data={rows}
            // One title line measures about 66pt, two about 86pt.
            estimatedItemSize={76}
            keyExtractor={(row) => row.key}
            recycleItems
            itemsAreEqual={sameRow}
            ListHeaderComponent={
              unhealthy.length > 0 || failures.length > 0 ? (
                <View className="gap-2 px-4 pb-2">
                  {unhealthy.map((source) => (
                    <Notice
                      key={source.sourceId}
                      icon="exclamationmark.triangle"
                      message={`${source.label}: ${source.health.message ?? source.health.status.replaceAll("_", " ")}`}
                    />
                  ))}
                  {failures.length > 0 ? (
                    <>
                      <ErrorBanner
                        message={gt`Couldn't read ${{ sources: failures.join(", ") }}.`}
                      />
                      <Button
                        size="compact"
                        label={gt`Retry`}
                        accessibilityLabel={gt`Retry reading Work`}
                        disabled={pending}
                        onPress={refresh}
                      />
                    </>
                  ) : null}
                </View>
              ) : null
            }
            ListEmptyComponent={
              pending || sourcesQuery.data === null ? (
                <View className="items-center py-12">
                  <AppActivityIndicator
                    colorClassName="accent-icon"
                    accessibilityLabel={gt`Loading work`}
                  />
                </View>
              ) : (
                <EmptyState
                  variant="plain"
                  title={empty.title}
                  detail={
                    hasMore
                      ? gt`Nothing matched in the items loaded so far. Scroll to load more.`
                      : empty.detail
                  }
                  {...(empty.action === null
                    ? {}
                    : empty.action === "show-all"
                      ? {
                          actionLabel: gt`Show all items`,
                          onAction: () => remember({ ...preferences, view: "all" }),
                        }
                      : {
                          actionLabel:
                            empty.action === "clear-search" ? gt`Clear search` : gt`Clear filters`,
                          onAction: clearFilters,
                        })}
                />
              )
            }
            onEndReached={() => {
              if (hasMore && !pending) loadMore();
            }}
            onEndReachedThreshold={0.5}
            ListFooterComponent={
              hasMore && rows.length > 0 ? (
                pending ? (
                  <View className="items-center py-5">
                    <AppActivityIndicator
                      colorClassName="accent-icon"
                      accessibilityLabel={gt`Loading more work`}
                    />
                  </View>
                ) : (
                  <View className="items-center py-3">
                    <Button size="compact" tone="text" label={gt`Load more`} onPress={loadMore} />
                  </View>
                )
              ) : null
            }
            refreshControl={
              <RefreshControl refreshing={pending && rows.length > 0} onRefresh={refresh} />
            }
            renderItem={({ item: row }) => (
              <WorkListRow
                row={row}
                environmentId={project.environmentId}
                rowSignal={rowSignal}
                onPress={openItem}
              />
            )}
          />
        )}
      </ScreenContent>
    </View>
  );
}

/**
 * A project without sources. Where the server takes Markdown sources and this connection may
 * change sources, one tap adds the default Markdown folder; Settings stays one tap away.
 */
function NoSourcesState({
  project,
  onOpenSettings,
  onAdded,
}: {
  readonly project: {
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
    readonly title: string;
  };
  readonly onOpenSettings: () => void;
  readonly onAdded: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const support = useWorkSupport();
  const offered =
    useWorkWritable(project.environmentId, workCommands.saveSource, "sources") &&
    support.get(project.environmentId)?.sourceKinds.has("markdown") === true;
  const save = useAtomCommand(workCommands.saveSource);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!offered) {
    return (
      <EmptyState
        variant="plain"
        title={gt`No Work sources`}
        detail={gt`Add a Markdown folder, GitHub repository, Jira project or Sentry issues for ${{ project: project.title }} in Settings, under Projects.`}
        actionLabel={gt`Open project settings`}
        onAction={onOpenSettings}
      />
    );
  }
  const add = async () => {
    setAdding(true);
    setError(null);
    const result = await save({
      environmentId: project.environmentId,
      input: { projectId: project.id, ...WORK_DEFAULT_MARKDOWN_SOURCE },
    });
    setAdding(false);
    if (result._tag === "Success") onAdded();
    else setError(workCommandError(result));
  };
  return (
    <EmptyState
      variant="plain"
      title={gt`Track this project's work`}
      detail={gt`Tasks are Markdown files in a folder of the repository. Factory delivers them.`}
      action={
        <View className="items-center gap-3">
          {error === null ? null : <ErrorBanner message={error} />}
          <Button
            tone="primary"
            label={
              adding
                ? gt`Adding…`
                : gt`Use ${{ directory: WORK_DEFAULT_MARKDOWN_SOURCE.config.directory }}`
            }
            disabled={adding}
            onPress={() => void add()}
          />
          <Button label={workSettingsLinkLabel("project", messages)} onPress={onOpenSettings} />
        </View>
      }
    />
  );
}

/** One item, in the pull request list's row geometry: meta line, title, labels. */
function WorkListRow({
  row,
  environmentId,
  rowSignal: RowSignal,
  onPress,
}: {
  row: Row;
  environmentId: EnvironmentId;
  rowSignal: WorkRowSignal | undefined;
  onPress: (row: Row) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item } = row;
  const labels = workShownLabels(item.labels, RowSignal?.ownedLabels ?? []);
  const status = item.nativeStatus?.name ?? m(STATUS_LABELS[item.status]);
  const symbol = STATUS_SYMBOLS[item.status];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        workItemKeyLabel(item),
        item.title,
        status,
        row.waitsOn ?? null,
        row.signal ? m(WORK_ITEM_SIGNAL_LABELS[row.signal]) : null,
        item.priority === "high" ? gt({ context: "work item priority" })`high priority` : null,
        item.assignee ? gt`assigned to ${{ name: item.assignee.label }}` : null,
        row.showSource ? row.source.label : null,
      ]
        .filter(Boolean)
        .join(", ")}
      className="flex-row gap-3 px-4 active:bg-row-hover"
      onPress={() => onPress(row)}
    >
      <View className="pt-2.5">
        <SymbolView name={symbol.icon} size={20} tintColorClassName={symbol.tint} />
      </View>
      <View className="min-w-0 flex-1 gap-1 border-b border-border-subtle py-2.5">
        <View className="flex-row items-center gap-1.5">
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
            {workItemKeyLabel(item)} <Text className="text-foreground-tertiary">· {status}</Text>
          </Text>
          {item.priority === "high" ? (
            <Text className="text-2xs font-t3-medium text-danger-foreground">
              {item.nativePriority?.name ?? <T context="work item priority">High</T>}
            </Text>
          ) : null}
          {row.signal ? (
            <Text
              className={
                row.signal === "working"
                  ? "text-2xs font-t3-medium text-primary-text"
                  : "text-2xs font-t3-medium text-adaptive-amber-700-300"
              }
            >
              {m(WORK_ITEM_SIGNAL_LABELS[row.signal])}
            </Text>
          ) : null}
          {RowSignal ? <RowSignal environmentId={environmentId} item={row.item} /> : null}
          {item.updatedAt ? (
            <Text className="text-2xs tabular-nums text-foreground-tertiary">
              {relativeTime(item.updatedAt, undefined, m)}
            </Text>
          ) : null}
        </View>
        <Text
          className="text-base leading-5 font-t3-medium text-foreground"
          numberOfLines={2}
          ellipsizeMode="tail"
        >
          {item.title}
        </Text>
        {row.waitsOn || item.assignee || row.showSource || item.sentry ? (
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {[
              row.waitsOn,
              item.assignee?.label,
              row.showSource ? row.source.label : null,
              workSentryFactsText(item, {}, m),
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
        ) : null}
        {labels.length > 0 ? (
          <View className="flex-row items-center gap-1">
            {labels.slice(0, 3).map((label) => (
              <View
                key={label}
                className="min-w-0 shrink rounded-md bg-subtle px-1.5 py-0.5"
                style={{ maxWidth: 140 }}
              >
                <Text className="text-2xs font-t3-medium text-foreground-muted" numberOfLines={1}>
                  {label}
                </Text>
              </View>
            ))}
            {labels.length > 3 ? (
              <Text className="shrink-0 text-2xs text-foreground-tertiary">
                +{labels.length - 3}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}
