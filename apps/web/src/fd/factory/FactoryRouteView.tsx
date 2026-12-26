import {
  FACTORY_START_SETUP_TEXT,
  factoryFinished,
  factoryFinishedSince,
  factoryFleet,
  factoryFleetGroups,
  factoryIdleReason,
  factoryQueueHeldText,
  factoryQueueHoldingItem,
  factoryUpNextReason,
} from "@t3tools/client-runtime/fd/factory";
import {
  parseScopedProjectKey,
  scopedProjectKey,
  scopeProjectRef,
} from "@t3tools/client-runtime/environment";
import { workAssigneeSuggestions } from "@t3tools/client-runtime/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  parseWorkItemRefString,
  type WorkItemRef,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import { FACTORY_AUTOPILOT_LABEL, factoryMainCheckCommand } from "@t3tools/contracts/fd/factory";
import { T, useGT, useMessages, Var } from "gt-react";
import { FactoryIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../../components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { Button } from "../../components/ui/button";
import { SidebarInset } from "../../components/ui/sidebar";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { cn } from "../../lib/utils";
import { type FdListColumn, FdListColumnsMenu, FdListTable } from "../list-rows";
import { useFdEscapeClosesPanel, useFdListKeys } from "../list-keys";
import { FdEmpty, FdFailure, FdListGhost, FdNotice } from "../states";
import { lastWorkSearch, rememberFactorySearch, useKeptScroll, useKeptState } from "../kept-place";
import { FdClearFilters, FdListSearch } from "../list-filters";
import { FdPageControls, FdPageHeader, FdPageRefreshButton } from "../page-header";
import { FdNeedsYouCount, FdProjectMenu } from "../project-menu";
import {
  useOpenProjectSettings,
  useWorkToasts,
  useWorkWritable,
  workCommands,
  WorkItemDetail,
  WorkItemPanel,
  workLabelCounts,
} from "../work-management";
import { FactoryItemSection } from "./FactoryItemSection";
import { FactoryStartDialogAction } from "./FactoryStartDialogAction";
import { FactoryThreadDeliveries } from "./FactoryThreadDeliveries";
import { FactoryThreadSignal } from "./FactoryThreadSignal";
import { CheckMainNow } from "./CheckMainNow";
import { type FactoryProjectOf, FinishedRecently } from "./FactoryFinishedSection";
import { FactoryFleetListRow } from "./FactoryFleetListRow";
import { FactoryFleetSections } from "./FactoryFleetSections";
import { FactorySettingsLink } from "./FactorySettingsLink";
import { FactoryRowEditingProvider, useFactoryOpenItem } from "./FactoryItemRow";
import { factoryFleetNotices } from "./fleetView";
import { FactoryUpNextRows } from "./FactoryUpNextRows";
import {
  type FactoryUpNextList,
  useFactoryFinished,
  useFactoryFleet,
  useFactoryIdleCounts,
  useFactoryUpNext,
  useRefreshFactoryFleet,
} from "./hooks";
import {
  FACTORY_ALL_PROJECTS,
  factoryChosenProject,
  factoryProjectChoices,
  type FactorySearch,
  factorySearchMatch,
  narrowFactoryToProject,
  readRememberedFactoryProject,
  rememberFactoryProject,
} from "./projectFilter";
import { factoryMainCheckOnHold, factoryMainCheckText } from "./settingsSection";
import { factoryEnvironment } from "./state";

const NONE_OPEN: ReadonlySet<string> = new Set();

/**
 * The Factory page: every active delivery across the connected environments that serve Factory,
 * headed by whose move it is, those that need you first; a Factory server that is not connected
 * is named instead. Each row opens its item in a panel beside the rows, as Work's rows do. Its
 * project menu and its search narrow every section.
 */
export function FactoryRouteView({ search }: { search: FactorySearch }) {
  const navigate = useNavigate();
  const gt = useGT();
  const messages = useMessages();
  const fleet = useFactoryFleet();
  const allRows = factoryFleet(fleet.environments, messages);
  const refreshFleet = useRefreshFactoryFleet();
  useLiveRefresh(refreshFleet, { key: "factory-fleet" });
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const allFinished = useFactoryFinished(factoryFinishedSince(nowMs));
  const projects = useProjects();
  const { environments } = useEnvironments();
  const projectTitles = new Map(
    projects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    ]),
  );
  const environmentLabels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label]),
  );
  const notices = factoryFleetNotices(fleet, environmentLabels, messages);
  const multipleEnvironments = fleet.environments.length > 1;
  const factoryEnvironmentIds = new Set(
    fleet.environments.map(({ environmentId }) => environmentId),
  );
  const factoryProjects = projects.filter((project) =>
    factoryEnvironmentIds.has(project.environmentId),
  );
  const allUpNext = useFactoryUpNext(
    factoryProjects.map((project) => ({
      environmentId: project.environmentId,
      projectId: project.id,
    })),
  );
  const choices = factoryProjectChoices({
    rows: allRows,
    upNext: allUpNext,
    finished: allFinished,
    titles: projectTitles,
  });
  const chosen = factoryChosenProject(choices, search.project, readRememberedFactoryProject());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the page's link for the sidebar, the palette and the shortcut to come back to
  useEffect(() => rememberFactorySearch(search), [search]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes a project chosen on an earlier visit into the URL, which Settings and other openers read
  useEffect(() => {
    if (search.project === undefined && chosen !== null) {
      void navigate({ to: "/factory", search: { ...search, project: chosen }, replace: true });
    }
  }, [chosen, navigate, search]);
  const listArea = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useFdListKeys(listArea, {
    find: () => {
      searchRef.current?.focus();
      searchRef.current?.select();
    },
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  useKeptScroll(scrollRef, `factory|${chosen ?? FACTORY_ALL_PROJECTS}`);
  const query = search.q ?? "";
  // The link without its open item: what the list is narrowed to.
  const listSearch: FactorySearch = {
    ...(search.project === undefined ? {} : { project: search.project }),
    ...(search.q === undefined ? {} : { q: search.q }),
  };
  const find = (q: string) => {
    const { q: _, ...rest } = search;
    void navigate({
      to: "/factory",
      search: q === "" ? rest : { ...rest, q },
      replace: true,
    });
  };
  const choose = (project: string) => {
    rememberFactoryProject(project);
    void navigate({ to: "/factory", search: { ...listSearch, project } });
  };
  const narrowed = narrowFactoryToProject(
    {
      rows: allRows,
      upNext: allUpNext,
      finished: allFinished,
      projects: factoryProjects,
    },
    chosen,
  );
  const matches = factorySearchMatch(query);
  const rows =
    matches === null
      ? narrowed.rows
      : narrowed.rows.filter((row) =>
          matches({ title: row.title, key: row.itemKey, labels: row.item?.labels }),
        );
  const upNext =
    matches === null
      ? narrowed.upNext
      : narrowed.upNext.filter((list) => list.rows.some(({ item }) => matches(item)));
  // The chosen project's settings; with every project shown, the first one's.
  const settingsProject = notices.available ? narrowed.projects[0] : undefined;
  const openProjectSettings = useOpenProjectSettings();
  // With several projects shown, each row and the newest pull request name their project.
  const spansProjects = choices.length > 1 && chosen === null;
  const finished = factoryFinished(
    matches === null
      ? narrowed.finished
      : narrowed.finished.map(({ environmentId, deliveries }) => ({
          environmentId,
          deliveries:
            deliveries?.filter(({ title, key, item }) =>
              matches({ title, key, labels: item?.labels }),
            ) ?? null,
        })),
    nowMs,
    messages,
    spansProjects
      ? {
          projectTitle: (environmentId, projectId) =>
            projectTitles.get(scopedProjectKey(scopeProjectRef(environmentId, projectId))) ??
            projectId,
        }
      : {},
  );
  const projectOf: FactoryProjectOf = ({ environmentId, projectId }) => {
    if (!spansProjects) return undefined;
    const title =
      projectTitles.get(scopedProjectKey(scopeProjectRef(environmentId, projectId))) ?? projectId;
    return multipleEnvironments
      ? `${title} · ${environmentLabels.get(environmentId) ?? environmentId}`
      : title;
  };
  const anyFinished = finished.rows.length > 0;
  const projectDeliveries = (list: FactoryUpNextList) =>
    fleet.environments
      .find((entry) => entry.environmentId === list.environmentId)
      ?.deliveries?.filter((delivery) => delivery.projectId === list.projectId) ?? null;
  const [waitingOpen, setWaitingOpen] = useKeptState("factory-fold|waiting", NONE_OPEN);
  const toasts = useWorkToasts();
  // Nothing runs and nothing is queued: the line says what one project's open items wait on.
  // After a failed read what runs is unknown, so the page says only that the read failed.
  const idle =
    matches === null &&
    rows.length === 0 &&
    !fleet.loading &&
    notices.failed === null &&
    notices.empty !== null &&
    upNext.length === 0;
  const nothingFound =
    matches !== null &&
    rows.length === 0 &&
    upNext.length === 0 &&
    !anyFinished &&
    !fleet.loading &&
    notices.failed === null;
  const idleReason = factoryIdleReason(
    useFactoryIdleCounts(
      idle && narrowed.projects.length === 1
        ? narrowed.projects.map((project) => ({
            environmentId: project.environmentId,
            projectId: project.id,
          }))
        : [],
    ),
    messages,
  );
  // The chosen project's list; with every project shown, the projects page.
  const openWork = () =>
    void navigate({ to: "/work", search: chosen === null ? {} : lastWorkSearch(chosen) });
  const projectTitle = (list: FactoryUpNextList) =>
    projectTitles.get(scopedProjectKey(scopeProjectRef(list.environmentId, list.projectId))) ??
    list.projectId;

  // The item opens beside the rows, so the screen and its place in it stay where they are.
  const openItem = (
    environmentId: EnvironmentId,
    projectId: ProjectId,
    item: { readonly ref: WorkItemRef },
  ) =>
    void navigate({
      to: "/factory",
      search: {
        ...listSearch,
        item: workItemRefString(item.ref),
        itemProject: scopedProjectKey(scopeProjectRef(environmentId, projectId)),
      },
    });

  const body = !notices.available ? (
    <FdEmpty
      title={<T>Factory is not available</T>}
      description={<T>Connect to a server that offers Factory.</T>}
    />
  ) : (
    <>
      {notices.failed !== null ? (
        <FdFailure className="mx-3" message={notices.failed} onRetry={refreshFleet} />
      ) : null}
      {notices.disconnected !== null ? (
        <FdNotice className="px-3">{notices.disconnected}</FdNotice>
      ) : null}
      {rows.length > 0 ? (
        <FactoryFleetSections
          groups={factoryFleetGroups(rows)}
          renderRow={(row) => (
            <FactoryFleetListRow
              row={row}
              project={projectOf(row)}
              onOpen={() => openItem(row.environmentId, row.projectId, { ref: row.itemRef })}
            />
          )}
        />
      ) : fleet.loading ? (
        <FdListGhost rows={3} label={gt`Loading deliveries…`} />
      ) : nothingFound ? (
        <FdEmpty
          icon={<SearchIcon />}
          title={
            <T>
              Nothing matches “<Var>{query.trim()}</Var>”
            </T>
          }
          description={<T>Factory searches titles, keys and labels.</T>}
          action={<FdClearFilters searchOnly onClick={() => find("")} />}
        />
      ) : idle && anyFinished ? (
        <div className="flex min-w-0 items-center gap-2 px-3 text-muted-foreground text-sm">
          <p className="min-w-0">
            {idleReason === null ? (
              <T>Nothing running</T>
            ) : (
              <>
                <T>Nothing running.</T> {idleReason}
              </>
            )}
          </p>
          <Button size="xs" variant="link" onClick={openWork}>
            <T>Open Work</T>
          </Button>
        </div>
      ) : idle ? (
        <FdEmpty
          icon={<FactoryIcon />}
          title={notices.empty}
          description={
            <T>
              Deliver an item from Work, or review and start an idea with the assistant, and its
              progress shows here.
            </T>
          }
          action={
            <Button size="sm" variant="outline" onClick={openWork}>
              <T>Open Work</T>
            </Button>
          }
        />
      ) : null}
      {upNext.map((list) => {
        const key = scopedProjectKey(scopeProjectRef(list.environmentId, list.projectId));
        return (
          <UpNextList
            key={key}
            list={list}
            deliveries={projectDeliveries(list)}
            title={upNext.length > 1 ? projectTitle(list) : undefined}
            project={projectOf(list)}
            toasts={toasts}
            matches={matches}
            waitingOpen={matches !== null || waitingOpen.has(key)}
            onWaitingOpenChange={(open) => {
              const next = new Set(waitingOpen);
              if (open) next.add(key);
              else next.delete(key);
              setWaitingOpen(next);
            }}
          />
        );
      })}
      {anyFinished ? <FinishedRecently finished={finished} projectOf={projectOf} /> : null}
    </>
  );
  // Every row's item, whose assignees each row's picker suggests.
  const screenItems = () => [
    ...rows.flatMap(({ item }) => (item === undefined ? [] : [item])),
    ...upNext.flatMap((list) => list.rows.map(({ item }) => item)),
    ...finished.rows.flatMap(({ item }) => (item === undefined ? [] : [item])),
  ];
  const openProject =
    search.itemProject === undefined ? null : parseScopedProjectKey(search.itemProject);
  const openRef = search.item === undefined ? undefined : parseWorkItemRefString(search.item);
  const open =
    openProject === null || openRef === undefined
      ? undefined
      : {
          environmentId: openProject.environmentId,
          projectId: openProject.projectId,
          ref: openRef,
        };
  const closeItem = () =>
    void navigate({
      to: "/factory",
      search: listSearch,
    });
  useFdEscapeClosesPanel(
    open === undefined
      ? null
      : () => {
          const row = listArea.current?.querySelector<HTMLElement>('[aria-current="true"]');
          closeItem();
          // A narrow page shows its rows again a frame later.
          requestAnimationFrame(() => row?.focus());
        },
  );

  const items = screenItems();
  const listsAnything = matches !== null || rows.length + upNext.length > 0 || anyFinished;
  const without: ReadonlyArray<FdListColumn> = [
    ...(spansProjects ? [] : (["project"] as const)),
    ...(items.some(({ assignee }) => assignee !== null) ? [] : (["assignee"] as const)),
  ];
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="@container/work flex min-h-0 flex-1">
        {/* In a narrow Factory area an open item replaces the rows; closing it brings them back. */}
        <div
          ref={listArea}
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col bg-background",
            open !== undefined && "@max-[52rem]/work:hidden",
          )}
        >
          <FdPageHeader
            title={
              <WorkspaceBreadcrumb ariaLabel={gt`Factory breadcrumb`}>
                <WorkspaceBreadcrumbItem current>
                  <h1 className="truncate">
                    <T context="feature that delivers work items">Factory</T>
                  </h1>
                </WorkspaceBreadcrumbItem>
              </WorkspaceBreadcrumb>
            }
            refresh={
              notices.available ? (
                <FdPageRefreshButton
                  label={gt`Refresh deliveries`}
                  refreshing={fleet.loading}
                  onClick={refreshFleet}
                />
              ) : null
            }
            settings={
              settingsProject === undefined
                ? undefined
                : {
                    label: messages(FACTORY_START_SETUP_TEXT.openSettings),
                    onOpen: () => openProjectSettings(settingsProject, "factory"),
                  }
            }
          />
          <div ref={scrollRef} className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
            <WorkspacePageContainer width="expanded" className="gap-4">
              {notices.available && listsAnything ? (
                <FdPageControls>
                  <div className="flex min-w-0 items-center gap-2">
                    <FdProjectMenu
                      projects={choices.map(({ key, title, needsYou }) => ({
                        key,
                        title,
                        needsYou: <FdNeedsYouCount count={needsYou} />,
                      }))}
                      chosen={chosen}
                      onChoose={(key) => choose(key ?? FACTORY_ALL_PROJECTS)}
                    />
                    <FdListSearch
                      ref={searchRef}
                      label={gt`Search deliveries`}
                      value={query}
                      onChange={find}
                    />
                    <FdListColumnsMenu without={without} />
                  </div>
                </FdPageControls>
              ) : null}
              {notices.available
                ? narrowed.projects.map((project) => (
                    <MainCheckHoldNotice
                      key={scopedProjectKey(scopeProjectRef(project.environmentId, project.id))}
                      environmentId={project.environmentId}
                      projectId={project.id}
                      title={project.title}
                    />
                  ))
                : null}
              {notices.available
                ? upNext.map((list) => (
                    <QueueHeldNotice
                      key={scopedProjectKey(scopeProjectRef(list.environmentId, list.projectId))}
                      list={list}
                      deliveries={projectDeliveries(list)}
                      title={projectTitle(list)}
                    />
                  ))
                : null}
              <FactoryRowEditingProvider
                people={screenItems}
                onStale={refreshFleet}
                openItem={openItem}
                open={open}
              >
                <FdListTable without={without}>
                  <div className="space-y-6">{body}</div>
                </FdListTable>
              </FactoryRowEditingProvider>
            </WorkspacePageContainer>
          </div>
        </div>
        {open === undefined ? null : (
          <WorkItemPanel>
            <WorkItemDetail
              key={`${search.itemProject}:${search.item}`}
              environmentId={open.environmentId}
              projectId={open.projectId}
              itemRef={open.ref}
              itemSection={FactoryItemSection}
              startAction={FactoryStartDialogAction}
              threadSignal={FactoryThreadSignal}
              threadDeliveries={FactoryThreadDeliveries}
              assigneeSuggestions={workAssigneeSuggestions(items, open.ref.sourceId)}
              labelSuggestions={workLabelCounts(items, open.ref.sourceId)}
              ownedLabels={OWNED_LABELS}
              onOpenItem={(ref) => openItem(open.environmentId, open.projectId, { ref })}
              onClose={closeItem}
            />
          </WorkItemPanel>
        )}
      </div>
    </SidebarInset>
  );
}

