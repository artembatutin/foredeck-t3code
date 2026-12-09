import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The pull request review's own migration ledger, for the reason Work keeps one: a fork
 * migration in the core manifest would collide with upstream's next id. Only ever append ids.
 */
const REVIEW_MIGRATIONS_TABLE = "fd_pull_request_review_migrations";

// Each DDL statement is its own query: the sqlite client does not run `;`-joined batches.
const Reviews = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One row per review thread. The proposal is one JSON column, read and written whole under its
  // revision; it is null until the agent proposes.
  yield* sql`CREATE TABLE fd_pull_request_reviews (
    thread_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL,
    host TEXT,
    repository TEXT NOT NULL,
    number INTEGER NOT NULL,
    provider TEXT,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    head_branch TEXT NOT NULL,
    worktree_path TEXT NOT NULL,
    branch TEXT NOT NULL,
    created_at TEXT NOT NULL,
    proposal_id TEXT,
    revision INTEGER,
    proposal_json TEXT
  )`;
  yield* sql`CREATE UNIQUE INDEX fd_pull_request_reviews_proposal
    ON fd_pull_request_reviews (proposal_id)`;
  yield* sql`CREATE INDEX fd_pull_request_reviews_pull_request
    ON fd_pull_request_reviews (project_id, repository, number)`;
  // A thread fixing some of a review's concerns, and the commit its worktree was on when it began.
  yield* sql`CREATE TABLE fd_pull_request_review_fixes (
    thread_id TEXT PRIMARY KEY NOT NULL,
    review_thread_id TEXT NOT NULL,
    start_commit TEXT,
    created_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX fd_pull_request_review_fixes_review
    ON fd_pull_request_review_fixes (review_thread_id)`;
});

const reviewMigrationEntries = [[1, "Reviews", Reviews]] as const;

const run = Migrator.make({});

const runReviewMigrations = Effect.fn("runPullRequestReviewMigrations")(function* () {
  return yield* run({
    loader: Migrator.fromRecord(
      Object.fromEntries(
        reviewMigrationEntries.map(([id, name, migration]) => [`${id}_${name}`, migration]),
      ),
    ),
    table: REVIEW_MIGRATIONS_TABLE,
  });
});

/** Provide on top of the core-migrated SQL client; the store is built on this layer. */
export const layer = Layer.effectDiscard(runReviewMigrations());
