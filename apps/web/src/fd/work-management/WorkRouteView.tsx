import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  compareWorkItems,
  holdWorkOrder,
  linksByItem,
  normalizeWorkLabels,
  workFilterSources,
  workSourceListFilters,
  readWorkListPreferences,
  refreshWork,
  selectWorkProject,
  shouldAutoLoadOpenWorkPage,
  shouldAutoLoadWorkPage,
  workAssigneeSuggestions,
  workItemSignalCancelled,
  workItemSignalLabel,
  WORK_DEFAULT_MARKDOWN_SOURCE,
  WORK_LAYOUTS,
  WORK_SORTS,
  workBoardColumnOf,
  workBoardColumns,
  workBoardWorkflow,
  type WorkBoardWorkflows,
  workEmptyState,
  type WorkLayout,
  workListGroup,
  workListGroupCount,
  workListGroups,
  workListPhase,
  workSearchFirst,
  workSearchMention,
  workStatusMark,
  workItemSignal,
  workRowAction,
  workRowMeta,
  workQueuePlaceLabel,
  workWaitsOnLabel,
  workWaitsOnTitle,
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
  type WorkSort,
  workGroupedReads,
  workListsUnknownStatus,
  workListsWaiting,
  workWorkflowQuery,
  workSettingsLinkLabel,
  writeWorkListPreferences,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  parseWorkItemRefString,
  type WorkItemRef,
  type WorkItemSummary,
  type WorkListFilter,
  type WorkOpenItem,
  type WorkPerson,
  type WorkPriorityOption,
  type WorkSource,
  type WorkSourceId,
  type WorkWorkflowStatus,
  workItemRefString,
  workSourceBoardColumns,
} from "@t3tools/contracts/fd/work-management";
import { useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import {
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
import { flushSync } from "react-dom";

import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../../components/WorkspaceBreadcrumb";
import { Alert, AlertAction, AlertDescription } from "../../components/ui/alert";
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
import { SidebarInset } from "../../components/ui/sidebar";
import { Spinner } from "../../components/ui/spinner";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useClientSettings } from "~/hooks/useSettings";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { useEscapeToGoBack } from "./useEscapeToGoBack";
import { useWorkProjects } from "./workProjects";
import { isEditableFocused } from "../../lib/editableFocus";
import { cn } from "../../lib/utils";
import { useAllEnvironmentShellsBootstrapped, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  FD_TONE_MARK,
  FdListColumnsMenu,
  FdListRowGrid,
  FdListTable,
  type FdTone,
  FdToneBadge,
} from "../list-rows";
import { rememberWorkSearch, useKeptState } from "../kept-place";
import { FdInlineError, FdListGhost } from "../states";
import { MenuItem } from "../../components/ui/menu";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useWorkItemListRow, WorkItemListRowView } from "./WorkItemListRow";
import { type CreateWorkItemAction, CreateWorkItemDialog } from "./CreateWorkItemDialog";
import { workCreatedCard, workFiltersHide } from "./createdWorkItem";
import { WorkRepairNotice, workCommandError, workItemSignalTone } from "./shared";
import {
  useReadableWorkEnvironments,
  useWorkSupport,
  useWorkWritable,
  workCommands,
  workEnvironment,
} from "./state";
import { WorkListGroupSection } from "./WorkListGroupSection";
import { WorkPageFrame } from "./WorkPageFrame";
import { workMoveTargets } from "./WorkMoveMenu";
import {
  useWorkListStatusMoves,
  useWorkQuickEdits,
  type WorkItemMenuStatus,
  type WorkQuickUpdate,
} from "./WorkQuickEdit";
import {
  type WorkAssigneeFilter,
  type WorkFilterMenuView,
  type WorkFilterOffers,
  WorkFilterChips,
  WorkFilterMenu,
  type WorkListFilters,
} from "./WorkFilterMenu";
import { WorkRefreshButton } from "./WorkRefreshButton";
import { WorkSortMenu, WorkSourceMenu } from "./WorkToolbarMenus";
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
import { workLabelCounts } from "./labelChoices";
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
  /** Closing the open item goes back to the page that opened it, instead of staying in Work. */
  readonly back?: true;
}

const readStoredPreferences = () => {
  try {
    return readWorkListPreferences(window.localStorage.getItem(PREFERENCES_KEY));
  } catch {
    return readWorkListPreferences(null);
  }
};

