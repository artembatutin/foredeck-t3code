import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  compareWorkItems,
  linksByItem,
  normalizeWorkLabels,
  parseWorkLabelFilter,
  workFilterSources,
  refreshWork,
  selectWorkProject,
  shouldAutoLoadOpenWorkPage,
  shouldAutoLoadWorkPage,
  WORK_DEFAULT_MARKDOWN_SOURCE,
  WORK_LIST_GROUPS,
  workEmptyState,
  workGroupedReads,
  type WorkItemSignal,
  workItemSignal,
  workItemSignalLabel,
  type WorkListGroup,
  type WorkListGroupHint,
  workItemKeyLabel,
  type WorkPagedSource,
  workSentryFactsText,
  workShownLabels,
  workListsUnknownStatus,
  type WorkBreakdownProposal,
  workBreakdownProposalOf,
  workBreakdownThread,
  workRowSignal,
  workWaitingLink,
  workSettingsLinkLabel,
  workWaitsOnLabel,
  workItemStatus,
} from "@t3tools/client-runtime/fd/work-management";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkItemRef,
  type WorkItemSummary,
  type WorkSource,
  type WorkWorkflowStatus,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import { type StaticScreenProps, useFocusEffect, useNavigation } from "@react-navigation/native";
import * as Atom from "effect/reactivity/Atom";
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
import { useProjects, useThreadShells } from "../../state/entities";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { loadWorkListPreferences, saveWorkListPreferences } from "./preferences";
import { type WorkListEntry, type WorkListHeader, workListEntries } from "./listEntries";
import { STATUS_LABELS, WorkRepairNotice, workCommandError } from "./shared";
import { useWorkStatusWorkflows, WorkStatusMark } from "./WorkStatusMark";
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
  /** The line the same feature leads a row's meta with while the item waits on its owner. */
  readonly Line?: ComponentType<{
    readonly environmentId: EnvironmentId;
    readonly item: WorkItemSummary;
  }>;
  /** What the same feature says of whose move each item is, for the list's group headers. */
  readonly GroupHints?: ComponentType<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly items: ReadonlyArray<WorkItemSummary>;
    readonly children: (hintOf: (item: WorkItemSummary) => WorkListGroupHint | null) => ReactNode;
  }>;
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

