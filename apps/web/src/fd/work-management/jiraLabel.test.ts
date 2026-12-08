import type { WorkSource } from "@t3tools/contracts/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

import { jiraLabelConfig, jiraLabelDraft, jiraLabelSave } from "./jiraLabel";

const source = {
  sourceId: "source-1",
  projectId: "project-1",
  label: "Board",
  version: 3,
  config: {
    kind: "jira",
    siteUrl: "https://acme.atlassian.net",
    projectKey: "PROJ",
    email: "me@acme.test",
    label: "repo-a",
  },
} as unknown as WorkSource;

describe("a Jira source's label in settings", () => {
  it("adds a typed label to a new source and none for a blank field", () => {
    expect(jiraLabelConfig(" repo-a ")).toEqual({ label: "repo-a" });
    expect(jiraLabelConfig("  ")).toEqual({});
  });

  it("saves a changed label and clears it with an empty one", () => {
    expect(jiraLabelDraft(source)).toBe("repo-a");
    expect(jiraLabelSave(source, " repo-b ")).toEqual({
      sourceId: "source-1",
      projectId: "project-1",
      label: "Board",
      expectedVersion: 3,
      config: { ...source.config, label: "repo-b" },
    });
    expect(jiraLabelSave(source, " ")?.config).toEqual({ ...source.config, label: "" });
    expect(jiraLabelSave(source, "repo-a")).toBeNull();
  });
});
