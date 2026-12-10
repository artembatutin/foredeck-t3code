import type { WorkSource } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { sourceFiltersDraft, sourceFiltersSave } from "./sourceFilters";

const stored = (config: unknown) =>
  ({
    sourceId: "source-1",
    projectId: "project-1",
    label: "Errors",
    version: 3,
    config,
  }) as unknown as WorkSource;

const sentry = stored({
  kind: "sentry",
  baseUrl: "https://sentry.io",
  organization: "acme",
  projects: ["web"],
  query: "is:unresolved",
  environment: "production",
  closeOnMerge: true,
});
const sonar = stored({
  kind: "code-quality",
  severities: ["BLOCKER", "HIGH"],
  softwareQualities: [],
  ruleKeys: ["java:S2068"],
  pathFilter: "src/",
});

describe("a stored source's filters in settings", () => {
  it("offers filters for Sentry and SonarQube sources only", () => {
    expect(sourceFiltersDraft(sentry)).toEqual({
      kind: "sentry",
      query: "is:unresolved",
      environment: "production",
      stripPathPrefix: "",
    });
    expect(sourceFiltersDraft(sonar)).toEqual({
      kind: "code-quality",
      severities: "BLOCKER, HIGH",
      qualities: "",
      ruleKeys: "java:S2068",
      pathFilter: "src/",
    });
    expect(sourceFiltersDraft(stored({ kind: "markdown", directory: "work" }))).toBeNull();
  });

  it("saves nothing for filters that did not change, however they are typed", () => {
    expect(sourceFiltersSave(sentry, sourceFiltersDraft(sentry)!)).toBeNull();
    expect(
      sourceFiltersSave(sonar, {
        kind: "code-quality",
        severities: "high blocker",
        qualities: " ",
        ruleKeys: "java:S2068,",
        pathFilter: " src/ ",
      }),
    ).toBeNull();
    expect(sourceFiltersSave(sonar, sourceFiltersDraft(sentry)!)).toBeNull();
  });

  it("changes a Sentry source's search and clears a blanked field, keeping the rest", () => {
    expect(
      sourceFiltersSave(sentry, {
        kind: "sentry",
        query: " is:unresolved level:error ",
        environment: " ",
        stripPathPrefix: "/app/",
      }),
    ).toEqual({
      sourceId: "source-1",
      projectId: "project-1",
      label: "Errors",
      expectedVersion: 3,
      config: {
        kind: "sentry",
        baseUrl: "https://sentry.io",
        organization: "acme",
        projects: ["web"],
        query: "is:unresolved level:error",
        stripPathPrefix: "/app/",
        closeOnMerge: true,
      },
    });
  });

  it("changes a SonarQube backlog's filters, dropping names SonarQube does not have", () => {
    expect(
      sourceFiltersSave(sonar, {
        kind: "code-quality",
        severities: "blocker, urgent",
        qualities: "security",
        ruleKeys: "",
        pathFilter: "",
      })?.config,
    ).toEqual({
      kind: "code-quality",
      severities: ["BLOCKER"],
      softwareQualities: ["SECURITY"],
      ruleKeys: [],
    });
  });
});
