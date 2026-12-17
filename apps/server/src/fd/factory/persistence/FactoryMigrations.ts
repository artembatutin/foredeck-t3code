import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Factory's own migration ledger, migrated after core: a fork entry in the core manifest would
 * collide with upstream's next one. The Migrator skips every id up to the highest recorded, so only
 * ever append ids; a ledger naming another migration under one of these ids fails with `BadState`.
 */
export const FACTORY_MIGRATIONS_TABLE = "fd_factory_migrations";

// Each DDL statement is its own query: the sqlite client does not run `;`-joined batches.
// Status, stage and outcome columns are unchecked, so a later value needs no table rebuild.

const FactorySettings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fd_factory_settings (
    project_id TEXT PRIMARY KEY NOT NULL,
    settings_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
});

const FactoryDeliveries = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // `status` mirrors `state_json`'s status so the index below can see it; the store writes both.
  yield* sql`CREATE TABLE fd_factory_deliveries (
    delivery_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    parent_id TEXT REFERENCES fd_factory_deliveries (delivery_id),
    status TEXT NOT NULL,
    state_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
  // At most one delivery per Work item that is not done or cancelled. A new terminal status
  // needs a new index migration.
  yield* sql`CREATE UNIQUE INDEX fd_factory_deliveries_active_item
    ON fd_factory_deliveries (source_id, item_id)
    WHERE status NOT IN ('done', 'cancelled')`;
});

const FactoryTasks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fd_factory_tasks (
    delivery_id TEXT NOT NULL REFERENCES fd_factory_deliveries (delivery_id),
    task_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 1),
    plan_json TEXT,
    last_reviewed_sha TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (delivery_id, task_id),
    UNIQUE (delivery_id, position)
  )`;
});

const FactoryStageRuns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A run is active until it has an outcome.
  yield* sql`CREATE TABLE fd_factory_stage_runs (
    delivery_id TEXT NOT NULL REFERENCES fd_factory_deliveries (delivery_id),
    stage TEXT NOT NULL,
    attempt INTEGER NOT NULL CHECK (attempt >= 1),
    thread_id TEXT,
    run_id TEXT,
    outcome TEXT,
    evidence_path TEXT,
    fingerprint TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    PRIMARY KEY (delivery_id, stage, attempt),
    CHECK ((outcome IS NULL) = (finished_at IS NULL))
  )`;
  // A thread's terminal run must map to exactly one active stage run.
  yield* sql`CREATE UNIQUE INDEX fd_factory_stage_runs_active_thread
    ON fd_factory_stage_runs (thread_id)
    WHERE finished_at IS NULL`;
});

const FactoryWorkComments = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A comment is claimed, setting `attempted_at`, before it is posted.
  yield* sql`CREATE TABLE fd_factory_work_comments (
    delivery_id TEXT NOT NULL REFERENCES fd_factory_deliveries (delivery_id),
    transition INTEGER NOT NULL CHECK (transition >= 1),
    status TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    attempted_at TEXT,
    PRIMARY KEY (delivery_id, transition)
  )`;
});

const FactoryWorkCommentOutcomes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Set once the post returned. A comment attempted but not finished was left by a process that
  // died mid-post, and is reconciled against its item. Comments attempted before this column were
  // never retried, so they count as finished.
  yield* sql`ALTER TABLE fd_factory_work_comments ADD COLUMN finished_at TEXT`;
  yield* sql`UPDATE fd_factory_work_comments SET finished_at = attempted_at
    WHERE attempted_at IS NOT NULL`;
});

const FactoryTaskChildItems = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The Work item an approved plan's task created as its child; tasks written before it have none.
  yield* sql`ALTER TABLE fd_factory_tasks ADD COLUMN child_item_id TEXT`;
});

const FactoryTaskChildClaims = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Set before a task's child item is created, so only a claimed task's child is looked for. A
  // build from before claims may have begun any unrecorded planned task's child, so each counts
  // as claimed.
  yield* sql`ALTER TABLE fd_factory_tasks ADD COLUMN child_claimed_at TEXT`;
  yield* sql`UPDATE fd_factory_tasks SET child_claimed_at = updated_at
    WHERE plan_json IS NOT NULL AND child_item_id IS NULL`;
});

