import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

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
});
