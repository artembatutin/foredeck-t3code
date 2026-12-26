import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkMarkdownStatus,
  type WorkSourceConfig,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as MarkdownSource from "./sources/markdown/MarkdownSource.ts";
import { makeHarness, owner, projectRow } from "./testkit/fakes.ts";
import * as WorkService from "./WorkService.ts";

const alpha = ProjectId.make("project-alpha");

const BUILT_IN: ReadonlyArray<WorkMarkdownStatus> = [
  { id: "todo", name: "To do", status: "todo" },
  { id: "in_progress", name: "In progress", status: "in_progress" },
  { id: "done", name: "Done", status: "done" },
  { id: "cancelled", name: "Cancelled", status: "cancelled" },
];
const IN_REVIEW: WorkMarkdownStatus = { id: "in_review", name: "In review", status: "in_progress" };
const WITH_REVIEW: ReadonlyArray<WorkMarkdownStatus> = [
  BUILT_IN[0]!,
  BUILT_IN[1]!,
  IN_REVIEW,
  BUILT_IN[2]!,
  BUILT_IN[3]!,
];

const plainConfig: WorkSourceConfig = { kind: "markdown", directory: "work", autoStart: true };
const reviewConfig: WorkSourceConfig = { ...plainConfig, statuses: WITH_REVIEW };

/** The Work service over the real Markdown source, in a temp project. */
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "work-service-statuses-" });
  const adapter = yield* MarkdownSource.make;
  const harness = makeHarness([adapter]);
  harness.projects.set(alpha, projectRow(alpha, root));
  const writeTask = (itemId: string, status: string) =>
    fs.writeFileString(
      path.join(root, "work", `${itemId}.md`),
      `---\nid: ${itemId}\ntitle: Task ${itemId}\nstatus: ${status}\n---\n`,
    );
  const readTask = (itemId: string) => fs.readFileString(path.join(root, "work", `${itemId}.md`));
  return { harness, writeTask, readTask };
});

describe("WorkService with a Markdown source's own statuses", () => {
  it.effect("refuses a save that drops a status three files carry, saying how many", () =>
    Effect.gen(function* () {
      const { harness, writeTask } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const saved = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: reviewConfig,
        });
        assert.deepStrictEqual(
          (yield* work.workflow(owner, { sourceId: saved.sourceId })).statuses.map(
            (status) => status.id,
          ),
          ["todo", "in_progress", "in_review", "done", "cancelled"],
        );
        assert.isTrue(saved.capabilities.transitions);
        for (const itemId of ["fd-aaaaaa", "fd-bbbbbb", "fd-cccccc"]) {
          yield* writeTask(itemId, "in_review");
        }

        const refused = yield* Effect.flip(
          work.saveSource(owner, {
            sourceId: saved.sourceId,
            expectedVersion: saved.version,
            projectId: alpha,
            label: "Tasks",
            config: { ...plainConfig, statuses: BUILT_IN },
          }),
        );
        assert.strictEqual(refused._tag, "WorkConflict");
        assert.include(refused.message, "3 task files still have In review");

        // A client built before the setting sends no key: the stored statuses stay.
        const kept = yield* work.saveSource(owner, {
          sourceId: saved.sourceId,
          expectedVersion: saved.version,
          projectId: alpha,
          label: "Tasks",
          config: plainConfig,
        });
        assert.deepStrictEqual(
          kept.config.kind === "markdown" && kept.config.statuses,
          WITH_REVIEW,
        );
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer])),
  );

  it.effect("starts a todo item into Work's own in progress", () =>
    Effect.gen(function* () {
      const { harness, writeTask, readTask } = yield* setup;
      yield* Effect.gen(function* () {
        const work = yield* WorkService.WorkService;
        const saved = yield* work.saveSource(owner, {
          projectId: alpha,
          label: "Tasks",
          config: reviewConfig,
        });
        yield* writeTask("fd-aaaaaa", "todo");
        const ref = { sourceId: saved.sourceId, itemId: WorkItemId.make("fd-aaaaaa") };
        const source = yield* work.resolveSource(saved.sourceId, { interactive: true });
        const item = yield* source.adapter.get(source.runtime, ref.itemId);
        const moved = yield* work.autoStartItem({
          actor: owner,
          source,
          ref,
          threadId: ThreadId.make("thread-1"),
          item,
          mode: "implement",
        });
        assert.isTrue(moved);
        assert.include(yield* readTask("fd-aaaaaa"), "status: in_progress\n");
        const detail = yield* work.getItem(owner, { ref });
        assert.strictEqual(detail.status, "in_progress");
        assert.isNull(detail.nativeStatus);
        assert.isTrue(detail.capabilities.transitions);
        assert.include(
          detail.transitions.map((transition) => transition.id),
          "in_review",
        );
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer])),
  );
});
