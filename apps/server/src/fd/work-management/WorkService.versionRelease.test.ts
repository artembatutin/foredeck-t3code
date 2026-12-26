import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WorkVersion } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";

import type { WorkSourceAdapter } from "./sources/WorkSourceAdapter.ts";
import {
  fakeAdapter,
  jiraConfig,
  makeHarness,
  markdownConfig,
  owner,
  projectRow,
  reader,
} from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";

const alpha = ProjectId.make("project-alpha");

/** A Jira fake whose project keeps versions, recording each version change it is sent. */
const versionedJira = () => {
  const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
  const versions: Array<WorkVersion> = [
    { id: "1", name: "1.3", releaseDate: "2026-11-01", released: true, archived: false },
    { id: "2", name: "1.4", releaseDate: null, released: false, archived: false },
    { id: "3", name: "1.5", releaseDate: null, released: false, archived: false },
  ];
  const changes: Array<{ versionId: string; patch: unknown }> = [];
  const adapter: WorkSourceAdapter = {
    ...jira.adapter,
    capabilities: {
      ...jira.adapter.capabilities,
      fields: [...jira.adapter.capabilities.fields, "fixVersions"],
      filters: ["assignee", "type", "status", "version"],
    },
    versions: () => Effect.sync(() => [...versions]),
    updateVersion: (_runtime, versionId, patch) =>
      Effect.sync(() => {
        changes.push({ versionId, patch });
        return {
          ...versions.find((version) => version.id === versionId)!,
          ...patch,
        } as WorkVersion;
      }),
    versionProgress: () => Effect.succeed({ total: 5, open: 2 }),
  };
  return { jira, adapter, changes };
};

const harnessWith = (adapters: ReadonlyArray<WorkSourceAdapter>) => {
  const harness = makeHarness(adapters);
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  return harness;
};

const saveJira = Effect.gen(function* () {
  const work = yield* WorkService.WorkService;
  return yield* work.saveSource(owner, {
    projectId: alpha,
    label: "PROJ",
    config: jiraConfig("PROJ"),
    apiToken: "token",
  });
});

describe("WorkService version release", () => {
  it.effect("releases a version moving its open items, and unreleases it", () => {
    const jira = versionedJira();
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const { sourceId } = yield* saveJira;
      yield* work.updateVersion(owner, {
        sourceId,
        versionId: "2",
        released: true,
        releaseDate: "2026-12-10",
        moveOpenTo: "3",
      });
      yield* work.updateVersion(owner, { sourceId, versionId: "2", released: false });
      yield* work.updateVersion(owner, {
        sourceId,
        versionId: "2",
        name: " 1.4.1 ",
        releaseDate: null,
      });
      assert.deepStrictEqual(
        jira.changes.map(({ versionId, patch }) => [
          versionId,
          Object.fromEntries(
            Object.entries(patch as Record<string, unknown>).filter(([, v]) => v !== undefined),
          ),
        ]),
        [
          ["2", { released: true, releaseDate: "2026-12-10", moveOpenTo: "3" }],
          ["2", { released: false }],
          ["2", { name: "1.4.1", releaseDate: null }],
        ],
      );
    }).pipe(Effect.provide(harnessWith([jira.adapter]).layer));
  });

  it.effect("moves open items only on release, and only to another unreleased version", () => {
    const jira = versionedJira();
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const { sourceId } = yield* saveJira;
      const refusals = yield* Effect.forEach(
        [
          { versionId: "2", moveOpenTo: "3" },
          { versionId: "2", released: true, moveOpenTo: "1" },
          { versionId: "2", released: true, moveOpenTo: "2" },
          { versionId: "2", released: true, moveOpenTo: "9" },
        ],
        (input) => Effect.flip(work.updateVersion(owner, { sourceId, ...input })),
      );
      assert.deepStrictEqual(
        refusals.map((error) => error._tag),
        ["WorkInvalid", "WorkInvalid", "WorkInvalid", "WorkInvalid"],
      );
      assert.deepStrictEqual(jira.changes, []);
    }).pipe(Effect.provide(harnessWith([jira.adapter]).layer));
  });

  it.effect("lets a reader read a version's progress but not release it", () => {
    const jira = versionedJira();
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const { sourceId } = yield* saveJira;
      assert.deepStrictEqual(yield* work.versionProgress(reader, { sourceId, versionId: "2" }), {
        total: 5,
        open: 2,
      });
      const denied = yield* Effect.flip(
        work.updateVersion(reader, { sourceId, versionId: "2", released: true }),
      );
      assert.strictEqual(denied._tag, "WorkPermissionDenied");
      assert.deepStrictEqual(jira.changes, []);
    }).pipe(Effect.provide(harnessWith([jira.adapter]).layer));
  });

  it.effect("lists by fix version on Jira and refuses it on a Markdown source", () => {
    const jira = versionedJira();
    const markdown = fakeAdapter("markdown");
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const { sourceId } = yield* saveJira;
      const tasks = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const refused = yield* Effect.flip(
        work.listItems(owner, { sourceId: tasks.sourceId, limit: 50, fixVersions: ["1.4"] }),
      );
      assert.strictEqual(refused._tag, "WorkUnsupported");
      assert.include(refused.message, "fix version");
      assert.strictEqual(markdown.count("list"), 0);
      yield* work.listItems(owner, { sourceId, limit: 50, fixVersions: ["1.4"] });
      assert.strictEqual(jira.jira.count("list"), 1);
    }).pipe(Effect.scoped, Effect.provide(harnessWith([jira.adapter, markdown.adapter]).layer));
  });

  it.effect("refuses version changes on a source that has none", () => {
    const github = fakeAdapter("github");
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Issues",
        config: { kind: "github", host: "github.com", owner: "acme", name: "app" },
      });
      const update = yield* Effect.flip(
        work.updateVersion(owner, { sourceId: source.sourceId, versionId: "1", released: true }),
      );
      const progress = yield* Effect.flip(
        work.versionProgress(owner, { sourceId: source.sourceId, versionId: "1" }),
      );
      assert.deepStrictEqual([update._tag, progress._tag], ["WorkUnsupported", "WorkUnsupported"]);
    }).pipe(Effect.provide(harnessWith([github.adapter]).layer));
  });
});
