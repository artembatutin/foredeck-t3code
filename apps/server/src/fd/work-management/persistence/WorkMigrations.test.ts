import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations } from "../../../persistence/Migrations.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as WorkLinkStore from "./WorkLinkStore.ts";
import * as WorkMigrations from "./WorkMigrations.ts";
import * as WorkSourceStore from "./WorkSourceStore.ts";

const workManifest = WorkMigrations.workMigrationEntries.map(([id, name]) => [id, name] as const);

const ledger = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
      SELECT migration_id, name FROM ${sql(table)} ORDER BY migration_id
    `;
    return rows.map((row) => [row.migration_id, row.name] as const);
  });
const coreLedger = ledger("effect_sql_migrations");
const workLedger = ledger(WorkMigrations.WORK_MIGRATIONS_TABLE);

const schemaObjects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly type: string; readonly name: string; readonly sql: string | null }>`
    SELECT type, name, sql FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%'
    ORDER BY type, name
  `;
});

const isWorkObject = (name: string) => name.startsWith("fd_work_");

const workTables = Effect.map(schemaObjects, (objects) =>
  objects
    .filter((object) => object.type === "table" && isWorkObject(object.name))
    .map((object) => object.name),
);

// The highest core id before the assistant's fork migrations.
const beforeAssistantMigrations =
  Math.min(
    ...migrationManifest.filter(([, name]) => name.startsWith("Assistant")).map(([id]) => id),
  ) - 1;

/** The server's persistence composition on an in-memory database. */
const productionPersistence = WorkSourceStore.layer.pipe(
  Layer.provide(WorkMigrations.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(NodeServices.layer),
);

describe("runWorkMigrations", () => {
  it.effect("records Work migrations only in its own ledger and reruns as a no-op", () =>
    Effect.gen(function* () {
      const core = yield* coreLedger;
      assert.deepStrictEqual(core, migrationManifest);

      assert.deepStrictEqual(yield* WorkMigrations.runWorkMigrations(), workManifest);
      assert.deepStrictEqual(yield* workLedger, workManifest);
      assert.deepStrictEqual(yield* coreLedger, core);
      // The same numeric id names a different migration in each ledger.
      assert.deepStrictEqual(
        core.find(([id]) => id === 1),
        [1, "OrchestrationEvents"],
      );
      assert.deepStrictEqual(yield* workTables, [
        "fd_work_item_results",
        "fd_work_migrations",
        "fd_work_proposals",
        "fd_work_sources",
        "fd_work_status_moves",
        "fd_work_thread_links",
      ]);

      const schema = yield* schemaObjects;
      assert.deepStrictEqual(yield* WorkMigrations.runWorkMigrations(), []);
      assert.deepStrictEqual(yield* schemaObjects, schema);
      assert.deepStrictEqual(yield* workLedger, workManifest);
      assert.deepStrictEqual(yield* coreLedger, core);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("keeps both ledgers independent while core upgrades", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: beforeAssistantMigrations });
      const olderCore = migrationManifest.filter(([id]) => id <= beforeAssistantMigrations);
      assert.deepStrictEqual(yield* coreLedger, olderCore);

      assert.deepStrictEqual(yield* WorkMigrations.runWorkMigrations(), workManifest);
      assert.deepStrictEqual(yield* coreLedger, olderCore);

      // Core's highest-id ordering and V2 guard see only core's ledger.
      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id > beforeAssistantMigrations),
      );
      assert.deepStrictEqual(yield* coreLedger, migrationManifest);
      assert.deepStrictEqual(yield* workLedger, workManifest);
      assert.deepStrictEqual(yield* WorkMigrations.runWorkMigrations(), []);
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

describe("WorkThreadLinkOrigin migration", () => {
  it.effect("upgrades a database with links from before origins without touching them", () =>
    Effect.gen(function* () {
      // The ledger as an older build left it: ids 1-2 only.
      const older = WorkMigrations.workMigrationEntries.filter(([id]) => id <= 2);
      yield* Migrator.make({})({
        loader: Migrator.fromRecord(
          Object.fromEntries(older.map(([id, name, migration]) => [`${id}_${name}`, migration])),
        ),
        table: WorkMigrations.WORK_MIGRATIONS_TABLE,
      });
      const sql = yield* SqlClient.SqlClient;
      const sourceId = "7e2aa85e-9347-44ce-b019-cb8dfd365b20";
      const at = "2026-10-20T09:15:00.000Z";
      yield* sql`
        INSERT INTO fd_work_sources (
          source_id, project_id, kind, identity, label, config_json, secret_name, state, version,
          created_at, updated_at, disconnected_at
        )
        VALUES (
          ${sourceId}, 'project-alpha', 'markdown', 'work/tasks', 'Tasks',
          '{"kind":"markdown","directory":"work/tasks","autoStart":true}', NULL, 'active', 1,
          ${at}, ${at}, NULL
        )
      `;
      const snapshot = {
        key: "fd-aaaaaa",
        title: "Item",
        status: "todo" as const,
        url: null,
        revision: "r1",
        autoStarted: false,
      };
      yield* sql`
        INSERT INTO fd_work_thread_links (
          source_id, item_id, thread_id, link_source, snapshot_json, run_json, linked_at
        )
        VALUES (
          ${sourceId}, 'fd-aaaaaa', 'thread-1', 'started', ${JSON.stringify(snapshot)}, NULL, ${at}
        )
      `;
      // A run that ended before held results existed, and one on an item closed since.
      const ended = JSON.stringify({ status: "failed", at });
      for (const [itemId, status] of [
        ["fd-bbbbbb", "todo"],
        ["fd-cccccc", "done"],
      ] as const) {
        yield* sql`
          INSERT INTO fd_work_thread_links (
            source_id, item_id, thread_id, link_source, snapshot_json, run_json, linked_at
          )
          VALUES (
            ${sourceId}, ${itemId}, 'thread-2', 'started',
            ${JSON.stringify({ ...snapshot, key: itemId, status })}, ${ended}, ${at}
          )
        `;
      }

      assert.deepStrictEqual(yield* WorkMigrations.runWorkMigrations(), [
        [3, "WorkThreadLinkOrigin"],
        [4, "WorkSourceKindUnchecked"],
        [5, "WorkItemResults"],
        [6, "WorkItemResultRelease"],
        [7, "WorkThreadLinkSettled"],
        [8, "WorkProposals"],
        [9, "WorkStatusMoves"],
        [10, "WorkItemResultMarkDoneFailed"],
      ]);
      // An open item whose run had already ended is held; no merge seen before now closes it.
      assert.deepStrictEqual(
        yield* sql`
          SELECT item_id, ended, outcome, at, thread_id, item_status, close_after IS NOT NULL AS deferred
          FROM fd_work_item_results
        `,
        [
          {
            item_id: "fd-bbbbbb",
            ended: "thread",
            outcome: "failed",
            at,
            thread_id: "thread-2",
            item_status: "todo",
            deferred: 1,
          },
        ],
      );
      assert.deepStrictEqual(yield* workLedger, workManifest);
      assert.deepStrictEqual(
        yield* sql`
          SELECT thread_id AS "threadId", origin FROM fd_work_thread_links
          WHERE thread_id = 'thread-1'
        `,
        [{ threadId: "thread-1", origin: null }],
      );
      const stored = yield* WorkLinkStore.WorkLinkStore.pipe(
        Effect.flatMap((links) => links.listByThread(ThreadId.make("thread-1"))),
        Effect.provide(WorkLinkStore.layer),
      );
      assert.deepStrictEqual(
        stored.map((link) => ({ origin: link.origin, snapshot: link.snapshot })),
        [{ origin: null, snapshot }],
      );

      // The rebuilt table takes a kind the old check refused, keeps the source its links point
      // at and still allows one live source per identity.
      const insertSentry = (id: string) => sql`
        INSERT INTO fd_work_sources (
          source_id, project_id, kind, identity, label, config_json, secret_name, state, version,
          created_at, updated_at, disconnected_at
        )
        VALUES (
          ${id}, 'project-alpha', 'sentry', 'sentry.io/acme/web', 'Errors',
          '{"kind":"sentry","organization":"acme","projects":["web"]}', NULL, 'active', 1,
          ${at}, ${at}, NULL
        )
      `;
      yield* insertSentry("0b9d7f8e-1c2a-4e5b-9a7d-3f6e8c1b2a40");
      assert.isTrue(yield* Effect.isFailure(insertSentry("1b9d7f8e-1c2a-4e5b-9a7d-3f6e8c1b2a41")));
      assert.isTrue(
        yield* Effect.isFailure(sql`DELETE FROM fd_work_sources WHERE source_id = ${sourceId}`),
      );
      const sources = yield* WorkSourceStore.WorkSourceStore.pipe(
        Effect.flatMap((store) => store.list({ includeDisconnected: true })),
        Effect.provide(WorkSourceStore.layer),
      );
      assert.deepStrictEqual(sources.map((source) => source.kind).sort(), ["markdown", "sentry"]);

      assert.deepStrictEqual(yield* WorkMigrations.runWorkMigrations(), []);
      assert.deepStrictEqual(yield* workLedger, workManifest);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("WorkThreadLinkSettled migration", () => {
  it.effect("adds a settled mark to links stored at the previous version, left unset", () =>
    Effect.gen(function* () {
      const older = WorkMigrations.workMigrationEntries.filter(([id]) => id <= 6);
      yield* Migrator.make({})({
        loader: Migrator.fromRecord(
          Object.fromEntries(older.map(([id, name, migration]) => [`${id}_${name}`, migration])),
        ),
        table: WorkMigrations.WORK_MIGRATIONS_TABLE,
      });
      const sql = yield* SqlClient.SqlClient;
      const sourceId = "7e2aa85e-9347-44ce-b019-cb8dfd365b20";
      const at = "2026-10-20T09:15:00.000Z";
      yield* sql`
        INSERT INTO fd_work_sources (
          source_id, project_id, kind, identity, label, config_json, secret_name, state, version,
          created_at, updated_at, disconnected_at
        )
        VALUES (
          ${sourceId}, 'project-alpha', 'markdown', 'work/tasks', 'Tasks',
          '{"kind":"markdown","directory":"work/tasks","autoStart":true}', NULL, 'active', 1,
          ${at}, ${at}, NULL
        )
      `;
      yield* sql`
        INSERT INTO fd_work_thread_links (
          source_id, item_id, thread_id, link_source, snapshot_json, run_json, linked_at
        )
        VALUES (
          ${sourceId}, 'fd-aaaaaa', 'thread-1', 'manual',
          '{"key":"fd-aaaaaa","title":"Ship","status":"todo","url":null,"revision":"r1","autoStarted":false}',
          NULL, ${at}
        )
      `;

      assert.deepStrictEqual(yield* WorkMigrations.runWorkMigrations(), [
        [7, "WorkThreadLinkSettled"],
        [8, "WorkProposals"],
        [9, "WorkStatusMoves"],
        [10, "WorkItemResultMarkDoneFailed"],
      ]);
      const columns = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_table_info('fd_work_thread_links') WHERE name = 'settled_at'
      `;
      assert.deepStrictEqual(columns, [{ name: "settled_at" }]);
      const marks = yield* sql<{ readonly settledAt: string | null }>`
        SELECT settled_at AS "settledAt" FROM fd_work_thread_links
      `;
      assert.deepStrictEqual(marks, [{ settledAt: null }]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("Work persistence composition", () => {
  it.effect("provides the store only after core and Work migrations completed", () =>
    Effect.gen(function* () {
      const store = yield* WorkSourceStore.WorkSourceStore;
      assert.deepStrictEqual(yield* coreLedger, migrationManifest);
      assert.deepStrictEqual(yield* workLedger, workManifest);
      assert.deepStrictEqual(yield* store.list({ includeDisconnected: true }), []);
    }).pipe(Effect.provide(productionPersistence)),
  );

  it.effect("adds only empty Work objects to the core schema", () =>
    Effect.gen(function* () {
      const coreOnly = yield* schemaObjects.pipe(Effect.provide(SqlitePersistence.layerMemory));
      const withWork = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const counts = yield* sql<{
          readonly sources: number;
          readonly links: number;
          readonly results: number;
          readonly proposals: number;
        }>`
          SELECT
            (SELECT COUNT(*) FROM fd_work_sources) AS sources,
            (SELECT COUNT(*) FROM fd_work_thread_links) AS links,
            (SELECT COUNT(*) FROM fd_work_item_results) AS results,
            (SELECT COUNT(*) FROM fd_work_proposals) AS proposals
        `;
        assert.deepStrictEqual(counts, [{ sources: 0, links: 0, results: 0, proposals: 0 }]);
        assert.deepStrictEqual(yield* coreLedger, migrationManifest);
        return yield* schemaObjects;
      }).pipe(Effect.provide(productionPersistence));

      assert.deepStrictEqual(
        withWork.filter((object) => !isWorkObject(object.name)),
        coreOnly,
      );
      assert.deepStrictEqual(
        withWork.filter((object) => isWorkObject(object.name)).map((object) => object.name),
        [
          "fd_work_item_results_thread",
          "fd_work_proposals_open",
          "fd_work_proposals_thread",
          "fd_work_sources_live",
          "fd_work_sources_project",
          "fd_work_thread_links_thread",
          "fd_work_item_results",
          "fd_work_migrations",
          "fd_work_proposals",
          "fd_work_sources",
          "fd_work_status_moves",
          "fd_work_thread_links",
        ],
      );
    }),
  );
});

describe("Work migration ledger guard", () => {
  it.effect("refuses a ledger that recorded another build's migration under a shared id", () =>
    Effect.gen(function* () {
      yield* WorkMigrations.runWorkMigrations();
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE ${sql(WorkMigrations.WORK_MIGRATIONS_TABLE)}
        SET name = 'SourceBindings' WHERE migration_id = 1
      `;
      const refused = yield* Effect.flip(WorkMigrations.runWorkMigrations());
      assert.strictEqual(refused._tag, "MigrationError");
      if (refused._tag !== "MigrationError") return;
      assert.strictEqual(refused.kind, "BadState");
      assert.include(refused.message, "1_WorkSources (recorded: SourceBindings)");
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
