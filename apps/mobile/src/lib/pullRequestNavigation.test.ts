import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import { pullRequestCandidateForReferenceLink } from "./pullRequestNavigation";

const context = { environmentId: "environment-1", projectId: "project-1" };
const project = (id: string, host: string, provider: string) => ({
  id: ProjectId.make(id),
  environmentId: EnvironmentId.make(context.environmentId),
  repositoryIdentity: {
    canonicalKey: `${host}/acme/app`,
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: `git@${host}:acme/app.git`,
    },
    displayName: "acme/app",
    provider: SourceControlProviderKind.make(provider),
  },
});
const projects = [
  project("project-1", "github.com", "github"),
  project("gitlab", "gitlab.com", "gitlab"),
];
const candidate = (url: string, linkContext: typeof context | null = context) =>
  pullRequestCandidateForReferenceLink(url, linkContext, projects, () => true);

describe("pullRequestCandidateForReferenceLink", () => {
  it("offers a pull request only where the host numbers issues and pull requests together", () => {
    expect(candidate("https://github.com/acme/app/issues/12")).toEqual({
      ...context,
      host: "github.com",
      repository: "acme/app",
      number: 12,
    });
    expect(candidate("https://gitlab.com/acme/app/-/issues/12")).toBeNull();
    expect(candidate("https://dev.azure.com/acme/app/_workitems/edit/12")).toBeNull();
  });

  it("keeps a comment anchor for the pull request screen to scroll to", () => {
    expect(candidate("https://github.com/acme/app/issues/12#issuecomment-345")?.navigationUrl).toBe(
      "https://github.com/acme/app/pull/12#issuecomment-345",
    );
  });

  it("offers nothing for a link no project of the environment can read", () => {
    expect(candidate("https://github.com/acme/app/issues/12", null)).toBeNull();
    expect(candidate("https://github.example/acme/app/issues/12")).toBeNull();
  });
});
