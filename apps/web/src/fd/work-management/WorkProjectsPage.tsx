import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  linksByItem,
  type WorkProjectOpenItems,
  workBreakdownProposalOf,
  workBreakdownThread,
  workItemSignal,
  WORK_LIST_GROUPS,
  WORK_STATUS_LABELS,
  workListGroup,
  type WorkListGroupHint,
  workOpenItemsSupported,
  workProjectCounts,
  workRowSignal,
  workWaitingLink,
  type WorkBreakdownProposal,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkOpenItem,
  type WorkSource,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import * as Atom from "effect/reactivity/Atom";
import { plural, part, T, useGT, useMessages } from "gt-react";
import { FolderIcon } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../../components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useKeptScroll, useKeptState } from "../kept-place";
import { FdPageHeader } from "../page-header";
import { SidebarInset } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { useQuietThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { FdFold, FdListRow } from "../list-rows";
import { FdNeedsYouCount } from "../project-menu";
import { SOURCE_KIND_LABELS, WorkSourceGlyph } from "./shared";
import { WorkNoSourcesText } from "./WorkNoSources";
import { WorkSourceHealthSentence } from "./WorkSourceHealth";
import { useWorkSupport, workEnvironment } from "./state";
import { useEscapeToGoBack } from "./useEscapeToGoBack";
import type { WorkRowSignal } from "./WorkRouteView";

export interface WorkProject {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly title: string;
}

const NO_OPEN_ITEMS = Atom.make((): WorkProjectOpenItems => ({
  items: [],
  more: false,
  waiting: false,
}));
const NO_BREAKDOWN_PROPOSALS = Atom.make(new Map() as ReadonlyMap<ThreadId, WorkBreakdownProposal>);
const NO_HINT = () => null;

/** What a row learns that orders the page: its source count and its Needs you count, once read. */
interface WorkProjectSummary {
  readonly sources: number | null;
  readonly needsYou: number;
}
type ReportSummary = (key: string, patch: Partial<WorkProjectSummary>) => void;

const projectKey = (project: WorkProject) => `${project.environmentId}:${project.id}`;

/** Most Needs you first, then by name; a project still loading counts as none. */
function orderWorkProjects(
  projects: ReadonlyArray<WorkProject>,
  summaries: ReadonlyMap<string, WorkProjectSummary>,
): ReadonlyArray<WorkProject> {
  const needsYou = (project: WorkProject) => summaries.get(projectKey(project))?.needsYou ?? 0;
  return projects
    .toSorted((a, b) => a.title.localeCompare(b.title))
    .toSorted((a, b) => needsYou(b) - needsYou(a));
}

/**
 * What Work opens on when its link names no project: every project Work can read, each with its
 * sources and how many of its open items wait on the owner, are under way and are still to do.
 */
export function WorkProjectsPage({
  projects,
  rowSignal,
  onOpen,
}: {
  projects: ReadonlyArray<WorkProject>;
  rowSignal?: WorkRowSignal | undefined;
  onOpen: (project: WorkProject) => void;
}) {
  const gt = useGT();
  useEscapeToGoBack();
  const scrollRef = useRef<HTMLDivElement>(null);
  useKeptScroll(scrollRef, "work-projects");
  const [foldOpen, setFoldOpen] = useKeptState("work-projects-fold", false);
  const { environments } = useEnvironments();
  const environmentLabels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label]),
  );
  const severalEnvironments = new Set(projects.map((project) => project.environmentId)).size > 1;
  const [summaries, setSummaries] = useState<ReadonlyMap<string, WorkProjectSummary>>(new Map());
  const report: ReportSummary = (key, patch) =>
    setSummaries((current) => {
      const previous = current.get(key) ?? { sources: null, needsYou: 0 };
      const next = { ...previous, ...patch };
      if (next.sources === previous.sources && next.needsYou === previous.needsYou) {
        return current;
      }
      return new Map(current).set(key, next);
    });
  const ordered = orderWorkProjects(projects, summaries);
  const withoutSources = ordered.filter(
    (project) => summaries.get(projectKey(project))?.sources === 0,
  );
  const withSources = ordered.filter((project) => !withoutSources.includes(project));
  const row = (project: WorkProject) => (
    <WorkProjectRow
      key={projectKey(project)}
      project={project}
      environmentLabel={
        severalEnvironments
          ? (environmentLabels.get(project.environmentId) ?? project.environmentId)
          : null
      }
      rowSignal={rowSignal}
      report={report}
      onOpen={onOpen}
    />
  );
  const count = withoutSources.length;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <FdPageHeader
          title={
            <WorkspaceBreadcrumb ariaLabel={gt`Work breadcrumb`}>
              <WorkspaceBreadcrumbItem current>
                <h1 className="truncate">
                  <T context="title of the work items page">Work</T>
                </h1>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
          }
        />
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded" className="gap-4">
            <div className="space-y-0.5">
              {withSources.length === 0 ? null : <WorkProjectCountsHeader />}
              <div className="space-y-0.5" role="list" aria-label={gt`Projects`}>
                {withSources.map(row)}
              </div>
              {count === 0 ? null : (
                <FdFold
                  inset
                  open={foldOpen}
                  onOpenChange={setFoldOpen}
                  className="pt-2"
                  summary={gt`${plural({ count }, { one: part`${{ count }} project without Work sources`, other: part`${{ count }} projects without Work sources` })}`}
                >
                  <div
                    className="space-y-0.5"
                    role="list"
                    aria-label={gt`Projects without Work sources`}
                  >
                    {withoutSources.map(row)}
                  </div>
                </FdFold>
              )}
            </div>
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}

