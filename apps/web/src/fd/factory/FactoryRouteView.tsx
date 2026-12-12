import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  FACTORY_FINISHED_WINDOW_MS,
  type FactoryFinished,
  factoryFinished,
  type FactoryFinishedRow,
  factoryFleet,
  factoryFleetGroups,
  factoryQueueHeldText,
  factorySummaryParts,
  factoryUpNextReason,
} from "@t3tools/client-runtime/fd/factory";
import { workItemLinkTarget, workWriteOutcome } from "@t3tools/client-runtime/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import { T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon, FactoryIcon } from "lucide-react";
import { useId, useState } from "react";

import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../../components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { SidebarInset } from "../../components/ui/sidebar";
import { Skeleton } from "../../components/ui/skeleton";
import { isElectron } from "../../env";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import { FdListRow } from "../list-rows";
import { removeWorkLabel, useWorkToasts, useWorkWritable, workCommands } from "../work-management";
import { CheckMainNow } from "./CheckMainNow";
import { FactoryFleetListRow } from "./FactoryFleetListRow";
import { FactoryFleetSections } from "./FactoryFleetSections";
import { FactoryProjectChips } from "./FactoryProjectChips";
import { FactorySettingsLink } from "./FactorySettingsLink";
import { FactoryFleetRowMeta } from "./FactoryFleetRowMeta";
import {
  factoryFleetNotices,
  factoryFleetRowMeta,
  factoryFleetRowPresentation,
  factoryFleetRowSince,
  factoryFleetRowTarget,
} from "./fleetView";
import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { FactoryUpNextRows } from "./FactoryUpNextRows";
import {
  type FactoryUpNextList,
  useFactoryFinished,
  useFactoryFleet,
  useFactoryUpNext,
  useRefreshFactoryFleet,
} from "./hooks";
import {
  factoryChosenProject,
  factoryProjectChips,
  type FactorySearch,
  narrowFactoryToProject,
  readRememberedFactoryProject,
  rememberFactoryProject,
} from "./projectFilter";
import { factoryMainCheckOnHold, factoryMainCheckText } from "./settingsSection";
import { factoryEnvironment } from "./state";

/**
 * The Factory page: every active delivery across the connected environments that serve Factory,
 * headed by whose move it is, those that need you first; a Factory server that is not connected
 * is named instead. Each row opens its item in the Work page. Its project chips narrow every
 * section to one project.
 */
