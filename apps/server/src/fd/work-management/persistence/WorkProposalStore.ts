import { IsoDateTime, NonNegativeInt, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  type WorkProposal,
  WorkProposalEntry,
  WorkProposalId,
  WorkProposalState,
  WorkSourceId,
} from "@t3tools/contracts/fd/work-management";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

import { WorkStoreError } from "./WorkSourceStore.ts";

const ProposalDbRow = Schema.Struct({
  id: WorkProposalId,
  threadId: ThreadId,
  projectId: ProjectId,
  sourceId: WorkSourceId,
  parent: Schema.NullOr(WorkItemId),
  note: Schema.NullOr(Schema.String),
  revision: NonNegativeInt,
  state: WorkProposalState,
  entries: Schema.fromJsonString(Schema.Array(WorkProposalEntry)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
type ProposalDbRow = typeof ProposalDbRow.Type;

const fromRow = ({ parent, note, ...row }: ProposalDbRow): WorkProposal => ({
  ...row,
  ...(parent === null ? {} : { parent }),
  ...(note === null ? {} : { note }),
});
const toRow = (proposal: WorkProposal): ProposalDbRow => ({
  ...proposal,
  parent: proposal.parent ?? null,
  note: proposal.note ?? null,
});

/** One row per proposal; a thread has at most one open proposal. */
export class WorkProposalStore extends Context.Service<
  WorkProposalStore,
  {
    readonly get: (
      proposalId: WorkProposalId,
    ) => Effect.Effect<Option.Option<WorkProposal>, WorkStoreError>;
    /** The thread's open proposal, else its latest closed one. */
    readonly latestForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<Option.Option<WorkProposal>, WorkStoreError>;
    readonly insert: (proposal: WorkProposal) => Effect.Effect<void, WorkStoreError>;
    /** Writes the proposal over the row still at `expectedRevision`; whether it was. */
    readonly replace: (
      proposal: WorkProposal,
      expectedRevision: number,
    ) => Effect.Effect<boolean, WorkStoreError>;
    /** Removes every proposal of the thread; returns how many there were. */
    readonly deleteByThread: (threadId: ThreadId) => Effect.Effect<number, WorkStoreError>;
    /** The threads that have a proposal. */
    readonly listThreadIds: Effect.Effect<ReadonlyArray<ThreadId>, WorkStoreError>;
  }
>()("t3/fd/work-management/persistence/WorkProposalStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const storageFailure = (operation: string) => ({
    SqlError: (cause: SqlError.SqlError) => Effect.fail(new WorkStoreError({ operation, cause })),
    SchemaError: (cause: Schema.SchemaError) =>
      Effect.fail(new WorkStoreError({ operation, cause })),
  });

  const columns = sql`
    proposal_id AS "id",
    thread_id AS "threadId",
    project_id AS "projectId",
    source_id AS "sourceId",
    parent_item_id AS "parent",
    note,
    revision,
    state,
    entries_json AS "entries",
    created_at AS "createdAt",
    updated_at AS "updatedAt"
  `;

  const selectOne = SqlSchema.findAll({
    Request: WorkProposalId,
    Result: ProposalDbRow,
    execute: (proposalId) => sql`
      SELECT ${columns} FROM fd_work_proposals WHERE proposal_id = ${proposalId}
    `,
  });
  const selectLatest = SqlSchema.findAll({
    Request: ThreadId,
    Result: ProposalDbRow,
    execute: (threadId) => sql`
      SELECT ${columns} FROM fd_work_proposals WHERE thread_id = ${threadId}
      ORDER BY state = 'open' DESC, created_at DESC, rowid DESC
      LIMIT 1
    `,
  });
  const insertRow = SqlSchema.void({
    Request: ProposalDbRow,
    execute: (row) => sql`
      INSERT INTO fd_work_proposals (
        proposal_id, thread_id, project_id, source_id, parent_item_id, note, revision, state,
        entries_json, created_at, updated_at
      )
      VALUES (
        ${row.id}, ${row.threadId}, ${row.projectId}, ${row.sourceId}, ${row.parent}, ${row.note},
        ${row.revision}, ${row.state}, ${row.entries}, ${row.createdAt}, ${row.updatedAt}
      )
    `,
  });
  const replaceRow = SqlSchema.findAll({
    Request: Schema.Struct({ row: ProposalDbRow, expectedRevision: Schema.Int }),
    Result: Schema.Struct({ id: Schema.String }),
    execute: ({ row, expectedRevision }) => sql`
      UPDATE fd_work_proposals SET
        source_id = ${row.sourceId},
        parent_item_id = ${row.parent},
        note = ${row.note},
        revision = ${row.revision},
        state = ${row.state},
        entries_json = ${row.entries},
        updated_at = ${row.updatedAt}
      WHERE proposal_id = ${row.id} AND revision = ${expectedRevision}
      RETURNING proposal_id AS "id"
    `,
  });
  const deleteThread = SqlSchema.findAll({
    Request: ThreadId,
    Result: Schema.Struct({ id: Schema.String }),
    execute: (threadId) => sql`
      DELETE FROM fd_work_proposals WHERE thread_id = ${threadId}
      RETURNING proposal_id AS "id"
    `,
  });
  const selectThreads = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ threadId: ThreadId }),
    execute: () => sql`SELECT DISTINCT thread_id AS "threadId" FROM fd_work_proposals`,
  });

  return WorkProposalStore.of({
    get: Effect.fn("WorkProposalStore.get")((proposalId) =>
      selectOne(proposalId).pipe(
        Effect.map((rows) => Option.fromNullishOr(rows[0]).pipe(Option.map(fromRow))),
        Effect.catchTags(storageFailure("get")),
      ),
    ),
    latestForThread: Effect.fn("WorkProposalStore.latestForThread")((threadId) =>
      selectLatest(threadId).pipe(
        Effect.map((rows) => Option.fromNullishOr(rows[0]).pipe(Option.map(fromRow))),
        Effect.catchTags(storageFailure("latestForThread")),
      ),
    ),
    insert: Effect.fn("WorkProposalStore.insert")((proposal) =>
      insertRow(toRow(proposal)).pipe(Effect.catchTags(storageFailure("insert"))),
    ),
    replace: Effect.fn("WorkProposalStore.replace")((proposal, expectedRevision) =>
      replaceRow({ row: toRow(proposal), expectedRevision }).pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.catchTags(storageFailure("replace")),
      ),
    ),
    deleteByThread: Effect.fn("WorkProposalStore.deleteByThread")((threadId) =>
      deleteThread(threadId).pipe(
        Effect.map((rows) => rows.length),
        Effect.catchTags(storageFailure("deleteByThread")),
      ),
    ),
    listThreadIds: selectThreads(undefined).pipe(
      Effect.map((rows) => rows.map((row) => row.threadId)),
      Effect.catchTags(storageFailure("listThreadIds")),
    ),
  });
});

export const layer = Layer.effect(WorkProposalStore, make);