/** A project's sources and open items, with what each item's row reads as, so counts match its list. */
function useWorkProjectItems(project: WorkProject) {
  const { environmentId, id: projectId } = project;
  const support = useWorkSupport().get(environmentId);
  const sourcesQuery = useEnvironmentQuery(
    workEnvironment.sources({
      environmentId,
      input: { projectId, includeDisconnected: false },
    }),
  );
  const sources = sourcesQuery.data?.sources ?? [];
  const counted = workOpenItemsSupported(support) && sources.length > 0;
  const openAtom = counted
    ? workEnvironment.projectOpenItems({
        environmentId,
        sourceIds: sources.map((source) => source.sourceId),
      })
    : NO_OPEN_ITEMS;
  const open = useAtomValue(openAtom);
  const linksQuery = useEnvironmentQuery(
    counted ? workEnvironment.links({ environmentId, input: { projectId } }) : null,
  );
  const shells = useQuietThreadShells();
  const byThread = new Map(
    shells
      .filter((shell) => shell.environmentId === environmentId)
      .map((shell) => [shell.id, shell] as const),
  );
  const shellOf = (threadId: ThreadId) => byThread.get(threadId);
  const itemLinks = linksByItem(linksQuery.data?.links ?? []);
  const linksKnown = linksQuery.data !== null;
  // Each item's signal as its list row reads it, so the counts match the list's groups.
  const signals = open.items.map((item) => {
    const links = itemLinks.get(workItemRefString(item.ref));
    const signal = workItemSignal(item, linksKnown ? links : null, shellOf);
    const link = workWaitingLink(signal, links ?? [], shellOf);
    return { item, signal, breakdownThread: workBreakdownThread(signal, link, item) };
  });
  const breakdownProposals = useAtomValue(
    counted
      ? workEnvironment.breakdownProposals({
          environmentId,
          threadIds: signals.flatMap(({ breakdownThread }) =>
            breakdownThread === null ? [] : [breakdownThread],
          ),
        })
      : NO_BREAKDOWN_PROPOSALS,
  );
  const countsOf = (hintOf: (item: WorkOpenItem) => WorkListGroupHint | null) =>
    counted && !open.waiting && sourcesQuery.data !== null
      ? workProjectCounts(
          signals.map(({ item, signal, breakdownThread }) =>
            workListGroup(
              item,
              workRowSignal(signal, workBreakdownProposalOf(breakdownProposals, breakdownThread)),
              hintOf(item),
            ),
          ),
        )
      : null;
  return { sources, sourcesRead: sourcesQuery.data !== null, counted, openAtom, open, countsOf };
}

