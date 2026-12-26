import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkSourceConfig,
  workSourceBoardColumns,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";

import { fakeAdapter, makeHarness, markdownConfig, owner, projectRow } from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";

const alpha = ProjectId.make("project-alpha");

describe("WorkService saveSource board columns", () => {
  it.effect(
    "stores the columns chosen, keeps them on a save without the key, clears on null",
    () => {
      const harness = makeHarness([fakeAdapter("markdown").adapter]);
      harness.projects.set(alpha, projectRow(alpha, "/projects/alpha"));
      return Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const config = markdownConfig("tasks") as Extract<WorkSourceConfig, { kind: "markdown" }>;
        const created = yield* work.saveSource(owner, { projectId: alpha, label: "Tasks", config });
        assert.isNull(workSourceBoardColumns(created.config));
        const save = (next: Extract<WorkSourceConfig, { kind: "markdown" }>) =>
          work.saveSource(owner, {
            sourceId: created.sourceId,
            projectId: alpha,
            label: "Tasks",
            config: next,
          });
        const chosen = yield* save({ ...config, boardColumns: ["todo", "done"] });
        assert.deepStrictEqual(workSourceBoardColumns(chosen.config), ["todo", "done"]);
        const older = yield* save(config);
        assert.deepStrictEqual(workSourceBoardColumns(older.config), ["todo", "done"]);
        const listed = yield* work.listSources(owner, {
          projectId: alpha,
          includeDisconnected: false,
        });
        assert.deepStrictEqual(workSourceBoardColumns(listed.sources[0]!.config), ["todo", "done"]);
        const all = yield* save({ ...config, boardColumns: null });
        assert.isNull(workSourceBoardColumns(all.config));
      }).pipe(Effect.provide(harness.layer));
    },
  );
});