/** The labels Factory shows as its own state, which the item panel leaves out of its chips. */
const OWNED_LABELS: ReadonlyArray<string> = [FACTORY_AUTOPILOT_LABEL];

/**
 * Why a project's queued items do not start by themselves, with a link to the setting it names;
 * nothing while they do. A failed main check is left to `MainCheckHoldNotice`; a full limit and a
 * start the owner keeps to themselves are Factory as set up, so Up next's heading says them.
 */
function QueueHeldNotice({
  list,
  deliveries,
  title,
}: {
  list: FactoryUpNextList;
  deliveries: Parameters<typeof factoryQueueHeldText>[0]["deliveries"];
  title: string;
}) {
  const messages = useMessages();
  const project = { environmentId: list.environmentId, input: { projectId: list.projectId } };
  const settings = useEnvironmentQuery(factoryEnvironment.settings(project));
  const mainCheck = useEnvironmentQuery(factoryEnvironment.mainCheck(project));
  const nextStatus = useEnvironmentQuery(factoryEnvironment.nextStatus(project));
  if (factoryMainCheckOnHold(settings.data, mainCheck.data)) return null;
  if (list.start === "owner" || nextStatus.data?.attempt?.type === "at_limit") return null;
  const text = factoryQueueHeldText(
    { title, start: list.start, status: nextStatus.data, deliveries },
    messages,
  );
  if (text === null) return null;
  return <p className="px-3 text-sm text-warning-foreground">{text}</p>;
}

