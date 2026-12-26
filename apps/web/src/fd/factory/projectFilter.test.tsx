import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  type FactoryFinishedEnvironment,
  factoryFinished,
  factoryFleetGroups,
  type FactoryStatusPresentation,
} from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { FactoryFinishedDelivery } from "@t3tools/contracts/fd/factory";
import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import {
  factoryChosenProject,
  factoryProjectChoices,
  factorySearchMatch,
  narrowFactoryToProject,
  validateFactorySearch,
} from "./projectFilter";

const environmentId = EnvironmentId.make("env-1");
const app = ProjectId.make("app");
const site = ProjectId.make("site");
const keyOf = (projectId: ProjectId) => scopedProjectKey(scopeProjectRef(environmentId, projectId));
const titles = new Map([
  [keyOf(app), "app"],
  [keyOf(site), "site"],
]);

const row = (key: string, projectId: ProjectId, yours = false) => ({
  key,
  environmentId,
  projectId,
  presentation: { word: "", tone: yours ? "yours" : "working", yours } as FactoryStatusPresentation,
  startedAt: "2026-12-11T10:00:00.000Z",
  updatedAt: "2026-12-11T10:00:00.000Z",
});

const ended = (deliveryId: string, projectId: ProjectId) =>
  ({
    deliveryId,
    projectId,
    itemRef: { sourceId: "src", itemId: deliveryId },
    title: deliveryId,
    status: "done",
    startedAt: "2026-12-11T09:00:00.000Z",
    endedAt: "2026-12-11T09:30:00.000Z",
  }) as unknown as FactoryFinishedDelivery;

const rows = [
  row("app-blocked", app, true),
  row("app-running", app),
  row("site-blocked", site, true),
  row("site-running", site),
];
const upNext = [
  { environmentId, projectId: app, rows: ["app-queued"] },
  { environmentId, projectId: site, rows: ["site-queued"] },
];
const finished: ReadonlyArray<FactoryFinishedEnvironment> = [
  {
    environmentId,
    deliveries: [ended("app-done", app), ended("site-done", site)],
    done: 2,
    cancelled: 0,
  },
];
const projects = [
  { environmentId, id: app, title: "app" },
  { environmentId, id: site, title: "site" },
];

describe("factoryProjectChoices", () => {
  it("counts each project's deliveries that need the owner", () => {
    expect(factoryProjectChoices({ rows, upNext, finished, titles })).toEqual([
      { key: keyOf(app), title: "app", needsYou: 1 },
      { key: keyOf(site), title: "site", needsYou: 1 },
    ]);
  });

  it("offers a project with only a queued item or only something finished", () => {
    const choices = factoryProjectChoices({
      rows: [],
      upNext: [{ environmentId, projectId: app, rows: ["queued"] }],
      finished: [{ environmentId, deliveries: [ended("done", site)] }],
      titles,
    });
    expect(choices.map(({ title, needsYou }) => [title, needsYou])).toEqual([
      ["app", 0],
      ["site", 0],
    ]);
  });
});

describe("narrowFactoryToProject", () => {
  it("leaves only the chosen project's rows in every section", () => {
    const narrowed = narrowFactoryToProject({ rows, upNext, finished, projects }, keyOf(site));
    const groups = factoryFleetGroups(narrowed.rows);
    expect(groups.needsYou.map((entry) => entry.key)).toEqual(["site-blocked"]);
    expect(groups.running.map((entry) => entry.key)).toEqual(["site-running"]);
    expect(narrowed.upNext.flatMap((list) => list.rows)).toEqual(["site-queued"]);
    const ends = factoryFinished(narrowed.finished, Date.parse("2026-12-11T10:00:00.000Z"));
    expect(ends.rows.map((entry) => entry.title)).toEqual(["site-done"]);
    expect(ends.counts).toBe("1 merged");
    // The main-check notices are drawn per project.
    expect(narrowed.projects.map((project) => project.title)).toEqual(["site"]);
  });

  it("keeps every project for all", () => {
    expect(narrowFactoryToProject({ rows, upNext, finished, projects }, null).rows).toHaveLength(4);
  });
});

describe("the chosen project", () => {
  const choices = factoryProjectChoices({ rows, upNext, finished, titles });

  it("round-trips through the route's search parameters", () => {
    const query = defaultStringifySearch({ project: keyOf(site) });
    const search = validateFactorySearch(defaultParseSearch(query));
    expect(search).toEqual({ project: keyOf(site) });
    expect(factoryChosenProject(choices, search.project, null)).toBe(keyOf(site));
    const all = validateFactorySearch(
      defaultParseSearch(defaultStringifySearch({ project: "all" })),
    );
    expect(factoryChosenProject(choices, all.project, keyOf(app))).toBeNull();
  });

  it("falls back to the one chosen last, and to all for a project not offered", () => {
    expect(factoryChosenProject(choices, undefined, keyOf(app))).toBe(keyOf(app));
    expect(factoryChosenProject(choices, "env-1:gone", null)).toBeNull();
    expect(validateFactorySearch({ project: 7 })).toEqual({});
  });

  it("narrows nothing with a single project", () => {
    const single = factoryProjectChoices({
      rows: [row("app-running", app)],
      upNext: [],
      finished: [],
      titles,
    });
    expect(factoryChosenProject(single, keyOf(app), null)).toBeNull();
  });
});

describe("the Factory search", () => {
  it("finds every word in the title, key or labels, in any case", () => {
    const matches = factorySearchMatch(" Booking  BUG ")!;
    expect(matches({ title: "Booking calendar", key: "fd-1", labels: ["bug"] })).toBe(true);
    expect(matches({ title: "Booking calendar", key: "fd-1", labels: [] })).toBe(false);
    expect(factorySearchMatch("fd-1")!({ title: "Other", key: "fd-1" })).toBe(true);
    expect(factorySearchMatch("  ")).toBeNull();
  });

  it("keeps the search in the link", () => {
    expect(validateFactorySearch({ q: "bug" })).toEqual({ q: "bug" });
    expect(validateFactorySearch({ q: "" })).toEqual({});
  });
});
