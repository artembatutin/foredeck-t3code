import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Work's own migration ledger, ids independent of core's: a fork entry in the core manifest would
 * collide with upstream's next one. Only ever append ids; a ledger naming another migration under
 * one of them fails with `BadState`. For the scaffold's old 1-3, drop `fd_work_migrations`,
 * `fd_work_project_preferences`, then `fd_work_bindings` by hand (foreign keys are on).
 */
export const WORK_MIGRATIONS_TABLE = "fd_work_migrations";

// Each DDL statement is its own query: the sqlite client does not run `;`-joined batches.
const WorkSources = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A disconnected source keeps its row and id so its thread links survive a reconnect.
  yield* sql`CREATE TABLE fd_work_sources (
    source_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('markdown', 'github', 'jira')),
    identity TEXT NOT NULL,
    label TEXT NOT NULL,
    config_json TEXT NOT NULL,
    secret_name TEXT,
    state TEXT NOT NULL CHECK (state IN ('active', 'disconnected')),
    version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    disconnected_at TEXT,
    CHECK ((state = 'disconnected') = (disconnected_at IS NOT NULL))
  )`;
  // One live source per identity in a project; tombstones may repeat it.
  yield* sql`CREATE UNIQUE INDEX fd_work_sources_live
    ON fd_work_sources (project_id, kind, identity)
    WHERE state = 'active'`;
  yield* sql`CREATE INDEX fd_work_sources_project ON fd_work_sources (project_id)`;
});

const WorkThreadLinks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fd_work_thread_links (
    source_id TEXT NOT NULL REFERENCES fd_work_sources (source_id),
    item_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    link_source TEXT NOT NULL CHECK (link_source IN ('started', 'manual', 'agent')),
    snapshot_json TEXT NOT NULL,
    run_json TEXT,
    linked_at TEXT NOT NULL,
    PRIMARY KEY (source_id, item_id, thread_id)
  )`;
  yield* sql`CREATE INDEX fd_work_thread_links_thread ON fd_work_thread_links (thread_id)`;
});

// Unchecked, so a later origin needs no table rebuild; an origin this build does not know reads
// as absent. NULL is a link Work made itself.
const WorkThreadLinkOrigin = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE fd_work_thread_links ADD COLUMN origin TEXT`;
});

// Rebuilt without the check on `kind`, so a later kind needs no rebuild: the row's config is
// decoded against the kinds this build knows on every read. Dropping a table its links reference
// fails with foreign keys on, so the links step aside while the sources are replaced.
const WorkSourceKindUnchecked = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fd_work_thread_links_moving AS SELECT * FROM fd_work_thread_links`;
  yield* sql`DELETE FROM fd_work_thread_links`;
  yield* sql`CREATE TABLE fd_work_sources_next (
    source_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    identity TEXT NOT NULL,
    label TEXT NOT NULL,
    config_json TEXT NOT NULL,
    secret_name TEXT,
    state TEXT NOT NULL CHECK (state IN ('active', 'disconnected')),
    version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    disconnected_at TEXT,
    CHECK ((state = 'disconnected') = (disconnected_at IS NOT NULL))
  )`;
  yield* sql`INSERT INTO fd_work_sources_next (
      source_id, project_id, kind, identity, label, config_json, secret_name, state, version,
      created_at, updated_at, disconnected_at
    )
    SELECT
      source_id, project_id, kind, identity, label, config_json, secret_name, state, version,
      created_at, updated_at, disconnected_at
    FROM fd_work_sources`;
  yield* sql`DROP TABLE fd_work_sources`;
  yield* sql`ALTER TABLE fd_work_sources_next RENAME TO fd_work_sources`;
  yield* sql`CREATE UNIQUE INDEX fd_work_sources_live
    ON fd_work_sources (project_id, kind, identity)
    WHERE state = 'active'`;
  yield* sql`CREATE INDEX fd_work_sources_project ON fd_work_sources (project_id)`;
  yield* sql`INSERT INTO fd_work_thread_links (
      source_id, item_id, thread_id, link_source, snapshot_json, run_json, linked_at, origin
    )
    SELECT source_id, item_id, thread_id, link_source, snapshot_json, run_json, linked_at, origin
    FROM fd_work_thread_links_moving`;
  yield* sql`DROP TABLE fd_work_thread_links_moving`;
});

// One row per item whose ended run or delivery waits on the person. No reference to the sources
// table, so rebuilding that never has to move these; retiring a source deletes its rows itself.
const WorkItemResults = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fd_work_item_results (
    source_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    ended TEXT NOT NULL,
    outcome TEXT NOT NULL,
    at TEXT NOT NULL,
    thread_id TEXT,
    pull_request_number INTEGER,
    item_status TEXT,
    close_after TEXT,
    close_refused INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (source_id, item_id)
  )`;
  yield* sql`CREATE INDEX fd_work_item_results_thread ON fd_work_item_results (thread_id)`;
  // Runs that ended before this table existed hold their items too, the latest run of each item.
  // No merge already seen closes one: close_after is the migration's own moment.
  yield* sql`INSERT OR REPLACE INTO fd_work_item_results (
      source_id, item_id, ended, outcome, at, thread_id, pull_request_number, item_status,
      close_after
    )
    SELECT
      source_id,
      item_id,
      'thread',
      CASE json_extract(run_json, '$.status')
        WHEN 'completed' THEN 'finished'
        WHEN 'failed' THEN 'failed'
        ELSE 'stopped'
      END,
      json_extract(run_json, '$.at'),
      thread_id,
      json_extract(run_json, '$.result.pullRequestNumber'),
      json_extract(snapshot_json, '$.status'),
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM fd_work_thread_links
    WHERE run_json IS NOT NULL
      AND COALESCE(origin, '') <> 'factory'
      AND COALESCE(json_extract(snapshot_json, '$.status'), '') NOT IN ('done', 'cancelled')
    ORDER BY json_extract(run_json, '$.at') ASC`;
});