/** A project's "3 need you" for the project menu, read while the menu is open. */
export function WorkProjectNeedsYou({
  project,
  rowSignal,
}: {
  project: WorkProject;
  rowSignal: WorkRowSignal | undefined;
}) {
  const { open, countsOf } = useWorkProjectItems(project);
  const count = (hintOf: (item: WorkOpenItem) => WorkListGroupHint | null) => (
    <FdNeedsYouCount count={countsOf(hintOf)?.needsYou ?? 0} more={open.more} />
  );
  const GroupHints = rowSignal?.GroupHints;
  return GroupHints === undefined ? (
    count(NO_HINT)
  ) : (
    <GroupHints environmentId={project.environmentId} projectId={project.id} items={open.items}>
      {count}
    </GroupHints>
  );
}

function WorkProjectRow({
  project,
  environmentLabel,
  rowSignal,
  report,
  onOpen,
}: {
  project: WorkProject;
  environmentLabel: string | null;
  rowSignal: WorkRowSignal | undefined;
  report: ReportSummary;
  onOpen: (project: WorkProject) => void;
}) {
  const { environmentId, id: projectId } = project;
  const key = projectKey(project);
  // The same reads the project's own list makes, so opening it shows its sources at once.
  const { sources, sourcesRead, counted, openAtom, open, countsOf } = useWorkProjectItems(project);
  const sourceCount = sourcesRead ? sources.length : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page orders and folds rows by what each row's own queries read
  useLayoutEffect(() => report(key, { sources: sourceCount }), [report, key, sourceCount]);
  // Focus and the live interval re-read the counts as they re-read the project's own list.
  const refreshOpen = useAtomRefresh(openAtom);
  useLiveRefresh(counted ? refreshOpen : null, { key: `work-projects:${key}` });
  const counts = (hintOf: (item: WorkOpenItem) => WorkListGroupHint | null) => {
    const known = countsOf(hintOf);
    return known === null ? null : (
      <WorkProjectCountsView
        counts={known}
        more={open.more}
        onNeedsYou={(needsYou) => report(key, { needsYou })}
      />
    );
  };
  const GroupHints = rowSignal?.GroupHints;
  return (
    <div role="listitem" data-work-project={key}>
      <FdListRow
        glyph={<FolderIcon className="size-4" />}
        title={project.title}
        signals={
          sources.length === 0 ? null : (
            <span className="flex items-center gap-1 text-muted-foreground">
              {sources.map((source) => {
                const name = workSourceGlyphName(source);
                return (
                  <Tooltip key={source.sourceId}>
                    <TooltipTrigger render={<span aria-label={name} role="img" />}>
                      <WorkSourceGlyph kind={source.kind} className="size-3.5" />
                    </TooltipTrigger>
                    <TooltipPopup>{name}</TooltipPopup>
                  </Tooltip>
                );
              })}
            </span>
          )
        }
        status={
          GroupHints === undefined ? (
            counts(NO_HINT)
          ) : (
            <GroupHints environmentId={environmentId} projectId={projectId} items={open.items}>
              {counts}
            </GroupHints>
          )
        }
        meta={
          <WorkProjectMeta
            environmentLabel={environmentLabel}
            sources={sources}
            sourcesRead={sourcesRead}
          />
        }
        onSelect={() => onOpen(project)}
      />
    </div>
  );
}