/**
 * One sentence while the project's main check runs, or while its failed main check holds its
 * automatic and scheduled starts, with Check main now after it.
 */
function MainCheckHoldNotice({
  environmentId,
  projectId,
  title,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  title: string;
}) {
  const settings = useEnvironmentQuery(
    factoryEnvironment.settings({ environmentId, input: { projectId } }),
  );
  const mainCheck = useEnvironmentQuery(
    factoryEnvironment.mainCheck({ environmentId, input: { projectId } }),
  );
  const running = useEnvironmentQuery(
    factoryEnvironment.mainCheckRunning({ environmentId, input: { projectId } }),
  );
  const messages = useMessages();
  const runningCheck = running.error === null ? (running.data ?? null) : null;
  const isRunning = runningCheck !== null;
  if (!isRunning && !factoryMainCheckOnHold(settings.data, mainCheck.data)) return null;
  const text =
    runningCheck === null
      ? null
      : factoryMainCheckText(
          null,
          (at) => formatRelativeTimeLabel(at, messages),
          false,
          messages,
          runningCheck,
        );
  return (
    <CheckMainNow
      environmentId={environmentId}
      projectId={projectId}
      running={isRunning}
      noCommand={(settings.data ? factoryMainCheckCommand(settings.data) : null) === null}
      className="px-3 text-sm"
    >
      {isRunning ? (
        <p className="min-w-0 flex-1 text-muted-foreground">
          <T>
            <Var>{title}</Var>: <Var>{text}</Var>
          </T>
        </p>
      ) : (
        <p className="min-w-0 flex-1 text-warning-foreground">
          <T>
            <Var>{title}</Var>: automatic and scheduled starts are on hold because the last main
            check failed. Fix the base branch, then check main again.
          </T>
        </p>
      )}
    </CheckMainNow>
  );
}

