import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import {
  retainSettingsScope,
  validateSettingsRouteSearch,
} from "~/components/settings/settingsScopeNavigation";
import { validateFactorySearch } from "~/fd/factory";

import type { ThreadRouteTarget } from "~/threadRoutes";
import type { Project } from "~/types";

import {
  resolveSettingsProjectScope,
  settingsNavigationFor,
  settingsProjectScopeForRoute,
  type SettingsProjectScopeSources,
} from "./settingsProjectScope";

const environmentId = EnvironmentId.make("env-primary");
const projectId = ProjectId.make("project-1");
const project: Project = {
  id: projectId,
  environmentId,
  title: "shared-repo",
  workspaceRoot: "/tmp/shared-repo",
  repositoryIdentity: {
    canonicalKey: "github.com/example/shared-repo",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/example/shared-repo.git",
    },
  },
  defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

function sources(
  readThreadProject: SettingsProjectScopeSources["readThreadProject"],
): SettingsProjectScopeSources {
  return {
    readThreadProject,
    projects: [project],
    grouping: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
    primaryEnvironmentId: environmentId,
  };
}

const owned = { environmentId, projectId };

describe("resolveSettingsProjectScope", () => {
  it("resolves a thread route to its project's settings key", () => {
    const seen: ThreadRouteTarget[] = [];
    const scope = resolveSettingsProjectScope(
      { environmentId, threadId: "thread-1" },
      sources((target) => (seen.push(target), owned)),
    );
    expect(scope).toBe("github.com/example/shared-repo");
    expect(seen).toEqual([{ kind: "server", threadRef: { environmentId, threadId: "thread-1" } }]);
  });

  it("resolves a draft route to its project's settings key", () => {
    const scope = resolveSettingsProjectScope(
      { draftId: "draft-1" },
      sources((target) => (target.kind === "draft" && target.draftId === "draft-1" ? owned : null)),
    );
    expect(scope).toBe("github.com/example/shared-repo");
  });

  it("resolves nothing on a route without a thread", () => {
    expect(
      resolveSettingsProjectScope(
        {},
        sources(() => owned),
      ),
    ).toBeUndefined();
  });

  it("resolves nothing for a thread that is not loaded", () => {
    expect(
      resolveSettingsProjectScope(
        { environmentId, threadId: "thread-1" },
        sources(() => null),
      ),
    ).toBeUndefined();
  });

  it("resolves nothing for a thread whose project the settings page does not know", () => {
    expect(
      resolveSettingsProjectScope(
        { environmentId, threadId: "thread-1" },
        sources(() => ({ environmentId, projectId: ProjectId.make("unknown") })),
      ),
    ).toBeUndefined();
  });
});

describe("settingsProjectScopeForRoute", () => {
  const none = sources(() => null);
  const narrowed = `${environmentId}:${projectId}`;

  it("resolves Factory narrowed to a project to that project's settings key", () => {
    expect(
      settingsProjectScopeForRoute(
        { routeId: "/_chat/factory", params: {}, search: { project: narrowed } },
        none,
      ),
    ).toBe("github.com/example/shared-repo");
  });

  it("resolves Work narrowed to a project to that project's settings key", () => {
    expect(
      settingsProjectScopeForRoute(
        { routeId: "/_chat/work", params: {}, search: { project: narrowed } },
        none,
      ),
    ).toBe("github.com/example/shared-repo");
  });

  it("resolves nothing for Factory showing all projects", () => {
    expect(
      settingsProjectScopeForRoute(
        { routeId: "/_chat/factory", params: {}, search: { project: "all" } },
        none,
      ),
    ).toBeUndefined();
  });

  it("resolves nothing for a project the settings page does not know", () => {
    expect(
      settingsProjectScopeForRoute(
        { routeId: "/_chat/factory", params: {}, search: { project: `${environmentId}:unknown` } },
        none,
      ),
    ).toBeUndefined();
  });

  it("ignores a project search on another route", () => {
    expect(
      settingsProjectScopeForRoute(
        { routeId: "/_chat/settings/projects", params: {}, search: { project: narrowed } },
        none,
      ),
    ).toBeUndefined();
  });

  it("still resolves a thread route to its project", () => {
    expect(
      settingsProjectScopeForRoute(
        { routeId: "/_chat/$environmentId/$threadId", params: { environmentId, threadId: "t" } },
        sources(() => owned),
      ),
    ).toBe("github.com/example/shared-repo");
  });
});

describe("settingsNavigationFor", () => {
  function createRouterAt(initialEntry: string) {
    const root = createRootRoute();
    const chat = createRoute({ getParentRoute: () => root, id: "_chat" });
    const factory = createRoute({
      getParentRoute: () => chat,
      path: "factory",
      validateSearch: validateFactorySearch,
    });
    const settings = createRoute({
      getParentRoute: () => chat,
      path: "settings",
      validateSearch: validateSettingsRouteSearch,
      search: { middlewares: [retainSettingsScope] },
      beforeLoad: ({ location }) => {
        if (location.pathname === "/settings") {
          throw redirect({ to: "/settings/general", replace: true });
        }
      },
    });
    const general = createRoute({ getParentRoute: () => settings, path: "general" });
    return createRouter({
      routeTree: root.addChildren([chat.addChildren([factory, settings.addChildren([general])])]),
      history: createMemoryHistory({ initialEntries: [initialEntry] }),
    });
  }

  it("opens Settings from Factory showing all projects on all projects", async () => {
    const router = createRouterAt("/factory?project=all");
    await router.load();
    await router.navigate(settingsNavigationFor(router));
    expect(router.state.location.search).toEqual({});
    expect(router.state.location.pathname).toBe("/settings/general");
  });

  it("carries no Factory project into Settings when it is not a settings key", async () => {
    const router = createRouterAt(`/factory?project=${environmentId}:unknown`);
    await router.load();
    await router.navigate(settingsNavigationFor(router));
    expect(router.state.location.search).toEqual({});
    expect(router.state.location.pathname).toBe("/settings/general");
  });
});
