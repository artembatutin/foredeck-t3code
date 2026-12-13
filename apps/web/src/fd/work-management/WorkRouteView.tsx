import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  compareWorkItems,
  type WorkShownPriority,
  holdWorkOrder,
  itemInView,
  linksByItem,
  normalizeWorkLabels,
  workFilterSources,
  workSourceListFilters,
  readWorkListPreferences,
  refreshWork,
  runStateOf,
  selectWorkProject,
  shouldAutoLoadOpenWorkPage,
  shouldAutoLoadWorkPage,
  workAssigneeSuggestions,
  workItemSignalCancelled,
  workItemSignalLabel,
  WORK_LIST_GROUPS,
  WORK_DEFAULT_MARKDOWN_SOURCE,
  WORK_LAYOUTS,
  WORK_SORTS,
  WORK_VIEWS,
  workBoardColumns,
  workBoardWorkflow,
  type WorkBoardWorkflows,
  workEmptyState,
  type WorkLayout,
  workListGroup,
  workListGroupCount,
  workListGroups,
  workListPhase,
  workViewGrouped,
  workSearchFirst,
  workSearchMention,
  workStatusMark,
  workItemSignal,
  workRowAction,
  workRowMeta,
  workRowShowsStatus,
  workQueuePlaceLabel,
  workWaitsOnLabel,
  type WorkBreakdownProposal,
  workBreakdownProposalOf,
  workBreakdownThread,
  workRowSignal,
  workWaitingLink,
  workWaitingPanel,
  type WorkItemSignal,
  type WorkListGroup,
  type WorkListGroupHint,
  type WorkPagedSource,
  type WorkQueuePlace,
  type WorkRowActionHint,
  type WorkRowMetaPart,
  type WorkRunState,
  type WorkSort,
  type WorkView,
  workGroupedReads,
  workItemKeyLabel,
  workItemStatus,
  workListsUnknownStatus,
  workListsWaiting,
  workViewStatuses,
  workWorkflowQuery,
  writeWorkListPreferences,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  parseWorkItemRefString,
  type WorkItemRef,
  type WorkItemSummary,
  type WorkListFilter,
  type WorkOpenItem,
  type WorkPriorityOption,
  type WorkSource,
  type WorkStatus,
  type WorkWorkflowStatus,
  workItemRefString,
  workSourceBoardColumns,
} from "@t3tools/contracts/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  InfoIcon,
  KanbanIcon,
  ListIcon,
  ListTodoIcon,
  PlusIcon,
  SearchIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import {
  type ComponentType,
  type KeyboardEvent,
  memo,
  Fragment,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../../components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { Alert, AlertAction, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../../components/ui/input-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset } from "../../components/ui/sidebar";
import { Spinner } from "../../components/ui/spinner";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { isElectron } from "../../env";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { useEscapeToGoBack } from "./useEscapeToGoBack";
import { isEditableFocused } from "../../lib/editableFocus";
import { cn } from "../../lib/utils";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useThreadShells,
} from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdListRow } from "../list-rows";
import { FdListGhost } from "../states";
import { type CreateWorkItemAction, CreateWorkItemDialog } from "./CreateWorkItemDialog";
import { workCreatedCard, workFiltersHide } from "./createdWorkItem";
import {
  WorkPriorityMark,
  WorkRepairNotice,
  WorkSourceGlyph,
  WorkStatusBadge,
  WorkStatusMark,
  workCommandError,
} from "./shared";
import {
  useReadableWorkEnvironments,
  useWorkSupport,
  useWorkWritable,
  workCommands,
  workEnvironment,
} from "./state";
import { workPriorityLabel } from "./WorkItemFields";
import {
  type WorkAssigneeFilter,
  type WorkFilterMenuView,
  type WorkFilterOffers,
  WorkFilterChips,
  WorkFilterMenu,
  type WorkListFilters,
} from "./WorkFilterMenu";
import { WorkRefreshButton } from "./WorkRefreshButton";
import { WorkVersionLines } from "./WorkVersionLine";
import { useWorkSearchInput } from "./useWorkSearchInput";
import { useWorkSearchRows } from "./useWorkSearchRows";
import { useWorkUndoShortcut } from "./useWorkUndoShortcut";
import type { StartWorkThreadAction } from "./StartWorkThreadDialog";
import { useOpenProjectSettings } from "./projectSettingsLink";
import {
  WorkItemDetail,
  type WorkItemSection,
  type WorkThreadDeliveries,
  type WorkThreadSignal,
} from "./WorkItemDetail";
import { WorkItemPanel } from "./WorkItemPanel";
import { useWorkRowMarkDone } from "./useWorkRowMarkDone";
import { WorkBoard } from "./WorkBoard";
import { WorkUnsentCommentMark } from "./WorkUnsentCommentMark";
import { WorkListFailure } from "./WorkListFailure";
import { WorkProjectsPage } from "./WorkProjectsPage";
import { WorkSourceHealthNotice } from "./WorkSourceHealth";

const PREFERENCES_KEY = "t3code:work-list-preferences";

export interface WorkSearch {
  /** `<environmentId>:<projectId>`, the scoped project key. */
  readonly project?: string;
  readonly source?: string;
  readonly view?: WorkView;
  /** List or board; absent for the one this device last showed. */
  readonly layout?: WorkLayout;
  readonly q?: string;
  readonly labels?: ReadonlyArray<string>;
  readonly assignedToMe?: boolean;
  /** One person's items or nobody's; Me stays `assignedToMe`, which this device also keeps. */
  readonly assignee?: "unassigned" | { readonly id: string; readonly label: string };
  /** The tracker's own issue type and status names the list is narrowed to. */
  readonly types?: ReadonlyArray<string>;
  readonly statusNames?: ReadonlyArray<string>;
  /** Fix version names the list is narrowed to. */
  readonly fixVersions?: ReadonlyArray<string>;
  /**
   * How the list is ordered; absent for the default, Updated. Not `sort`: the pull request
   * list's link spreads every route's search into its own, whose `sort` takes other values.
   */
  readonly sortBy?: Exclude<WorkSort, "updated">;
  /** `<sourceId>:<itemId>` of the item open in the detail column. */
  readonly item?: string;
  /** Opens New item once the page can create, as the palette's New work item asks. */
  readonly new?: true;
}

const readStoredPreferences = () => {
  try {
    return readWorkListPreferences(window.localStorage.getItem(PREFERENCES_KEY), "all");
  } catch {
    return readWorkListPreferences(null, "all");
  }
};

export function validateWorkSearch(raw: Record<string, unknown>): WorkSearch {
  const text = (value: unknown, max = 200) =>
    typeof value === "string" && value.length > 0 ? value.slice(0, max) : undefined;
  const view = WORK_VIEWS.find((entry) => entry.value === raw.view)?.value;
  const layout = WORK_LAYOUTS.find((entry) => entry === raw.layout);
  const sort = WORK_SORTS.find((entry) => entry.value === raw.sortBy && entry.value !== "updated")
    ?.value as Exclude<WorkSort, "updated"> | undefined;
  const names = (value: unknown) =>
    Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === "string")
      ? [...new Set(value.map((entry: string) => entry.slice(0, 200)))].slice(0, 20)
      : undefined;
  const person = raw.assignee as { id?: unknown; label?: unknown } | null | undefined;
  const assignee =
    raw.assignee === "unassigned"
      ? ("unassigned" as const)
      : typeof person === "object" &&
          person !== null &&
          typeof person.id === "string" &&
          person.id.length > 0 &&
          typeof person.label === "string"
        ? { id: person.id.slice(0, 200), label: person.label.slice(0, 200) }
        : undefined;
  return {
    ...(text(raw.project, 400) === undefined ? {} : { project: text(raw.project, 400)! }),
    ...(text(raw.source) === undefined ? {} : { source: text(raw.source)! }),
    ...(view === undefined ? {} : { view }),
    ...(layout === undefined ? {} : { layout }),
    ...(text(raw.q) === undefined ? {} : { q: text(raw.q)! }),
    ...(Array.isArray(raw.labels) && raw.labels.every((label) => typeof label === "string")
      ? { labels: normalizeWorkLabels(raw.labels) }
      : {}),
    ...(typeof raw.assignedToMe === "boolean" ? { assignedToMe: raw.assignedToMe } : {}),
    ...(assignee === undefined ? {} : { assignee }),
    ...(names(raw.types) === undefined ? {} : { types: names(raw.types)! }),
    ...(names(raw.statusNames) === undefined ? {} : { statusNames: names(raw.statusNames)! }),
    ...(names(raw.fixVersions) === undefined ? {} : { fixVersions: names(raw.fixVersions)! }),
    ...(sort === undefined ? {} : { sortBy: sort }),
    ...(text(raw.item, 300) === undefined ? {} : { item: text(raw.item, 300)! }),
    ...(raw.new === true ? { new: true as const } : {}),
  };
}

/**
 * Where the palette's New work item goes: over the Work page on screen with all of its search
 * kept, so closing the dialog returns there; elsewhere to the project used last.
 */
