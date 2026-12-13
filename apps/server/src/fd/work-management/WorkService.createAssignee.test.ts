import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import type { WorkItemCreateInput } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";

import type { WorkSourceAdapter } from "./sources/WorkSourceAdapter.ts";
import { fakeAdapter, makeHarness, markdownConfig, owner, projectRow } from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";

const alpha = ProjectId.make("project-alpha");

/** A source signed in as `account-me` (or as nobody, for null), recording each create's input. */
const recording = (me: WorkSourceAdapter["me"] | null = () => Effect.succeed("account-me")) => {
  const markdown = fakeAdapter("markdown");
  const created: Array<WorkItemCreateInput> = [];
  const adapter: WorkSourceAdapter = {
    ...markdown.adapter,
    ...(me === null ? {} : { me }),
    create: (runtime, input, actor) => {
      created.push(input);
      return markdown.adapter.create(runtime, input, actor);
    },
  };
  const harness = makeHarness([adapter]);
  harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
  return { created, harness };
};

const saveSource = Effect.gen(function* () {
  const work = yield* WorkService.WorkService;
  const { sourceId } = yield* work.saveSource(owner, {
    projectId: alpha,
    label: "Tasks",
    config: markdownConfig("tasks"),
  });
  return { work, sourceId };
});

describe("WorkService createItem assignee", () => {
  it.effect("assigns an item created for me to the account the source signs in as", () => {
    const { created, harness } = recording();
    return Effect.gen(function* () {
      const { work, sourceId } = yield* saveSource;
      yield* work.createItem(owner, { sourceId, title: "Mine", assignToMe: true });
      assert.strictEqual(created.length, 1);
      assert.strictEqual(created[0]!.assignee, "account-me");
      assert.notProperty(created[0], "assignToMe");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("passes a person or unassigned through and asks the source nothing else", () => {
    const { created, harness } = recording(() => Effect.die("me is not asked"));
    return Effect.gen(function* () {
      const { work, sourceId } = yield* saveSource;
      yield* work.createItem(owner, { sourceId, title: "Theirs", assignee: "alice" });
      yield* work.createItem(owner, { sourceId, title: "Nobody's", assignee: null });
      yield* work.createItem(owner, { sourceId, title: "Default" });
      assert.deepStrictEqual(
        created.map((input) => input.assignee),
        ["alice", null, undefined],
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("refuses me beside a person and creates nothing", () => {
    const { created, harness } = recording();
    return Effect.gen(function* () {
      const { work, sourceId } = yield* saveSource;
      const error = yield* Effect.flip(
        work.createItem(owner, { sourceId, title: "Both", assignToMe: true, assignee: "alice" }),
      );
      assert.strictEqual(error._tag, "WorkInvalid");
      assert.deepStrictEqual(created, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("refuses me on a source that cannot say who it signs in as", () => {
    const { created, harness } = recording(null);
    return Effect.gen(function* () {
      const { work, sourceId } = yield* saveSource;
      const error = yield* Effect.flip(
        work.createItem(owner, { sourceId, title: "Mine", assignToMe: true }),
      );
      assert.strictEqual(error._tag, "WorkUnsupported");
      assert.deepStrictEqual(created, []);
    }).pipe(Effect.provide(harness.layer));
  });
});
