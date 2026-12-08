import { IsoDateTime, ThreadId } from "@t3tools/contracts";
import {
  WORK_HELD_OUTCOMES,
  WorkItemId,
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

/**
 * A run or delivery of the item ended and its result waits on the person. The row is both the
 * hold on automatic delivery and the licence to close the item on merge: the person acting on the
 * item releases it, so neither outlives their decision, and only their Undo restores it. Every
 * read below sees held rows only.
 */
export const StoredWorkItemResult = Schema.Struct({
  sourceId: WorkSourceId,
  itemId: WorkItemId,
  /** `proposal`: a Break down thread's run; the owner closing its proposal releases it. */
  ended: Schema.Literals(["thread", "delivery", "proposal"]),
  outcome: Schema.Literals(WORK_HELD_OUTCOMES),
  at: IsoDateTime,
  /** The thread whose run ended, or the one that carries a delivery's pull request. */
  threadId: Schema.NullOr(ThreadId),
  pullRequestNumber: Schema.NullOr(Schema.Int),
  /** The item's status when the result was written; a different one now means someone moved it. */
  itemStatus: Schema.NullOr(Schema.String),
  /** A merge counts for a close only from this moment on; null lets any merge count. */
  closeAfter: Schema.NullOr(IsoDateTime),
  /** The source refused the close for a reason a retry cannot change; the prompt stays. */
  closeRefused: Schema.Boolean,
});
export type StoredWorkItemResult = typeof StoredWorkItemResult.Type;

const ResultDbRow = Schema.Struct({ ...StoredWorkItemResult.fields, closeRefused: Schema.Int });
const fromRow = (row: typeof ResultDbRow.Type): StoredWorkItemResult => ({
  ...row,
  closeRefused: row.closeRefused !== 0,
});

const ItemKey = Schema.Struct({ sourceId: WorkSourceId, itemId: WorkItemId });

export class WorkItemResultStore extends Context.Service<
  WorkItemResultStore,
  {
    /** Writes the item's result, replacing an earlier one. */
    readonly put: (
      result: Omit<StoredWorkItemResult, "closeRefused">,
    ) => Effect.Effect<void, WorkStoreError>;
    readonly get: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
    ) => Effect.Effect<Option.Option<StoredWorkItemResult>, WorkStoreError>;
    readonly listBySource: (
      sourceId: WorkSourceId,
    ) => Effect.Effect<ReadonlyArray<StoredWorkItemResult>, WorkStoreError>;
    readonly listByThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<StoredWorkItemResult>, WorkStoreError>;
    /** At most `limit` results, newest first, after skipping `offset` of them. */
    readonly listAll: (
      limit: number,
      offset: number,
    ) => Effect.Effect<ReadonlyArray<StoredWorkItemResult>, WorkStoreError>;
    /** No merge seen before `at` closes an item of the source any more. */
    readonly deferCloses: (
      sourceId: WorkSourceId,
      at: IsoDateTime,
    ) => Effect.Effect<void, WorkStoreError>;
    readonly markCloseRefused: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
    ) => Effect.Effect<void, WorkStoreError>;
    /**
     * Stops holding the item as of `at`, under `releaseId`. On a row already released it drops the
     * earlier id: an act since means no Undo restores it. Whether a held row was released.
     */
    readonly release: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
      at: IsoDateTime,
      releaseId: string | null,
    ) => Effect.Effect<boolean, WorkStoreError>;
    /** When the item's row was released under `releaseId`, while it still is. */
    readonly releasedAt: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
      releaseId: string,
    ) => Effect.Effect<Option.Option<IsoDateTime>, WorkStoreError>;
    /** Holds the item again on the row released under `releaseId`; whether there was one. */
    readonly restore: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
      releaseId: string,
    ) => Effect.Effect<boolean, WorkStoreError>;
    /** Deletes the rows released before `before`. */
    readonly purgeReleased: (before: IsoDateTime) => Effect.Effect<void, WorkStoreError>;
    /** Deletes the item's row, released or not; whether a held one was removed. */
    readonly remove: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
    ) => Effect.Effect<boolean, WorkStoreError>;
    /** Removes every result of a source; returns how many there were. */
    readonly deleteBySource: (sourceId: WorkSourceId) => Effect.Effect<number, WorkStoreError>;
  }
