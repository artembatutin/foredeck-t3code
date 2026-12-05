import {
  selectProjectGroupingSettings,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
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

/**
 * The settings `project` scope for the thread or draft a route shows. Groups are built as the
 * settings page builds them, so a key that comes back is one the page can scope to.
 */
export function resolveSettingsProjectScope(
  params: RouteParams,
  sources: SettingsProjectScopeSources,
): string | undefined {
  const target = resolveThreadRouteTarget(params);
  const owner = target ? sources.readThreadProject(target) : null;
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

/**
 * Where a Settings opener navigates: the open thread's project when it has one. `/settings`
 * redirects to General without its search, so a scoped opener targets General directly.
 */
export function settingsNavigationFor(router: AnyRouter) {
  const params: RouteParams = router.state.matches.at(-1)?.params ?? {};
  const project = resolveSettingsProjectScope(params, {
    readThreadProject,
    projects: readProjects(),
    grouping: selectProjectGroupingSettings(getClientSettings()),
    primaryEnvironmentId: readPrimaryEnvironmentId(),
  });
  return project === undefined
    ? ({ to: "/settings" } as const)
    : ({ to: "/settings/general", search: { project } } as const);
}
