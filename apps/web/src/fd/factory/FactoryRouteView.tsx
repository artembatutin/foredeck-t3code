import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  FACTORY_FINISHED_WINDOW_MS,
  FACTORY_QUEUE_TEXT,
  type FactoryFinished,
  factoryFinished,
  type FactoryFinishedRow,
  factoryFleet,
  factoryNextStatusText,
} from "@t3tools/client-runtime/fd/factory";
import { workItemLinkTarget, workWriteOutcome } from "@t3tools/client-runtime/fd/work-management";
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import type { WorkItemSummary, WorkSource } from "@t3tools/contracts/fd/work-management";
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
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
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
import {
  PRIORITY_LABELS,
  useWorkWritable,
  workCommands,
  WorkSourceGlyph,
} from "../work-management";
import { CheckMainNow } from "./CheckMainNow";
import { FactoryFleetListRow } from "./FactoryFleetListRow";
import { FactorySettingsLink } from "./FactorySettingsLink";
import { factoryFleetNotices, factoryFleetRowMeta, factoryFleetRowTarget } from "./fleetView";
import { FactoryStatusBadge } from "./FactoryStatusBadge";
import {
  type FactoryUpNextList,
  useFactoryFinished,
  useFactoryFleet,
  useFactoryQueuedItems,
  useFactoryUpNext,
  useRefreshFactoryFleet,
} from "./hooks";
import { factoryMainCheckOnHold, factoryMainCheckText } from "./settingsSection";
import { factoryEnvironment } from "./state";

/**
 * The Factory page: every active delivery across the connected environments that serve Factory,
 * those that need you first; a Factory server that is not connected is named instead. Each row
 * opens its item in the Work page.
 */