// A person's act releases a result instead of deleting it, so their Undo can put it back.
const WorkItemResultRelease = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE fd_work_item_results ADD COLUMN released_at TEXT`;
  yield* sql`ALTER TABLE fd_work_item_results ADD COLUMN release_id TEXT`;
});

// Settling a thread hides its links instead of deleting them, so un-settling it brings back the
// same rows with their origin, run outcome and snapshot.
const WorkThreadLinkSettled = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE fd_work_thread_links ADD COLUMN settled_at TEXT`;
});

// Items an agent proposed for a thread. Entries are one JSON column: the proposal is read, edited
// and written as a whole under its revision, never entry by entry.
const WorkProposals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fd_work_proposals (
    proposal_id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    parent_item_id TEXT,
    note TEXT,
    revision INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'closed')),
    entries_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
  yield* sql`CREATE UNIQUE INDEX fd_work_proposals_open
    ON fd_work_proposals (thread_id)
    WHERE state = 'open'`;
  yield* sql`CREATE INDEX fd_work_proposals_thread ON fd_work_proposals (thread_id)`;
});

// The Jira status Work last left an item in or read when work started, and the pull request whose
// opening last moved it: a later move fires only from that status, and once per pull request.
const WorkStatusMoves = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fd_work_status_moves (
    source_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    status_name TEXT,
    pull_request TEXT,
    PRIMARY KEY (source_id, item_id)
  )`;
  yield* sql`ALTER TABLE fd_work_item_results ADD COLUMN status_move_skipped TEXT`;
});

// Why Factory could not mark a merged item done that its owner merged from T3 Code.
const WorkItemResultMarkDoneFailed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE fd_work_item_results ADD COLUMN mark_done_failed TEXT`;
});

export const workMigrationEntries = [
  [1, "WorkSources", WorkSources],
  [2, "WorkThreadLinks", WorkThreadLinks],
  [3, "WorkThreadLinkOrigin", WorkThreadLinkOrigin],
  [4, "WorkSourceKindUnchecked", WorkSourceKindUnchecked],
  [5, "WorkItemResults", WorkItemResults],
  [6, "WorkItemResultRelease", WorkItemResultRelease],
  [7, "WorkThreadLinkSettled", WorkThreadLinkSettled],
  [8, "WorkProposals", WorkProposals],
  [9, "WorkStatusMoves", WorkStatusMoves],
  [10, "WorkItemResultMarkDoneFailed", WorkItemResultMarkDoneFailed],
] as const;

const run = Migrator.make({});

/**
 * The migrator keys on migration_id and skips every id up to the highest recorded one, so a
 * ledger written by another build would silently skip this build's migration at a shared id.
 */
const assertWorkMigrationsCanRun = Effect.fn("assertWorkMigrationsCanRun")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${WORK_MIGRATIONS_TABLE}
  `;
  if (tables.length === 0) return;
  const recorded = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM ${sql(WORK_MIGRATIONS_TABLE)}
  `;
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.migration_id));
  const recordedNames = new Map(recorded.map((row) => [row.migration_id, row.name]));
  const skipped = workMigrationEntries.flatMap(([id, name]) => {
    if (id > latestRecordedId) return [];
    const recordedName = recordedNames.get(id);
    return recordedName === name ? [] : [`${id}_${name} (recorded: ${recordedName ?? "nothing"})`];
  });
  if (skipped.length === 0) return;
  return yield* new Migrator.MigrationError({
    kind: "BadState",
    message: `This database's Work migration history would skip required schema migrations: ${skipped.join(", ")}. The migrator skips every id up to the highest recorded id (${latestRecordedId}), regardless of name. It was written by a different build; drop its fd_work_* tables or report this history so an upgrade path can be added.`,
  });
});

/** Applies pending Work migrations on a database whose core migrations already ran. */
export const runWorkMigrations = Effect.fn("runWorkMigrations")(function* () {
  yield* assertWorkMigrationsCanRun();
  const executed = yield* run({
    loader: Migrator.fromRecord(
      Object.fromEntries(
        workMigrationEntries.map(([id, name, migration]) => [`${id}_${name}`, migration]),
      ),
    ),
    table: WORK_MIGRATIONS_TABLE,
  });
  if (executed.length > 0) {
    yield* Effect.log("Work migrations ran successfully").pipe(
      Effect.annotateLogs({ migrations: executed.map(([id, name]) => `${id}_${name}`) }),
    );
  }
  return executed;
});

/** Provide on top of the core-migrated SQL client; Work stores are built on this layer. */
export const layer = Layer.effectDiscard(runWorkMigrations());