const FactoryTurnSelections = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fd_factory_turn_selections (
    position INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery_id TEXT NOT NULL REFERENCES fd_factory_deliveries (delivery_id),
    effect_id INTEGER NOT NULL,
    thread_id TEXT NOT NULL,
    before_json TEXT NOT NULL,
    mechanical_json TEXT,
    UNIQUE (delivery_id, effect_id)
  )`;
  yield* sql`CREATE INDEX fd_factory_turn_selections_thread
    ON fd_factory_turn_selections (thread_id, position)`;
});

const FactorySelectionHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Keep the ledger name and archive schema for databases from the pre-retention build.
  // Fresh databases never install its trigger; core now retains selection events itself.
  yield* sql`CREATE INDEX fd_factory_stage_runs_thread ON fd_factory_stage_runs (thread_id)`;
  yield* sql`CREATE TABLE fd_factory_selection_history (
    sequence INTEGER PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    command_id TEXT,
    selection_json TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX fd_factory_selection_history_thread
    ON fd_factory_selection_history (thread_id, sequence)`;
});

const FactoryRetireSelectionHistoryTrigger = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TRIGGER IF EXISTS fd_factory_preserve_selection_history`;
  // Already archived rows remain readable for existing overrides; nothing writes new rows.
});

const FactoryAutomaticTurns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The first decision on each automatic turn of a managed root's family thread, which routes the
  // turn: unlike the unchecked status columns above, a kind or class this build cannot route is
  // never stored. The first decision wins, so a turn presented again keeps its class.
  yield* sql`CREATE TABLE fd_factory_automatic_turns (
    thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    root_delivery_id TEXT NOT NULL REFERENCES fd_factory_deliveries (delivery_id),
    delivery_id TEXT REFERENCES fd_factory_deliveries (delivery_id),
    kind TEXT NOT NULL CHECK (kind IN (
      'pull_request_wake', 'restart_continuation', 'usage_limit_resume',
      'delegated_question', 'delegated_completion', 'background_wake'
    )),
    class TEXT NOT NULL CHECK (class IN ('factory', 'explicit', 'unknown')),
    source_run_id TEXT,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, message_id)
  )`;
});