export function FactoryRouteView() {
  const navigate = useNavigate();
  const gt = useGT();
  const messages = useMessages();
  const fleet = useFactoryFleet();
  const rows = factoryFleet(fleet.environments, messages);
  useLiveRefresh(useRefreshFactoryFleet(), { key: "factory-fleet" });
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  // On the hour, so the read is not keyed anew, refetched and blanked every minute.
  const finished = factoryFinished(
    useFactoryFinished(
      new Date(Math.floor((nowMs - FACTORY_FINISHED_WINDOW_MS) / HOUR_MS) * HOUR_MS).toISOString(),
    ),
    nowMs,
    messages,
  );
  const anyFinished = finished.notMerged.length > 0 || finished.merged.length > 0;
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
  const upNext = useFactoryUpNext(
    factoryProjects.map((project) => ({
      environmentId: project.environmentId,
      projectId: project.id,
    })),
  );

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
      {factoryProjects.map((project) => (
        <MainCheckHoldNotice
          key={scopedProjectKey(scopeProjectRef(project.environmentId, project.id))}
          environmentId={project.environmentId}
          projectId={project.id}
          title={project.title}
        />
      ))}
      {factoryProjects.map((project) => (
        <NextStartNotice
          key={scopedProjectKey(scopeProjectRef(project.environmentId, project.id))}
          environmentId={project.environmentId}
          projectId={project.id}
          title={project.title}
          ownersMove={rows.some(
            (row) =>
              row.environmentId === project.environmentId &&
              row.projectId === project.id &&
              row.nextAction.forYou,
          )}
        />
      ))}
      {rows.length > 0 ? (
        <div className="space-y-0.5" role="list" aria-label={gt`Active deliveries`}>
          {rows.map((row) => (
            <div key={row.key} role="listitem">
              <FactoryFleetListRow
                row={row}
                glyph={<FactoryIcon aria-hidden className="size-4" />}
                reference={row.itemKey}
                title={row.title}
                status={<FactoryStatusBadge presentation={row.presentation} />}
                meta={
                  <FactoryFleetRowMeta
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
                    startedTitle={formatDateTimeTimestamp(row.startedAt, timestampFormat)}
                  />
                }
                onOpen={() => void navigate(factoryFleetRowTarget(row))}
              />
            </div>
          ))}
        </div>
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
      {upNext.map((list) => (
        <UpNextList
          key={scopedProjectKey(scopeProjectRef(list.environmentId, list.projectId))}
          list={list}
          title={
            upNext.length > 1
              ? (projectTitles.get(
                  scopedProjectKey(scopeProjectRef(list.environmentId, list.projectId)),
                ) ?? list.projectId)
              : undefined
          }
        />
      ))}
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
            {body}
          </WorkspacePageContainer>
        </div>
      </div>
    </SidebarInset>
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

/**
 * What a project that starts deliveries by itself is waiting for, after its last attempt, while it
 * may have an item queued. A failed main check already has its own notice above.
 */
function NextStartNotice({
  environmentId,
  projectId,
  title,
  ownersMove,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  title: string;
  /** Whether one of the project's deliveries in progress waits on its owner. */
  ownersMove: boolean;
}) {
  const messages = useMessages();
  const project = { environmentId, input: { projectId } };
  const settings = useEnvironmentQuery(factoryEnvironment.settings(project));
  const mainCheck = useEnvironmentQuery(factoryEnvironment.mainCheck(project));
  const nextStatus = useEnvironmentQuery(factoryEnvironment.nextStatus(project));
  const text =
    settings.data?.pipeline.start !== "automatic" ||
    factoryMainCheckOnHold(settings.data, mainCheck.data)
      ? null
      : factoryNextStatusText(nextStatus.data, messages, ownersMove);
  const queued = useFactoryQueuedItems(environmentId, projectId, text !== null);
  if (text === null || queued?.length === 0) return null;
  return (
    <div className="flex items-center gap-2 text-sm">
      <p className="min-w-0 flex-1 text-muted-foreground">
        <T>
          <Var>{title}</Var>: <Var>{text}</Var>
        </T>
      </p>
      <FactorySettingsLink environmentId={environmentId} projectId={projectId} />
    </div>
  );
}

/** A project's queued items in the order Factory starts them; each row opens its item in Work. */
function UpNextList({ list, title }: { list: FactoryUpNextList; title: string | undefined }) {
  const navigate = useNavigate();
  const writable = useWorkWritable(list.environmentId, workCommands.updateItem, "items.write");
  const headingId = useId();
  return (
    <section className="space-y-1" aria-labelledby={headingId}>
      <h2
        id={headingId}
        className="flex min-w-0 items-center gap-1.5 px-3 font-medium text-muted-foreground text-xs"
      >
        <T>Up next</T>
        {title === undefined ? null : <span className="min-w-0 truncate">· {title}</span>}
      </h2>
      <div className="space-y-0.5" role="list">
        {list.rows.map(({ item, source }) => (
          <UpNextRow
            key={`${item.ref.sourceId}:${item.ref.itemId}`}
            environmentId={list.environmentId}
            item={item}
            source={source}
            removable={writable && source.capabilities.fields.includes("labels")}
            onSelect={() =>
              void navigate(
                workItemLinkTarget({
                  environmentId: list.environmentId,
                  projectId: list.projectId,
                  ref: item.ref,
                }),
              )
            }
          />
        ))}
      </div>
      {list.more ? (
        <p className="px-3 text-muted-foreground text-xs">
          <T>More items are queued.</T>
        </p>
      ) : null}
    </section>
  );
}

function UpNextRow({
  environmentId,
  item,
  source,
  removable,
  onSelect,
}: {
  environmentId: EnvironmentId;
  item: WorkItemSummary;
  source: WorkSource;
  removable: boolean;
  onSelect: () => void;
}) {
  const messages = useMessages();
  const updateItem = useAtomCommand(workCommands.updateItem);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setPending(true);
    setError(null);
    const outcome = workWriteOutcome(
      await updateItem({
        environmentId,
        input: { ref: item.ref, labels: { add: [], remove: [FACTORY_AUTOPILOT_LABEL] } },
      }),
    );
    setPending(false);
    if (outcome._tag === "failed" || outcome._tag === "stale") setError(outcome.message);
  };
  const meta = [
    item.priority === null ? null : messages(PRIORITY_LABELS[item.priority]),
    item.blocked ? messages(FACTORY_QUEUE_TEXT.blocked) : null,
  ].filter((part) => part !== null);
  return (
    <div role="listitem">
      <FdListRow
        glyph={<WorkSourceGlyph kind={source.kind} className="size-4" />}
        reference={item.key}
        title={item.title}
        meta={meta.length === 0 ? undefined : meta.join(" · ")}
        onSelect={onSelect}
        actions={
          removable ? (
            <Button size="xs" variant="outline" disabled={pending} onClick={() => void remove()}>
              {messages(pending ? FACTORY_QUEUE_TEXT.removing : FACTORY_QUEUE_TEXT.remove)}
            </Button>
          ) : undefined
        }
      />
      {error !== null ? (
        <p className="px-3 text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </div>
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

function FactoryFleetRowMeta({
  parts,
  startedTitle,
}: {
  parts: ReturnType<typeof factoryFleetRowMeta>;
  /** The absolute start time, shown on hovering the elapsed time. */
  startedTitle: string;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {parts.map((part, index) => {
        const separator = index === 0 ? "" : "· ";
        if (part.kind === "elapsed") {
          return (
            <span key={part.kind} className="shrink-0 whitespace-nowrap tabular-nums">
              {separator}
              <Tooltip>
                <TooltipTrigger render={<time dateTime={part.startedAt} />}>
                  {part.text}
                </TooltipTrigger>
                <TooltipPopup>{startedTitle}</TooltipPopup>
              </Tooltip>
            </span>
          );
        }
        if (part.kind === "reason") {
          return (
            <Tooltip key={part.kind}>
              <TooltipTrigger render={<span className="min-w-0 truncate" />}>
                {separator}
                {part.text}
              </TooltipTrigger>
              <TooltipPopup>{part.text}</TooltipPopup>
            </Tooltip>
          );
        }
        return (
          <span key={part.kind} className="shrink-0">
            {separator}
            {part.text}
          </span>
        );
      })}
    </span>
  );
}
