import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WorkVersion } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";

import type { WorkSourceAdapter } from "./sources/WorkSourceAdapter.ts";
import {
  fakeAdapter,
  jiraConfig,
  makeHarness,
  owner,
  projectRow,
  reader,
} from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";

const alpha = ProjectId.make("project-alpha");

/** A Jira fake whose project keeps versions, recording what each call was asked. */
const versionedJira = () => {
  const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
  const versions: Array<WorkVersion> = [
    { id: "1", name: "1.4", releaseDate: null, released: false, archived: false },
  ];
  const patches: Array<unknown> = [];
  const adapter: WorkSourceAdapter = {
    ...jira.adapter,
    capabilities: {
      ...jira.adapter.capabilities,
      fields: [...jira.adapter.capabilities.fields, "fixVersions"],
    },
    versions: () => Effect.sync(() => [...versions]),
    createVersion: (_runtime, input) =>
      Effect.sync(() => {
        const created: WorkVersion = {
          id: String(versions.length + 1),
          name: input.name,
          releaseDate: input.releaseDate ?? null,
          released: false,
          archived: false,
        };
        versions.push(created);
        return created;
      }),
    update: (runtime, patch, actor) => {
      patches.push(patch.fixVersions);
      return jira.adapter.update(runtime, patch, actor);
    },
  };
  return { adapter, versions, patches };
};

const harnessWith = (adapters: ReadonlyArray<WorkSourceAdapter>) => {
  const harness = makeHarness(adapters);
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  return harness;
};

describe("WorkService fix versions", () => {
  it.effect("creates a version in the source's project and adds it to an item by name", () => {
    const jira = versionedJira();
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "PROJ",
        config: jiraConfig("PROJ"),
        apiToken: "token",
      });
      const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Fix login" });
      const created = yield* work.createVersion(owner, {
        sourceId: source.sourceId,
        name: " 2.0 ",
        releaseDate: "2027-01-15",
      });
      assert.deepStrictEqual(created, {
        id: "2",
        name: "2.0",
        releaseDate: "2027-01-15",
        released: false,
        archived: false,
      });
      const listed = yield* work.versions(reader, { sourceId: source.sourceId });
      assert.deepStrictEqual(
        listed.versions.map((version) => version.name),
        ["1.4", "2.0"],
      );
      yield* work.updateItem(owner, { ref: item.ref, fixVersions: { add: ["2.0"], remove: [] } });
      assert.deepStrictEqual(jira.patches, [{ add: ["2.0"], remove: [] }]);
    }).pipe(Effect.provide(harnessWith([jira.adapter]).layer));
  });

  it.effect("lets a reader list versions but not create one", () => {
    const jira = versionedJira();
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "PROJ",
        config: jiraConfig("PROJ"),
        apiToken: "token",
      });
      const denied = yield* Effect.flip(
        work.createVersion(reader, { sourceId: source.sourceId, name: "2.0" }),
      );
      assert.strictEqual(denied._tag, "WorkPermissionDenied");
      assert.strictEqual(jira.versions.length, 1);
    }).pipe(Effect.provide(harnessWith([jira.adapter]).layer));
  });

  it.effect("refuses versions on a source that has none, before any write", () => {
    const github = fakeAdapter("github");
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const source = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Issues",
        config: { kind: "github", host: "github.com", owner: "acme", name: "app" },
      });
      const item = yield* work.createItem(owner, { sourceId: source.sourceId, title: "Issue" });
      const refused = yield* Effect.flip(
        work.updateItem(owner, { ref: item.ref, fixVersions: { add: ["1.0"], remove: [] } }),
      );
      assert.strictEqual(refused._tag, "WorkUnsupported");
      assert.strictEqual(github.count("update"), 0);
      const read = yield* Effect.flip(work.versions(owner, { sourceId: source.sourceId }));
      assert.strictEqual(read._tag, "WorkUnsupported");
      const create = yield* Effect.flip(
        work.createVersion(owner, { sourceId: source.sourceId, name: "1.0" }),
      );
      assert.strictEqual(create._tag, "WorkUnsupported");
    }).pipe(Effect.provide(harnessWith([github.adapter]).layer));
  });

  it.effect("lists a Jira source's creatable types to a reader and refuses them elsewhere", () => {
    const jira = fakeAdapter("jira", { mintId: (n) => `PROJ-${n}` });
    const typed: WorkSourceAdapter = {
      ...jira.adapter,
      creatableTypes: () => Effect.succeed({ types: ["Story", "Bug"], defaultType: "Story" }),
    };
    const github = fakeAdapter("github");
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const tracked = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "PROJ",
        config: jiraConfig("PROJ"),
        apiToken: "token",
      });
      const issues = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Issues",
        config: { kind: "github", host: "github.com", owner: "acme", name: "app" },
      });
      const listed = yield* work.creatableTypes(reader, { sourceId: tracked.sourceId });
      assert.deepStrictEqual(listed, { types: ["Story", "Bug"], defaultType: "Story" });
      const refused = yield* Effect.flip(work.creatableTypes(owner, { sourceId: issues.sourceId }));
      assert.strictEqual(refused._tag, "WorkUnsupported");
    }).pipe(Effect.provide(harnessWith([typed, github.adapter]).layer));
  });
});
