import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadRouteTarget } from "~/threadRoutes";
import type { Project } from "~/types";

import {
  resolveSettingsProjectScope,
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