export function validateWorkSearch(raw: Record<string, unknown>): WorkSearch {
  const text = (value: unknown, max = 200) =>
    typeof value === "string" && value.length > 0 ? value.slice(0, max) : undefined;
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
    ...(raw.back === true && text(raw.item, 300) !== undefined ? { back: true as const } : {}),
  };
}

/** Whether closing the open item goes back in history rather than staying in Work. */
export const workItemCloseGoesBack = (search: WorkSearch, canGoBack: boolean) =>
  search.back === true && search.item !== undefined && canGoBack;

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
 * A marker another feature adds to a Work row, passed in so Work never imports it. It renders the
 * row's badge, `fallback` (a cancelled delivery's when `deliveryCancelled`), when it has nothing to
 * say. `group` is the row's header, whose word the marker leaves out; flat lists pass none.
 */
export type WorkRowSignal = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemSummary;
  readonly group?: WorkListGroup | undefined;
  readonly fallback: ReactNode;
  readonly deliveryCancelled?: boolean;
}> & {
  /** What the same feature says of whose move each item is, for the list's group headers. */
  readonly GroupHints?: WorkRowGroupHints;
  /** What the same feature says of a row's one action, with its own control for it. */
  readonly Action?: WorkRowActionSlot;
  /** What the same feature says of a list row's item, which the row shows once (`WorkRowState`). */
  readonly State?: WorkRowStateSlot;
  /** The same feature's own actions on an item, menu items placed last in a row's menu. */
  readonly MenuItems?: WorkRowMenuItems;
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
 * Hands `children` the feature's hint for one row's action, the control it offers for Merge or
 * Resume, and the line the row's meta leads with while the item waits on the owner, so the row
 * places at most one button and imports no feature.
 */
export type WorkRowActionSlot = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemSummary;
  readonly children: (
    hint: WorkRowActionHint | null,
    button: ReactNode,
    line?: string | undefined,
  ) => ReactNode;
}>;

/**
 * Another feature's state of an item, shown once on its list row as the Factory view's rows show a
 * delivery's: `tone` as a dot on the glyph, `word` in that tone after the item's meta, never as a
 * badge beside the item's status. A null word means the row's header says it.
 */
export interface WorkRowState {
  readonly tone: FdTone | null;
  readonly word: { readonly text: string; readonly tone: FdTone } | null;
}

/**
 * Hands `children` the feature's state of one list row's item, or null when it says nothing, so
 * the row's thread badge shows instead.
 */
export type WorkRowStateSlot = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemSummary;
  readonly group?: WorkListGroup | undefined;
  readonly children: (state: WorkRowState | null) => ReactNode;
}>;