/** A project's queued items in the order Factory starts them; each row opens its item in Work. */
function UpNextList({
  list,
  deliveries,
  title,
  project,
  toasts,
  matches,
  waitingOpen,
  onWaitingOpenChange,
}: {
  list: FactoryUpNextList;
  /** The project's deliveries; null while they load. */
  deliveries: Parameters<typeof factoryUpNextReason>[1];
  title: string | undefined;
  project: string | undefined;
  /** The page's, so a removal's Undo outlives the row and the list it removed. */
  toasts: ReturnType<typeof useWorkToasts>;
  matches: ReturnType<typeof factorySearchMatch>;
  waitingOpen: boolean;
  onWaitingOpenChange: (open: boolean) => void;
}) {
  const openItem = useFactoryOpenItem();
  const messages = useMessages();
  const read = { environmentId: list.environmentId, input: { projectId: list.projectId } };
  const settings = useEnvironmentQuery(factoryEnvironment.settings(read));
  const mainCheck = useEnvironmentQuery(factoryEnvironment.mainCheck(read));
  const nextStatus = useEnvironmentQuery(factoryEnvironment.nextStatus(read));
  const gt = useGT();
  // A failed main check has its own notice above.
  const reason =
    list.start === "owner"
      ? gt({
          context: "after Up next: Factory starts none of these by itself",
        })`you start each item`
      : factoryMainCheckOnHold(settings.data, mainCheck.data)
        ? null
        : factoryUpNextReason(nextStatus.data, deliveries, messages);
  const writable = useWorkWritable(list.environmentId, workCommands.updateItem, "items.write");
  const holding = reason === null ? null : factoryQueueHoldingItem(nextStatus.data);
  return (
    <FactoryUpNextRows
      rows={list.rows}
      title={title}
      project={project}
      reason={reason}
      settings={
        holding !== null ? (
          <Button
            size="xs"
            variant="link"
            onClick={() => openItem(list.environmentId, list.projectId, { ref: holding.ref })}
          >
            <T>
              Open <Var>{holding.key}</Var>
            </T>
          </Button>
        ) : reason !== null && nextStatus.data?.attempt.type === "at_limit" ? (
          <FactorySettingsLink
            environmentId={list.environmentId}
            projectId={list.projectId}
            section="factory-limits"
            text
          />
        ) : undefined
      }
      more={list.more}
      matches={matches}
      waitingOpen={waitingOpen}
      onWaitingOpenChange={onWaitingOpenChange}
      environmentId={list.environmentId}
      projectId={list.projectId}
      removable={(source) => writable && source.capabilities.fields.includes("labels")}
      toasts={toasts}
      onOpen={(ref) => openItem(list.environmentId, list.projectId, { ref })}
    />
  );
}
