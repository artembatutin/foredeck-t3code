import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  factoryFleet,
  type FactoryFleetRow,
  factoryNextStatusText,
} from "@t3tools/client-runtime/fd/factory";
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { FactoryIcon } from "lucide-react";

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
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { CheckMainNow } from "./CheckMainNow";
import { factoryFleetNotices, factoryFleetRowTarget } from "./fleetView";
import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { useFactoryFleet, useFactoryQueuedItems, useRefreshFactoryFleet } from "./hooks";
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
        <ul className="divide-y rounded-lg border" aria-label={gt`Active deliveries`}>
          {rows.map((row) => (
            <FactoryFleetRowItem
              key={row.key}
              row={row}
              project={
                projectTitles.get(
                  scopedProjectKey(scopeProjectRef(row.environmentId, row.projectId)),
                ) ?? row.projectId
              }
              environment={
                multipleEnvironments
                  ? (environmentLabels.get(row.environmentId) ?? row.environmentId)
                  : undefined
              }
              onOpen={() => void navigate(factoryFleetRowTarget(row))}
            />
          ))}
        </ul>
      ) : fleet.loading ? (
        <div className="space-y-2" aria-busy>
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} className="h-12 w-full" />
          ))}
        </div>
      ) : notices.empty !== null ? (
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
 * scheduled deliveries, with Check main now after it.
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
            <Var>{title}</Var>: scheduled deliveries are on hold because the last main check failed.
            Fix the base branch, then check main again.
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
    <p className="text-muted-foreground text-sm">
      <T>
        <Var>{title}</Var>: <Var>{text}</Var>
      </T>
    </p>
  );
}

function FactoryFleetRowItem({
  row,
  project,
  environment,
  onOpen,
}: {
  row: FactoryFleetRow;
  project: string;
  environment: string | undefined;
  onOpen: () => void;
}) {
  const gt = useGT();
  return (
    <li>
      <button
        type="button"
        className="flex w-full flex-col gap-1 px-3 py-2.5 text-left hover:bg-accent/50"
        onClick={onOpen}
      >
        <span className="flex w-full items-center gap-3">
          <span className="w-40 shrink-0 truncate text-muted-foreground text-xs">
            {environment === undefined ? project : `${project} · ${environment}`}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm">{row.title}</span>
          <FactoryStatusBadge presentation={row.presentation} />
        </span>
        {row.needsYou !== undefined ? (
          <span className="text-sm text-warning-foreground">{row.needsYou}</span>
        ) : null}
        {row.nextAction.step !== undefined ? (
          <span className="line-clamp-2 text-muted-foreground text-sm">{row.nextAction.step}</span>
        ) : null}
        <dl className="flex flex-wrap gap-x-3 text-xs" aria-label={gt`Item facts`}>
          {row.facts.map((fact) => (
            <div key={fact.key} className="flex gap-1">
              <dt className="text-muted-foreground">{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
        {row.capacityNote !== undefined ? (
          <span className="text-muted-foreground text-sm">{row.capacityNote}</span>
        ) : null}
      </button>
    </li>
  );
}