export const newWorkItemSearch = (location: {
  readonly pathname: string;
  readonly search: object;
}): WorkSearch =>
  location.pathname === "/work"
    ? { ...validateWorkSearch(location.search as Record<string, unknown>), new: true }
    : { new: true };

/**
 * A marker another feature adds to a row of the Work list. The route passes it in, so Work never
 * imports the feature. It is handed the row's thread badge as `fallback` and renders that when it
 * has nothing to say, so the two never stand side by side.
 */
export type WorkRowSignal = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemSummary;
  readonly fallback: ReactNode;
}> & {
  /** What the same feature says of whose move each item is, for the list's group headers. */
  readonly GroupHints?: WorkRowGroupHints;
  /** What the same feature says of a row's one action, with its own control for it. */
  readonly Action?: WorkRowActionSlot;
  /** Labels the same feature shows as its own state, which the row and panel leave out. */
  readonly ownedLabels?: ReadonlyArray<string>;
  /**
   * The Queued group in the order the same feature starts it, each item with its place; `keyOf`
   * names a listed open item.
   */
  readonly queuePlaces?: <Item extends WorkItemSummary>(
    items: ReadonlyArray<Item>,
    keyOf: (ref: WorkItemRef) => string | undefined,
  ) => ReadonlyArray<{ readonly item: Item; readonly place: WorkQueuePlace }>;
};

/**
 * Hands `children` the feature's hint for one row's action, the control it offers for Merge, and
 * the line the row's meta leads with while the item waits on the owner, so the row places at most
 * one button and imports no feature.
 */
export type WorkRowActionSlot = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemSummary;
  readonly children: (
    hint: WorkRowActionHint | null,
    merge: ReactNode,
    line?: string | undefined,
  ) => ReactNode;
}>;

/** Hands `children` one lookup of each listed item's hint, so the list reads no feature itself. */
export type WorkRowGroupHints = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly items: ReadonlyArray<WorkOpenItem>;
  readonly children: (hintOf: (item: WorkOpenItem) => WorkListGroupHint | null) => ReactNode;
}>;

/** The row a list key moves focus to, or null when the key moves nothing (including at either end). */
export function workListKeyStep(key: string, index: number, count: number): number | null {
  const next =
    key === "ArrowDown"
      ? index + 1
      : key === "ArrowUp"
        ? index - 1
        : key === "Home"
          ? 0
          : key === "End"
            ? count - 1
            : null;
  return next === null || next < 0 || next >= count || next === index ? null : next;
}

const rowButton = (listItem: Element | null | undefined) =>
  listItem?.querySelector<HTMLButtonElement>("button") ?? null;

/**
 * Puts focus on an item's list row or board card, or on the list or board itself when the
 * item is not shown there, so focus never falls to the page body.
 */
function focusWorkItem(root: HTMLElement | null, ref: string) {
  if (root === null) return;
  const shown = [...root.querySelectorAll("[data-work-item]")].find(
    (element) => element.getAttribute("data-work-item") === ref,
  );
  const target = rowButton(shown) ?? root.querySelector<HTMLElement>("[data-work-items]");
  target?.focus();
}

const NO_GROUP_HINT = () => null;
const NO_LABELS: ReadonlyArray<string> = [];

interface WorkRouteViewProps {
  search: WorkSearch;
  itemSection?: WorkItemSection;
  startAction?: StartWorkThreadAction;
  createAction?: CreateWorkItemAction;
  rowSignal?: WorkRowSignal;
  threadSignal?: WorkThreadSignal;
  threadDeliveries?: WorkThreadDeliveries;
}

/** The projects Work can read and offers, by title: readable environments, no scratch projects. */
function useWorkProjects() {
  const readableEnvironments = useReadableWorkEnvironments();
  return useProjects()
    .filter((project) => readableEnvironments.includes(project.environmentId) && !project.isScratch)
    .toSorted((left, right) => left.title.localeCompare(right.title));
}

const rememberWorkProject = (key: string) => {
  try {
    window.localStorage.setItem(
      PREFERENCES_KEY,
      writeWorkListPreferences({ ...readStoredPreferences(), project: key }),
    );
  } catch {
    // The URL still carries the project when storage is unavailable.
  }
};

/** What a project's list was narrowed and ordered by, kept for this session only. */
const projectFilters = new Map<string, WorkSearch>();
const rememberProjectFilters = (key: string, search: WorkSearch) =>
  projectFilters.set(key, {
    ...(search.q === undefined ? {} : { q: search.q }),
    ...(search.sortBy === undefined ? {} : { sortBy: search.sortBy }),
    ...(search.assignedToMe === undefined ? {} : { assignedToMe: search.assignedToMe }),
    ...(search.assignee === undefined ? {} : { assignee: search.assignee }),
    ...(search.types === undefined ? {} : { types: search.types }),
    ...(search.statusNames === undefined ? {} : { statusNames: search.statusNames }),
    ...(search.fixVersions === undefined ? {} : { fixVersions: search.fixVersions }),
    ...(search.labels === undefined ? {} : { labels: search.labels }),
  });

/**
 * Work: the page of projects while its link names none, else one project's items. A link naming
 * an item or asking for New item opens a project directly, as does a client with one project.
 * The route passes the features that render inside the project's list and detail.
 */
export function WorkRouteView(props: WorkRouteViewProps) {
  const { search } = props;
  const navigate = useNavigate();
  const projects = useWorkProjects();
  const projectsKnown = useAllEnvironmentShellsBootstrapped();
  const several = projects.length > 1;
  if (
    projectsKnown &&
    several &&
    search.project === undefined &&
    search.item === undefined &&
    search.new !== true
  ) {
    return (
      <WorkProjectsPage
        projects={projects}
        rowSignal={props.rowSignal}
        onOpen={(project) => {
          const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
          rememberWorkProject(key);
          void navigate({ to: "/work", search: { ...projectFilters.get(key), project: key } });
        }}
      />
    );
  }
  return (
    <WorkProjectView
      {...props}
      onProjects={several ? () => void navigate({ to: "/work", search: {} }) : undefined}
    />
  );
}

