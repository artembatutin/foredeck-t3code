import { parseScopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  selectProjectGroupingSettings,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";

import { useComposerDraftStore } from "~/composerDraftStore";
import { getClientSettings } from "~/hooks/useSettings";
import { buildSidebarProjectSnapshots } from "~/sidebarProjectGrouping";
import { readProjects, readThreadShell } from "~/state/entities";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "~/threadRoutes";
import type { Project } from "~/types";

type RouteParams = Partial<Record<"environmentId" | "threadId" | "draftId", string | undefined>>;

interface ProjectOwner {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

export interface SettingsProjectScopeSources {
  readonly readThreadProject: (target: ThreadRouteTarget) => ProjectOwner | null;
  readonly projects: ReadonlyArray<Project>;
  readonly grouping: ProjectGroupingSettings;
  readonly primaryEnvironmentId: EnvironmentId | null;
}

/** Routes whose `project` search is a scoped project key (or Factory's `all`). */
const PROJECT_LIST_ROUTE_IDS: ReadonlySet<string> = new Set(["/_chat/factory", "/_chat/work"]);

export interface SettingsScopeRoute {
  readonly routeId?: string | undefined;
  readonly params?: RouteParams | undefined;
  readonly search?: unknown;
}

/**
 * The settings `project` scope for the thread or draft a route shows, or for the one project
 * Factory or Work is narrowed to. Groups are built as the settings page builds them, so a key
 * that comes back is one the page can scope to.
 */
export function resolveSettingsProjectScope(
  params: RouteParams,
  sources: SettingsProjectScopeSources,
  listProject?: string,
): string | undefined {
  const target = resolveThreadRouteTarget(params);
  const owner = target
    ? sources.readThreadProject(target)
    : listProject === undefined
      ? null
      : parseScopedProjectKey(listProject);
  if (!owner) return undefined;
  const group = buildSidebarProjectSnapshots({
    projects: sources.projects,
    settings: sources.grouping,
    primaryEnvironmentId: sources.primaryEnvironmentId,
    resolveEnvironmentLabel: () => null,
  }).find((candidate) =>
    candidate.memberProjects.some(
      (member) => member.environmentId === owner.environmentId && member.id === owner.projectId,
    ),
  );
  return group?.projectKey;
}

function readThreadProject(target: ThreadRouteTarget): ProjectOwner | null {
  const drafts = useComposerDraftStore.getState();
  if (target.kind === "draft") return drafts.getDraftSession(target.draftId);
  return readThreadShell(target.threadRef) ?? drafts.getDraftThreadByRef(target.threadRef);
}

/** The scope for the route a Settings opener leaves. */
export function settingsProjectScopeForRoute(
  route: SettingsScopeRoute | undefined,
  sources: SettingsProjectScopeSources,
): string | undefined {
  const search = route?.search as { readonly project?: unknown } | undefined;
  const listProject =
    route?.routeId !== undefined &&
    PROJECT_LIST_ROUTE_IDS.has(route.routeId) &&
    typeof search?.project === "string"
      ? search.project
      : undefined;
  return resolveSettingsProjectScope(route?.params ?? {}, sources, listProject);
}

/**
 * Where a Settings opener navigates: the open thread's or narrowed list's project, else all
 * projects. Every scope key is set so none of the route being left is carried over, and
 * `/settings` redirects to General without its search, so openers target General directly.
 */
export function settingsNavigationFor(router: AnyRouter) {
  const match = router.state.matches.at(-1);
  const params: RouteParams = match?.params ?? {};
  const route = { routeId: match?.routeId, params, search: match?.search };
  const project = settingsProjectScopeForRoute(route, {
    readThreadProject,
    projects: readProjects(),
    grouping: selectProjectGroupingSettings(getClientSettings()),
    primaryEnvironmentId: readPrimaryEnvironmentId(),
  });
  return {
    to: "/settings/general",
    search: { project, machine: undefined, checkout: undefined },
  } as const;
}