/** A feature's menu items for one row; a refusal is handed to `onError`, shown under the row. */
export type WorkRowMenuItems = ComponentType<{
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: WorkItemSummary;
  readonly onError: (error: string | null) => void;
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

const NO_FOLDS = {};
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the page's link for the sidebar, the palette and the shortcut to come back to
  useEffect(() => rememberWorkSearch(search), [search]);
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
    // Opening or closing an item in Work keeps the next close in Work.
    const next: Record<string, unknown> = {
      ...search,
      ...("item" in patch ? { back: undefined } : {}),
      ...patch,
    };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    void navigate({ to: "/work", search: next as WorkSearch, replace: true });
  };
  const itemsRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const closeItem = () => {
    if (workItemCloseGoesBack(search, canGoBack)) return router.history.back();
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
  const layout: WorkLayout = search.layout ?? readStoredPreferences().layout ?? "list";
  const board = layout === "board";
  const sort: WorkSort = search.sortBy ?? "updated";
  const commitQuery = (q: string | undefined) => setSearch({ q });
  const [query, setQuery] = useWorkSearchInput(search, commitQuery);
  const [creating, setCreating] = useState<WorkSource | null>(null);
  // The item just created, listed while the list stays as it was, as the sources' reads can lag
  // behind. A pressed Refresh, Dismiss, or another filter, search or sort drops it.
  const [created, setCreated] = useState<{
    readonly environmentId: EnvironmentId;
    readonly item: WorkItemSummary;
    readonly listKey: string;
  } | null>(null);
  // A header's fold once clicked; until then Done is folded unless it holds the open item.
  const placeKey = projectKey ?? undefined;
  const [groupOpen, setGroupOpen] = useKeptState<Partial<Record<WorkListGroup, boolean>>>(
    placeKey && `work-groups|${placeKey}`,
    NO_FOLDS,
  );
  // Held here so a chip under the toolbar can open the Filter menu at its field.
  const [filterView, setFilterView] = useState<WorkFilterMenuView>(null);
  // Where the toolbar is narrow the search is an icon; pressed, the field shows until it blurs.
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchShown = searchOpen || query !== "";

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
  // Filtered, the list is flat, so nothing found sits in a folded group.
  const grouped = board || !filtering;
  // Pages loaded so far; any change to what the list shows starts again from the first page.
  // Everything the list shows but its search, whose rows a new search narrows while it is read.
  const listScope = `${environmentId}|${shownSources.map((source) => source.sourceId).join(",")}|${layout}|${JSON.stringify([labels, assigneeFilter, types, statusNames, fixVersions])}`;
  const listKey = `${listScope}|${term ?? ""}`;
  const [paging, setPaging] = useKeptState(placeKey && `work-pages|${placeKey}`, {
    key: listKey,
    pageCount: 1,
    closedPageCount: 1,
  });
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
      : workGroupedReads(listBase, { openPages: pageCount, closedPages, listsUnknown });
  const openRead = grouped
    ? (groupedReads(0)?.open ?? null)
    : listBase === null
      ? null
      : { ...listBase, pageCount };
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
  // The list leaves nothing out, so an item open beside it that it does not list is further down
  // than it reads by itself, however far that is. Its own read, the one the detail makes, lists it
  // first until the pages reach it, and unfolds Done when it is done. A search or another source
  // can leave it out on purpose.
  const selectedReadable =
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
  // The list reads them only for a row's right-click Status.
  const statusColumns = () =>
    workBoardColumns(
      shownSources.map((source) => ({
        sourceId: source.sourceId,
        statuses: workBoardWorkflow(source, workflows.statuses.get(source.sourceId) ?? null),
        shown: workSourceBoardColumns(source.config),
      })),
      { workStatusColumns: !workflowsSupported },
    );
  const boardColumns = board ? statusColumns() : [];
  // The board's done and cancelled columns once clicked; until then they open only for the item
  // open beside them, as Done does in the list.
  const [boardOpen, setBoardOpen] = useKeptState<ReadonlySet<string> | null>(
    placeKey && `work-columns|${placeKey}`,
    null,
  );
  const openColumns =
    boardOpen ??
    new Set(
      selectedDone
        ? boardColumns.filter((column) => column.closed).map((column) => column.key)
        : [],
    );
  // A board search reads done items too, so a match in a folded column still shows.
  const doneOpen = board ? openColumns.size > 0 || filtering : (groupOpen.done ?? selectedDone);
  // The board reads a first page of done items while its columns are folded, for their counts.
  const closedRead = groupedReads(doneOpen ? closedPageCount : board ? 1 : 0)?.closed ?? null;
  const closedAtom = !grouped || closedRead === null ? null : workEnvironment.pagedList(closedRead);
  const closedLists = useWorkSearchRows(
    `${listScope}|closed`,
    term,
    useAtomValue(closedAtom ?? EMPTY_LISTS_ATOM),
  );
  const refreshClosed = useAtomRefresh(closedAtom ?? EMPTY_LISTS_ATOM);
  const lists = closedAtom === null ? openLists : [...openLists, ...closedLists];
  const loadedItems = lists.flatMap(({ pages }) => pages.items);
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
  // Until the links and the shells are both read, a row says nothing of its threads.
  const linksKnown = linksQuery.data !== null && projectsKnown;

  const sourceById = new Map(shownSources.map((source) => [source.sourceId, source] as const));
  const pending = workListsWaiting(lists);
  const openPending = openLists.some(({ pages }) => pages.waiting);
  const hasMore = openLists.some(({ pages }) => pages.nextCursor !== null);
  const openFailed = openLists.some(({ pages }) => pages.failed && !pages.waiting);
  const closedPending = closedLists.some(({ pages }) => pages.waiting);
  const closedMore = closedLists.some(({ pages }) => pages.nextCursor !== null);
  // Done counts nothing until each source's first closed page has come back.
  const closedLoaded =
    closedAtom !== null &&
    closedLists.length > 0 &&
    closedLists.every(({ pages }) => pages.updatedAt > 0 || pages.failed);
  const doneUnread = grouped && !closedLoaded;
  // Done's whole count where every source counts its matches; otherwise its loaded count is a part.
  const closedTotal =
    closedLoaded && closedLists.every(({ pages }) => pages.total !== null)
      ? closedLists.reduce((sum, { pages }) => sum + (pages.total ?? 0), 0)
      : null;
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
  if (created !== null && created.listKey !== heldKey) setCreated(null);
  const kept = created !== null && created.listKey === heldKey ? created : null;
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
      term,
      labels,
      assignee: assigneeFilter,
      types,
      statusNames,
      fixVersions,
    });
  // The grouped list reads its open items to their end, and a filtered list that came up short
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
  const canWrite = useWorkWritable(environmentId, workCommands.updateItem, "items.write");

  const supported = support.size > 0;
  const readable = readableEnvironments.length > 0;

  const empty = workEmptyState({ term, labels, assignedToMe, narrowed }, messages);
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
  // A list holding only done items says so above them, once every open item it could list is in.
  const nothingOpen =
    !board &&
    phase === "items" &&
    !(grouped ? openPending : pending) &&
    !hasMore &&
    openLists.every(({ pages }) => !pages.failed) &&
    !items.some(({ item }) => workItemOpen(item));
  // An empty list, or one with nothing open, offers its own clear button, so the toolbar's steps aside.
  const toolbarClears =
    filtering && !((phase === "empty" && empty.action !== null) || (nothingOpen && !grouped));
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
  // board counts the cards it has loaded, as its folded done columns read only a first page.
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
          labels: workLabelCounts(listedItems.map(({ item }) => item)),
        }
      : null,
    listedStatuses: pending
      ? null
      : [...new Set(listedItems.flatMap(({ item }) => item.nativeStatus?.name ?? []))],
    listedLabels: pending ? null : [...new Set(listedItems.flatMap(({ item }) => item.labels))],
    statusMarks,
    statusOrder:
      statusSources.length > 0
        ? statusColumns()
            .toSorted((left, right) => Number(right.shown) - Number(left.shown))
            .map((column) => column.name)
        : [],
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
  const panelToastAnchor = useRef<HTMLDivElement>(null);
  const quickEdits = useWorkQuickEdits({ onStale: refreshQueries, toastAnchor: panelToastAnchor });
  const statusMoves = useWorkListStatusMoves({
    onStale: refreshQueries,
    openItem: selectItem,
    toastAnchor: panelToastAnchor,
  });
  // Read only while a row's assignee picker or menu is open.
  const suggestionsOf = useStableCallback((sourceId: WorkSourceId) =>
    workAssigneeSuggestions(loadedItems, sourceId),
  );
  const labelCountsOf = useStableCallback((sourceId: WorkSourceId) =>
    workLabelCounts(loadedItems, sourceId),
  );
  const statusMenuOf = useStableCallback(
    (source: WorkSource, item: WorkItemSummary): WorkItemMenuStatus => {
      if (environmentId === null || !canSetStatus) return null;
      const columns = statusColumns();
      return {
        move: workMoveTargets(
          columns,
          item.ref.sourceId,
          workBoardColumnOf(columns, item),
          null,
          statusMoves.columnName,
        ),
        loading: false,
        onMove: (key) => void statusMoves.move(environmentId, source, item, columns, key),
      };
    },
  );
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
      return { ...entry, item: quickEdits.shown(entry.item), signal, markDone };
    },
  );
  const markItemDone = useWorkRowMarkDone({
    onStale: refreshQueries,
    openItem: selectItem,
    toastAnchor: panelToastAnchor,
  });
  const isSelected = refMatches;
  const workArea = useRef<HTMLDivElement>(null);
  // Mirrors the list's `@max-[52rem]/work:hidden` below, which hides it once an item opens.
  const openHidesList = () =>
    (workArea.current?.clientWidth ?? 0) <
    52 * parseFloat(getComputedStyle(document.documentElement).fontSize);
  const ownedLabels = rowSignal?.ownedLabels ?? NO_LABELS;
  const renderRow = (
    { source, item, signal, markDone }: (typeof rowEntries)[number],
    place?: WorkQueuePlace,
    group?: WorkListGroup,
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
        group={group}
        sourceCount={sources.length}
        ownedLabels={ownedLabels}
        place={rowPlace(item, place)}
        placeTitle={rowPlaceTitle(item, place)}
        markDone={markDone}
        mention={workSearchMention(item, term)}
        priorityScheme={prioritySchemeOf(item)}
        statusWorkflow={workflows.statuses.get(item.ref.sourceId) ?? null}
        onMarkDone={markItemDone}
        selected={isSelected(item)}
        onSelect={selectItem}
        openHidesList={openHidesList}
        canWrite={canWrite}
        canMove={canSetStatus}
        onEdit={quickEdits.update}
        suggestionsOf={suggestionsOf}
        labelCountsOf={labelCountsOf}
        statusMenuOf={statusMenuOf}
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
    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 py-3 text-center text-xs text-muted-foreground">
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
        <span>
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
  const rowPlaceTitle = (item: WorkItemSummary, place: WorkQueuePlace | undefined) =>
    place === undefined ? workWaitsOnTitle(item, openKeyOf, messages) : undefined;
  const boardMeta = (hintOf: (item: WorkItemSummary) => WorkListGroupHint | null) => {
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
    // A card's meta is its list row's, but for the line a row's action slot leads it with.
    return ({ source, item }: (typeof rowEntries)[number]) =>
      workRowMeta(
        {
          item,
          sourceLabel: source.label,
          sourceCount: sources.length,
          ownedLabels,
          place: rowPlace(item, places.get(workItemRefString(item.ref))),
          placeTitle: rowPlaceTitle(item, places.get(workItemRefString(item.ref))),
          mention: workSearchMention(item, term),
        },
        messages,
      );
  };
  const renderGroupRows = (
    group: WorkListGroup,
    entries: ReadonlyArray<(typeof rowEntries)[number]>,
  ) => {
    const queuePlaces = rowSignal?.queuePlaces;
    if (group !== "queued" || queuePlaces === undefined) {
      return entries.map((entry) => renderRow(entry, undefined, group));
    }
    return queuePlaces(
      entries.map((entry) => ({ ...entry.item, entry })),
      openKeyOf,
    ).map(({ item, place }) => renderRow(item.entry, place, group));
  };
  const renderList = (hintOf: (item: WorkItemSummary) => WorkListGroupHint | null) => (
    <div
      className={cn("outline-none", grouped ? "space-y-4" : "space-y-0.5")}
      role="list"
      data-work-items
      tabIndex={-1}
      aria-label={gt`Work items`}
      onKeyDown={onListKeyDown}
    >
      <FdListTable>
        {nothingOpen ? (
          <div
            className="flex min-h-7 items-center gap-2 px-3 text-muted-foreground text-sm"
            data-work-nothing-open
          >
            <span>
              {grouped
                ? gt`Nothing open`
                : empty.action === "clear-search"
                  ? gt`Nothing open matches this search`
                  : gt`Nothing open matches these filters`}
            </span>
            {grouped ? (
              createSource === null ? null : (
                <Button size="xs" variant="outline" onClick={() => setCreating(createSource)}>
                  <PlusIcon />
                  <T>New item</T>
                </Button>
              )
            ) : (
              <Button size="xs" variant="outline" onClick={clearFilters}>
                <XIcon />
                {empty.action === "clear-search" ? gt`Clear search` : gt`Clear filters`}
              </Button>
            )}
          </div>
        ) : null}
        {/* With no open group to sit under, the open read's Load more leads the list. */}
        {grouped && hasMore && !rowEntries.some(({ item }) => workItemOpen(item))
          ? loadMoreRow(<T>Load more open items</T>, loadMore, openPending)
          : null}
        {grouped ? (
          workListGroups(
            rowEntries,
            (entry) => workListGroup(entry.item, entry.signal, hintOf(entry.item)),
            doneUnread ? ["done"] : [],
            (entry) => entry.item.blocked,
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
                  total={group === "done" ? closedTotal : null}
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
        ) : (
          <FdListRowGrid role="presentation">
            {rowEntries.map((entry) => renderRow(entry))}
          </FdListRowGrid>
        )}
      </FdListTable>
    </div>
  );
  const GroupHints = grouped ? rowSignal?.GroupHints : undefined;
  // The board reads the same hints, so its queued cards say the place their list rows do.
  const BoardHints = rowSignal?.GroupHints;
  const renderBoard = (hintOf: (item: WorkItemSummary) => WorkListGroupHint | null) =>
    selectedProject === undefined ? null : (
      <WorkBoard
        keptAs={`work-board|${placeKey}`}
        environmentId={selectedProject.environmentId}
        columns={boardColumns}
        entries={rowEntries}
        canMove={canSetStatus}
        compact={selectedRef !== undefined}
        openHidesBoard={openHidesList}
        openColumns={openColumns}
        onToggleColumn={(column) => {
          const next = new Set(openColumns);
          if (!next.delete(column.key)) next.add(column.key);
          setBoardOpen(next);
        }}
        matchKey={filtering ? listKey : undefined}
        counts={{ openMore: hasMore, openFailed, closedLoaded, closedMore }}
        loadMore={{
          open: hasMore
            ? loadMoreRow(<T>Load more open items</T>, loadMore, openPending)
            : undefined,
          closed:
            doneOpen && closedMore
              ? loadMoreRow(<T>Load more done items</T>, loadMoreDone, closedPending)
              : undefined,
        }}
        isSelected={isSelected}
        onSelect={selectItem}
        metaOf={boardMeta(hintOf)}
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
        canEdit={canWrite}
        onEdit={quickEdits.update}
        suggestionsOf={suggestionsOf}
        labelCountsOf={labelCountsOf}
        onNewItem={createSource === null ? undefined : () => setCreating(createSource)}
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
                {workSettingsLinkLabel("work-sources", messages)}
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
              <Button size="sm" variant="outline" onClick={clearFilters}>
                <XIcon />
                {empty.action === "clear-search" ? gt`Clear search` : gt`Clear filters`}
              </Button>
            </EmptyContent>
          )}
        </Empty>
      ) : board ? (
        BoardHints === undefined ? (
          renderBoard(NO_GROUP_HINT)
        ) : (
          <BoardHints
            environmentId={selectedProject.environmentId}
            projectId={selectedProject.id}
            items={rowEntries.map(({ item }) => item)}
          >
            {renderBoard}
          </BoardHints>
        )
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
      <div ref={workArea} className="@container/work flex min-h-0 flex-1">
        {/* In a narrow Work area an open item replaces the list; closing it brings the list back. */}
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col bg-background",
            selectedRef !== undefined &&
              selectedProject !== undefined &&
              "@max-[52rem]/work:hidden",
          )}
        >
          <WorkPageFrame
            board={board}
            keptAs={placeKey && `work|${layout}|${placeKey}`}
            title={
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
            }
            primary={
              createSource === null ? null : (
                <Button size="sm" variant="outline" onClick={() => setCreating(createSource)}>
                  <PlusIcon />
                  <T>New item</T>
                </Button>
              )
            }
            refresh={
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
            }
            settings={
              selectedProject === undefined
                ? undefined
                : {
                    label: workSettingsLinkLabel("work-sources", messages),
                    onOpen: () => openProjectSettings(selectedProject, "work-sources"),
                  }
            }
            controls={
              <>
                {readable && selectedProject !== undefined ? (
                  <div className="@container/work-toolbar">
                    <div className="flex min-w-0 items-center gap-2" data-work-controls>
                      {/* Below the width the row needs, the search folds to an icon until it is used. */}
                      <Button
                        size="icon-sm"
                        variant="outline"
                        aria-label={gt`Open search`}
                        className={cn(
                          "hidden",
                          !searchShown && "@max-[38rem]/work-toolbar:inline-flex",
                        )}
                        onClick={() => {
                          flushSync(() => setSearchOpen(true));
                          searchRef.current?.focus();
                        }}
                      >
                        <SearchIcon aria-hidden />
                      </Button>
                      <InputGroup
                        className={cn(
                          "min-w-0 flex-1",
                          !searchShown && "@max-[38rem]/work-toolbar:hidden",
                        )}
                      >
                        <InputGroupAddon>
                          <SearchIcon aria-hidden />
                        </InputGroupAddon>
                        <InputGroupInput
                          ref={searchRef}
                          aria-label={gt`Search work`}
                          placeholder={gt`Search by title, key or label`}
                          type="search"
                          size="sm"
                          value={query}
                          onChange={(event) => setQuery(event.target.value)}
                          onBlur={() => setSearchOpen(false)}
                        />
                      </InputGroup>
                      {sources.length > 1 ? (
                        <WorkSourceMenu
                          sources={sources}
                          source={search.source}
                          onSource={(source) => setSearch({ source })}
                        />
                      ) : null}
                      <WorkFilterMenu
                        key={JSON.stringify([search.project, search.source])}
                        filters={listFilters}
                        offers={filterOffers}
                        onChange={setListFilters}
                        view={filterView}
                        onViewChange={setFilterView}
                      />
                      <WorkSortMenu
                        sort={sort}
                        onSort={(next) =>
                          setSearch({ sortBy: next === "updated" ? undefined : next })
                        }
                      />
                      {layout === "list" ? <FdListColumnsMenu /> : null}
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
                    </div>
                  </div>
                ) : null}
                {readable && selectedProject !== undefined ? (
                  <div className="flex flex-wrap items-center gap-1 empty:hidden" data-work-applied>
                    <WorkFilterChips
                      filters={listFilters}
                      statusMarks={statusMarks}
                      onChange={setListFilters}
                      onOpen={(field) => setFilterView({ field })}
                    />
                    {toolbarClears ? (
                      <Button size="xs" variant="ghost" onClick={clearFilters}>
                        <XIcon aria-hidden />
                        <T>Clear filters</T>
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </>
            }
          >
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
          </WorkPageFrame>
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
                assigneeSuggestions={workAssigneeSuggestions(loadedItems, selectedRef.sourceId)}
                labelSuggestions={workLabelCounts(loadedItems, selectedRef.sourceId)}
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
          labelSuggestions={
            dialogSource === null ? undefined : workLabelCounts(loadedItems, dialogSource.sourceId)
          }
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
            setCreated({ environmentId: selectedProject.environmentId, item, listKey: heldKey });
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
  const messages = useMessages();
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
            {workSettingsLinkLabel("work-sources", messages)}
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

/** What waits on the owner for an item, the same on its list row and its board card. */
function WorkItemSignalMark({
  environmentId,
  projectId,
  item,
  signal,
  rowSignal: RowSignal,
  group,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  item: WorkItemSummary;
  signal: WorkItemSignal | null;
  rowSignal: WorkRowSignal | undefined;
  group?: WorkListGroup | undefined;
}) {
  const messages = useMessages();
  const threadBadge =
    signal === null ? null : (
      <FdToneBadge tone={workItemSignalTone(signal, item)}>
        {messages(workItemSignalLabel(signal, item))}
      </FdToneBadge>
    );
  return RowSignal ? (
    <RowSignal
      environmentId={environmentId}
      projectId={projectId}
      item={item}
      group={group}
      fallback={threadBadge}
      deliveryCancelled={signal !== null && workItemSignalCancelled(signal, item)}
    />
  ) : (
    threadBadge
  );
}

// Memoised on primitives: thread shells tick several times a second while a run streams.
export const WorkItemRow = memo(function WorkItemRow({
  environmentId,
  projectId,
  source,
  item,
  signal,
  rowSignal: RowSignal,
  group,
  sourceCount,
  ownedLabels,
  place,
  placeTitle,
  markDone,
  mention,
  priorityScheme,
  statusWorkflow,
  onMarkDone,
  selected,
  onSelect,
  openHidesList,
  canWrite,
  canMove,
  onEdit,
  suggestionsOf,
  labelCountsOf,
  statusMenuOf,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  source: WorkSource;
  item: WorkItemSummary;
  signal: WorkItemSignal | null;
  rowSignal: WorkRowSignal | undefined;
  /** The group header the row sits under; undefined in a flat list. */
  group: WorkListGroup | undefined;
  /** How many sources the project lists; the row names its own only when there are several. */
  sourceCount: number;
  ownedLabels: ReadonlyArray<string>;
  /** Its place in the Queued group, read from the row signal. */
  place: string | undefined;
  /** The place's whole meaning, such as every blocker it waits on. */
  placeTitle: string | undefined;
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
  /** Read at a title's click: whether an open item replaces the list, as in a narrow Work area. */
  openHidesList?: (() => boolean) | undefined;
  /** Whether this connection may write Work; the row changes only what its source can write. */
  canWrite: boolean;
  /** Whether this connection may set statuses, which the right-click menu then offers. */
  canMove: boolean;
  onEdit: WorkQuickUpdate;
  suggestionsOf: (sourceId: WorkSourceId) => ReadonlyArray<WorkPerson>;
  /** The labels the source's loaded items carry, which the row's label picker offers. */
  labelCountsOf: (sourceId: WorkSourceId) => ReadonlyMap<string, number>;
  /** The right-click menu's Status for the item; null where its status cannot be set here. */
  statusMenuOf: (source: WorkSource, item: WorkItemSummary) => WorkItemMenuStatus;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [marking, setMarking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { copyToClipboard } = useCopyToClipboard<void>({
    onError: (copyError) => setError(copyError.message),
  });
  const MenuItems = RowSignal?.MenuItems;
  const row = useWorkItemListRow({
    environmentId,
    item,
    edit: {
      source,
      canWrite,
      priorities: priorityScheme,
      update: onEdit,
      suggestions: () => suggestionsOf(item.ref.sourceId),
      labels: () => labelCountsOf(item.ref.sourceId),
      status: canMove ? () => statusMenuOf(source, item) : null,
    },
    holdOpen: openHidesList,
    menuItems:
      MenuItems === undefined && item.url === null
        ? null
        : () => (
            <>
              {MenuItems === undefined ? null : (
                <MenuItems
                  environmentId={environmentId}
                  projectId={projectId}
                  item={item}
                  onError={setError}
                />
              )}
              {item.url === null ? null : (
                <MenuItem onClick={() => copyToClipboard(item.url ?? "", undefined)}>
                  <T>Copy link</T>
                </MenuItem>
              )}
            </>
          ),
  });
  const actionFor = (hint: WorkRowActionHint | null, button: ReactNode) => {
    switch (workRowAction({ item, signal, markDone, hint })) {
      case "merge":
      case "resume":
        return button;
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
  const State = RowSignal?.State;
  // A feature's state takes the glyph and the meta, so the thread badge shows only without it.
  const view =
    (state: WorkRowState | null) =>
    (hint: WorkRowActionHint | null, button: ReactNode, line?: string) => (
      <WorkItemListRowView
        edits={row.edits}
        item={item}
        tone={state?.tone}
        move={actionFor(hint, button)}
        signals={
          <>
            <WorkUnsentCommentMark environmentId={environmentId} itemRef={item.ref} />
            {state === null ? (
              <WorkItemSignalMark
                environmentId={environmentId}
                projectId={projectId}
                item={item}
                signal={signal}
                rowSignal={State === undefined ? RowSignal : undefined}
                group={group}
              />
            ) : null}
          </>
        }
        delivery={
          state?.word == null ? undefined : (
            <span
              data-row-delivery-state=""
              className={cn("shrink-0 font-medium", FD_TONE_MARK[state.word.tone].text)}
            >
              {state.word.text}
            </span>
          )
        }
        deliveryText
        deliveryBelow={
          line === undefined || line === "" ? undefined : (
            <span data-row-delivery-line="" className="flex min-w-0 flex-col opacity-80">
              {/* A blocked delivery's action, then why it stopped, each on a line of its own. */}
              {line.split("\n", 2).map((text) => (
                <span key={text} className="truncate">
                  {text}
                </span>
              ))}
            </span>
          )
        }
        statusWorkflow={statusWorkflow}
        priorityScheme={priorityScheme}
        metaParts={workRowMeta(
          {
            item,
            sourceLabel: source.label,
            sourceCount,
            ownedLabels,
            place,
            placeTitle,
            mention,
          },
          messages,
        )}
        selected={selected}
        onOpen={() => onSelect(item)}
      />
    );
  const Action = RowSignal?.Action;
  const withAction = (state: WorkRowState | null) =>
    Action ? (
      <Action environmentId={environmentId} projectId={projectId} item={item}>
        {view(state)}
      </Action>
    ) : (
      view(state)(null, null)
    );
  return (
    <div
      {...row.listItemProps}
      role="listitem"
      data-work-item={workItemRefString(item.ref)}
      className="group/work-item col-span-full grid grid-cols-subgrid"
    >
      {State ? (
        <State environmentId={environmentId} projectId={projectId} item={item} group={group}>
          {withAction}
        </State>
      ) : (
        withAction(null)
      )}
      {error === null ? null : (
        <FdInlineError className="col-span-full px-3">{error}</FdInlineError>
      )}
      {row.menu}
    </div>
  );
});
