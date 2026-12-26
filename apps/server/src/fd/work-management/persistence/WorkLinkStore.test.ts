import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as WorkLinkStore from "./WorkLinkStore.ts";
import * as WorkMigrations from "./WorkMigrations.ts";
import * as WorkSourceStore from "./WorkSourceStore.ts";

const persistence = Layer.mergeAll(WorkSourceStore.layer, WorkLinkStore.layer).pipe(
  Layer.provide(WorkMigrations.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(NodeServices.layer),
);

const alpha = ProjectId.make("project-alpha");
const beta = ProjectId.make("project-beta");
const tasksId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const issuesId = WorkSourceId.make("0b1c2d3e-4f50-4617-8899-aabbccddeeff");
const unknownId = WorkSourceId.make("9f8e7d6c-5b4a-4392-8171-605f4e3d2c1b");
const itemA = WorkItemId.make("fd-aaaaaa");
const itemB = WorkItemId.make("fd-bbbbbb");
const issue7 = WorkItemId.make("7");
const thread1 = ThreadId.make("thread-1");
const thread2 = ThreadId.make("thread-2");
const thread3 = ThreadId.make("thread-3");

const snapshot = (key: string) => ({
  key,
  title: `Item ${key}`,
  status: "todo" as const,
  url: null,
  revision: "r1",
  autoStarted: false,
});

/** Two sources in different projects, so project-scoped listing has something to exclude. */
const seedSources = Effect.gen(function* () {
  const store = yield* WorkSourceStore.WorkSourceStore;
  yield* store.insertOrRevive({
    sourceId: tasksId,
    projectId: alpha,
    kind: "markdown",
    identity: "work/tasks",
    label: "Tasks",
    config: { kind: "markdown", directory: "work/tasks", autoStart: true },
    secretName: null,
  });
  yield* store.insertOrRevive({
    sourceId: issuesId,
    projectId: beta,
    kind: "github",
    identity: "github.com/acme/app",
    label: "Issues",
    config: { kind: "github", host: "github.com", owner: "acme", name: "app" },
    secretName: "token-a",
  });
});

describe("WorkLinkStore", () => {
  it.effect("links once per key and returns the stored link on a repeat", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      const input = {
        sourceId: tasksId,
        itemId: itemA,
        threadId: thread1,
        source: "started" as const,
        snapshot: { ...snapshot("fd-aaaaaa"), mode: "implement" as const, autoStarted: true },
      };

      const first = yield* links.link(input);
      assert.isTrue(first.inserted);
      assert.deepStrictEqual(first.link, {
        sourceId: tasksId,
        itemId: itemA,
        threadId: thread1,
        source: "started",
        origin: null,
        snapshot: input.snapshot,
        run: null,
        linkedAt: first.link.linkedAt,
      });

      yield* TestClock.adjust("1 minute");
      const repeat = yield* links.link({
        ...input,
        source: "manual",
        snapshot: snapshot("changed"),
      });
      assert.isFalse(repeat.inserted);
      assert.deepStrictEqual(repeat.link, first.link);
      assert.deepStrictEqual(yield* links.listByThread(thread1), [first.link]);
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("keeps a Factory origin through every list and a repeated link", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      const input = {
        sourceId: tasksId,
        itemId: itemA,
        threadId: thread1,
        source: "started" as const,
        snapshot: snapshot("fd-aaaaaa"),
      };
      const { link: factory } = yield* links.link({ ...input, origin: "factory" });
      assert.strictEqual(factory.origin, "factory");
      yield* TestClock.adjust("1 minute");
      const { link: plain } = yield* links.link({ ...input, itemId: itemB, source: "manual" });
      assert.isNull(plain.origin);

      // A repeat without an origin returns the stored link, origin and all.
      const repeat = yield* links.link(input);
      assert.isFalse(repeat.inserted);
      assert.strictEqual(repeat.link.origin, "factory");

      const origins = (rows: ReadonlyArray<WorkLinkStore.StoredWorkLink>) =>
        rows.map((row) => `${row.itemId}:${row.origin ?? "none"}`);
      const both = [`${itemB}:none`, `${itemA}:factory`];
      assert.deepStrictEqual(origins(yield* links.listByThread(thread1)), both);
      assert.deepStrictEqual(origins(yield* links.listByItem(tasksId, itemA)), [
        `${itemA}:factory`,
      ]);
      assert.deepStrictEqual(origins(yield* links.listByProject(alpha)), both);
      assert.deepStrictEqual(origins((yield* links.listAll(10)).links), both);
      assert.deepStrictEqual(yield* links.listByItem(tasksId, itemA), [factory]);
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("reads an origin written by a newer build as absent", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      const { link } = yield* links.link({
        sourceId: tasksId,
        itemId: itemA,
        threadId: thread1,
        source: "started",
        origin: "factory",
        snapshot: snapshot("fd-aaaaaa"),
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE fd_work_thread_links SET origin = 'someday'`;
      assert.deepStrictEqual(yield* links.listByThread(thread1), [{ ...link, origin: null }]);
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("refuses a link for a source that does not exist", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      const error = yield* links
        .link({
          sourceId: unknownId,
          itemId: itemA,
          threadId: thread1,
          source: "agent",
          snapshot: snapshot("fd-aaaaaa"),
        })
        .pipe(Effect.flip);
      assert.strictEqual(error._tag, "WorkStoreError");
      assert.strictEqual(error.operation, "link");
      assert.deepStrictEqual(yield* links.listByThread(thread1), []);
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("lists by thread, item and project, newest first", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      const { link: a1 } = yield* links.link({
        sourceId: tasksId,
        itemId: itemA,
        threadId: thread1,
        source: "started",
        snapshot: snapshot("fd-aaaaaa"),
      });
      yield* TestClock.adjust("1 minute");
      const { link: b1 } = yield* links.link({
        sourceId: tasksId,
        itemId: itemB,
        threadId: thread1,
        source: "manual",
        snapshot: snapshot("fd-bbbbbb"),
      });
      yield* TestClock.adjust("1 minute");
      const { link: a2 } = yield* links.link({
        sourceId: tasksId,
        itemId: itemA,
        threadId: thread2,
        source: "agent",
        snapshot: snapshot("fd-aaaaaa"),
      });
      yield* TestClock.adjust("1 minute");
      const { link: i7 } = yield* links.link({
        sourceId: issuesId,
        itemId: issue7,
        threadId: thread3,
        source: "started",
        snapshot: snapshot("#7"),
      });

      assert.deepStrictEqual(yield* links.listByThread(thread1), [b1, a1]);
      assert.deepStrictEqual(yield* links.listByThread(thread3), [i7]);
      assert.deepStrictEqual(yield* links.listByItem(tasksId, itemA), [a2, a1]);
      assert.deepStrictEqual(yield* links.listByItem(issuesId, itemA), []);
      assert.deepStrictEqual(yield* links.listByProject(alpha), [a2, b1, a1]);
      assert.deepStrictEqual(yield* links.listByProject(beta), [i7]);

      assert.deepStrictEqual(yield* links.listAll(10), {
        links: [i7, a2, b1, a1],
        truncated: false,
      });
      assert.deepStrictEqual(yield* links.listAll(4), {
        links: [i7, a2, b1, a1],
        truncated: false,
      });
      assert.deepStrictEqual(yield* links.listAll(2), { links: [i7, a2], truncated: true });
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("unlinks one key, a whole thread, or a whole source", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      const base = { sourceId: tasksId, source: "manual" as const };
      yield* links.link({ ...base, itemId: itemA, threadId: thread1, snapshot: snapshot("a") });
      yield* links.link({ ...base, itemId: itemB, threadId: thread1, snapshot: snapshot("b") });
      yield* links.link({ ...base, itemId: itemA, threadId: thread2, snapshot: snapshot("a") });
      const issueLink = {
        sourceId: issuesId,
        itemId: issue7,
        threadId: thread1,
        source: "started" as const,
        snapshot: snapshot("#7"),
      };
      yield* links.link(issueLink);

      assert.isTrue(yield* links.unlink(tasksId, itemA, thread1));
      assert.isFalse(yield* links.unlink(tasksId, itemA, thread1));
      assert.lengthOf(yield* links.listByThread(thread1), 2);

      // The thread's links across both sources go; thread2's stay.
      assert.strictEqual(yield* links.unlinkThread(thread1), 2);
      assert.strictEqual(yield* links.unlinkThread(thread1), 0);
      assert.deepStrictEqual(yield* links.listByThread(thread1), []);
      assert.lengthOf(yield* links.listByThread(thread2), 1);

      const { link: relinked } = yield* links.link(issueLink);
      assert.strictEqual(yield* links.deleteBySource(tasksId), 1);
      assert.strictEqual(yield* links.deleteBySource(tasksId), 0);
      assert.deepStrictEqual(yield* links.listAll(10), { links: [relinked], truncated: false });
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("hides a settled thread's links until restored, and deletes them for good", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      const { link } = yield* links.link({
        sourceId: issuesId,
        itemId: issue7,
        threadId: thread1,
        source: "started",
        origin: "factory",
        snapshot: snapshot("#7"),
      });
      const run = { status: "completed", at: "2026-10-21T10:00:00.000Z" };
      yield* links.updateRun(issuesId, issue7, thread1, run);
      const result = { claimedAt: run.at, postedAt: run.at };
      yield* links.updateRunResult(issuesId, issue7, thread1, result);
      const stored = { ...link, run: { ...run, result } };
      const everyList = Effect.all([
        links.listByThread(thread1),
        links.listByItem(issuesId, issue7),
        links.listByProject(beta),
        Effect.map(links.listAll(10), ({ links }) => links),
      ]);
      assert.deepStrictEqual(yield* everyList, [[stored], [stored], [stored], [stored]]);

      // A link made after the settle time is not the settlement's to hide.
      assert.strictEqual(
        yield* links.unlinkThread(thread1, { linkedUpTo: "1969-12-31T00:00:00.000Z" }),
        0,
      );
      assert.strictEqual(yield* links.unlinkThread(thread1, { linkedUpTo: link.linkedAt }), 1);
      assert.strictEqual(yield* links.unlinkThread(thread1, { linkedUpTo: link.linkedAt }), 0);
      assert.deepStrictEqual(yield* everyList, [[], [], [], []]);

      yield* TestClock.adjust("1 minute");
      assert.strictEqual(yield* links.restoreThread(thread1), 1);
      assert.strictEqual(yield* links.restoreThread(thread1), 0);
      assert.deepStrictEqual(yield* everyList, [[stored], [stored], [stored], [stored]]);

      // One link settled by the sweep, the same way.
      assert.isTrue(yield* links.settle(issuesId, issue7, thread1));
      assert.isFalse(yield* links.settle(issuesId, issue7, thread1));
      assert.deepStrictEqual(yield* everyList, [[], [], [], []]);
      yield* links.restoreThread(thread1);
      assert.deepStrictEqual(yield* everyList, [[stored], [stored], [stored], [stored]]);

      // A deleted thread takes its settled links with it.
      yield* links.unlinkThread(thread1, { linkedUpTo: link.linkedAt });
      assert.strictEqual(yield* links.unlinkThread(thread1), 1);
      assert.strictEqual(yield* links.restoreThread(thread1), 0);
      assert.deepStrictEqual(yield* everyList, [[], [], [], []]);
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("relinks a settled key as a live link made now, and deletes settled keys", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      const input = {
        sourceId: tasksId,
        itemId: itemA,
        threadId: thread1,
        source: "manual" as const,
        snapshot: snapshot("a"),
      };
      const { link } = yield* links.link(input);
      yield* links.unlinkThread(thread1, { linkedUpTo: link.linkedAt });

      yield* TestClock.adjust("1 minute");
      const relinked = yield* links.link(input);
      assert.isFalse(relinked.inserted);
      assert.isAbove(Date.parse(relinked.link.linkedAt), Date.parse(link.linkedAt));
      assert.deepStrictEqual(relinked.link, { ...link, linkedAt: relinked.link.linkedAt });
      assert.deepStrictEqual(yield* links.listByThread(thread1), [relinked.link]);
      // Linked after the settlement, so a later restore or settle at that time leaves it.
      assert.strictEqual(yield* links.unlinkThread(thread1, { linkedUpTo: link.linkedAt }), 0);

      yield* links.unlinkThread(thread1, { linkedUpTo: relinked.link.linkedAt });
      assert.isTrue(yield* links.unlink(tasksId, itemA, thread1));
      assert.strictEqual(yield* links.restoreThread(thread1), 0);

      yield* links.link(input);
      yield* links.unlinkThread(thread1, { linkedUpTo: "9999-01-01T00:00:00.000Z" });
      assert.strictEqual(yield* links.deleteBySource(tasksId), 1);
      assert.strictEqual(yield* links.restoreThread(thread1), 0);
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("round-trips snapshot and run updates", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      const { link } = yield* links.link({
        sourceId: tasksId,
        itemId: itemA,
        threadId: thread1,
        source: "started",
        snapshot: snapshot("fd-aaaaaa"),
      });

      const moved = {
        ...snapshot("fd-aaaaaa"),
        status: "in_progress" as const,
        url: "https://example.test/fd-aaaaaa",
        revision: "r2",
        mode: "plan" as const,
        autoStarted: true,
      };
      yield* links.updateSnapshot(tasksId, itemA, thread1, moved);
      const run = { status: "failed", at: "2026-10-21T10:00:00.000Z" };
      yield* links.updateRun(tasksId, itemA, thread1, run);
      assert.deepStrictEqual(yield* links.listByItem(tasksId, itemA), [
        { ...link, snapshot: moved, run },
      ]);

      // The result record is written in place and outlives the next run's outcome.
      const result = {
        claimedAt: "2026-10-21T10:00:01.000Z",
        postedAt: "2026-10-21T10:00:02.000Z",
        pullRequestNumber: 7,
      };
      yield* links.updateRunResult(tasksId, itemA, thread1, result);
      const later = { status: "completed", at: "2026-10-21T11:00:00.000Z" };
      yield* links.updateRun(tasksId, itemA, thread1, later);
      assert.deepStrictEqual(yield* links.listByItem(tasksId, itemA), [
        { ...link, snapshot: moved, run: { ...later, result } },
      ]);

      yield* links.updateRun(tasksId, itemA, thread1, null);
      assert.deepStrictEqual(yield* links.listByItem(tasksId, itemA), [
        { ...link, snapshot: moved, run: null },
      ]);
      // A link with no run has nowhere to keep a result.
      yield* links.updateRunResult(tasksId, itemA, thread1, result);
      assert.isNull((yield* links.listByItem(tasksId, itemA))[0]?.run);

      // An unknown key changes nothing.
      yield* links.updateRun(tasksId, itemB, thread1, run);
      assert.deepStrictEqual(yield* links.listByThread(thread1), [
        { ...link, snapshot: moved, run: null },
      ]);
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("keeps the scope baseline through a display refresh and a rebuilt store", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      const baselined = { ...snapshot("fd-aaaaaa"), scopeFingerprint: "scope-at-link" };
      const { link } = yield* links.link({
        sourceId: tasksId,
        itemId: itemA,
        threadId: thread1,
        source: "started",
        snapshot: baselined,
      });
      assert.deepStrictEqual(link.snapshot, baselined);

      yield* links.updateSnapshotDisplay(tasksId, itemA, thread1, {
        key: "fd-aaaaaa",
        title: "Renamed",
        status: "done",
        url: "https://example.test/fd-aaaaaa",
      });

      // A store built anew over the same database reads what the old one wrote.
      const rebuilt = yield* Effect.provide(WorkLinkStore.WorkLinkStore, WorkLinkStore.layer);
      const [read] = yield* rebuilt.listByThread(thread1);
      assert.deepStrictEqual(read?.snapshot, {
        ...baselined,
        title: "Renamed",
        status: "done",
        url: "https://example.test/fd-aaaaaa",
      });
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("reads a row stored before baselines existed, and writes none into it", () =>
    Effect.gen(function* () {
      yield* seedSources;
      const links = yield* WorkLinkStore.WorkLinkStore;
      yield* links.link({
        sourceId: tasksId,
        itemId: itemA,
        threadId: thread1,
        source: "started",
        snapshot: snapshot("fd-aaaaaa"),
      });
      yield* links.updateSnapshotDisplay(tasksId, itemA, thread1, {
        key: "fd-aaaaaa",
        title: "Renamed",
        status: "todo",
        url: null,
      });
      const [read] = yield* links.listByThread(thread1);
      assert.notProperty(read?.snapshot, "scopeFingerprint");
      assert.strictEqual(read?.snapshot.title, "Renamed");
    }).pipe(Effect.provide(persistence)),
  );
});
