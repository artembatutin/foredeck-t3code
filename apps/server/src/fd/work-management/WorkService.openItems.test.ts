import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { WorkUnavailable } from "./errors.ts";
import type { WorkSourceAdapter } from "./sources/WorkSourceAdapter.ts";
import { fakeAdapter, makeHarness, markdownConfig, owner, projectRow } from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";

const alpha = ProjectId.make("project-alpha");

/** The adapter, recording whether each list read may spend a host's reserve. */
const recording = (adapter: WorkSourceAdapter, options: { readonly endless?: boolean } = {}) => {
  const reads: Array<{ readonly interactive: boolean; readonly cursor: string | undefined }> = [];
  return {
    reads,
    adapter: {
      ...adapter,
      list: (runtime, query) => {
        reads.push({ interactive: runtime.interactive, cursor: query.cursor });
        const listed = adapter.list(runtime, query);
        return options.endless === true
          ? Effect.map(listed, (page) => ({ ...page, nextCursor: `${reads.length}` }))
          : listed;
      },
    } satisfies WorkSourceAdapter,
  };
};

describe("WorkService openItems", () => {
  it.effect("reads a source's open items once per cache generation, never interactively", () => {
    const markdown = fakeAdapter("markdown");
    const source = recording(markdown.adapter);
    const harness = makeHarness([source.adapter]);
    harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const { sourceId } = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      const open = yield* work.createItem(owner, { sourceId, title: "Open one" });
      const closed = yield* work.createItem(owner, { sourceId, title: "Finished one" });
      yield* work.setStatus(owner, {
        ref: closed.ref,
        status: "done",
        expectedRevision: closed.revision,
      });
      source.reads.length = 0;

      const first = yield* work.openItems(owner, { sourceId });
      assert.deepStrictEqual(
        first.items.map((item) => item.ref.itemId),
        [open.ref.itemId],
      );
      assert.strictEqual(first.more, false);
      // The page opened again within the same generation asks the source nothing.
      assert.deepStrictEqual(yield* work.openItems(owner, { sourceId }), first);
      assert.deepStrictEqual(source.reads, [{ interactive: false, cursor: undefined }]);

      yield* work.sourceChanged(sourceId);
      yield* work.openItems(owner, { sourceId });
      assert.strictEqual(source.reads.length, 2);
      assert.isFalse(source.reads[1]!.interactive);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "lets an item closed behind Work's back leave the counts when it leaves the list",
    () => {
      const markdown = fakeAdapter("markdown");
      const harness = makeHarness([markdown.adapter]);
      harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const { sourceId } = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: markdownConfig("tasks"),
        });
        const item = yield* work.createItem(owner, { sourceId, title: "Open one" });
        assert.strictEqual((yield* work.openItems(owner, { sourceId })).items.length, 1);

        // A merge on disk that no watcher reported: no cache generation moves.
        markdown.edit(item.ref.itemId, { status: "done" });
        yield* TestClock.adjust("1 minute");
        const listed = yield* work.listItems(owner, { sourceId, limit: 50, statuses: ["todo"] });
        assert.deepStrictEqual(listed.items, []);
        assert.deepStrictEqual((yield* work.openItems(owner, { sourceId })).items, []);
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("stops at the list's own page budget and says there are more", () => {
    const markdown = fakeAdapter("markdown");
    const source = recording(markdown.adapter, { endless: true });
    const harness = makeHarness([source.adapter]);
    harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const { sourceId } = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      yield* work.createItem(owner, { sourceId, title: "Open one" });
      source.reads.length = 0;

      const open = yield* work.openItems(owner, { sourceId });
      assert.strictEqual(open.more, true);
      assert.strictEqual(open.items.length, 1);
      assert.strictEqual(source.reads.length, 5);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("marks the items assigned to someone other than the source's signed-in person", () => {
    const markdown = fakeAdapter("markdown");
    // Each item's title names its assignee, so the source answers them the way a tracker would.
    const adapter: WorkSourceAdapter = {
      ...markdown.adapter,
      me: () => Effect.succeed("me"),
      list: (runtime, query) =>
        Effect.map(markdown.adapter.list(runtime, query), (page) => ({
          ...page,
          items: page.items.map((item) => ({
            ...item,
            assignee: item.title === "nobody" ? null : { id: item.title, label: item.title },
          })),
        })),
    };
    const harness = makeHarness([adapter]);
    harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const { sourceId } = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      for (const title of ["me", "alice", "nobody"])
        yield* work.createItem(owner, { sourceId, title });
      const byTitle = new Map(
        (yield* work.listItems(owner, { sourceId, limit: 50 })).items.map((item) => [
          item.title,
          item,
        ]),
      );
      assert.strictEqual(byTitle.get("alice")?.assignedToOther, true);
      assert.isUndefined(byTitle.get("me")?.assignedToOther);
      assert.isUndefined(byTitle.get("nobody")?.assignedToOther);

      const open = yield* work.openItems(owner, { sourceId });
      assert.deepStrictEqual(
        open.items.filter((item) => item.assignedToOther === true).map((item) => item.ref.itemId),
        [byTitle.get("alice")!.ref.itemId],
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("leaves items unmarked when the source cannot say who it signs in as", () => {
    const markdown = fakeAdapter("markdown");
    const adapter: WorkSourceAdapter = {
      ...markdown.adapter,
      me: () => Effect.fail(new WorkUnavailable({ detail: "offline" })),
      list: (runtime, query) =>
        Effect.map(markdown.adapter.list(runtime, query), (page) => ({
          ...page,
          items: page.items.map((item) => ({ ...item, assignee: { id: "alice", label: "Alice" } })),
        })),
    };
    const harness = makeHarness([adapter]);
    harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const { sourceId } = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "Tasks",
        config: markdownConfig("tasks"),
      });
      yield* work.createItem(owner, { sourceId, title: "Open one" });
      const open = yield* work.openItems(owner, { sourceId });
      assert.strictEqual(open.items.length, 1);
      assert.isUndefined(open.items[0]!.assignedToOther);
    }).pipe(Effect.provide(harness.layer));
  });
});
