import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkMarkdownStatus,
  type WorkSourceConfig,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { WorkActor } from "../../authority.ts";
import type { WorkSourceRuntime } from "../WorkSourceAdapter.ts";
import * as MarkdownSource from "./MarkdownSource.ts";

const sourceId = WorkSourceId.make("0b8c4f7e-5a52-4f0e-9d0b-2f5d1c7f3a11");
const actor: WorkActor = { id: "session:test", grants: [], label: "Artem" };
const ref = { sourceId, itemId: WorkItemId.make("fd-aaaaaa") };
const EPOCH = "1970-01-01T00:00:00.000Z";

const BUILT_IN: ReadonlyArray<WorkMarkdownStatus> = [
  { id: "todo", name: "To do", status: "todo" },
  { id: "in_progress", name: "In progress", status: "in_progress" },
  { id: "done", name: "Done", status: "done" },
  { id: "cancelled", name: "Cancelled", status: "cancelled" },
];
const IN_REVIEW: WorkMarkdownStatus = { id: "in_review", name: "In review", status: "in_progress" };
const TRIAGE: WorkMarkdownStatus = { id: "triage", name: "Triage", status: "todo" };
/** Triage first, In review between In progress and Done. */
const ORDERED: ReadonlyArray<WorkMarkdownStatus> = [
  TRIAGE,
  BUILT_IN[0]!,
  BUILT_IN[1]!,
  IN_REVIEW,
  BUILT_IN[2]!,
  BUILT_IN[3]!,
];

const markdownConfig = (statuses: ReadonlyArray<WorkMarkdownStatus>): WorkSourceConfig => ({
  kind: "markdown",
  directory: "work",
  autoStart: true,
  statuses,
});

const runtimeFor = (
  rootPath: string,
  statuses?: ReadonlyArray<WorkMarkdownStatus>,
): WorkSourceRuntime => ({
  sourceId,
  projectId: ProjectId.make("project-1"),
  kind: "markdown",
  identity: "work",
  config: {
    kind: "markdown",
    directory: "work",
    autoStart: true,
    ...(statuses === undefined ? {} : { statuses }),
  },
  rootPath,
  secret: undefined,
  interactive: true,
});

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "work-markdown-statuses-" });
  const adapter = yield* MarkdownSource.make;
  yield* adapter.prepare(runtimeFor(root));
  const file = (filename: string) => path.join(root, "work", filename);
  const writeTask = (filename: string, rows: ReadonlyArray<string>, body = "") =>
    fs.writeFileString(file(filename), `---\n${rows.join("\n")}\n---\n${body}`);
  const readTask = (filename: string) => fs.readFileString(file(filename));
  return { root, adapter, writeTask, readTask };
});