>()("t3/fd/work-management/persistence/WorkItemResultStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const storageFailure = (operation: string) => ({
    SqlError: (cause: SqlError.SqlError) => Effect.fail(new WorkStoreError({ operation, cause })),
    SchemaError: (cause: Schema.SchemaError) =>
      Effect.fail(new WorkStoreError({ operation, cause })),
  });

  const select = SqlSchema.findAll({
    Request: Schema.Struct({
      sourceId: Schema.optional(WorkSourceId),
      itemId: Schema.optional(WorkItemId),
      threadId: Schema.optional(ThreadId),
      limit: Schema.optional(Schema.Int),
      offset: Schema.optional(Schema.Int),
    }),
    Result: ResultDbRow,
    execute: (request) => sql`
      SELECT
        source_id AS "sourceId",
        item_id AS "itemId",
        ended,
        outcome,
        at,
        thread_id AS "threadId",
        pull_request_number AS "pullRequestNumber",
        item_status AS "itemStatus",
        close_after AS "closeAfter",
        close_refused AS "closeRefused"
      FROM fd_work_item_results
      WHERE ${sql.and([
        sql`released_at IS NULL`,
        ...(request.sourceId === undefined ? [] : [sql`source_id = ${request.sourceId}`]),
        ...(request.itemId === undefined ? [] : [sql`item_id = ${request.itemId}`]),
        ...(request.threadId === undefined ? [] : [sql`thread_id = ${request.threadId}`]),
      ])}
      ORDER BY at DESC, source_id ASC, item_id ASC
      LIMIT ${request.limit ?? -1} OFFSET ${request.offset ?? 0}
    `,
  });

  const upsert = SqlSchema.void({
    Request: ResultDbRow,
    execute: (row) => sql`
      INSERT INTO fd_work_item_results (
        source_id, item_id, ended, outcome, at, thread_id, pull_request_number, item_status,
        close_after, close_refused, released_at, release_id
      )
      VALUES (
        ${row.sourceId}, ${row.itemId}, ${row.ended}, ${row.outcome}, ${row.at}, ${row.threadId},
        ${row.pullRequestNumber}, ${row.itemStatus}, ${row.closeAfter}, ${row.closeRefused}, NULL, NULL
      )
      ON CONFLICT (source_id, item_id) DO UPDATE SET
        ended = excluded.ended,
        outcome = excluded.outcome,
        at = excluded.at,
        thread_id = excluded.thread_id,
        pull_request_number = excluded.pull_request_number,
        item_status = excluded.item_status,
        close_after = excluded.close_after,
        close_refused = excluded.close_refused,
        released_at = NULL,
        release_id = NULL
    `,
  });

  const Deleted = Schema.Struct({ itemId: WorkItemId });
  const Removed = Schema.Struct({ held: Schema.Int });
  const deleteOne = SqlSchema.findAll({
    Request: ItemKey,
    Result: Removed,
    execute: ({ sourceId, itemId }) => sql`
      DELETE FROM fd_work_item_results
      WHERE source_id = ${sourceId} AND item_id = ${itemId}
      RETURNING released_at IS NULL AS "held"
    `,
  });
  const releaseOne = SqlSchema.findAll({
    Request: Schema.Struct({
      ...ItemKey.fields,
      at: IsoDateTime,
      releaseId: Schema.NullOr(Schema.String),
    }),
    Result: Schema.Struct({ released: Schema.Int }),
    execute: ({ sourceId, itemId, at, releaseId }) => sql`
      UPDATE fd_work_item_results
      SET release_id = CASE WHEN released_at IS NULL THEN ${releaseId} END,
        released_at = COALESCE(released_at, ${at})
      WHERE source_id = ${sourceId} AND item_id = ${itemId}
      RETURNING released_at = ${at} AS "released"
    `,
  });
  const ReleaseKey = Schema.Struct({ ...ItemKey.fields, releaseId: Schema.String });
  const findRelease = SqlSchema.findAll({
    Request: ReleaseKey,
    Result: Schema.Struct({ releasedAt: IsoDateTime }),
    execute: ({ sourceId, itemId, releaseId }) => sql`
      SELECT released_at AS "releasedAt" FROM fd_work_item_results
      WHERE source_id = ${sourceId} AND item_id = ${itemId} AND release_id = ${releaseId}
        AND released_at IS NOT NULL
    `,
  });
  const restoreOne = SqlSchema.findAll({
    Request: ReleaseKey,
    Result: Deleted,
    execute: ({ sourceId, itemId, releaseId }) => sql`
      UPDATE fd_work_item_results SET released_at = NULL, release_id = NULL
      WHERE source_id = ${sourceId} AND item_id = ${itemId} AND release_id = ${releaseId}
        AND released_at IS NOT NULL
      RETURNING item_id AS "itemId"
    `,
  });
  const purge = SqlSchema.void({
    Request: IsoDateTime,
    execute: (before) => sql`
      DELETE FROM fd_work_item_results WHERE released_at < ${before}
    `,
  });
  const deleteSource = SqlSchema.findAll({
    Request: WorkSourceId,
    Result: Deleted,
    execute: (sourceId) => sql`
      DELETE FROM fd_work_item_results WHERE source_id = ${sourceId}
      RETURNING item_id AS "itemId"
    `,
  });
  const refuse = SqlSchema.void({
    Request: ItemKey,
    execute: ({ sourceId, itemId }) => sql`
      UPDATE fd_work_item_results SET close_refused = 1
      WHERE source_id = ${sourceId} AND item_id = ${itemId}
    `,
  });

  const defer = SqlSchema.void({
    Request: Schema.Struct({ sourceId: WorkSourceId, at: IsoDateTime }),
    execute: ({ sourceId, at }) => sql`
      UPDATE fd_work_item_results SET close_after = ${at} WHERE source_id = ${sourceId}
    `,
  });

  return WorkItemResultStore.of({
    put: Effect.fn("WorkItemResultStore.put")((result) =>
      upsert({ ...result, closeRefused: 0 }).pipe(Effect.catchTags(storageFailure("put"))),
    ),
    get: Effect.fn("WorkItemResultStore.get")((sourceId, itemId) =>
      select({ sourceId, itemId }).pipe(
        Effect.map((rows) => Option.fromNullishOr(rows[0]).pipe(Option.map(fromRow))),
        Effect.catchTags(storageFailure("get")),
      ),
    ),
    listBySource: Effect.fn("WorkItemResultStore.listBySource")((sourceId) =>
      select({ sourceId }).pipe(
        Effect.map((rows) => rows.map(fromRow)),
        Effect.catchTags(storageFailure("listBySource")),
      ),
    ),
    listByThread: Effect.fn("WorkItemResultStore.listByThread")((threadId) =>
      select({ threadId }).pipe(
        Effect.map((rows) => rows.map(fromRow)),
        Effect.catchTags(storageFailure("listByThread")),
      ),
    ),
    listAll: Effect.fn("WorkItemResultStore.listAll")((limit, offset) =>
      select({ limit, offset }).pipe(
        Effect.map((rows) => rows.map(fromRow)),
        Effect.catchTags(storageFailure("listAll")),
      ),
    ),
    deferCloses: Effect.fn("WorkItemResultStore.deferCloses")((sourceId, at) =>
      defer({ sourceId, at }).pipe(Effect.catchTags(storageFailure("deferCloses"))),
    ),
    markCloseRefused: Effect.fn("WorkItemResultStore.markCloseRefused")((sourceId, itemId) =>
      refuse({ sourceId, itemId }).pipe(Effect.catchTags(storageFailure("markCloseRefused"))),
    ),
    release: Effect.fn("WorkItemResultStore.release")((sourceId, itemId, at, releaseId) =>
      releaseOne({ sourceId, itemId, at, releaseId }).pipe(
        Effect.map((rows) => rows.some((row) => row.released !== 0)),
        Effect.catchTags(storageFailure("release")),
      ),
    ),
    releasedAt: Effect.fn("WorkItemResultStore.releasedAt")((sourceId, itemId, releaseId) =>
      findRelease({ sourceId, itemId, releaseId }).pipe(
        Effect.map((rows) => Option.fromNullishOr(rows[0]?.releasedAt)),
        Effect.catchTags(storageFailure("releasedAt")),
      ),
    ),
    restore: Effect.fn("WorkItemResultStore.restore")((sourceId, itemId, releaseId) =>
      restoreOne({ sourceId, itemId, releaseId }).pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.catchTags(storageFailure("restore")),
      ),
    ),
    purgeReleased: Effect.fn("WorkItemResultStore.purgeReleased")((before) =>
      purge(before).pipe(Effect.catchTags(storageFailure("purgeReleased"))),
    ),
    remove: Effect.fn("WorkItemResultStore.remove")((sourceId, itemId) =>
      deleteOne({ sourceId, itemId }).pipe(
        Effect.map((rows) => rows.some((row) => row.held !== 0)),
        Effect.catchTags(storageFailure("remove")),
      ),
    ),
    deleteBySource: Effect.fn("WorkItemResultStore.deleteBySource")((sourceId) =>
      deleteSource(sourceId).pipe(
        Effect.map((rows) => rows.length),
        Effect.catchTags(storageFailure("deleteBySource")),
      ),
    ),
  });
});

export const layer = Layer.effect(WorkItemResultStore, make);
