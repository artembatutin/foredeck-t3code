import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { WorkUnavailable } from "./errors.ts";

import { fakeAdapter, makeHarness, markdownConfig, owner, projectRow } from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";

const alpha = ProjectId.make("project-alpha");

describe("WorkService workflow", () => {
  it.effect("answers a source's statuses, cached until the source changes", () => {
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
      const first = yield* work.workflow(owner, { sourceId });
      assert.deepStrictEqual(
        first.statuses.map((status) => status.id),
        ["todo", "in_progress", "done", "cancelled"],
      );
      assert.deepStrictEqual(yield* work.workflow(owner, { sourceId }), first);
      // Never read with the reserve a person's own read may spend.
      assert.deepStrictEqual(
        markdown.calls.filter((call) => call.startsWith("workflow")),
        ["workflow"],
      );

      yield* work.sourceChanged(sourceId);
      yield* work.workflow(owner, { sourceId });
      assert.strictEqual(markdown.count("workflow"), 2);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("carries the source's own priorities in their order, and a board without them", () => {
    const jira = fakeAdapter("jira");
    const scheme = [
      { id: "1", name: "Blocker", level: "high" as const },
      { id: "2", name: "Normal", level: "medium" as const },
    ];
    let failing = false;
    const adapter = {
      ...jira.adapter,
      priorities: () =>
        failing
          ? Effect.fail(new WorkUnavailable({ detail: "Jira is down." }))
          : Effect.succeed(scheme),
    };
    const harness = makeHarness([adapter]);
    harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
    return Effect.gen(function* () {
      const work = yield* WorkService.WorkService;
      const { sourceId } = yield* work.saveSource(owner, {
        projectId: alpha,
        label: "PROJ",
        config: {
          kind: "jira",
          siteUrl: "https://acme.atlassian.net",
          projectKey: "PROJ",
          email: "me@acme.test",
        },
        apiToken: "token",
      });
      assert.deepStrictEqual((yield* work.workflow(owner, { sourceId })).priorities, scheme);

      failing = true;
      yield* work.sourceChanged(sourceId);
      const without = yield* work.workflow(owner, { sourceId });
      assert.isAbove(without.statuses.length, 0);
      assert.isFalse("priorities" in without);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("refuses a native priority where the source has no scheme, or beside a level", () => {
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
      const item = yield* work.createItem(owner, { sourceId, title: "Task" });
      const refused = yield* Effect.flip(
        work.updateItem(owner, { ref: item.ref, nativePriority: "3" }),
      );
      assert.strictEqual(refused._tag, "WorkUnsupported");
      const create = yield* Effect.flip(
        work.createItem(owner, { sourceId, title: "Other", nativePriority: "3" }),
      );
      assert.strictEqual(create._tag, "WorkUnsupported");
      assert.strictEqual(markdown.count("update"), 0);
    }).pipe(Effect.provide(harness.layer));
  });
});