describe("MarkdownSource statuses of its own", () => {
  it.effect("reads a file with a status the source names under it, and read-only elsewhere", () =>
    Effect.gen(function* () {
      const { root, adapter, writeTask } = yield* setup;
      yield* writeTask("fd-aaaaaa.md", ["id: fd-aaaaaa", "title: Alpha", "status: in_review"]);

      const named = runtimeFor(root, ORDERED);
      const [item] = (yield* adapter.list(named, { sourceId, limit: 50 })).items;
      assert.strictEqual(item?.status, "in_progress");
      assert.deepStrictEqual(item?.nativeStatus, { id: "in_review", name: "In review" });
      assert.isNull(item?.invalid);
      const listed = yield* adapter.list(named, {
        sourceId,
        limit: 50,
        statuses: ["in_progress"],
      });
      assert.deepStrictEqual(
        listed.items.map((listedItem) => listedItem.ref.itemId),
        ["fd-aaaaaa"],
      );

      const plain = runtimeFor(root);
      const [unnamed] = (yield* adapter.list(plain, { sourceId, limit: 50 })).items;
      assert.strictEqual(unnamed?.status, "unknown");
      assert.isNull(unnamed?.nativeStatus);
      assert.strictEqual(unnamed?.invalid?.code, "unknown_status");
      const refused = yield* Effect.flip(adapter.setStatus(plain, { ref, status: "done" }, actor));
      assert.strictEqual(refused._tag, "WorkUnsupported");
    }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer])),
  );

  it.effect("answers its workflow in the order the source sets, built-ins under their names", () =>
    Effect.gen(function* () {
      const { root, adapter } = yield* setup;
      const renamed = ORDERED.map((status) =>
        status.id === "done" ? { ...status, name: "Shipped" } : status,
      );
      assert.deepStrictEqual(yield* adapter.workflow(runtimeFor(root, renamed)), [
        { id: "triage", name: "Triage", status: "todo" },
        { id: "todo", name: "To do", status: "todo" },
        { id: "in_progress", name: "In progress", status: "in_progress" },
        { id: "in_review", name: "In review", status: "in_progress" },
        { id: "done", name: "Done", status: "done" },
        { id: "cancelled", name: "Cancelled", status: "cancelled" },
      ]);
    }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer])),
  );

  it.effect("offers each other status as a transition and writes one to the status alone", () =>
    Effect.gen(function* () {
      const { root, adapter, writeTask, readTask } = yield* setup;
      const runtime = runtimeFor(root, ORDERED);
      const before = [
        "---",
        "id: fd-aaaaaa",
        "title: Alpha",
        "status: todo   # set by hand",
        "priority: high",
        `updated: "${EPOCH}"`,
        "---",
        "Body stays.\n",
      ].join("\n");
      yield* writeTask(
        "fd-aaaaaa.md",
        [
          "id: fd-aaaaaa",
          "title: Alpha",
          "status: todo   # set by hand",
          "priority: high",
          `updated: "${EPOCH}"`,
        ],
        "Body stays.\n",
      );
      assert.strictEqual(yield* readTask("fd-aaaaaa.md"), before);

      const detail = yield* adapter.get(runtime, ref.itemId);
      assert.deepStrictEqual(
        detail.transitions.map((transition) => [transition.id, transition.to, transition.toName]),
        [
          ["triage", "todo", "Triage"],
          ["in_progress", "in_progress", "In progress"],
          ["in_review", "in_progress", "In review"],
          ["done", "done", "Done"],
          ["cancelled", "cancelled", "Cancelled"],
        ],
      );
      assert.isTrue(adapter.capabilitiesFor?.(runtime.config).transitions);
      assert.isFalse(adapter.capabilitiesFor?.(runtimeFor(root).config).transitions);

      const moved = yield* adapter.setStatus(
        runtime,
        { ref, transitionId: "in_review", expectedRevision: detail.revision },
        actor,
      );
      assert.strictEqual(moved.status, "in_progress");
      assert.deepStrictEqual(moved.nativeStatus, { id: "in_review", name: "In review" });
      // Only the status scalar changes; `updated` is already the write time under the test clock.
      assert.strictEqual(
        yield* readTask("fd-aaaaaa.md"),
        before.replace("status: todo ", "status: in_review "),
      );

      const back = yield* adapter.setStatus(runtime, { ref, transitionId: "todo" }, actor);
      assert.strictEqual(back.status, "todo");
      assert.isNull(back.nativeStatus);
      assert.strictEqual(yield* readTask("fd-aaaaaa.md"), before);

      const unknown = yield* Effect.flip(
        adapter.setStatus(runtime, { ref, transitionId: "blocked" }, actor),
      );
      assert.strictEqual(unknown._tag, "WorkInvalid");
    }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer])),
  );

  it.effect("still writes Work's own in progress when a todo item is started", () =>
    Effect.gen(function* () {
      const { root, adapter, writeTask, readTask } = yield* setup;
      const runtime = runtimeFor(root, ORDERED);
      yield* writeTask("fd-aaaaaa.md", ["id: fd-aaaaaa", "title: Alpha", "status: todo"]);
      const started = yield* adapter.setStatus(runtime, { ref, status: "in_progress" }, actor);
      assert.strictEqual(started.status, "in_progress");
      assert.isNull(started.nativeStatus);
      assert.include(yield* readTask("fd-aaaaaa.md"), "status: in_progress\n");
      const detail = yield* adapter.get(runtime, ref.itemId);
      assert.include(
        detail.transitions.map((transition) => transition.id),
        "in_review",
      );
    }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer])),
  );

  it.effect("refuses a save that drops a status task files carry, with their count", () =>
    Effect.gen(function* () {
      const { root, adapter, writeTask } = yield* setup;
      const runtime = runtimeFor(root, ORDERED);
      for (const [itemId, status] of [
        ["fd-aaaaaa", "in_review"],
        ["fd-bbbbbb", "in_review"],
        ["fd-cccccc", "in_review"],
        ["fd-dddddd", "triage"],
      ] as const) {
        yield* writeTask(`${itemId}.md`, [`id: ${itemId}`, "title: Task", `status: ${status}`]);
      }
      const checkSave = adapter.checkSave;
      if (checkSave === undefined) return assert.fail("A Markdown source checks its saves.");

      const refused = yield* Effect.flip(checkSave(runtime, markdownConfig([TRIAGE, ...BUILT_IN])));
      assert.strictEqual(refused._tag, "WorkConflict");
      assert.include(refused.message, "3 task files still have In review");

      yield* checkSave(runtime, markdownConfig([IN_REVIEW, TRIAGE, ...BUILT_IN]));
      const renamed = { ...IN_REVIEW, name: "Review", status: "done" as const };
      yield* checkSave(runtime, markdownConfig([renamed, TRIAGE, ...BUILT_IN]));
    }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer])),
  );
});
