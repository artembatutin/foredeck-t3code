import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  type FactoryFinishedEnvironment,
  factoryFinished,
  factoryFleetGroups,
  type FactoryStatusPresentation,
} from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { FactoryFinishedDelivery } from "@t3tools/contracts/fd/factory";
import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

// GT is initialized only in the browser; its <T> renders the English source here.
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  T: ({ children }: { children?: unknown }) => children ?? null,
  useGT: () => (strings: TemplateStringsArray | object) =>
    Array.isArray(strings) ? strings.join("") : () => "label",
}));

import { FactoryProjectChips } from "./FactoryProjectChips";
import {
  factoryChosenProject,
  factoryProjectChips,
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

describe("factoryProjectChips", () => {
  it("counts each project's deliveries not finished and those that need the owner", () => {
    expect(factoryProjectChips({ rows, upNext, finished, titles })).toEqual([
      { key: keyOf(app), title: "app", active: 2, needsYou: 1 },
      { key: keyOf(site), title: "site", active: 2, needsYou: 1 },
    ]);
  });

  it("gives a chip to a project with only a queued item or only something finished", () => {
    const chips = factoryProjectChips({
      rows: [],
      upNext: [{ environmentId, projectId: app, rows: ["queued"] }],
      finished: [{ environmentId, deliveries: [ended("done", site)] }],
      titles,
    });
    expect(chips.map((chip) => [chip.title, chip.active])).toEqual([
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
    expect([...ends.notMerged, ...ends.merged].map((entry) => entry.title)).toEqual(["site-done"]);
    expect(ends.counts).toBe("1 merged");
    // The main-check notices are drawn per project.
    expect(narrowed.projects.map((project) => project.title)).toEqual(["site"]);
  });

  it("keeps every project for all", () => {
    expect(narrowFactoryToProject({ rows, upNext, finished, projects }, null).rows).toHaveLength(4);
  });
});

describe("the chosen project", () => {
  const chips = factoryProjectChips({ rows, upNext, finished, titles });

  it("round-trips through the route's search parameters", () => {
    const query = defaultStringifySearch({ project: keyOf(site) });
    const search = validateFactorySearch(defaultParseSearch(query));
    expect(search).toEqual({ project: keyOf(site) });
    expect(factoryChosenProject(chips, search.project, null)).toBe(keyOf(site));
    const all = validateFactorySearch(
      defaultParseSearch(defaultStringifySearch({ project: "all" })),
    );
    expect(factoryChosenProject(chips, all.project, keyOf(app))).toBeNull();
  });

  it("falls back to the one chosen last, and to all for a project without a chip", () => {
    expect(factoryChosenProject(chips, undefined, keyOf(app))).toBe(keyOf(app));
    expect(factoryChosenProject(chips, "env-1:gone", null)).toBeNull();
    expect(validateFactorySearch({ project: 7 })).toEqual({});
  });

  it("narrows nothing with a single project", () => {
    const single = factoryProjectChips({
      rows: [row("app-running", app)],
      upNext: [],
      finished: [],
      titles,
    });
    expect(factoryChosenProject(single, keyOf(app), null)).toBeNull();
  });
});

describe("FactoryProjectChips", () => {
  const draw = (chips: ReturnType<typeof factoryProjectChips>, chosen: string | null) =>
    renderToStaticMarkup(<FactoryProjectChips chips={chips} chosen={chosen} onChoose={() => {}} />);

  it("draws no row for a single project", () => {
    const single = factoryProjectChips({
      rows: [row("app-running", app)],
      upNext: [{ environmentId, projectId: app, rows: ["queued"] }],
      finished,
      titles: new Map([[keyOf(app), "app"]]),
    }).filter((chip) => chip.key === keyOf(app));
    expect(single).toHaveLength(1);
    expect(draw(single, null)).toBe("");
  });

  it("says which chip is pressed, one number a chip, and marks a project that needs the owner", () => {
    const chips = factoryProjectChips({
      rows: [row("app-blocked", app, true), row("site-running", site)],
      upNext,
      finished,
      titles,
    });
    const html = draw(chips, keyOf(site));
    const buttons = [...html.matchAll(/<button[^>]*>.*?<\/button>/g)].map(([button]) => button);
    expect(buttons).toHaveLength(3);
    expect(buttons.map((button) => /aria-pressed="true"/.test(button))).toEqual([
      false,
      false,
      true,
    ]);
    // All leaves the totals to the summary line; a project chip shows one number, marked in the
    // warning tone when an item there needs the owner.
    expect(buttons.map((button) => [...button.matchAll(/>(\d+)</g)].map(([, n]) => n))).toEqual([
      [],
      ["1"],
      ["1"],
    ]);
    expect(buttons.map((button) => /text-warning-foreground/.test(button))).toEqual([
      false,
      true,
      false,
    ]);
  });
});
