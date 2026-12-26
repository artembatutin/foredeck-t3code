import { assert, describe, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as Factory from "../index.ts";
import { advance } from "../pipeline/engine.ts";
import { queuedDeliveryState } from "../pipeline/state.ts";
import * as FactoryDeliveryStore from "./FactoryDeliveryStore.ts";

const persistence = Factory.layerPersistence.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const projectId = ProjectId.make("project-alpha");
const sourceId = WorkSourceId.make("7e2aa85e-9347-44ce-b019-cb8dfd365b20");
const itemRef = { sourceId, itemId: WorkItemId.make("fd-aaaaaa") };
const deliveryId = FactoryDeliveryId.make("delivery-repositories");

const api = "/projects/shop/api";
const web = "/projects/shop/web";
const launched = {
  type: "thread.launched",
  effectId: 1,
  threadId: ThreadId.make("thread-author"),
  runId: RunId.make("run-author"),
  worktreePath: "/worktrees/shop/item-a",
  baseline: "a".repeat(40),
} as const;

/** A single repository's delivery awaiting its author's first run, as servers stored one. */
const single = advance(
  advance(queuedDeliveryState({ branch: "fd/item-a", baseRef: "HEAD" }), { type: "start" })
    .delivery,
  launched,
).delivery;

const insertRow = (state: unknown) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO fd_factory_deliveries (
        delivery_id, project_id, source_id, item_id, parent_id, status, state_json,
        created_at, updated_at
      )
      VALUES (
        ${deliveryId}, ${projectId}, ${sourceId}, ${itemRef.itemId}, NULL, 'running',
        ${JSON.stringify(state)}, '2026-12-16T10:06:00.000Z', '2026-12-16T10:06:00.000Z'
      )
    `,
  );

const storedJson = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) =>
    sql<{
      readonly state: string;
    }>`SELECT state_json AS state FROM fd_factory_deliveries WHERE delivery_id = ${deliveryId}`,
).pipe(Effect.map(([row]) => JSON.parse(row?.state ?? "{}")));

describe("FactoryDeliveryStore with a delivery of several repositories", () => {
  it.effect("round-trips the repositories, then each one's baseline once its worktree exists", () =>
    Effect.gen(function* () {
      const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;
      const queued = queuedDeliveryState({
        branch: "fd/item-a",
        baseRef: "HEAD",
        repositories: [
          { path: api, baseRef: "refs/remotes/origin/main" },
          { path: web, baseRef: "refs/remotes/origin/trunk" },
        ],
      });
      yield* store.insert({ deliveryId, projectId, itemRef, state: queued });
      assert.deepStrictEqual((yield* storedJson).repositories, [
        { path: api, baseRef: "refs/remotes/origin/main" },
        { path: web, baseRef: "refs/remotes/origin/trunk" },
      ]);
      assert.deepStrictEqual(Option.getOrThrow(yield* store.get(deliveryId)).state, queued);

      const authoring = advance(advance(queued, { type: "start" }).delivery, {
        ...launched,
        repositoryBaselines: [
          { path: api, baseline: "b".repeat(40) },
          { path: web, baseline: "c".repeat(40) },
        ],
      }).delivery;
      yield* store.update(deliveryId, authoring);
      const loaded = Option.getOrThrow(yield* store.get(deliveryId)).state;
      assert.deepStrictEqual(loaded, authoring);
      assert.deepStrictEqual(loaded.repositories, [
        { path: api, baseRef: "refs/remotes/origin/main", baseline: "b".repeat(40) },
        { path: web, baseRef: "refs/remotes/origin/trunk", baseline: "c".repeat(40) },
      ]);
      assert.strictEqual(loaded.baseline, null);
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("loads a row stored before, as a single repository's, and keeps it one", () =>
    Effect.gen(function* () {
      assert.notProperty(single, "repositories");
      yield* insertRow(single);
      const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;

      const loaded = Option.getOrThrow(yield* store.get(deliveryId));
      assert.deepStrictEqual(loaded.state, single);
      assert.notProperty(loaded.state, "repositories");
      assert.strictEqual(loaded.state.baseline, "a".repeat(40));

      yield* store.update(deliveryId, advance(loaded.state, { type: "stop" }).delivery);
      assert.notProperty(yield* storedJson, "repositories");
    }).pipe(Effect.provide(persistence)),
  );

  it.effect("refuses a stored repository without its base rather than dropping it", () =>
    Effect.gen(function* () {
      yield* insertRow({ ...single, repositories: [{ path: api }] });
      const store = yield* FactoryDeliveryStore.FactoryDeliveryStore;

      const error = yield* Effect.flip(store.get(deliveryId));
      assert.strictEqual(error._tag, "FactoryStoreError");
    }).pipe(Effect.provide(persistence)),
  );
});
