import { IsoDateTime, PositiveInt, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  type AgentReviewProposal,
  AgentReviewError,
  AgentReviewProposal as AgentReviewProposalSchema,
  type AgentReviewProposalId,
} from "@t3tools/contracts/fd/agent-review";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

/** A review thread: the pull request it reviews, its checkout, and its proposal once made. */
export const StoredReview = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  host: Schema.NullOr(Schema.String),
  repository: Schema.String,
  number: PositiveInt,
  provider: Schema.NullOr(Schema.String),
  url: Schema.String,
  title: Schema.String,
  headBranch: Schema.String,
  worktreePath: Schema.String,
  branch: Schema.String,
  createdAt: IsoDateTime,
  proposal: Schema.NullOr(Schema.fromJsonString(AgentReviewProposalSchema)),
});
export type StoredReview = typeof StoredReview.Type;

export const StoredFix = Schema.Struct({
  threadId: ThreadId,
  reviewThreadId: ThreadId,
  startCommit: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
});
export type StoredFix = typeof StoredFix.Type;

export class ReviewStore extends Context.Service<
  ReviewStore,
  {
    readonly insertReview: (review: StoredReview) => Effect.Effect<void, AgentReviewError>;
    readonly deleteReview: (threadId: ThreadId) => Effect.Effect<void, AgentReviewError>;
    readonly getReview: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<StoredReview>, AgentReviewError>;
    readonly getByProposal: (
      proposalId: AgentReviewProposalId,
    ) => Effect.Effect<Option.Option<StoredReview>, AgentReviewError>;
    /** The latest review of the pull request that has a proposal. */
    readonly latestProposed: (input: {
      readonly projectId: ProjectId;
      readonly repository: string;
      readonly number: number;
    }) => Effect.Effect<Option.Option<StoredReview>, AgentReviewError>;
    /**
     * Writes the thread's proposal over the one at `expectedRevision` (null: none yet); whether
     * it was.
     */
    readonly writeProposal: (
      threadId: ThreadId,
      proposal: AgentReviewProposal,
      expectedRevision: number | null,
    ) => Effect.Effect<boolean, AgentReviewError>;
    /** The review threads checked out in this worktree. */
    readonly reviewsOnWorktree: (
      worktreePath: string,
    ) => Effect.Effect<ReadonlyArray<ThreadId>, AgentReviewError>;
    readonly insertFix: (fix: StoredFix) => Effect.Effect<void, AgentReviewError>;
    readonly deleteFix: (threadId: ThreadId) => Effect.Effect<void, AgentReviewError>;
    readonly getFix: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<StoredFix>, AgentReviewError>;
    readonly fixesOf: (
      reviewThreadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<StoredFix>, AgentReviewError>;
  }
>()("t3/fd/pull-request-review/persistence/ReviewStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const failure = (operation: string) => (cause: SqlError.SqlError | Schema.SchemaError) =>
    Effect.fail(
      new AgentReviewError({
        reason: "unavailable",
        message: `Review storage failed (${operation}): ${cause.message}`,
      }),
    );
  const storage =
    (operation: string) =>
    <A>(effect: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError>) =>
      effect.pipe(
        Effect.catchTags({ SqlError: failure(operation), SchemaError: failure(operation) }),
      );

  const columns = sql`
    thread_id AS "threadId",
    project_id AS "projectId",
    host,
    repository,
    number,
    provider,
    url,
    title,
    head_branch AS "headBranch",
    worktree_path AS "worktreePath",
    branch,
    created_at AS "createdAt",
    proposal_json AS "proposal"
  `;
  const fixColumns = sql`
    thread_id AS "threadId",
    review_thread_id AS "reviewThreadId",
    start_commit AS "startCommit",
    created_at AS "createdAt"
  `;

  const insertRow = SqlSchema.void({
    Request: StoredReview,
    execute: (row) => sql`
      INSERT INTO fd_pull_request_reviews (
        thread_id, project_id, host, repository, number, provider, url, title, head_branch,
        worktree_path, branch, created_at, proposal_id, revision, proposal_json
      )
      VALUES (
        ${row.threadId}, ${row.projectId}, ${row.host}, ${row.repository}, ${row.number},
        ${row.provider}, ${row.url}, ${row.title}, ${row.headBranch}, ${row.worktreePath},
        ${row.branch}, ${row.createdAt}, NULL, NULL, ${row.proposal}
      )
    `,
  });
  const selectByThread = SqlSchema.findAll({
    Request: ThreadId,
    Result: StoredReview,
    execute: (threadId) =>
      sql`SELECT ${columns} FROM fd_pull_request_reviews WHERE thread_id = ${threadId}`,
  });
  const selectByProposal = SqlSchema.findAll({
    Request: Schema.String,
    Result: StoredReview,
    execute: (proposalId) =>
      sql`SELECT ${columns} FROM fd_pull_request_reviews WHERE proposal_id = ${proposalId}`,
  });
  const selectLatest = SqlSchema.findAll({
    Request: Schema.Struct({
      projectId: Schema.String,
      repository: Schema.String,
      number: Schema.Int,
    }),
    Result: StoredReview,
    execute: ({ projectId, repository, number }) => sql`
      SELECT ${columns} FROM fd_pull_request_reviews
      WHERE project_id = ${projectId} AND repository = ${repository} AND number = ${number}
        AND proposal_json IS NOT NULL
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `,
  });
  const updateProposal = SqlSchema.findAll({
    Request: Schema.Struct({
      threadId: ThreadId,
      proposalId: Schema.String,
      revision: Schema.Int,
      proposal: Schema.fromJsonString(AgentReviewProposalSchema),
      expectedRevision: Schema.NullOr(Schema.Int),
    }),
    Result: Schema.Struct({ threadId: Schema.String }),
    execute: (row) => sql`
      UPDATE fd_pull_request_reviews SET
        proposal_id = ${row.proposalId},
        revision = ${row.revision},
        proposal_json = ${row.proposal}
      WHERE thread_id = ${row.threadId} AND revision IS ${row.expectedRevision}
      RETURNING thread_id AS "threadId"
    `,
  });
  const selectOnWorktree = SqlSchema.findAll({
    Request: Schema.String,
    Result: Schema.Struct({ threadId: ThreadId }),
    execute: (worktreePath) => sql`
      SELECT thread_id AS "threadId" FROM fd_pull_request_reviews
      WHERE worktree_path = ${worktreePath}
    `,
  });
  const insertFixRow = SqlSchema.void({
    Request: StoredFix,
    execute: (row) => sql`
      INSERT INTO fd_pull_request_review_fixes (thread_id, review_thread_id, start_commit, created_at)
      VALUES (${row.threadId}, ${row.reviewThreadId}, ${row.startCommit}, ${row.createdAt})
    `,
  });
  const selectFix = SqlSchema.findAll({
    Request: ThreadId,
    Result: StoredFix,
    execute: (threadId) =>
      sql`SELECT ${fixColumns} FROM fd_pull_request_review_fixes WHERE thread_id = ${threadId}`,
  });
  const selectFixes = SqlSchema.findAll({
    Request: ThreadId,
    Result: StoredFix,
    execute: (threadId) => sql`
      SELECT ${fixColumns} FROM fd_pull_request_review_fixes
      WHERE review_thread_id = ${threadId} ORDER BY created_at, rowid
    `,
  });

  const first = <A>(rows: ReadonlyArray<A>) => Option.fromNullishOr(rows[0]);

  return ReviewStore.of({
    insertReview: Effect.fn("ReviewStore.insertReview")((review) =>
      insertRow(review).pipe(storage("insertReview")),
    ),
    deleteReview: Effect.fn("ReviewStore.deleteReview")((threadId) =>
      sql`DELETE FROM fd_pull_request_reviews WHERE thread_id = ${threadId}`.pipe(
        Effect.asVoid,
        storage("deleteReview"),
      ),
    ),
    getReview: Effect.fn("ReviewStore.getReview")((threadId) =>
      selectByThread(threadId).pipe(Effect.map(first), storage("getReview")),
    ),
    getByProposal: Effect.fn("ReviewStore.getByProposal")((proposalId) =>
      selectByProposal(proposalId).pipe(Effect.map(first), storage("getByProposal")),
    ),
    latestProposed: Effect.fn("ReviewStore.latestProposed")((input) =>
      selectLatest(input).pipe(Effect.map(first), storage("latestProposed")),
    ),
    writeProposal: Effect.fn("ReviewStore.writeProposal")((threadId, proposal, expectedRevision) =>
      updateProposal({
        threadId,
        proposalId: proposal.id,
        revision: proposal.revision,
        proposal,
        expectedRevision,
      }).pipe(
        Effect.map((rows) => rows.length > 0),
        storage("writeProposal"),
      ),
    ),
    reviewsOnWorktree: Effect.fn("ReviewStore.reviewsOnWorktree")((worktreePath) =>
      selectOnWorktree(worktreePath).pipe(
        Effect.map((rows) => rows.map((row) => row.threadId)),
        storage("reviewsOnWorktree"),
      ),
    ),
    insertFix: Effect.fn("ReviewStore.insertFix")((fix) =>
      insertFixRow(fix).pipe(storage("insertFix")),
    ),
    deleteFix: Effect.fn("ReviewStore.deleteFix")((threadId) =>
      sql`DELETE FROM fd_pull_request_review_fixes WHERE thread_id = ${threadId}`.pipe(
        Effect.asVoid,
        storage("deleteFix"),
      ),
    ),
    getFix: Effect.fn("ReviewStore.getFix")((threadId) =>
      selectFix(threadId).pipe(Effect.map(first), storage("getFix")),
    ),
    fixesOf: Effect.fn("ReviewStore.fixesOf")((reviewThreadId) =>
      selectFixes(reviewThreadId).pipe(storage("fixesOf")),
    ),
  });
});

export const layer = Layer.effect(ReviewStore, make);