export function WorkProjectMeta({
  environmentLabel,
  sources,
  sourcesRead,
}: {
  environmentLabel: string | null;
  sources: ReadonlyArray<WorkSource>;
  sourcesRead: boolean;
}) {
  const needsToken = sources.filter((source) => source.health.status === "auth_required");
  const parts: Array<{ readonly key: string; readonly node: ReactNode }> = [];
  if (environmentLabel !== null) parts.push({ key: "environment", node: environmentLabel });
  if (sourcesRead && sources.length === 0) {
    parts.push({ key: "no-sources", node: <WorkNoSourcesText /> });
  }
  for (const source of needsToken) {
    parts.push({
      key: source.sourceId,
      node: (
        <span className="text-warning-foreground">
          <WorkSourceHealthSentence source={source} />
        </span>
      ),
    });
  }
  return parts.length === 0 ? null : (
    <span className="flex min-w-0 items-center gap-1.5">
      {parts.map((part, index) => (
        <span key={part.key} className="flex min-w-0 items-center gap-1.5 truncate">
          {index === 0 ? null : <span aria-hidden>·</span>}
          {part.node}
        </span>
      ))}
    </span>
  );
}

/** A source glyph's name: its kind, then the source's own label when that says more. */
const workSourceGlyphName = (source: Pick<WorkSource, "kind" | "label">): string => {
  const kind = SOURCE_KIND_LABELS[source.kind];
  const label = source.label.trim();
  return label.length === 0 || label === kind ? kind : `${kind}: ${label}`;
};

const COUNT_COLUMN = "w-20 shrink-0 text-right tabular-nums";

const COUNT_COLUMNS = [
  {
    key: "needsYou",
    label: WORK_LIST_GROUPS.find((entry) => entry.value === "needs-you")!.label,
  },
  {
    key: "inProgress",
    label: WORK_LIST_GROUPS.find((entry) => entry.value === "in-progress")!.label,
  },
  { key: "toDo", label: WORK_STATUS_LABELS.todo },
] as const;

/** Names the rows' three count columns once, above them, in the rows' own geometry. */
function WorkProjectCountsHeader() {
  const messages = useMessages();
  return (
    <div
      aria-hidden
      data-work-counts-header=""
      className="flex justify-end px-3 pb-1 text-muted-foreground text-xs"
    >
      {COUNT_COLUMNS.map((column) => (
        <span key={column.key} className={cn(COUNT_COLUMN, "truncate")}>
          {messages(column.label)}
        </span>
      ))}
    </div>
  );
}

function WorkProjectCountsView({
  counts,
  more,
  onNeedsYou,
}: {
  counts: ReturnType<typeof workProjectCounts>;
  more: boolean;
  onNeedsYou: (needsYou: number) => void;
}) {
  const messages = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page orders its rows by this count, which only the row's group hints can read
  useLayoutEffect(() => onNeedsYou(counts.needsYou), [onNeedsYou, counts.needsYou]);
  if (!more && COUNT_COLUMNS.every((column) => counts[column.key] === 0)) {
    return (
      <span className="flex items-center text-muted-foreground text-xs" data-work-counts>
        <span className="w-60 shrink-0 text-right">
          <T context="a project's open item counts, when it has no open items">Nothing open</T>
        </span>
      </span>
    );
  }
  return (
    <span className="flex items-center text-muted-foreground text-xs" data-work-counts>
      {COUNT_COLUMNS.map((column) => {
        const value = counts[column.key];
        return (
          <span
            key={column.key}
            data-work-count={column.key}
            className={cn(
              COUNT_COLUMN,
              value > 0 && "text-foreground",
              value > 0 && column.key === "needsYou" && "font-medium",
            )}
          >
            <span className="sr-only">{`${messages(column.label)} ${value}${more ? "+" : ""}`}</span>
            <span aria-hidden data-work-count-value="">
              {value === 0 && !more ? null : value}
              {more ? "+" : null}
            </span>
          </span>
        );
      })}
    </span>
  );
}
