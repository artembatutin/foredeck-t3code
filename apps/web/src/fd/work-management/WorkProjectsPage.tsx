import { useAtomValue } from "@effect/atom-react";
import {
  linksByItem,
  type WorkProjectOpenItems,
  workBreakdownProposalOf,
  workBreakdownThread,
  workItemSignal,
  WORK_LIST_GROUPS,
  WORK_STATUS_LABELS,
  workListGroup,
  type WorkListGroup,
  type WorkListGroupHint,
  workOpenItemsSupported,
  workProjectCounts,
  workRowSignal,
  workWaitingLink,
  type WorkBreakdownProposal,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  type WorkOpenItem,
  type WorkSource,
  workItemRefString,
} from "@t3tools/contracts/fd/work-management";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { FolderIcon } from "lucide-react";
import type { ReactNode } from "react";

import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../../components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { SidebarInset } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { useThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { FdListRow } from "../list-rows";
import { WorkSourceGlyph } from "./shared";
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
  const { environments } = useEnvironments();
  const environmentLabels = new Map(
    environments.map((environment) => [environment.environmentId, environment.label]),
  );
  const severalEnvironments = new Set(projects.map((project) => project.environmentId)).size > 1;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt`Work breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T context="title of the work items page">Work</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded" className="gap-4">
            <div className="space-y-0.5" role="list" aria-label={gt`Projects`}>
              {projects.map((project) => (
                <WorkProjectRow
                  key={`${project.environmentId}:${project.id}`}
                  project={project}
                  environmentLabel={
                    severalEnvironments
                      ? (environmentLabels.get(project.environmentId) ?? project.environmentId)
                      : null
                  }
                  rowSignal={rowSignal}
                  onOpen={onOpen}
                />
              ))}
            </div>
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}

function WorkProjectRow({
  project,
  environmentLabel,
  rowSignal,
  onOpen,
}: {
  project: WorkProject;
  environmentLabel: string | null;
  rowSignal: WorkRowSignal | undefined;
  onOpen: (project: WorkProject) => void;
}) {
  const { environmentId, id: projectId } = project;
  const support = useWorkSupport().get(environmentId);
  // The same read the project's own list makes, so opening it shows its sources at once.
  const sourcesQuery = useEnvironmentQuery(
    workEnvironment.sources({
      environmentId,
      input: { projectId, includeDisconnected: false },
    }),
  );
  const sources = sourcesQuery.data?.sources ?? [];
  const counted = workOpenItemsSupported(support) && sources.length > 0;
  const open = useAtomValue(
    counted
      ? workEnvironment.projectOpenItems({
          environmentId,
          sourceIds: sources.map((source) => source.sourceId),
        })
      : NO_OPEN_ITEMS,
  );
  const linksQuery = useEnvironmentQuery(
    counted ? workEnvironment.links({ environmentId, input: { projectId } }) : null,
  );
  const shells = useThreadShells();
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
  const counts = (hintOf: (item: WorkOpenItem) => WorkListGroupHint | null) =>
    counted && !open.waiting && sourcesQuery.data !== null ? (
      <WorkProjectCountsView
        counts={workProjectCounts(
          signals.map(({ item, signal, breakdownThread }) =>
            workListGroup(
              item,
              workRowSignal(signal, workBreakdownProposalOf(breakdownProposals, breakdownThread)),
              hintOf(item),
            ),
          ),
        )}
        more={open.more}
      />
    ) : null;
  const GroupHints = rowSignal?.GroupHints;
  return (
    <div role="listitem" data-work-project={`${environmentId}:${projectId}`}>
      <FdListRow
        glyph={<FolderIcon className="size-4" />}
        title={project.title}
        signals={
          sources.length === 0 ? null : (
            <span className="flex items-center gap-1 text-muted-foreground">
              {sources.map((source) => (
                <Tooltip key={source.sourceId}>
                  <TooltipTrigger render={<span aria-label={source.label} role="img" />}>
                    <WorkSourceGlyph kind={source.kind} className="size-3.5" />
                  </TooltipTrigger>
                  <TooltipPopup>{source.label}</TooltipPopup>
                </Tooltip>
              ))}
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
            sourcesRead={sourcesQuery.data !== null}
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

function WorkProjectCountsView({
  counts,
  more,
}: {
  counts: ReturnType<typeof workProjectCounts>;
  more: boolean;
}) {
  const messages = useMessages();
  const groupLabel = (group: WorkListGroup) =>
    messages(WORK_LIST_GROUPS.find((entry) => entry.value === group)!.label);
  const count = (value: number) => (
    <span className="tabular-nums text-foreground">
      {value}
      {more ? "+" : null}
    </span>
  );
  return (
    <span className="flex items-center gap-3 text-xs text-muted-foreground" data-work-counts>
      <span className={cn("flex items-center gap-1", counts.needsYou > 0 && "font-medium")}>
        {groupLabel("needs-you")}
        {count(counts.needsYou)}
      </span>
      <span className="flex items-center gap-1">
        {groupLabel("in-progress")}
        {count(counts.inProgress)}
      </span>
      <span className="flex items-center gap-1">
        {messages(WORK_STATUS_LABELS.todo)}
        {count(counts.toDo)}
      </span>
    </span>
  );
}