export function FactoryRouteView({ search }: { search: FactorySearch }) {
  const navigate = useNavigate();
  const gt = useGT();
  const messages = useMessages();
  const fleet = useFactoryFleet();
  const allRows = factoryFleet(fleet.environments, messages);
  useLiveRefresh(useRefreshFactoryFleet(), { key: "factory-fleet" });
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  // On the hour, so the read is not keyed anew, refetched and blanked every minute.
  const allFinished = useFactoryFinished(
    new Date(Math.floor((nowMs - FACTORY_FINISHED_WINDOW_MS) / HOUR_MS) * HOUR_MS).toISOString(),
  );
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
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
  const chips = factoryProjectChips({
    rows: allRows,
    upNext: allUpNext,
    finished: allFinished,
    titles: projectTitles,
  });
  const chosen = factoryChosenProject(chips, search.project, readRememberedFactoryProject());
  const choose = (project: string) => {
    rememberFactoryProject(project);
    void navigate({ to: "/factory", search: { project } });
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
  const { rows, upNext } = narrowed;
  const finished = factoryFinished(narrowed.finished, nowMs, messages);
  const anyFinished = finished.notMerged.length > 0 || finished.merged.length > 0;
  const summary = factorySummaryParts({ rows, upNext, merged: finished.mergedCount }, messages);
  const projectDeliveries = (list: FactoryUpNextList) =>
    fleet.environments
      .find((entry) => entry.environmentId === list.environmentId)
      ?.deliveries?.filter((delivery) => delivery.projectId === list.projectId) ?? null;
  // Kept here, not in each list, so a fold stays as it was while the screen is open.
  const [waitingOpen, setWaitingOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toasts = useWorkToasts();
  const projectTitle = (list: FactoryUpNextList) =>
    projectTitles.get(scopedProjectKey(scopeProjectRef(list.environmentId, list.projectId))) ??
    list.projectId;

  const body = !notices.available ? (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <T>Factory is not available</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>Connect to a server that offers Factory.</T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  ) : (
    <>
      {notices.failed !== null ? (
        <p className="text-destructive text-sm">{notices.failed}</p>
      ) : null}
      {notices.disconnected !== null ? (
        <p className="text-muted-foreground text-sm">{notices.disconnected}</p>
      ) : null}
      {rows.length > 0 ? (
        <FactoryFleetSections
          groups={factoryFleetGroups(rows)}
          renderRow={(row) => (
            <FactoryFleetListRow
              row={row}
              glyph={<FactoryIcon aria-hidden className="size-4" />}
              reference={row.itemKey}
              title={row.title}
              status={<FactoryStatusBadge presentation={factoryFleetRowPresentation(row)} />}
              meta={
                <FactoryFleetRowMeta
                  stages={row.stages}
                  parts={factoryFleetRowMeta(row, {
                    project:
                      projectTitles.get(
                        scopedProjectKey(scopeProjectRef(row.environmentId, row.projectId)),
                      ) ?? row.projectId,
                    environment: multipleEnvironments
                      ? (environmentLabels.get(row.environmentId) ?? row.environmentId)
                      : undefined,
                    nowMs,
                    resolve: messages,
                  })}
                  sinceTitle={formatDateTimeTimestamp(factoryFleetRowSince(row), timestampFormat)}
                />
              }
              onOpen={() => void navigate(factoryFleetRowTarget(row))}
            />
          )}
        />
      ) : fleet.loading ? (
        <div className="space-y-2" aria-busy>
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-12 w-full" />
          ))}
        </div>
      ) : notices.empty !== null && upNext.length === 0 && anyFinished ? (
        <p className="px-3 text-muted-foreground text-sm">{notices.empty}</p>
      ) : notices.empty !== null && upNext.length === 0 ? (
        <Empty>
          <EmptyMedia variant="icon">
            <FactoryIcon />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{notices.empty}</EmptyTitle>
            <EmptyDescription>
              <T>
                Deliver an item from Work, or review and start an idea with the assistant, and its
                progress shows here.
              </T>
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={() => void navigate({ to: "/work" })}>
              <T>Open Work</T>
            </Button>
          </EmptyContent>
        </Empty>
      ) : null}
      {upNext.map((list) => {
        const key = scopedProjectKey(scopeProjectRef(list.environmentId, list.projectId));
        return (
          <UpNextList
            key={key}
            list={list}
            deliveries={projectDeliveries(list)}
            title={upNext.length > 1 ? projectTitle(list) : undefined}
            toasts={toasts}
            waitingOpen={waitingOpen.has(key)}
            onWaitingOpenChange={(open) =>
              setWaitingOpen((current) => {
                const next = new Set(current);
                if (open) next.add(key);
                else next.delete(key);
                return next;
              })
            }
          />
        );
      })}
      {anyFinished ? <FinishedRecently finished={finished} /> : null}
    </>
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="bg-background">
          <WorkspaceBreadcrumb ariaLabel={gt`Factory breadcrumb`}>
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T context="feature that delivers work items">Factory</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <WorkspacePageContainer width="expanded" className="gap-4">
            {notices.available && summary.length > 0 ? <FactorySummary parts={summary} /> : null}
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
            {notices.available ? (
              <FactoryProjectChips chips={chips} chosen={chosen} onChoose={choose} />
            ) : null}
            {body}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
  );
}

/** How things stand on the screen as it is narrowed: one line, what needs you in the warning tone. */
function FactorySummary({ parts }: { parts: ReturnType<typeof factorySummaryParts> }) {
  return (
    <p className="text-muted-foreground text-sm tabular-nums">
      {parts.map((part, index) => (
        <span key={part.kind}>
          {index === 0 ? null : " · "}
          <span className={part.kind === "needsYou" ? "text-warning-foreground" : undefined}>
            {part.text}
          </span>
        </span>
      ))}
    </p>
  );
}