const FactoryMainChecks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Each project's last main check result, kept apart from its settings so a run never rewrites them.
  yield* sql`CREATE TABLE fd_factory_main_checks (
    project_id TEXT PRIMARY KEY NOT NULL,
    result_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
});

const FactoryBranchCleanups = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One row per branch an ended delivery left, apart from the delivery's state: a cleanup is tried
  // again long after the delivery's last step, and must not read as a change of it.
  yield* sql`CREATE TABLE fd_factory_branch_cleanups (
    project_id TEXT NOT NULL,
    branch TEXT NOT NULL,
    delivery_id TEXT,
    source_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    ended TEXT NOT NULL,
    merged_head TEXT,
    local_state TEXT NOT NULL,
    remote_state TEXT NOT NULL,
    sha TEXT,
    reason TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, branch)
  )`;
  yield* sql`CREATE INDEX fd_factory_branch_cleanups_delivery
    ON fd_factory_branch_cleanups (delivery_id)`;
});

const FactoryBranchCleanupRepositories = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A delivery across several repositories leaves its branch in each. A row stored before is the
  // project's one repository, which '' names.
  yield* sql`CREATE TABLE fd_factory_branch_cleanups_next (
    project_id TEXT NOT NULL,
    repository TEXT NOT NULL DEFAULT '',
    branch TEXT NOT NULL,
    delivery_id TEXT,
    source_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    ended TEXT NOT NULL,
    merged_head TEXT,
    local_state TEXT NOT NULL,
    remote_state TEXT NOT NULL,
    sha TEXT,
    reason TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (project_id, repository, branch)
  )`;
  yield* sql`INSERT INTO fd_factory_branch_cleanups_next (
      project_id, repository, branch, delivery_id, source_id, item_id, ended, merged_head,
      local_state, remote_state, sha, reason, updated_at
    )
    SELECT project_id, '', branch, delivery_id, source_id, item_id, ended, merged_head,
      local_state, remote_state, sha, reason, updated_at
    FROM fd_factory_branch_cleanups`;
  yield* sql`DROP TABLE fd_factory_branch_cleanups`;
  yield* sql`ALTER TABLE fd_factory_branch_cleanups_next RENAME TO fd_factory_branch_cleanups`;
  yield* sql`CREATE INDEX fd_factory_branch_cleanups_delivery
    ON fd_factory_branch_cleanups (delivery_id)`;
});

export const factoryMigrationEntries = [
  [1, "FactorySettings", FactorySettings],
  [2, "FactoryDeliveries", FactoryDeliveries],
  [3, "FactoryTasks", FactoryTasks],
  [4, "FactoryStageRuns", FactoryStageRuns],
  [5, "FactoryWorkComments", FactoryWorkComments],
  [6, "FactoryWorkCommentOutcomes", FactoryWorkCommentOutcomes],
  [7, "FactoryTaskChildItems", FactoryTaskChildItems],
  [8, "FactoryTaskChildClaims", FactoryTaskChildClaims],
  [9, "FactoryTurnSelections", FactoryTurnSelections],
  [10, "FactorySelectionHistory", FactorySelectionHistory],
  [11, "FactoryRetireSelectionHistoryTrigger", FactoryRetireSelectionHistoryTrigger],
  [12, "FactoryAutomaticTurns", FactoryAutomaticTurns],
  [13, "FactoryMainChecks", FactoryMainChecks],
  [14, "FactoryBranchCleanups", FactoryBranchCleanups],
  [15, "FactoryBranchCleanupRepositories", FactoryBranchCleanupRepositories],
] as const;

const run = Migrator.make({});

/**
 * The migrator keys on migration_id and skips every id up to the highest recorded one, so a
 * ledger written by another build would silently skip this build's migration at a shared id.
 */
const assertFactoryMigrationsCanRun = Effect.fn("assertFactoryMigrationsCanRun")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${FACTORY_MIGRATIONS_TABLE}
  `;
  if (tables.length === 0) return;
  const recorded = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM ${sql(FACTORY_MIGRATIONS_TABLE)}
  `;
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.migration_id));
  const recordedNames = new Map(recorded.map((row) => [row.migration_id, row.name]));
  const skipped = factoryMigrationEntries.flatMap(([id, name]) => {
    if (id > latestRecordedId) return [];
    const recordedName = recordedNames.get(id);
    return recordedName === name ? [] : [`${id}_${name} (recorded: ${recordedName ?? "nothing"})`];
  });
  if (skipped.length === 0) return;
  return yield* new Migrator.MigrationError({
    kind: "BadState",
    message: `This database's Factory migration history would skip required schema migrations: ${skipped.join(", ")}. The migrator skips every id up to the highest recorded id (${latestRecordedId}), regardless of name. It was written by a different build; drop its fd_factory_* tables or report this history so an upgrade path can be added.`,
  });
});

/** Applies pending Factory migrations on a database whose core migrations already ran. */
export const runFactoryMigrations = Effect.fn("runFactoryMigrations")(function* () {
  yield* assertFactoryMigrationsCanRun();
  const executed = yield* run({
    loader: Migrator.fromRecord(
      Object.fromEntries(
        factoryMigrationEntries.map(([id, name, migration]) => [`${id}_${name}`, migration]),
      ),
    ),
    table: FACTORY_MIGRATIONS_TABLE,
  });
  if (executed.length > 0) {
    yield* Effect.log("Factory migrations ran successfully").pipe(
      Effect.annotateLogs({ migrations: executed.map(([id, name]) => `${id}_${name}`) }),
    );
  }
  return executed;
});

/** Provide on top of the core-migrated SQL client; Factory stores are built on this layer. */
export const layer = Layer.effectDiscard(runFactoryMigrations());