/** One project's items from all of its sources, with an inline detail. */
function WorkProjectView({
  search,
  itemSection,
  startAction,
  createAction,
  rowSignal,
  threadSignal,
  threadDeliveries,
  onProjects,
}: WorkRouteViewProps & {
  /** Back to the page of projects; absent with a single project, which has no page. */
  onProjects: (() => void) | undefined;
}) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const messages = useMessages();
  const navigate = useNavigate();
  const openProjectSettings = useOpenProjectSettings();
  const setSearch = (patch: {
    readonly [Key in keyof WorkSearch]?: WorkSearch[Key] | undefined;
  }) => {
    const next: Record<string, unknown> = { ...search, ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    void navigate({ to: "/work", search: next as WorkSearch, replace: true });
  };
  const itemsRef = useRef<HTMLDivElement>(null);
  const closeItem = () => {
    const ref = search.item;
    setSearch({ item: undefined });
    if (ref === undefined) return;
    focusWorkItem(itemsRef.current, ref);
    // A narrow layout hides the list while an item is open, so its row takes focus a frame later.
    requestAnimationFrame(() => focusWorkItem(itemsRef.current, ref));
  };
  useEscapeToGoBack(search.item === undefined ? onProjects : closeItem);
  useWorkUndoShortcut();

  const support = useWorkSupport();
  const readableEnvironments = useReadableWorkEnvironments();
  const projectsKnown = useAllEnvironmentShellsBootstrapped();
  const projects = useWorkProjects();
  const { project: selectedProject, unavailable: projectUnavailable } = selectWorkProject(
    projects,
    search.project,
    readStoredPreferences().project,
  );
  const environmentId = selectedProject?.environmentId ?? null;
  const projectKey =
    selectedProject === undefined
      ? null
      : scopedProjectKey(scopeProjectRef(selectedProject.environmentId, selectedProject.id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the project's filters for when the Projects page reopens it
  useEffect(() => {
    if (projectKey !== null) rememberProjectFilters(projectKey, search);
  }, [projectKey, search]);
  const chosenView = search.view ?? readStoredPreferences().view;
  const layout: WorkLayout = search.layout ?? readStoredPreferences().layout ?? "list";
  const board = layout === "board";
  // The board's columns already split items by status, so it shows every view's items.
  const view: WorkView = board ? "all" : chosenView;
  const sort: WorkSort = search.sortBy ?? "updated";
  const commitQuery = (q: string | undefined) => setSearch({ q });
  const [query, setQuery] = useWorkSearchInput(search, commitQuery);
  const [creating, setCreating] = useState<WorkSource | null>(null);
  // The item just created, listed while the list stays as it was, as the sources' reads can lag
  // behind. A pressed Refresh, Dismiss, or another tab, filter, search or sort drops it.
  const [created, setCreated] = useState<{
    readonly environmentId: EnvironmentId;
    readonly item: WorkItemSummary;
    readonly listKey: string;
  } | null>(null);
  // A header's fold once clicked; until then Done is folded unless it holds the open item.
  const [groupOpen, setGroupOpen] = useState<Partial<Record<WorkListGroup, boolean>>>({});
  // Held here so a chip under the toolbar can open the Filter menu at its field.
  const [filterView, setFilterView] = useState<WorkFilterMenuView>(null);

  const setLayout = (next: WorkLayout) => {
    try {
      window.localStorage.setItem(
        PREFERENCES_KEY,
        writeWorkListPreferences({ ...readStoredPreferences(), layout: next }),
      );
    } catch {
      // Storage is a convenience; the URL still carries the layout.
    }
    setSearch({ layout: next });
  };

  const setView = (next: WorkView) => {
    try {
      window.localStorage.setItem(
        PREFERENCES_KEY,
        writeWorkListPreferences({ ...readStoredPreferences(), view: next }),
      );
    } catch {
      // Storage is a convenience; the URL still carries the view.
    }
    setSearch({ view: next });
  };

  const sourcesQuery = useEnvironmentQuery(
    selectedProject === undefined
      ? null
      : workEnvironment.sources({
          environmentId: selectedProject.environmentId,
          input: { projectId: selectedProject.id, includeDisconnected: false },
        }),
  );
  const sources = sourcesQuery.data?.sources ?? [];
  const selectedSources = sources.filter(
    (source) => search.source === undefined || source.sourceId === search.source,
  );
  const canFilterAssignee = selectedSources.some((source) => source.capabilities.people);
  const environmentSupport = environmentId === null ? undefined : support.get(environmentId);
  const filtersOf = (source: WorkSource) => workSourceListFilters(environmentSupport, source);
  const filterSources = (filter: WorkListFilter) =>
    selectedSources.filter((source) => filtersOf(source).includes(filter));
  // A person or nobody replaces Me; Me is still read from the stored choice, as it always was.
  const assigneeFilter: WorkAssigneeFilter | null =
    search.assignee !== undefined && filterSources("assignee").length > 0
      ? search.assignee === "unassigned"
        ? { kind: "unassigned" }
        : { kind: "person", ...search.assignee }
      : canFilterAssignee &&
          (search.assignedToMe ??
            (search.item === undefined && readStoredPreferences().assignedToMe)) === true
        ? { kind: "me" }
        : null;
  const assignedToMe = assigneeFilter?.kind === "me";
  const types = filterSources("type").length > 0 ? [...(search.types ?? [])] : [];
  // The board's columns are its statuses, so it shows no status filter.
  const statusNames =
    !board && filterSources("status").length > 0 ? [...(search.statusNames ?? [])] : [];
  const versionSources = filterSources("version");
  const fixVersions = versionSources.length > 0 ? [...(search.fixVersions ?? [])] : [];
  const labels = [...(search.labels ?? [])];
  const appliedFilters: ReadonlyArray<WorkListFilter> = [
    ...(assigneeFilter === null || assigneeFilter.kind === "me" ? [] : (["assignee"] as const)),
    ...(types.length === 0 ? [] : (["type"] as const)),
    ...(statusNames.length === 0 ? [] : (["status"] as const)),
    ...(fixVersions.length === 0 ? [] : (["version"] as const)),
  ];
  const shownSources = workFilterSources(selectedSources, assignedToMe, appliedFilters);
  const listFilters: WorkListFilters = {
    assignee: assigneeFilter,
    types,
    statusNames,
    fixVersions,
    labels,
  };
  const setListFilters = (next: WorkListFilters) => {
    const me = next.assignee?.kind === "me";
    if (me !== assignedToMe) {
      try {
        window.localStorage.setItem(
          PREFERENCES_KEY,
          writeWorkListPreferences({ ...readStoredPreferences(), assignedToMe: me }),
        );
      } catch {
        // The URL still carries the choice when storage is unavailable.
      }
    }
    setSearch({
      assignedToMe: me,
      assignee:
        next.assignee === null || next.assignee.kind === "me"
          ? undefined
          : next.assignee.kind === "unassigned"
            ? "unassigned"
            : { id: next.assignee.id, label: next.assignee.label },
      types: next.types.length === 0 ? undefined : next.types,
      statusNames: next.statusNames.length === 0 ? undefined : next.statusNames,
      fixVersions: next.fixVersions.length === 0 ? undefined : next.fixVersions,
      labels: next.labels.length === 0 ? undefined : next.labels,
    });
  };

  const term = search.q?.trim() || undefined;
  const narrowed = appliedFilters.length > 0;
  const filtering = labels.length > 0 || assignedToMe || narrowed || term !== undefined;
  // Filtered, every view is one flat list, so nothing found sits in a folded group.
  const grouped = board || workViewGrouped(view, filtering);
  // Pages loaded so far; any change to what the list shows starts again from the first page.
  // Everything the list shows but its search, whose rows a new search narrows while it is read.
  const listScope = `${environmentId}|${shownSources.map((source) => source.sourceId).join(",")}|${view}|${layout}|${JSON.stringify([labels, assigneeFilter, types, statusNames, fixVersions])}`;
  const listKey = `${listScope}|${term ?? ""}`;
  const [paging, setPaging] = useState({ key: listKey, pageCount: 1, closedPageCount: 1 });
  const pageCount = paging.key === listKey ? paging.pageCount : 1;
  const closedPageCount = paging.key === listKey ? paging.closedPageCount : 1;
  const loadMore = () => setPaging({ key: listKey, pageCount: pageCount + 1, closedPageCount });
  const loadMoreDone = () =>
    setPaging({ key: listKey, pageCount, closedPageCount: closedPageCount + 1 });
  const listBase =
    environmentId === null || shownSources.length === 0
      ? null
      : {
          environmentId,
          sources: shownSources.map((source) => ({
            sourceId: source.sourceId,
            kind: source.kind,
          })),
          search: term,
          labels,
          assignee: assignedToMe ? ("me" as const) : undefined,
          assignedTo:
            assigneeFilter?.kind === "person"
              ? assigneeFilter.id
              : assigneeFilter?.kind === "unassigned"
                ? null
                : undefined,
          types,
          statusNames,
          fixVersions,
        };
  const listsUnknown = environmentId !== null && workListsUnknownStatus(support.get(environmentId));
  // Grouped views read their open items first and to their end; done ones wait for Done to open.
  const groupedReads = (closedPages: number) =>
    listBase === null
      ? null
      : workGroupedReads(listBase, view, { openPages: pageCount, closedPages, listsUnknown });
  const openRead = grouped
    ? (groupedReads(0)?.open ?? null)
    : listBase === null
      ? null
      : { ...listBase, statuses: workViewStatuses(view, listsUnknown), pageCount };
  const openAtom = openRead === null ? null : workEnvironment.pagedList(openRead);
  const openLists = useWorkSearchRows(
    `${listScope}|open`,
    term,
    useAtomValue(openAtom ?? EMPTY_LISTS_ATOM),
  );
  const refreshOpen = useAtomRefresh(openAtom ?? EMPTY_LISTS_ATOM);
  const selectedRef = search.item === undefined ? undefined : parseWorkItemRefString(search.item);
  const refMatches = (item: WorkItemSummary) =>
    selectedRef !== undefined &&
    selectedRef.sourceId === item.ref.sourceId &&
    selectedRef.itemId === item.ref.itemId;
  // All leaves nothing out, so an item open beside it that it does not list is further down than
  // this view reads by itself, however far that is. Its own read, the one the detail makes, lists
  // it first until the pages reach it, and unfolds Done when it is done. A search or another source
  // can leave it out on purpose.
  const selectedReadable =
    view === "all" &&
    term === undefined &&
    labels.length === 0 &&
    assigneeFilter === null &&
    !narrowed &&
    selectedRef !== undefined &&
    (search.source === undefined || search.source === selectedRef.sourceId);
  const selectedDetail = useEnvironmentQuery(
    environmentId === null ||
      !selectedReadable ||
      openLists.some(({ pages }) => pages.items.some(refMatches))
      ? null
      : workEnvironment.detail({ environmentId, input: { ref: selectedRef } }),
  ).data;
  const selectedDone =
    selectedDetail !== null &&
    (selectedDetail.status === "done" || selectedDetail.status === "cancelled");
  const workflowsSupported =
    environmentId !== null &&
    shownSources[0] !== undefined &&
    workWorkflowQuery(support.get(environmentId), shownSources[0].sourceId) !== undefined;
  // Read for the list too: its rows mark and sort each item by its source's own priorities.
  const workflows = useAtomValue(
    environmentId !== null
      ? workEnvironment.workflows({
          environmentId,
          sourceIds: shownSources.map((source) => source.sourceId),
          supported: workflowsSupported,
        })
      : EMPTY_WORKFLOWS,
  );
  const boardColumns = board
    ? workBoardColumns(
        shownSources.map((source) => ({
          sourceId: source.sourceId,
          statuses: workBoardWorkflow(source, workflows.statuses.get(source.sourceId) ?? null),
          shown: workSourceBoardColumns(source.config),
        })),
        { workStatusColumns: !workflowsSupported },
      )
    : [];
  // The board's done and cancelled columns once clicked; until then they open only for the item
  // open beside them, as Done does in the list.
  const [boardOpen, setBoardOpen] = useState<ReadonlySet<string> | null>(null);
  const openColumns =
    boardOpen ??
    new Set(
      selectedDone
        ? boardColumns.filter((column) => column.closed).map((column) => column.key)
        : [],
    );
  // A board search reads done items too, so a match in a folded column still shows.
  const doneOpen = board ? openColumns.size > 0 || filtering : (groupOpen.done ?? selectedDone);
  const closedRead = groupedReads(doneOpen ? closedPageCount : 0)?.closed ?? null;
  const closedAtom = !grouped || closedRead === null ? null : workEnvironment.pagedList(closedRead);
  const closedLists = useWorkSearchRows(
    `${listScope}|closed`,
    term,
    useAtomValue(closedAtom ?? EMPTY_LISTS_ATOM),
  );
  const refreshClosed = useAtomRefresh(closedAtom ?? EMPTY_LISTS_ATOM);
  const lists = closedAtom === null ? openLists : [...openLists, ...closedLists];
  const linksQuery = useEnvironmentQuery(
    selectedProject === undefined
      ? null
      : workEnvironment.links({
          environmentId: selectedProject.environmentId,
          input: { projectId: selectedProject.id },
        }),
  );
  const shells = useThreadShells();
  const byThread = new Map(
    shells
      .filter((shell) => shell.environmentId === environmentId)
      .map((shell) => [shell.id, shell] as const),
  );
  const shellOf = (threadId: ThreadId) => byThread.get(threadId);
  const itemLinks = linksByItem(linksQuery.data?.links ?? []);
  const runStates = new Map<string, ReadonlyArray<WorkRunState>>();
  for (const [key, links] of itemLinks) {
    runStates.set(
      key,
      links.map((link) => runStateOf(shellOf(link.threadId))),
    );
  }
  // Until the links and the shells are both read, a row says nothing of its threads.
  const linksKnown = linksQuery.data !== null && projectsKnown;

  const sourceById = new Map(shownSources.map((source) => [source.sourceId, source] as const));
  const pending = workListsWaiting(lists);
  const openPending = openLists.some(({ pages }) => pages.waiting);
  const hasMore = openLists.some(({ pages }) => pages.nextCursor !== null);
  const closedPending = closedLists.some(({ pages }) => pages.waiting);
  const closedMore = closedLists.some(({ pages }) => pages.nextCursor !== null);
  // Done counts nothing until each source's first closed page has come back.
  const closedLoaded =
    closedAtom !== null &&
    closedLists.length > 0 &&
    closedLists.every(({ pages }) => pages.updatedAt > 0 || pages.failed);
  const doneUnread = grouped && view === "all" && !closedLoaded;
  const lastRefreshed = Math.max(0, ...lists.map(({ pages }) => pages.updatedAt));
  const prioritySchemeOf = (item: WorkItemSummary) =>
    workflows.priorities.get(item.ref.sourceId) ?? null;
  const compare = compareWorkItems(sort, prioritySchemeOf);
  const listedKeys = new Set<string>();
  const sortedItems = workSearchFirst(
    lists
      .flatMap(({ sourceId, pages }) => {
        const source = sourceById.get(sourceId);
        return source === undefined ? [] : pages.items.map((item) => ({ source, item }));
      })
      // An item whose status changed between the two reads can come back from both.
      .filter(({ item }) => {
        const key = workItemRefString(item.ref);
        if (listedKeys.has(key)) return false;
        listedKeys.add(key);
        return true;
      })
      .filter(({ item }) =>
        itemInView(view, item, runStates.get(workItemRefString(item.ref)) ?? []),
      )
      .toSorted((left, right) => compare(left.item, right.item)),
    term,
    (entry) => entry.item.key,
  );
  // The order shown is held while the list is open, so an edit's refetch moves no row under the
  // pointer. It starts again with what the list shows, and once a pressed Refresh has returned.
  // Adjusted during render and set only when the keys change, so it settles.
  const heldKey = `${listKey}|${sort}`;
  const [held, setHeld] = useState<{
    readonly key: string;
    readonly keys: ReadonlyArray<string>;
    readonly releasedAt: number | null;
  }>({ key: heldKey, keys: [], releasedAt: null });
  const sameList = held.key === heldKey;
  // The board shows every tab's items, so its tab is kept apart from the list read's key.
  const createdKey = `${heldKey}|${chosenView}`;
  if (created !== null && created.listKey !== createdKey) setCreated(null);
  const kept = created !== null && created.listKey === createdKey ? created : null;
  // Its own read, so a status changed since the create moves it to its group or column.
  const keptLive = useEnvironmentQuery(
    kept === null
      ? null
      : workEnvironment.detail({
          environmentId: kept.environmentId,
          input: { ref: kept.item.ref },
        }),
  ).data;
  const awaitingRefresh = sameList && held.releasedAt !== null && lastRefreshed <= held.releasedAt;
  const listedItems = awaitingRefresh
    ? sortedItems
    : holdWorkOrder(sameList && held.releasedAt === null ? held.keys : [], sortedItems, (entry) =>
        workItemRefString(entry.item.ref),
      );
  if (!awaitingRefresh) {
    const keys = listedItems.map((entry) => workItemRefString(entry.item.ref));
    if (
      !sameList ||
      held.releasedAt !== null ||
      keys.length !== held.keys.length ||
      keys.some((key, index) => key !== held.keys[index])
    ) {
      setHeld({ key: heldKey, keys, releasedAt: null });
    }
  }
  const selectedItem =
    selectedReadable && !listedItems.some(({ item }) => refMatches(item)) ? selectedDetail : null;
  const selectedSource =
    selectedItem === null ? undefined : sourceById.get(selectedItem.ref.sourceId);
  const shownItems =
    selectedItem === null ||
    selectedSource === undefined ||
    (openPending && listedItems.length === 0) ||
    listedItems.some(
      ({ item }) => workItemRefString(item.ref) === workItemRefString(selectedItem.ref),
    )
      ? listedItems
      : [{ source: selectedSource, item: selectedItem }, ...listedItems];
  const createdSource = kept === null ? undefined : sourceById.get(kept.item.ref.sourceId);
  const createdShown =
    kept === null ||
    createdSource === undefined ||
    shownItems.some(({ item }) => workItemRefString(item.ref) === workItemRefString(kept.item.ref))
      ? null
      : (keptLive ?? kept.item);
  const items =
    createdShown === null || createdSource === undefined
      ? shownItems
      : [{ source: createdSource, item: createdShown }, ...shownItems];
  const createdHidden =
    createdShown !== null &&
    workFiltersHide(createdShown, {
      view,
      term,
      labels,
      assignee: assigneeFilter,
      types,
      statusNames,
      fixVersions,
    });
  // A grouped view reads its open items to their end, and a filtered view that came up short
  // reads further pages, both by themselves within a small budget. Adjusted during render: each
  // step raises the page count, so it settles within the budget.
  if (
    grouped
      ? shouldAutoLoadOpenWorkPage({ hasMore, waiting: openPending, pageCount })
      : shouldAutoLoadWorkPage({
          visible: listedItems.length,
          hasMore,
          waiting: pending,
          pageCount,
        })
  ) {
    setPaging({ key: listKey, pageCount: pageCount + 1, closedPageCount });
  }
  // A read in flight again may still succeed, so only a settled failure is shown.
  const failures = lists.flatMap(({ sourceId, pages }) =>
    pages.failed && !pages.waiting ? [sourceById.get(sourceId)?.label ?? sourceId] : [],
  );

  const requestRefresh = useAtomCommand(workCommands.refresh);
  const refreshSources = sourcesQuery.refresh;
  const refreshLinks = linksQuery.refresh;
  const projectId = selectedProject?.id;
  const refreshQueries = () => {
    refreshSources();
    refreshLinks();
    refreshOpen();
    refreshClosed();
  };
  // The button drops the server's caches, and every client refetches through the refresh
  // subscription. Focus and the live interval refresh this view's queries alone.
  const refresh = () => {
    if (environmentId === null) return;
    setCreated(null);
    setHeld({ key: heldKey, keys: [], releasedAt: lastRefreshed });
    void refreshWork({
      requestServerRefresh: () =>
        requestRefresh({
          environmentId,
          input: projectId === undefined ? {} : { projectId },
        }),
      refreshQueries,
    });
  };
  useLiveRefresh(environmentId === null ? null : refreshQueries, {
    key: selectedProject?.id ?? "none",
  });
  const canCreate = useWorkWritable(environmentId, workCommands.createItem, "items.write");
  const canSetStatus = useWorkWritable(environmentId, workCommands.setStatus, "items.write");

  const supported = support.size > 0;
  const readable = readableEnvironments.length > 0;

  const empty = workEmptyState({ view, term, labels, assignedToMe, narrowed }, messages);
  const phase = workListPhase({
    sourcesRead: sourcesQuery.data !== null,
    sourcesFailed: sourcesQuery.error !== null,
    sourceCount: sources.length,
    // A board search is empty only once its done items are read too.
    listsWaiting: openPending || (board && filtering && !closedLoaded),
    // Done unread still has a header to unfold once the open items are in; the board always has
    // its columns, unless a search or filter matches nothing.
    itemCount: items.length + ((doneUnread && !openPending) || (board && !filtering) ? 1 : 0),
  });
  const clearFilters = () => {
    setQuery("");
    setSearch({
      q: undefined,
      labels: undefined,
      assignedToMe: false,
      assignee: undefined,
      types: undefined,
      statusNames: undefined,
      fixVersions: undefined,
    });
  };
  const personSources = filterSources("assignee").filter((source) => source.capabilities.people);
  const statusSources = filterSources("status");
  const typeSources =
    environmentSupport?.features.has("sources.types") === true ? filterSources("type") : [];
  // The list counts only once the whole result is read, so no count stands for a part of it. The
  // board counts the cards it has loaded, as its folded done columns may never be read.
  const countsKnown =
    !pending && failures.length === 0 && (board || (!hasMore && !closedMore && !doneUnread));
  const countBy = (nameOf: (item: WorkItemSummary) => string | undefined) => {
    const counts = new Map<string, number>();
    for (const { item } of listedItems) {
      const name = nameOf(item);
      if (name !== undefined) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  };
  // Each listed tracker status's mark, which the Filter menu and its chip draw beside its name.
  const statusMarks = new Map(
    listedItems.flatMap(({ item }) => {
      const name = item.nativeStatus?.name;
      return name === undefined
        ? []
        : [
            [
              name,
              workStatusMark(
                { status: item.status, name },
                workflows.statuses.get(item.ref.sourceId) ?? null,
              ),
            ] as const,
          ];
    }),
  );
  const filterOffers: WorkFilterOffers = {
    me: canFilterAssignee,
    assignee: filterSources("assignee").length > 0,
    // A person's id is their source's own, so a person is found in one source only.
    people:
      environmentId !== null && personSources.length === 1
        ? { environmentId, sourceId: personSources[0]!.sourceId }
        : null,
    types:
      filterSources("type").length === 0
        ? null
        : [
            ...new Set([
              ...lists.flatMap(({ pages }) =>
                pages.items.flatMap((entry) =>
                  entry.nativeType === undefined ? [] : [entry.nativeType.name],
                ),
              ),
              ...types,
            ]),
          ].toSorted((left, right) => left.localeCompare(right)),
    typeSources:
      environmentId === null || typeSources.length === 0
        ? null
        : { environmentId, sourceIds: typeSources.map((source) => source.sourceId) },
    counts: countsKnown
      ? {
          types: countBy((item) => item.nativeType?.name),
          statuses: countBy((item) => item.nativeStatus?.name),
        }
      : null,
    listedStatuses: pending
      ? null
      : [...new Set(listedItems.flatMap(({ item }) => item.nativeStatus?.name ?? []))],
    statusMarks,
    statuses: !board && environmentId !== null && statusSources.length > 0,
    versions:
      environmentId === null || versionSources.length === 0
        ? null
        : { environmentId, sourceIds: versionSources.map((source) => source.sourceId) },
  };
  const createSource =
    readable && selectedProject !== undefined && canCreate
      ? (shownSources.find((source) => source.capabilities.create) ??
        sources.find((source) => source.capabilities.create) ??
        null)
      : null;
  const dialogSource = creating ?? (search.new === true ? createSource : null);
  const selectItem = (item: WorkItemSummary) =>
    setSearch({ item: workItemRefString(item.ref), assignedToMe });
  const signalEntries = items.map((entry) => {
    const links = itemLinks.get(workItemRefString(entry.item.ref));
    const signal = workItemSignal(entry.item, linksKnown ? links : null, shellOf);
    const link = workWaitingLink(signal, links ?? [], shellOf);
    return { entry, signal, link, breakdownThread: workBreakdownThread(signal, link, entry.item) };
  });
  const breakdownProposals = useAtomValue(
    selectedProject === undefined
      ? EMPTY_BREAKDOWN_PROPOSALS
      : workEnvironment.breakdownProposals({
          environmentId: selectedProject.environmentId,
          threadIds: signalEntries.flatMap(({ breakdownThread }) =>
            breakdownThread === null ? [] : [breakdownThread],
          ),
        }),
  );
  const rowEntries = signalEntries.map(
    ({ entry, signal: waitingSignal, link, breakdownThread }) => {
      const breakdownProposal = workBreakdownProposalOf(breakdownProposals, breakdownThread);
      const signal = workRowSignal(waitingSignal, breakdownProposal);
      // The panel's own rule, so the row offers Mark done exactly where the panel would.
      const markDone =
        signal === "finished" &&
        workWaitingPanel({
          signal,
          link,
          item: entry.item,
          writable: canSetStatus && entry.item.invalid === null,
          statuses: entry.source.capabilities.statuses,
          breakdownProposal,
        })?.markDone === true;
      return { ...entry, signal, markDone };
    },
  );
  const panelToastAnchor = useRef<HTMLDivElement>(null);
  const markItemDone = useWorkRowMarkDone({
    onStale: refreshQueries,
    openItem: selectItem,
    toastAnchor: panelToastAnchor,
  });
  const isSelected = refMatches;
  const ownedLabels = rowSignal?.ownedLabels ?? NO_LABELS;
  const renderRow = (
    { source, item, signal, markDone }: (typeof rowEntries)[number],
    place?: WorkQueuePlace,
  ) =>
    selectedProject === undefined ? null : (
      <WorkItemRow
        key={workItemRefString(item.ref)}
        environmentId={selectedProject.environmentId}
        projectId={selectedProject.id}
        source={source}
        item={item}
        signal={signal}
        rowSignal={rowSignal}
        showStatus={workRowShowsStatus({ view, grouped, item }, messages)}
        sourceCount={sources.length}
        ownedLabels={ownedLabels}
        place={rowPlace(item, place)}
        markDone={markDone}
        mention={workSearchMention(item, term)}
        priorityScheme={prioritySchemeOf(item)}
        statusWorkflow={workflows.statuses.get(item.ref.sourceId) ?? null}
        onMarkDone={markItemDone}
        selected={isSelected(item)}
        onSelect={selectItem}
      />
    );
  // Group headers sit outside the list items, so only rows take part in the walk.
  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const listItems = [...event.currentTarget.querySelectorAll("[data-work-item]")];
    const index = listItems.findIndex((element) => rowButton(element) === event.target);
    if (index === -1) return;
    const next = workListKeyStep(event.key, index, listItems.length);
    if (next === null) return;
    event.preventDefault();
    const target = listItems[next];
    rowButton(target)?.focus();
    if (selectedRef === undefined) return;
    const ref = target?.getAttribute("data-work-item");
    const entry = rowEntries.find(({ item }) => workItemRefString(item.ref) === ref);
    if (entry) selectItem(entry.item);
  };
  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || search.item === undefined) return;
    if (isEditableFocused(event.target)) return;
    if (
      event.target instanceof Element &&
      event.target.closest('[role="menu"],[role="listbox"],[role="dialog"],[role="alertdialog"]')
    )
      return;
    event.preventDefault();
    closeItem();
  };
  const loadMoreRow = (label: ReactNode, onClick: () => void, waiting: boolean) => (
    <div className="flex justify-center py-3 text-xs text-muted-foreground">
      {waiting ? (
        <span className="flex items-center gap-2">
          <Spinner aria-hidden size="sm" />
          <T>Loading more…</T>
        </span>
      ) : (
        <Button size="sm" variant="outline" onClick={onClick}>
          {label}
        </Button>
      )}
      {sort === "updated" ? null : (
        <span className="ms-3 self-center">
          <T>Sorted among the items loaded so far.</T>
        </span>
      )}
    </div>
  );
  // Each group keeps the list's own order, so a row moves only when its group changes; Queued
  // reads in the order the row signal starts it.
  const openKeyOf = (ref: WorkItemRef) =>
    rowEntries.find(
      ({ item }) =>
        workItemOpen(item) && item.ref.sourceId === ref.sourceId && item.ref.itemId === ref.itemId,
    )?.item.key;
  // A queued row says its place, which names its first blocker; any other held row, its blockers.
  const rowPlace = (item: WorkItemSummary, place: WorkQueuePlace | undefined) =>
    place === undefined
      ? workWaitsOnLabel(item, openKeyOf, messages)
      : workQueuePlaceLabel(place, messages);
  const boardPlaces = (hintOf: (item: WorkItemSummary) => WorkListGroupHint | null) => {
    const queuePlaces = rowSignal?.queuePlaces;
    const queued =
      queuePlaces === undefined
        ? []
        : queuePlaces(
            rowEntries
              .filter(
                (entry) => workListGroup(entry.item, entry.signal, hintOf(entry.item)) === "queued",
              )
              .map(({ item }) => item),
            openKeyOf,
          );
    const places = new Map(queued.map(({ item, place }) => [workItemRefString(item.ref), place]));
    return ({ item }: (typeof rowEntries)[number]) =>
      rowPlace(item, places.get(workItemRefString(item.ref)));
  };
  const renderGroupRows = (
    group: WorkListGroup,
    entries: ReadonlyArray<(typeof rowEntries)[number]>,
  ) => {
    const queuePlaces = rowSignal?.queuePlaces;
    if (group !== "queued" || queuePlaces === undefined) {
      return entries.map((entry) => renderRow(entry));
    }
    return queuePlaces(
      entries.map((entry) => ({ ...entry.item, entry })),
      openKeyOf,
    ).map(({ item, place }) => renderRow(item.entry, place));
  };
  const renderList = (hintOf: (item: WorkItemSummary) => WorkListGroupHint | null) => (
    <div
      className={cn("outline-none", grouped ? "space-y-3" : "space-y-0.5")}
      role="list"
      data-work-items
      tabIndex={-1}
      aria-label={gt`Work items`}
      onKeyDown={onListKeyDown}
    >
      {/* With no open group to sit under, the open read's Load more leads the list. */}
      {grouped && hasMore && !rowEntries.some(({ item }) => workItemOpen(item))
        ? loadMoreRow(<T>Load more open items</T>, loadMore, openPending)
        : null}
      {grouped
        ? workListGroups(
            rowEntries,
            (entry) => workListGroup(entry.item, entry.signal, hintOf(entry.item)),
            doneUnread ? ["done"] : [],
          ).map(({ group, entries }, index, shown) => {
            const open =
              group === "done"
                ? doneOpen ||
                  (groupOpen.done === undefined && entries.some(({ item }) => isSelected(item)))
                : (groupOpen[group] ?? true);
            const { count, more } = workListGroupCount(group, entries.length, {
              openMore: hasMore,
              closedRead: closedLoaded,
              closedMore,
            });
            const lastOpenGroup =
              group !== "done" &&
              (shown[index + 1] === undefined || shown[index + 1]!.group === "done");
            return (
              <Fragment key={group}>
                <WorkListGroupSection
                  group={group}
                  count={count}
                  more={more}
                  open={open}
                  onToggle={() => setGroupOpen({ ...groupOpen, [group]: !open })}
                  footer={
                    group === "done" && closedMore
                      ? loadMoreRow(<T>Load more done items</T>, loadMoreDone, closedPending)
                      : null
                  }
                >
                  {renderGroupRows(group, entries)}
                </WorkListGroupSection>
                {lastOpenGroup && hasMore
                  ? loadMoreRow(<T>Load more open items</T>, loadMore, openPending)
                  : null}
              </Fragment>
            );
          })
        : rowEntries.map((entry) => renderRow(entry))}
    </div>
  );
  const GroupHints = grouped ? rowSignal?.GroupHints : undefined;
  // The board reads the same hints, so its queued cards say the place their list rows do.
  const BoardHints = rowSignal?.GroupHints;
  const renderBoard = (hintOf: (item: WorkItemSummary) => WorkListGroupHint | null) =>
    selectedProject === undefined ? null : (
      <WorkBoard
        environmentId={selectedProject.environmentId}
        columns={boardColumns}
        entries={rowEntries}
        canMove={canSetStatus}
        compact={selectedRef !== undefined}
        openColumns={openColumns}
        onToggleColumn={(column) => {
          const next = new Set(openColumns);
          if (!next.delete(column.key)) next.add(column.key);
          setBoardOpen(next);
        }}
        matchKey={filtering ? listKey : undefined}
        counts={{ openMore: hasMore, closedLoaded, closedMore }}
        isSelected={isSelected}
        onSelect={selectItem}
        placeOf={boardPlaces(hintOf)}
        prioritySchemeOf={prioritySchemeOf}
        renderSignal={(entry) => (
          <WorkItemSignalMark
            environmentId={selectedProject.environmentId}
            projectId={selectedProject.id}
            item={entry.item}
            signal={entry.signal}
            rowSignal={rowSignal}
          />
        )}
        onStale={refreshQueries}
        toastAnchor={panelToastAnchor}
        revealCard={workCreatedCard(kept, environmentId, search.item)}
      />
    );
  const body = !supported ? (
    <Empty>
      <EmptyMedia variant="icon">
        <ListTodoIcon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>
          <T>Work is not available</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>Connect to a server that offers Work.</T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  ) : !readable ? (
    <WorkRepairNotice />
  ) : !projectsKnown ? (
    <ListSkeleton />
  ) : projectUnavailable ? (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <T>Project unavailable</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>
            This link names a project this client cannot read. Connect to its environment, or open
            Work for another project.
          </T>
        </EmptyDescription>
      </EmptyHeader>
      {projects.length > 0 ? (
        <EmptyContent>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setSearch({
                project: undefined,
                source: undefined,
                view: undefined,
                item: undefined,
              })
            }
          >
            <T>Open another project</T>
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  ) : selectedProject === undefined ? (
    <Empty>
      <EmptyMedia variant="icon">
        <ListTodoIcon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>
          <T>No projects</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>Add a project to track its work.</T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  ) : phase === "loading" || (board && workflows.waiting) ? (
    <ListSkeleton />
  ) : phase === "no-sources" ? (
    <NoSourcesEmpty
      project={selectedProject}
      onOtherSources={() => openProjectSettings(selectedProject, "work-sources")}
      onAdded={refreshSources}
    />
  ) : (
    <>
      {sources
        .filter((source) => source.health.status !== "ok")
        .map((source) => (
          <Alert key={source.sourceId} variant="warning">
            <TriangleAlertIcon />
            <AlertDescription>
              <WorkSourceHealthNotice source={source} />
            </AlertDescription>
            <AlertAction>
              <Button
                size="xs"
                variant="outline"
                onClick={() => openProjectSettings(selectedProject, "work-sources")}
              >
                <T>Open settings</T>
              </Button>
            </AlertAction>
          </Alert>
        ))}
      {failures.length > 0 ? (
        <WorkListFailure sources={failures} retrying={pending} onRetry={refresh} />
      ) : null}
      {createdHidden && createdShown !== null ? (
        <Alert variant="info">
          <InfoIcon />
          <AlertDescription>
            <T>
              A filter hides <Var>{createdShown.key}</Var>. It stays listed until the list changes.
            </T>
          </AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={() => setCreated(null)}>
              <T>Dismiss</T>
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {phase === "empty" ? (
        <Empty>
          <EmptyMedia variant="icon">
            {empty.action === "clear-search" ? <SearchIcon /> : <ListTodoIcon />}
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{empty.title}</EmptyTitle>
            <EmptyDescription>{empty.detail}</EmptyDescription>
          </EmptyHeader>
          {empty.action === null ? null : (
            <EmptyContent>
              {empty.action === "show-all" ? (
                <Button size="sm" variant="outline" onClick={() => setView("all")}>
                  <T>Show all items</T>
                </Button>
              ) : (
                <Button size="sm" variant="outline" onClick={clearFilters}>
                  <XIcon />
                  {empty.action === "clear-search" ? gt`Clear search` : gt`Clear filters`}
                </Button>
              )}
            </EmptyContent>
          )}
        </Empty>
      ) : board ? (
        <>
          {BoardHints === undefined ? (
            renderBoard(NO_GROUP_HINT)
          ) : (
            <BoardHints
              environmentId={selectedProject.environmentId}
              projectId={selectedProject.id}
              items={rowEntries.map(({ item }) => item)}
            >
              {renderBoard}
            </BoardHints>
          )}
          {hasMore ? loadMoreRow(<T>Load more open items</T>, loadMore, openPending) : null}
          {doneOpen && closedMore
            ? loadMoreRow(<T>Load more done items</T>, loadMoreDone, closedPending)
            : null}
        </>
      ) : GroupHints === undefined ? (
        renderList(NO_GROUP_HINT)
      ) : (
        <GroupHints
          environmentId={selectedProject.environmentId}
          projectId={selectedProject.id}
          items={rowEntries.map(({ item }) => item)}
        >
          {renderList}
        </GroupHints>
      )}
      {!grouped && hasMore ? loadMoreRow(<T>Load more items</T>, loadMore, pending) : null}
    </>
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="@container/work flex min-h-0 flex-1">
        {/* In a narrow Work area an open item replaces the list; closing it brings the list back. */}
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col bg-background",
            selectedRef !== undefined &&
              selectedProject !== undefined &&
              "@max-[52rem]/work:hidden",
          )}
        >
          <WorkspacePageHeader electron={isElectron} className="bg-background">
            <WorkspaceBreadcrumb ariaLabel={gt`Work breadcrumb`}>
              {onProjects === undefined ? (
                <WorkspaceBreadcrumbItem current={selectedProject === undefined}>
                  <h1 className="truncate">
                    <T context="title of the work items page">Work</T>
                  </h1>
                </WorkspaceBreadcrumbItem>
              ) : (
                <WorkspaceBreadcrumbItem>
                  <Button size="sm" variant="ghost" className="-ms-2" onClick={onProjects}>
                    <T>Projects</T>
                  </Button>
                </WorkspaceBreadcrumbItem>
              )}
              {selectedProject === undefined ? null : (
                <>
                  <WorkspaceBreadcrumbSeparator />
                  <WorkspaceBreadcrumbItem current>
                    {onProjects === undefined ? (
                      <WorkspaceBreadcrumbText>{selectedProject.title}</WorkspaceBreadcrumbText>
                    ) : (
                      <h1 className="truncate">{selectedProject.title}</h1>
                    )}
                  </WorkspaceBreadcrumbItem>
                </>
              )}
            </WorkspaceBreadcrumb>
            <div className="min-w-0 flex-1" />
            {/* In the header so it holds its place whatever the filters below it show. */}
            {createSource !== null ? (
              <Button size="sm" variant="outline" onClick={() => setCreating(createSource)}>
                <PlusIcon />
                <T>New item</T>
              </Button>
            ) : null}
            <WorkRefreshButton
              lists={lists}
              title={
                lastRefreshed > 0
                  ? gt`Refreshed ${{ time: formatDateTimeTimestamp(new Date(lastRefreshed).toISOString(), timestampFormat) }}`
                  : undefined
              }
              disabled={environmentId === null}
              onClick={refresh}
            />
          </WorkspacePageHeader>
          {/* The board takes the height under the controls, so its scroll bar sits at the bottom. */}
          <div className={cn("min-h-0 flex-1 overflow-y-auto", board && "flex flex-col")}>
            <WorkspacePageContainer
              width="expanded"
              className={cn("gap-4", board && "min-h-0 flex-1")}
            >
              {readable && selectedProject !== undefined ? (
                <div className="flex flex-wrap items-center gap-2" data-work-controls>
                  <InputGroup className="min-w-40 basis-full sm:basis-0 sm:flex-1">
                    <InputGroupAddon>
                      <SearchIcon aria-hidden />
                    </InputGroupAddon>
                    <InputGroupInput
                      aria-label={gt`Search work`}
                      placeholder={gt`Search by title, key or label`}
                      type="search"
                      size="sm"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </InputGroup>
                  <ToggleGroup
                    aria-label={gt({ context: "how the work page lays items out" })`Layout`}
                    value={[layout]}
                    onValueChange={(next) => {
                      const value = WORK_LAYOUTS.find((entry) => entry === next[0]);
                      if (value) setLayout(value);
                    }}
                  >
                    <Toggle value="list" aria-label={gt`List`} title={gt`List`}>
                      <ListIcon />
                    </Toggle>
                    <Toggle value="board" aria-label={gt`Board`} title={gt`Board`}>
                      <KanbanIcon />
                    </Toggle>
                  </ToggleGroup>
                  {sources.length > 1 ? (
                    <Select
                      value={search.source ?? "all"}
                      onValueChange={(value) =>
                        setSearch({ source: value === "all" ? undefined : (value as string) })
                      }
                    >
                      <SelectTrigger
                        aria-label={gt({ context: "work source filter" })`Source`}
                        className="w-44"
                        size="sm"
                      >
                        <SelectValue>
                          {sources.find((source) => source.sourceId === search.source)?.label ??
                            gt`All sources`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="all">
                          <T>All sources</T>
                        </SelectItem>
                        {sources.map((source) => (
                          <SelectItem key={source.sourceId} value={source.sourceId}>
                            {source.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  ) : null}
                  {board ? null : (
                    <ToggleGroup
                      aria-label={gt({ context: "noun, which work list view is shown" })`View`}
                      value={[view]}
                      onValueChange={(next) => {
                        const value = WORK_VIEWS.find((entry) => entry.value === next[0]);
                        if (value) setView(value.value);
                      }}
                    >
                      {WORK_VIEWS.map((entry) => (
                        <Toggle key={entry.value} value={entry.value}>
                          {messages(entry.label)}
                        </Toggle>
                      ))}
                    </ToggleGroup>
                  )}
                  <Select
                    value={sort}
                    onValueChange={(value) => {
                      const next = WORK_SORTS.find((entry) => entry.value === value)?.value;
                      if (next) setSearch({ sortBy: next === "updated" ? undefined : next });
                    }}
                  >
                    <SelectTrigger
                      aria-label={gt({ context: "how the work list is ordered" })`Sort`}
                      className="w-32"
                      size="sm"
                    >
                      <SelectValue>
                        {messages(WORK_SORTS.find((entry) => entry.value === sort)!.label)}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {WORK_SORTS.map((entry) => (
                        <SelectItem key={entry.value} value={entry.value}>
                          {messages(entry.label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  <WorkFilterMenu
                    key={JSON.stringify([search.project, search.source])}
                    filters={listFilters}
                    offers={filterOffers}
                    onChange={setListFilters}
                    view={filterView}
                    onViewChange={setFilterView}
                  />
                  {/* Always laid out, so applying or clearing a filter moves no control. */}
                  <div
                    className={cn(!filtering && "invisible")}
                    aria-hidden={filtering ? undefined : true}
                  >
                    <Button size="sm" variant="ghost" disabled={!filtering} onClick={clearFilters}>
                      <T>Clear filters</T>
                    </Button>
                  </div>
                </div>
              ) : null}
              {readable && selectedProject !== undefined ? (
                <WorkFilterChips
                  filters={listFilters}
                  statusMarks={statusMarks}
                  onChange={setListFilters}
                  onOpen={(field) => setFilterView({ field })}
                />
              ) : null}
              {readable && environmentId !== null && fixVersions.length > 0 ? (
                <WorkVersionLines
                  environmentId={environmentId}
                  sourceId={versionSources[0]!.sourceId}
                  names={fixVersions}
                  onRenamed={(from, to) =>
                    setSearch({
                      fixVersions: fixVersions.map((name) => (name === from ? to : name)),
                    })
                  }
                />
              ) : null}
              <div ref={itemsRef} className="contents">
                {body}
              </div>
            </WorkspacePageContainer>
          </div>
        </div>
        {selectedRef !== undefined && selectedProject !== undefined ? (
          <div className="contents" onKeyDown={onPanelKeyDown}>
            <WorkItemPanel toastAnchor={panelToastAnchor}>
              <WorkItemDetail
                key={search.item}
                environmentId={selectedProject.environmentId}
                projectId={selectedProject.id}
                itemRef={selectedRef}
                itemSection={itemSection}
                startAction={startAction}
                threadSignal={threadSignal}
                threadDeliveries={threadDeliveries}
                assigneeSuggestions={workAssigneeSuggestions(
                  lists.flatMap(({ pages }) => pages.items),
                  selectedRef.sourceId,
                )}
                ownedLabels={ownedLabels}
                onOpenItem={(ref) => setSearch({ item: workItemRefString(ref), assignedToMe })}
                onClose={closeItem}
              />
            </WorkItemPanel>
          </div>
        ) : null}
      </div>
      {selectedProject !== undefined ? (
        <CreateWorkItemDialog
          environmentId={selectedProject.environmentId}
          projectId={selectedProject.id}
          source={dialogSource}
          // One type, version or assignee the list is filtered by is what a new item most likely needs.
          defaults={{
            type: types.length === 1 ? types[0] : undefined,
            fixVersion: fixVersions.length === 1 ? fixVersions[0] : undefined,
            assignee:
              assigneeFilter?.kind === "me"
                ? assigneeFilter
                : assigneeFilter?.kind === "person" && personSources.length === 1
                  ? { ...assigneeFilter, sourceId: personSources[0]!.sourceId }
                  : undefined,
          }}
          action={createAction}
          onOpenChange={(open) => {
            if (open) return;
            setCreating(null);
            if (search.new === true) setSearch({ new: undefined });
          }}
          // Runs after the close in the same tick, so it clears the flag the close's stale search kept.
          onCreated={(item) => {
            setCreated({ environmentId: selectedProject.environmentId, item, listKey: createdKey });
            setSearch({ item: workItemRefString(item.ref), new: undefined });
          }}
        />
      ) : null}
    </SidebarInset>
  );
}

/**
 * A project without sources. Where the server takes Markdown sources and this connection may
 * change sources, one press adds the default Markdown folder; otherwise it points at Settings.
 */
function NoSourcesEmpty({
  project,
  onOtherSources,
  onAdded,
}: {
  project: { readonly environmentId: EnvironmentId; readonly id: ProjectId };
  onOtherSources: () => void;
  onAdded: () => void;
}) {
  const support = useWorkSupport();
  const offered =
    useWorkWritable(project.environmentId, workCommands.saveSource, "sources") &&
    support.get(project.environmentId)?.sourceKinds.has("markdown") === true;
  const save = useAtomCommand(workCommands.saveSource);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  if (!offered) {
    return (
      <Empty>
        <EmptyMedia variant="icon">
          <ListTodoIcon />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>
            <T>No Work sources</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              Add a folder of Markdown tasks, a GitHub repository, a Jira project or Sentry issues
              to this project.
            </T>
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button size="sm" onClick={onOtherSources}>
            <PlusIcon />
            <T>Add a source</T>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  return (
    <Empty>
      <EmptyMedia variant="icon">
        <ListTodoIcon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>
          <T>Track this project's work</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>Tasks are Markdown files in a folder of the repository. Factory delivers them.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {error === null ? null : (
          <Alert variant="error">
            <CircleAlertIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          <Button size="sm" disabled={adding} onClick={() => void add()}>
            {adding ? (
              <T>Adding…</T>
            ) : (
              <T>
                Use <Var>{WORK_DEFAULT_MARKDOWN_SOURCE.config.directory}</Var>
              </T>
            )}
          </Button>
          <Button size="sm" variant="outline" onClick={onOtherSources}>
            <T>Other sources</T>
          </Button>
        </div>
      </EmptyContent>
    </Empty>
  );
}

const workItemOpen = (item: WorkItemSummary) =>
  item.status !== "done" && item.status !== "cancelled";

const EMPTY_LISTS_ATOM = Atom.make([] as ReadonlyArray<WorkPagedSource>);
const EMPTY_WORKFLOWS = Atom.make((): WorkBoardWorkflows => ({
  statuses: new Map(),
  priorities: new Map(),
  waiting: false,
}));
const EMPTY_BREAKDOWN_PROPOSALS = Atom.make(
  new Map() as ReadonlyMap<ThreadId, WorkBreakdownProposal>,
);

function ListSkeleton() {
  const gt = useGT();
  return <FdListGhost label={gt`Loading work items…`} />;
}

/** The status a list group stands for, whose mark its header shows; the others are not statuses. */
const GROUP_STATUS: Partial<Record<WorkListGroup, WorkStatus>> = {
  "in-progress": "in_progress",
  "not-started": "todo",
  done: "done",
};

/** A group of the All and Active lists: a header naming whose move it is, then its rows. */
function WorkListGroupSection({
  group,
  count,
  more,
  open,
  onToggle,
  footer,
  children,
}: {
  group: WorkListGroup;
  /** Null until the group's read has come back. */
  count: number | null;
  /** More pages exist, so the count is of the items loaded so far. */
  more: boolean;
  open: boolean;
  onToggle: () => void;
  /** Shown under the rows while the group is open. */
  footer: ReactNode;
  children: ReactNode;
}) {
  const messages = useMessages();
  const label = messages(WORK_LIST_GROUPS.find((entry) => entry.value === group)!.label);
  const groupStatus = GROUP_STATUS[group];
  return (
    <div role="group" aria-label={label}>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 transition-transform", open && "rotate-90")}
        />
        {groupStatus === undefined ? null : (
          <WorkStatusMark status={groupStatus} className="size-3" />
        )}
        <span>{label}</span>
        {count === null ? null : (
          <span className="tabular-nums">
            {count}
            {more ? "+" : null}
          </span>
        )}
      </button>
      {open ? (
        <>
          <div className="space-y-0.5">{children}</div>
          {footer}
        </>
      ) : null}
    </div>
  );
}

/** The item's own priority, as quiet meta text: a property of the item, not something waiting on you. */
function WorkRowPriority({
  priority,
  scheme,
  separator,
}: {
  priority: WorkShownPriority;
  scheme: ReadonlyArray<WorkPriorityOption> | null;
  separator: string;
}) {
  const messages = useMessages();
  return (
    <span className="flex shrink-0 items-center gap-1">
      {separator}
      <WorkPriorityMark priority={priority} scheme={scheme} className="size-3" />
      {workPriorityLabel(priority, messages)}
    </span>
  );
}

const TRUNCATED_META = new Set(["line", "mention", "labels", "versions", "sentry"]);

function WorkRowMeta({
  parts,
  priorityScheme,
}: {
  parts: ReadonlyArray<WorkRowMetaPart>;
  priorityScheme: ReadonlyArray<WorkPriorityOption> | null;
}) {
  if (parts.length === 0) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {parts.map((part, index) => {
        const separator = index === 0 ? "" : "·";
        if (part.kind === "priority") {
          return (
            <WorkRowPriority
              key={part.kind}
              priority={{ level: part.priority, name: part.name }}
              scheme={priorityScheme}
              separator={separator}
            />
          );
        }
        return (
          <span
            key={part.kind}
            className={cn(
              TRUNCATED_META.has(part.kind) ? "truncate" : "shrink-0",
              part.kind === "place" && "tabular-nums font-medium text-foreground",
            )}
          >
            {separator === "" ? null : `${separator} `}
            {part.text}
          </span>
        );
      })}
    </span>
  );
}

/** What waits on the owner for an item, the same on its list row and its board card. */
function WorkItemSignalMark({
  environmentId,
  projectId,
  item,
  signal,
  rowSignal: RowSignal,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  item: WorkItemSummary;
  signal: WorkItemSignal | null;
  rowSignal: WorkRowSignal | undefined;
}) {
  const messages = useMessages();
  const threadBadge =
    signal === null ? null : (
      <Badge
        variant={
          signal === "working"
            ? "info"
            : workItemSignalCancelled(signal, item)
              ? "outline"
              : "warning"
        }
      >
        {messages(workItemSignalLabel(signal, item))}
      </Badge>
    );
  return RowSignal ? (
    <RowSignal
      environmentId={environmentId}
      projectId={projectId}
      item={item}
      fallback={threadBadge}
    />
  ) : (
    threadBadge
  );
}

// Memoised on primitives: thread shells tick several times a second while a run streams.
const WorkItemRow = memo(function WorkItemRow({
  environmentId,
  projectId,
  source,
  item,
  signal,
  rowSignal: RowSignal,
  showStatus,
  sourceCount,
  ownedLabels,
  place,
  markDone,
  mention,
  priorityScheme,
  statusWorkflow,
  onMarkDone,
  selected,
  onSelect,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  source: WorkSource;
  item: WorkItemSummary;
  signal: WorkItemSignal | null;
  rowSignal: WorkRowSignal | undefined;
  /** Whether the row shows its status badge; see `workRowShowsStatus`. */
  showStatus: boolean;
  /** How many sources the project lists; the row names its own only when there are several. */
  sourceCount: number;
  ownedLabels: ReadonlyArray<string>;
  /** Its place in the Queued group, read from the row signal. */
  place: string | undefined;
  /** Whether the item's panel offers Mark done. */
  markDone: boolean;
  /** The key-shaped search the row was found by only through its body, shown for its labels. */
  mention: string | null;
  /** The source's own priorities, which place a name Work does not know. */
  priorityScheme: ReadonlyArray<WorkPriorityOption> | null;
  /** The source's own statuses, which place an in-progress status's mark. */
  statusWorkflow: ReadonlyArray<WorkWorkflowStatus> | null;
  onMarkDone: (environmentId: EnvironmentId, item: WorkItemSummary) => Promise<void>;
  selected: boolean;
  onSelect: (item: WorkItemSummary) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [marking, setMarking] = useState(false);
  const actionFor = (hint: WorkRowActionHint | null, merge: ReactNode) => {
    switch (workRowAction({ item, signal, markDone, hint })) {
      case "merge":
        return merge;
      case "mark-done":
        return (
          <Button
            size="xs"
            disabled={marking}
            aria-label={gt`Mark ${{ key: item.key }} done`}
            onClick={async () => {
              setMarking(true);
              await onMarkDone(environmentId, item);
              setMarking(false);
            }}
          >
            <T>Mark done</T>
          </Button>
        );
      case null:
        return undefined;
    }
  };
  const row = (hint: WorkRowActionHint | null, merge: ReactNode, line?: string) => (
    <FdListRow
      actions={actionFor(hint, merge)}
      glyph={<WorkSourceGlyph kind={source.kind} className="size-4" />}
      reference={workItemKeyLabel(item)}
      title={item.title}
      signals={
        <>
          <WorkUnsentCommentMark environmentId={environmentId} itemRef={item.ref} />
          <WorkItemSignalMark
            environmentId={environmentId}
            projectId={projectId}
            item={item}
            signal={signal}
            rowSignal={RowSignal}
          />
        </>
      }
      status={
        showStatus ? (
          <WorkStatusBadge status={workItemStatus(item)} workflow={statusWorkflow} />
        ) : undefined
      }
      meta={
        <WorkRowMeta
          priorityScheme={priorityScheme}
          parts={workRowMeta(
            {
              item,
              sourceLabel: source.label,
              sourceCount,
              ownedLabels,
              place,
              line,
              mention,
            },
            messages,
          )}
        />
      }
      updatedAt={item.updatedAt}
      selected={selected}
      onSelect={() => onSelect(item)}
    />
  );
  const Action = RowSignal?.Action;
  return (
    <div role="listitem" data-work-item={workItemRefString(item.ref)}>
      {Action ? (
        <Action environmentId={environmentId} projectId={projectId} item={item}>
          {row}
        </Action>
      ) : (
        row(null, null)
      )}
    </div>
  );
});