/**
 * Why a project's queued items do not start by themselves, with its Factory settings after it;
 * nothing while they do. A failed main check is left to `MainCheckHoldNotice`.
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
  const text = factoryQueueHeldText(
    { title, start: list.start, status: nextStatus.data, deliveries },
    messages,
  );
  if (text === null) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <p className="min-w-0 flex-1 text-warning-foreground">{text}</p>
      <FactorySettingsLink environmentId={list.environmentId} projectId={list.projectId} />
    </div>
  );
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
          (at) => formatRelativeTimeLabel(at, undefined, messages),
          false,
          messages,
          runningCheck,
        );
  return (
    <CheckMainNow
      environmentId={environmentId}
      projectId={projectId}
      running={isRunning}
      noCommand={(settings.data?.mainCheckCommand ?? null) === null}
      className="text-sm"
      after={<FactorySettingsLink environmentId={environmentId} projectId={projectId} />}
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
  toasts,
  waitingOpen,
  onWaitingOpenChange,
}: {
  list: FactoryUpNextList;
  /** The project's deliveries; null while they load. */
  deliveries: Parameters<typeof factoryUpNextReason>[1];
  title: string | undefined;
  /** The page's, so a removal's Undo outlives the row and the list it removed. */
  toasts: ReturnType<typeof useWorkToasts>;
  waitingOpen: boolean;
  onWaitingOpenChange: (open: boolean) => void;
}) {
  const navigate = useNavigate();
  const messages = useMessages();
  const gt = useGT();
  const updateItem = useAtomCommand(workCommands.updateItem);
  const project = { environmentId: list.environmentId, input: { projectId: list.projectId } };
  const settings = useEnvironmentQuery(factoryEnvironment.settings(project));
  const mainCheck = useEnvironmentQuery(factoryEnvironment.mainCheck(project));
  const nextStatus = useEnvironmentQuery(factoryEnvironment.nextStatus(project));
  // A failed main check and a start set to You have their own notices above.
  const reason =
    list.start === "owner" || factoryMainCheckOnHold(settings.data, mainCheck.data)
      ? null
      : factoryUpNextReason(nextStatus.data, deliveries, messages);
  const writable = useWorkWritable(list.environmentId, workCommands.updateItem, "items.write");
  const headingId = useId();
  return (
    <section className="space-y-1" aria-labelledby={headingId}>
      <h2
        id={headingId}
        className="flex min-w-0 flex-wrap items-center gap-x-1.5 px-3 font-medium text-muted-foreground text-xs"
      >
        <T>Up next</T>
        {title === undefined ? null : <span className="min-w-0 truncate">· {title}</span>}
        {reason === null ? null : <span className="min-w-0 font-normal">· {reason}</span>}
      </h2>
      <FactoryUpNextRows
        rows={list.rows}
        waitingOpen={waitingOpen}
        onWaitingOpenChange={onWaitingOpenChange}
        removable={(source) => writable && source.capabilities.fields.includes("labels")}
        onOpen={(ref) =>
          void navigate(
            workItemLinkTarget({
              environmentId: list.environmentId,
              projectId: list.projectId,
              ref,
            }),
          )
        }
        onRemove={async (item) => {
          const outcome = await removeWorkLabel({
            label: FACTORY_AUTOPILOT_LABEL,
            title: gt`${{ key: item.key }} removed from the queue`,
            undoLabel: gt`Undo`,
            undone: gt`Undone. ${{ key: item.key }} is queued again`,
            changeLabels: (labels) =>
              updateItem({
                environmentId: list.environmentId,
                input: { ref: item.ref, labels },
              }).then(workWriteOutcome),
            toasts,
          });
          return outcome._tag === "failed" || outcome._tag === "stale" ? outcome.message : null;
        }}
      />
      {list.more ? (
        <p className="px-3 text-muted-foreground text-xs">
          <T>More items are queued.</T>
        </p>
      ) : null}
    </section>
  );
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * What ended in the last day: its counts, what did not merge always shown, then what merged,
 * folded. Each row opens its item in Work.
 */
function FinishedRecently({ finished }: { finished: FactoryFinished }) {
  const headingId = useId();
  return (
    <section className="space-y-1" aria-labelledby={headingId}>
      <h2
        id={headingId}
        className="flex min-w-0 items-center gap-1.5 px-3 font-medium text-muted-foreground text-xs"
      >
        <T>Finished in the last 24 hours</T>
        {finished.counts === "" ? null : (
          <span className="min-w-0 truncate tabular-nums">· {finished.counts}</span>
        )}
      </h2>
      {finished.notMerged.length > 0 ? <FinishedRows rows={finished.notMerged} /> : null}
      {finished.mergedSummary === null ? null : (
        <details className="group/finished space-y-1">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-sm px-3 text-muted-foreground text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-3.5 shrink-0 group-open/finished:rotate-90" />
            <span className="min-w-0 truncate tabular-nums">{finished.mergedSummary}</span>
          </summary>
          <div className="pt-1">
            <FinishedRows rows={finished.merged} />
          </div>
        </details>
      )}
      {finished.truncated === null ? null : (
        <p className="px-3 text-muted-foreground text-xs">{finished.truncated}</p>
      )}
    </section>
  );
}

function FinishedRows({ rows }: { rows: ReadonlyArray<FactoryFinishedRow> }) {
  const navigate = useNavigate();
  return (
    <div className="space-y-0.5" role="list">
      {rows.map((row) => (
        <div key={row.key} role="listitem">
          <FdListRow
            glyph={<FactoryIcon aria-hidden className="size-4" />}
            reference={row.itemKey}
            title={row.title}
            status={<FactoryStatusBadge presentation={row.presentation} />}
            meta={row.meta}
            onSelect={() => void navigate(factoryFleetRowTarget(row))}
          />
        </div>
      ))}
    </div>
  );
}