const sameEntry = (left: WorkListEntry<Row>, right: WorkListEntry<Row>) =>
  left.kind !== "row" || right.kind !== "row"
    ? left.kind === right.kind &&
      left.key === right.key &&
      (left.kind !== "header" ||
        ((left as WorkListHeader).count === (right as WorkListHeader).count &&
          (left as WorkListHeader).more === (right as WorkListHeader).more &&
          (left as WorkListHeader).total === (right as WorkListHeader).total &&
          (left as WorkListHeader).open === (right as WorkListHeader).open))
    : left.group === right.group && sameRow(left, right);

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
const noGroupHint = () => null;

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
  const workflows = useWorkStatusWorkflows(
    project?.environmentId ?? null,
    shownSources.map((source) => source.sourceId),
  );
  // Pages loaded so far; any change to what the list shows starts again from the first page.
  const listKey = JSON.stringify([
    project?.environmentId,
    project?.id,
    shownSources.map((source) => source.sourceId),
    term,
    labels,
    filterAssignedToMe,
  ]);
  const [paging, setPaging] = useState({ key: listKey, pageCount: 1, closedPageCount: 1 });
  const pageCount = paging.key === listKey ? paging.pageCount : 1;
  const closedPageCount = paging.key === listKey ? paging.closedPageCount : 1;
  const loadMore = useCallback(
    () => setPaging({ key: listKey, pageCount: pageCount + 1, closedPageCount }),
    [closedPageCount, listKey, pageCount],
  );
  const loadMoreDone = useCallback(
    () => setPaging({ key: listKey, pageCount, closedPageCount: closedPageCount + 1 }),
    [closedPageCount, listKey, pageCount],
  );
  // Filtered, the list is flat, so nothing found sits in a folded group, as on web.
  const grouped = !(term.length > 0 || labels.length > 0 || filterAssignedToMe);
  const [groupOpen, setGroupOpen] = useState<Partial<Record<WorkListGroup, boolean>>>({});
  const doneOpen = groupOpen.done ?? false;
  // Grouped, the open items are read first and to their end; done ones wait for Done to open.
  const reads = useMemo(() => {
    if (project === undefined || shownSources.length === 0) return { open: null, closed: null };
    const listsUnknown = workListsUnknownStatus(support.get(project.environmentId));
    const base = {
      environmentId: project.environmentId,
      sources: shownSources.map((source) => ({ sourceId: source.sourceId, kind: source.kind })),
      search: term.length === 0 ? undefined : term,
      labels,
      assignee: filterAssignedToMe ? ("me" as const) : undefined,
    };
    return grouped
      ? workGroupedReads(base, {
          openPages: pageCount,
          closedPages: doneOpen ? closedPageCount : 0,
          listsUnknown,
        })
      : {
          open: { ...base, pageCount },
          closed: null,
        };
  }, [
    closedPageCount,
    doneOpen,
    filterAssignedToMe,
    grouped,
    labels,
    pageCount,
    project,
    shownSources,
    support,
    term,
  ]);
  const openAtom = useMemo(
    () => (reads.open === null ? null : workEnvironment.pagedList(reads.open)),
    [reads.open],
  );
  const closedAtom = useMemo(
    () => (reads.closed === null ? null : workEnvironment.pagedList(reads.closed)),
    [reads.closed],
  );
  const openLists = useAtomValue(openAtom ?? EMPTY_LISTS);
  const closedLists = useAtomValue(closedAtom ?? EMPTY_LISTS);
  const refreshOpen = useAtomRefresh(openAtom ?? EMPTY_LISTS);
  const refreshClosed = useAtomRefresh(closedAtom ?? EMPTY_LISTS);
  const lists = useMemo(
    () => (closedAtom === null ? openLists : [...openLists, ...closedLists]),
    [closedAtom, closedLists, openLists],
  );
  const openItems = useMemo(() => openLists.flatMap(({ pages }) => pages.items), [openLists]);
  const GroupHints = grouped ? rowSignal?.GroupHints : undefined;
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
    const sourceById = new Map(sources.map((source) => [source.sourceId, source] as const));
    return lists
      .flatMap(({ sourceId, pages }) => {
        const source = sourceById.get(sourceId);
        return source === undefined ? [] : pages.items.map((item) => ({ source, item }));
      })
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
  }, [linksQuery.data, lists, project, shells, shellsKnown, sources]);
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
  const openPending = openLists.some(({ pages }) => pages.waiting);
  const hasMore = openLists.some(({ pages }) => pages.nextCursor !== null);
  const closedPending = closedLists.some(({ pages }) => pages.waiting);
  const closedMore =
    closedAtom !== null && closedLists.some(({ pages }) => pages.nextCursor !== null);
  // Done counts nothing until each source's first closed page has come back.
  const closedLoaded =
    closedAtom !== null &&
    closedLists.length > 0 &&
    closedLists.every(({ pages }) => pages.updatedAt > 0 || pages.failed);
  // Done's whole count where every source counts its matches; otherwise its loaded count is a part.
  const closedTotal =
    closedLoaded && closedLists.every(({ pages }) => pages.total !== null)
      ? closedLists.reduce((sum, { pages }) => sum + (pages.total ?? 0), 0)
      : null;
  // A list holding only done items says so above them, once every open item it could list is in.
  // Grouped, an unread Done still heads the list, so it says so with no row listed yet.
  const nothingOpen =
    shownSources.length > 0 &&
    !(grouped ? openPending : pending) &&
    !hasMore &&
    openLists.every(({ pages }) => !pages.failed) &&
    (rows.length > 0 || (grouped && !closedLoaded)) &&
    !rows.some(({ item }) => item.status !== "done" && item.status !== "cancelled");
  const toggleGroup = useCallback(
    (group: WorkListGroup, open: boolean) =>
      setGroupOpen((shown) => ({ ...shown, [group]: !open })),
    [],
  );
  const failures = lists.flatMap(({ sourceId, pages }) =>
    pages.failed ? [sources.find((source) => source.sourceId === sourceId)?.label ?? sourceId] : [],
  );
  // The grouped list reads its open items to their end, and a filtered list that came up short
  // reads further pages, both by themselves within a small budget. Adjusted during render: each
  // step raises the page count, so it settles within the budget.
  if (
    grouped
      ? shouldAutoLoadOpenWorkPage({ hasMore, waiting: openPending, pageCount })
      : shouldAutoLoadWorkPage({ visible: rows.length, hasMore, waiting: pending, pageCount })
  ) {
    setPaging({ key: listKey, pageCount: pageCount + 1, closedPageCount });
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
    refreshOpen();
    refreshClosed();
  }, [refreshClosed, refreshLinks, refreshOpen, refreshSources]);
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

  const createItem = () => {
    if (project === undefined) return;
    navigation.navigate("WorkCreate", {
      environmentId: project.environmentId,
      projectId: project.id,
      ...(chosenSource?.capabilities.create ? { sourceId: chosenSource.sourceId } : {}),
    });
  };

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
                onPress: createItem,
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

  const filtered =
    labels.length > 0 || filterAssignedToMe || query.length > 0 || chosenSource !== undefined;
  const empty = workEmptyState({ term, labels, assignedToMe: filterAssignedToMe }, m);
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
  // Headers are rows of the one recycled list, so a long list scrolls as it did flat.
  const renderList = (hintOf: (item: WorkItemSummary) => WorkListGroupHint | null) => (
    <LegendList
      renderScrollComponent={NativeScrollView}
      className="flex-1"
      contentContainerStyle={{ paddingBottom: 32 }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="on-drag"
      data={workListEntries(rows, {
        grouped,
        hintOf,
        open: (group) => (group === "done" ? doneOpen : (groupOpen[group] ?? true)),
        doneUnread: grouped && !closedLoaded,
        reads: { openMore: hasMore, closedRead: closedLoaded, closedMore, closedTotal },
        nothingOpen,
      })}
      // One title line measures about 66pt, two about 86pt.
      estimatedItemSize={76}
      keyExtractor={(entry) => entry.key}
      getItemType={(entry) => entry.kind}
      recycleItems
      itemsAreEqual={sameEntry}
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
                <ErrorBanner message={gt`Couldn't read ${{ sources: failures.join(", ") }}.`} />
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
              : {
                  actionLabel:
                    empty.action === "clear-search" ? gt`Clear search` : gt`Clear filters`,
                  onAction: clearFilters,
                })}
          />
        )
      }
      onEndReached={() => {
        if (hasMore) {
          if (!openPending) loadMore();
        } else if (doneOpen && closedMore && !closedPending) loadMoreDone();
      }}
      onEndReachedThreshold={0.5}
      ListFooterComponent={
        (hasMore || (doneOpen && closedMore)) && rows.length > 0 ? (
          pending ? (
            <View className="items-center py-5">
              <AppActivityIndicator
                colorClassName="accent-icon"
                accessibilityLabel={gt`Loading more work`}
              />
            </View>
          ) : (
            <View className="items-center py-3">
              <Button
                size="compact"
                tone="text"
                label={gt`Load more`}
                onPress={hasMore ? loadMore : loadMoreDone}
              />
            </View>
          )
        ) : null
      }
      refreshControl={
        <RefreshControl refreshing={pending && rows.length > 0} onRefresh={refresh} />
      }
      renderItem={({ item: entry }) =>
        entry.kind === "header" ? (
          <WorkListGroupHeader header={entry} onToggle={toggleGroup} />
        ) : entry.kind === "loading" ? (
          <View className="items-center py-5">
            <AppActivityIndicator
              colorClassName="accent-icon"
              accessibilityLabel={gt`Loading work`}
            />
          </View>
        ) : entry.kind === "nothing-open" ? (
          // Filtered, the Clear filters chip above already offers the way out.
          <View className="min-h-10 flex-row items-center gap-3 px-4 pt-3 pb-1">
            <Text className="text-sm text-foreground-muted">
              {grouped
                ? gt`Nothing open`
                : empty.action === "clear-search"
                  ? gt`Nothing open matches this search`
                  : gt`Nothing open matches these filters`}
            </Text>
            {grouped && canCreate ? (
              <Button size="compact" label={gt`New item`} onPress={createItem} />
            ) : null}
          </View>
        ) : (
          <WorkListRow
            row={entry}
            group={entry.group}
            environmentId={project.environmentId}
            workflow={workflows.get(entry.item.ref.sourceId) ?? null}
            rowSignal={rowSignal}
            onPress={openItem}
          />
        )
      }
    />
  );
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
        ) : GroupHints === undefined ? (
          renderList(noGroupHint)
        ) : (
          <GroupHints
            environmentId={project.environmentId}
            projectId={project.id}
            items={openItems}
          >
            {renderList}
          </GroupHints>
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

/** A group header of the All and Active lists: whose move it is and how many, folding on a tap. */
function WorkListGroupHeader({
  header,
  onToggle,
}: {
  header: WorkListHeader;
  onToggle: (group: WorkListGroup, open: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const label = m(WORK_LIST_GROUPS.find((entry) => entry.value === header.group)!.label);
  const count =
    header.count === null
      ? null
      : !header.more
        ? `${header.count}`
        : header.total === null || header.total <= header.count
          ? `${header.count}+`
          : gt({
              context: "a group's whole count after its loaded count, as in 100 of 411",
            })`${{ count: header.count }} of ${{ total: header.total }}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={count === null ? label : `${label}, ${count}`}
      accessibilityState={{ expanded: header.open }}
      className="min-h-10 flex-row items-center gap-1.5 px-4 pt-3 pb-1 active:bg-row-hover"
      onPress={() => onToggle(header.group, header.open)}
    >
      <SymbolView
        name="chevron.right"
        size={10}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
        style={{ transform: [{ rotate: header.open ? "90deg" : "0deg" }] }}
      />
      <Text className="text-xs font-t3-semibold text-foreground-muted">{label}</Text>
      {count === null ? null : (
        <Text className="text-xs tabular-nums text-foreground-tertiary">{count}</Text>
      )}
    </Pressable>
  );
}

/** One item, in the pull request list's row geometry: meta line, title, labels. */
function WorkListRow({
  row,
  group,
  environmentId,
  rowSignal: RowSignal,
  workflow,
  onPress,
}: {
  row: Row;
  /** The item's source's own statuses, which choose its status mark. */
  workflow: ReadonlyArray<WorkWorkflowStatus> | null;
  /** The group header the row sits under; undefined in a flat list. */
  group: WorkListGroup | undefined;
  environmentId: EnvironmentId;
  rowSignal: WorkRowSignal | undefined;
  onPress: (row: Row) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { item } = row;
  const labels = workShownLabels(item.labels, RowSignal?.ownedLabels ?? []);
  // Under Needs you the row's state is what waits on the owner; the tracker's stays in the item.
  const status =
    group === "needs-you" ? null : (item.nativeStatus?.name ?? m(STATUS_LABELS[item.status]));
  const Line = RowSignal?.Line;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        workItemKeyLabel(item),
        item.title,
        status,
        row.waitsOn ?? null,
        row.signal ? m(workItemSignalLabel(row.signal, item)) : null,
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
        <WorkStatusMark status={workItemStatus(item)} workflow={workflow} size={20} />
      </View>
      <View className="min-w-0 flex-1 gap-1 border-b border-border-subtle py-2.5">
        <View className="flex-row items-center gap-1.5">
          <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
            {workItemKeyLabel(item)}
            {status === null ? null : <Text className="text-foreground-tertiary"> · {status}</Text>}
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
              {m(workItemSignalLabel(row.signal, item))}
            </Text>
          ) : null}
          {RowSignal ? <RowSignal environmentId={environmentId} item={row.item} /> : null}
          {item.updatedAt ? (
            <Text className="text-2xs tabular-nums text-foreground-tertiary">
              {formatCompactRelativeTime(item.updatedAt, m)}
            </Text>
          ) : null}
        </View>
        <Text
          className={
            item.blocked
              ? "text-base leading-5 font-t3-medium text-foreground-muted"
              : "text-base leading-5 font-t3-medium text-foreground"
          }
          numberOfLines={2}
          ellipsizeMode="tail"
        >
          {item.title}
        </Text>
        {Line ? <Line environmentId={environmentId} item={row.item} /> : null}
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
