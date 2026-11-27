import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Code quality's own migration ledger, for the reason Work keeps one: a fork migration in the
 * core manifest would collide with upstream's next id. Effect's Migrator compares ids only, so
 * entries are only ever appended.
 */
const CODE_QUALITY_MIGRATIONS_TABLE = "fd_code_quality_migrations";

// Each DDL statement is its own query: the sqlite client does not run `;`-joined batches.
const Connections = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fd_code_quality_connections (
    project_id TEXT PRIMARY KEY NOT NULL,
    server_url TEXT NOT NULL,
    organization TEXT,
    project_key TEXT NOT NULL,
    gate_blocks_delivery INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  )`;
});

const Proposals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Not tied to a connection row: a proposal outlives a reconnect and is keyed by the server's
  // own issue key.
  yield* sql`CREATE TABLE fd_code_quality_proposals (
    project_id TEXT NOT NULL,
    issue_key TEXT NOT NULL,
    reason TEXT NOT NULL,
    proposed_by TEXT NOT NULL,
    proposed_at TEXT NOT NULL,
    PRIMARY KEY (project_id, issue_key)
  )`;
});

const BacklogGroups = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A Work item of the backlog is a rule in one file; its id is a hash that only this row turns
  // back into the two. Kept when a connection goes, so a link to an item survives a reconnect.
  yield* sql`CREATE TABLE fd_code_quality_backlog_groups (
    project_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    rule_key TEXT NOT NULL,
    path TEXT NOT NULL,
    PRIMARY KEY (project_id, item_id)
  )`;
});

const codeQualityMigrationEntries = [
  [1, "Connections", Connections],
  [2, "Proposals", Proposals],
  [3, "BacklogGroups", BacklogGroups],
] as const;

const run = Migrator.make({});

/** Applies pending migrations on a database whose core migrations already ran. */
const runCodeQualityMigrations = Effect.fn("runCodeQualityMigrations")(function* () {
  return yield* run({
    loader: Migrator.fromRecord(
      Object.fromEntries(
        codeQualityMigrationEntries.map(([id, name, migration]) => [`${id}_${name}`, migration]),
      ),
    ),
    table: CODE_QUALITY_MIGRATIONS_TABLE,
  });
});

/** Provide on top of the core-migrated SQL client; the store is built on this layer. */
export const layer = Layer.effectDiscard(runCodeQualityMigrations());
