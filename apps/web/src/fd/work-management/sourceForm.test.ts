import type { WorkSourceConfig } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { newSourceFields, sourceFieldsConfig, storedSourceFields } from "./sourceForm";

describe("sourceFieldsConfig", () => {
  it("leaves a new source's off switch out and a blank label unsent", () => {
    const fields = { ...newSourceFields("jira"), siteUrl: "https://a.atlassian.net" };
    expect(sourceFieldsConfig({ ...fields, projectKey: "proj", email: "me@a.dev" }, true)).toEqual({
      kind: "jira",
      siteUrl: "https://a.atlassian.net",
      projectKey: "PROJ",
      email: "me@a.dev",
    });
    expect(sourceFieldsConfig({ ...fields, projectKey: " " }, true)).toBeNull();
  });

  it("keeps what a stored source's fields do not show and says what was turned off", () => {
    const stored: WorkSourceConfig = {
      kind: "markdown",
      directory: ".foredeck/work",
      autoStart: true,
      closeOnMerge: true,
      itemTemplate: "## Steps",
      boardColumns: ["todo", "done"],
    };
    const fields = { ...storedSourceFields({ config: stored }), autoStart: false };
    expect(sourceFieldsConfig({ ...fields, closeOnMerge: false }, true, stored)).toEqual({
      ...stored,
      autoStart: false,
      closeOnMerge: false,
    });
  });

  it("clears a stored Jira label and Sentry filters emptied in their fields", () => {
    const jira: WorkSourceConfig = {
      kind: "jira",
      siteUrl: "https://a.atlassian.net",
      projectKey: "PROJ",
      email: "me@a.dev",
      label: "web",
      startStatus: "Doing",
    };
    const jiraFields = { ...storedSourceFields({ config: jira }), jiraLabel: "" };
    expect(sourceFieldsConfig(jiraFields, false, jira)).toEqual({ ...jira, label: "" });

    const sentry: WorkSourceConfig = {
      kind: "sentry",
      baseUrl: "https://sentry.io",
      organization: "acme",
      projects: ["web"],
      query: "is:unresolved",
      environment: "production",
    };
    const sentryFields = storedSourceFields({ config: sentry });
    expect(
      sourceFieldsConfig(
        { ...sentryFields, sentryFilters: { ...sentryFields.sentryFilters, environment: "" } },
        false,
        sentry,
      ),
    ).toEqual({
      kind: "sentry",
      baseUrl: "https://sentry.io",
      organization: "acme",
      projects: ["web"],
      query: "is:unresolved",
    });
  });
});
