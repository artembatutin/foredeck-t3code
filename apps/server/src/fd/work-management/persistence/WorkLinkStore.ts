import {
  ForwardCompatibleNullable,
  IsoDateTime,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  WorkItemId,
  WorkSourceId,
  WorkThreadLink,
  WorkThreadLinkOrigin,
  WorkThreadLinkResult,
  WorkThreadLinkSource,
} from "@t3tools/contracts/fd/work-management";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

import { WorkStoreError } from "./WorkSourceStore.ts";

const WorkThreadLinkSnapshot = WorkThreadLink.fields.snapshot;
const WorkThreadLinkRun = WorkThreadLink.fields.run.members[0];

/** A thread attached to an item, keyed by `(sourceId, itemId, threadId)`. */
export const StoredWorkLink = Schema.Struct({
  sourceId: WorkSourceId,
  itemId: WorkItemId,
  threadId: ThreadId,
  source: WorkThreadLinkSource,
  origin: Schema.NullOr(WorkThreadLinkOrigin),
  snapshot: WorkThreadLinkSnapshot,
  run: WorkThreadLink.fields.run,
  linkedAt: IsoDateTime,
  /** When its thread's settlement ended it; only an item's listing with settled links has it. */
  settledAt: Schema.optionalKey(IsoDateTime),
});
export type StoredWorkLink = typeof StoredWorkLink.Type;

/**
 * The row shape; `snapshot` and `run` travel as JSON columns, `run` NULL when absent. An origin
 * written by a newer build reads as NULL.
 */
const LinkDbRow = Schema.Struct({
  ...StoredWorkLink.fields,
  origin: ForwardCompatibleNullable(WorkThreadLinkOrigin),
  snapshot: Schema.fromJsonString(WorkThreadLinkSnapshot),
  run: Schema.NullOr(Schema.fromJsonString(WorkThreadLinkRun)),
});

const ListedLinkRow = Schema.Struct({ ...LinkDbRow.fields, settledAt: Schema.NullOr(IsoDateTime) });

const toStored = ({ settledAt, ...row }: typeof ListedLinkRow.Type): StoredWorkLink =>
  settledAt === null ? row : { ...row, settledAt };

const LinkKey = Schema.Struct({ sourceId: WorkSourceId, itemId: WorkItemId, threadId: ThreadId });
type LinkKey = typeof LinkKey.Type;

/**
 * Links between Work items and threads. Rows reference `fd_work_sources`, so a link for an
 * unknown source is refused by the database. Every list comes back newest first.
 */
export class WorkLinkStore extends Context.Service<
  WorkLinkStore,
  {
    /**
     * Insert the link, or return the stored one unchanged when the key already exists. A settled
     * row for the key is shown again as linked now.
     */
    readonly link: (input: {
      readonly sourceId: WorkSourceId;
      readonly itemId: WorkItemId;
      readonly threadId: ThreadId;
      readonly source: WorkThreadLinkSource;
      /** Set by a feature linking on Work's behalf; Work's own links leave it out. */
      readonly origin?: WorkThreadLinkOrigin;
      readonly snapshot: StoredWorkLink["snapshot"];
    }) => Effect.Effect<
      { readonly link: StoredWorkLink; readonly inserted: boolean },
      WorkStoreError
    >;
    /** Whether a row was removed, settled or not. */
    readonly unlink: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
      threadId: ThreadId,
    ) => Effect.Effect<boolean, WorkStoreError>;
    /**
     * Remove a thread's links for good, settled ones too; returns how many there were. With
     * `linkedUpTo` (an ISO time) the links made at or before it are settled instead: hidden from
     * every list until `restoreThread`, so a settlement ends the links it found, not one made on
     * purpose afterwards.
     */
    readonly unlinkThread: (
      threadId: ThreadId,
      options?: { readonly linkedUpTo?: string },
    ) => Effect.Effect<number, WorkStoreError>;
    /** Settle one link as `unlinkThread` with `linkedUpTo` does; whether it was live. */
    readonly settle: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
      threadId: ThreadId,
    ) => Effect.Effect<boolean, WorkStoreError>;
    /** Show a thread's settled links again, unchanged; returns how many came back. */
    readonly restoreThread: (threadId: ThreadId) => Effect.Effect<number, WorkStoreError>;
    /** Remove every link of a source, settled ones too; returns how many there were. */
    readonly deleteBySource: (sourceId: WorkSourceId) => Effect.Effect<number, WorkStoreError>;
    readonly listByThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<StoredWorkLink>, WorkStoreError>;
    /** With `includeSettled`, settled links come too, carrying their `settledAt`. */
    readonly listByItem: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
      options?: { readonly includeSettled?: boolean },
    ) => Effect.Effect<ReadonlyArray<StoredWorkLink>, WorkStoreError>;
    /** The items of a source any link names, settled ones too: those a thread or delivery worked on. */
    readonly listLinkedItems: (
      sourceId: WorkSourceId,
    ) => Effect.Effect<ReadonlyArray<WorkItemId>, WorkStoreError>;
    /** Links of every source in the project, live or disconnected. */
    readonly listByProject: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<StoredWorkLink>, WorkStoreError>;
    /** At most `limit` links; `truncated` when more exist. */
    readonly listAll: (
      limit: number,
    ) => Effect.Effect<
      { readonly links: ReadonlyArray<StoredWorkLink>; readonly truncated: boolean },
      WorkStoreError
    >;
    readonly updateSnapshot: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
      threadId: ThreadId,
      snapshot: StoredWorkLink["snapshot"],
    ) => Effect.Effect<void, WorkStoreError>;
    /**
     * Refreshes only the displayed fields of a snapshot in place, so a concurrent write of its
     * revision, scope fingerprint, mode or auto-start mark is never overwritten by an older read.
     */
    readonly updateSnapshotDisplay: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
      threadId: ThreadId,
      display: Pick<StoredWorkLink["snapshot"], "key" | "title" | "status" | "url">,
    ) => Effect.Effect<void, WorkStoreError>;
    /** Replaces the run's outcome. A run given without a `result` keeps the stored one. */
    readonly updateRun: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
      threadId: ThreadId,
      run: StoredWorkLink["run"],
    ) => Effect.Effect<void, WorkStoreError>;
    /** Writes the result record inside the stored run in place; nothing while no run is stored. */
    readonly updateRunResult: (
      sourceId: WorkSourceId,
      itemId: WorkItemId,
      threadId: ThreadId,
      result: WorkThreadLinkResult,
    ) => Effect.Effect<void, WorkStoreError>;
  }
>()("t3/fd/work-management/persistence/WorkLinkStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const now = Effect.map(DateTime.now, DateTime.formatIso);

  // `Effect.catchTags` handlers wrapping lower-level failures.
  const storageFailure = (operation: string) => ({
    SqlError: (cause: SqlError.SqlError) => Effect.fail(new WorkStoreError({ operation, cause })),
    SchemaError: (cause: Schema.SchemaError) =>
      Effect.fail(new WorkStoreError({ operation, cause })),
  });

  const selectLinks = SqlSchema.findAll({
    Request: Schema.Struct({
      sourceId: Schema.optional(WorkSourceId),
      itemId: Schema.optional(WorkItemId),
      threadId: Schema.optional(ThreadId),
      projectId: Schema.optional(ProjectId),
      limit: Schema.optional(Schema.Int),
      includeSettled: Schema.optional(Schema.Boolean),
    }),
    Result: ListedLinkRow,
    execute: (request) => sql`
      SELECT
        source_id AS "sourceId",
        item_id AS "itemId",
        thread_id AS "threadId",
        link_source AS source,
        origin,
        snapshot_json AS snapshot,
        run_json AS run,
        linked_at AS "linkedAt",
        settled_at AS "settledAt"
      FROM fd_work_thread_links
      WHERE ${sql.and([
        ...(request.includeSettled === true ? [] : [sql`settled_at IS NULL`]),
        ...(request.sourceId === undefined ? [] : [sql`source_id = ${request.sourceId}`]),
        ...(request.itemId === undefined ? [] : [sql`item_id = ${request.itemId}`]),
        ...(request.threadId === undefined ? [] : [sql`thread_id = ${request.threadId}`]),
        ...(request.projectId === undefined
          ? []
          : [
              sql`source_id IN (
                SELECT source_id FROM fd_work_sources WHERE project_id = ${request.projectId}
              )`,
            ]),
      ])}
      ORDER BY linked_at DESC, source_id ASC, item_id ASC, thread_id ASC
      LIMIT ${request.limit ?? -1}
    `,
  });

  const insertLink = SqlSchema.void({
    Request: LinkDbRow,
    execute: (row) => sql`
      INSERT INTO fd_work_thread_links (
        source_id, item_id, thread_id, link_source, origin, snapshot_json, run_json, linked_at
      )
      VALUES (
        ${row.sourceId}, ${row.itemId}, ${row.threadId}, ${row.source}, ${row.origin},
        ${row.snapshot}, ${row.run}, ${row.linkedAt}
      )
    `,
  });

  const DeletedRows = Schema.Struct({ threadId: ThreadId });

  const deleteLink = SqlSchema.findAll({
    Request: LinkKey,
    Result: DeletedRows,
    execute: ({ sourceId, itemId, threadId }) => sql`
      DELETE FROM fd_work_thread_links
      WHERE source_id = ${sourceId} AND item_id = ${itemId} AND thread_id = ${threadId}
      RETURNING thread_id AS "threadId"
    `,
  });

  const deleteByThread = SqlSchema.findAll({
    Request: ThreadId,
    Result: DeletedRows,
    execute: (threadId) => sql`
      DELETE FROM fd_work_thread_links WHERE thread_id = ${threadId}
      RETURNING thread_id AS "threadId"
    `,
  });

  const settleByThread = SqlSchema.findAll({
    Request: Schema.Struct({
      threadId: ThreadId,
      linkedUpTo: Schema.String,
      settledAt: Schema.String,
    }),
    Result: DeletedRows,
    execute: ({ threadId, linkedUpTo, settledAt }) => sql`
      UPDATE fd_work_thread_links SET settled_at = ${settledAt}
      WHERE thread_id = ${threadId} AND settled_at IS NULL AND linked_at <= ${linkedUpTo}
      RETURNING thread_id AS "threadId"
    `,
  });

  const settleLink = SqlSchema.findAll({
    Request: Schema.Struct({ ...LinkKey.fields, settledAt: Schema.String }),
    Result: DeletedRows,
    execute: ({ sourceId, itemId, threadId, settledAt }) => sql`
      UPDATE fd_work_thread_links SET settled_at = ${settledAt}
      WHERE source_id = ${sourceId} AND item_id = ${itemId} AND thread_id = ${threadId}
        AND settled_at IS NULL
      RETURNING thread_id AS "threadId"
    `,
  });

  const restoreByThread = SqlSchema.findAll({
    Request: ThreadId,
    Result: DeletedRows,
    execute: (threadId) => sql`
      UPDATE fd_work_thread_links SET settled_at = NULL
      WHERE thread_id = ${threadId} AND settled_at IS NOT NULL
      RETURNING thread_id AS "threadId"
    `,
  });

  const relinkSettled = SqlSchema.findAll({
    Request: Schema.Struct({ ...LinkKey.fields, linkedAt: Schema.String }),
    Result: DeletedRows,
    execute: ({ sourceId, itemId, threadId, linkedAt }) => sql`
      UPDATE fd_work_thread_links SET settled_at = NULL, linked_at = ${linkedAt}
      WHERE source_id = ${sourceId} AND item_id = ${itemId} AND thread_id = ${threadId}
        AND settled_at IS NOT NULL
      RETURNING thread_id AS "threadId"
    `,
  });

  const selectLinkedItems = SqlSchema.findAll({
    Request: WorkSourceId,
    Result: Schema.Struct({ itemId: WorkItemId }),
    execute: (sourceId) => sql`
      SELECT DISTINCT item_id AS "itemId" FROM fd_work_thread_links WHERE source_id = ${sourceId}
    `,
  });

  const deleteBySourceId = SqlSchema.findAll({
    Request: WorkSourceId,
    Result: DeletedRows,
    execute: (sourceId) => sql`
      DELETE FROM fd_work_thread_links WHERE source_id = ${sourceId}
      RETURNING thread_id AS "threadId"
    `,
  });

  const writeSnapshot = SqlSchema.void({
    Request: Schema.Struct({ ...LinkKey.fields, snapshot: LinkDbRow.fields.snapshot }),
    execute: ({ sourceId, itemId, threadId, snapshot }) => sql`
      UPDATE fd_work_thread_links SET snapshot_json = ${snapshot}
      WHERE source_id = ${sourceId} AND item_id = ${itemId} AND thread_id = ${threadId}
    `,
  });

  const writeSnapshotDisplay = SqlSchema.void({
    Request: Schema.Struct({
      ...LinkKey.fields,
      key: Schema.String,
      title: Schema.String,
      status: Schema.String,
      url: Schema.NullOr(Schema.String),
    }),
    execute: ({ sourceId, itemId, threadId, key, title, status, url }) => sql`
      UPDATE fd_work_thread_links
      SET snapshot_json = json_set(
        snapshot_json, '$.key', ${key}, '$.title', ${title}, '$.status', ${status}, '$.url', ${url}
      )
      WHERE source_id = ${sourceId} AND item_id = ${itemId} AND thread_id = ${threadId}
    `,
  });

  const writeRun = SqlSchema.void({
    Request: Schema.Struct({ ...LinkKey.fields, run: LinkDbRow.fields.run }),
    // A run ends on every turn; the result record written since the last one must outlive it.
    execute: ({ sourceId, itemId, threadId, run }) => sql`
      UPDATE fd_work_thread_links
      SET run_json = CASE
        WHEN json_extract(${run}, '$.result') IS NULL
          AND json_extract(run_json, '$.result') IS NOT NULL
        THEN json_set(${run}, '$.result', json(json_extract(run_json, '$.result')))
        ELSE ${run}
      END
      WHERE source_id = ${sourceId} AND item_id = ${itemId} AND thread_id = ${threadId}
    `,
  });

  const writeRunResult = SqlSchema.void({
    Request: Schema.Struct({
      ...LinkKey.fields,
      result: Schema.fromJsonString(WorkThreadLinkResult),
    }),
    execute: ({ sourceId, itemId, threadId, result }) => sql`
      UPDATE fd_work_thread_links
      SET run_json = json_set(run_json, '$.result', json(${result}))
      WHERE source_id = ${sourceId} AND item_id = ${itemId} AND thread_id = ${threadId}
        AND run_json IS NOT NULL
    `,
  });

  const link: WorkLinkStore["Service"]["link"] = Effect.fn("WorkLinkStore.link")(
    function* (input) {
      const key: LinkKey = {
        sourceId: input.sourceId,
        itemId: input.itemId,
        threadId: input.threadId,
      };
      const linkedAt = yield* now;
      // A link made on purpose after its thread settled outlives that settlement.
      yield* relinkSettled({ ...key, linkedAt });
      const [existing] = yield* selectLinks(key);
      if (existing !== undefined) return { link: toStored(existing), inserted: false };
      const created: StoredWorkLink = {
        ...key,
        source: input.source,
        origin: input.origin ?? null,
        snapshot: input.snapshot,
        run: null,
        linkedAt,
      };
      yield* insertLink(created);
      return { link: created, inserted: true };
    },
    sql.withTransaction,
    Effect.catchTags(storageFailure("link")),
  );

  const list = (operation: string, request: Parameters<typeof selectLinks>[0]) =>
    selectLinks(request).pipe(
      Effect.map((rows) => rows.map(toStored)),
      Effect.catchTags(storageFailure(operation)),
    );

  return WorkLinkStore.of({
    link,
    unlink: Effect.fn("WorkLinkStore.unlink")((sourceId, itemId, threadId) =>
      deleteLink({ sourceId, itemId, threadId }).pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.catchTags(storageFailure("unlink")),
      ),
    ),
    unlinkThread: Effect.fn("WorkLinkStore.unlinkThread")(
      function* (threadId, options) {
        const linkedUpTo = options?.linkedUpTo;
        const rows =
          linkedUpTo === undefined
            ? yield* deleteByThread(threadId)
            : yield* settleByThread({ threadId, linkedUpTo, settledAt: yield* now });
        return rows.length;
      },
      Effect.catchTags(storageFailure("unlinkThread")),
    ),
    settle: Effect.fn("WorkLinkStore.settle")(
      function* (sourceId, itemId, threadId) {
        const rows = yield* settleLink({ sourceId, itemId, threadId, settledAt: yield* now });
        return rows.length > 0;
      },
      Effect.catchTags(storageFailure("settle")),
    ),
    restoreThread: Effect.fn("WorkLinkStore.restoreThread")((threadId) =>
      restoreByThread(threadId).pipe(
        Effect.map((rows) => rows.length),
        Effect.catchTags(storageFailure("restoreThread")),
      ),
    ),
    deleteBySource: Effect.fn("WorkLinkStore.deleteBySource")((sourceId) =>
      deleteBySourceId(sourceId).pipe(
        Effect.map((rows) => rows.length),
        Effect.catchTags(storageFailure("deleteBySource")),
      ),
    ),
    listByThread: Effect.fn("WorkLinkStore.listByThread")((threadId) =>
      list("listByThread", { threadId }),
    ),
    listByItem: Effect.fn("WorkLinkStore.listByItem")((sourceId, itemId, options) =>
      list("listByItem", { sourceId, itemId, includeSettled: options?.includeSettled }),
    ),
    listLinkedItems: Effect.fn("WorkLinkStore.listLinkedItems")((sourceId) =>
      selectLinkedItems(sourceId).pipe(
        Effect.map((rows) => rows.map((row) => row.itemId)),
        Effect.catchTags(storageFailure("listLinkedItems")),
      ),
    ),
    listByProject: Effect.fn("WorkLinkStore.listByProject")((projectId) =>
      list("listByProject", { projectId }),
    ),
    listAll: Effect.fn("WorkLinkStore.listAll")((limit) =>
      list("listAll", { limit: limit + 1 }).pipe(
        Effect.map((rows) => ({ links: rows.slice(0, limit), truncated: rows.length > limit })),
      ),
    ),
    updateSnapshot: Effect.fn("WorkLinkStore.updateSnapshot")(
      (sourceId, itemId, threadId, snapshot) =>
        writeSnapshot({ sourceId, itemId, threadId, snapshot }).pipe(
          Effect.catchTags(storageFailure("updateSnapshot")),
        ),
    ),
    updateSnapshotDisplay: Effect.fn("WorkLinkStore.updateSnapshotDisplay")(
      (sourceId, itemId, threadId, display) =>
        writeSnapshotDisplay({ sourceId, itemId, threadId, ...display }).pipe(
          Effect.catchTags(storageFailure("updateSnapshotDisplay")),
        ),
    ),
    updateRun: Effect.fn("WorkLinkStore.updateRun")((sourceId, itemId, threadId, run) =>
      writeRun({ sourceId, itemId, threadId, run }).pipe(
        Effect.catchTags(storageFailure("updateRun")),
      ),
    ),
    updateRunResult: Effect.fn("WorkLinkStore.updateRunResult")(
      (sourceId, itemId, threadId, result) =>
        writeRunResult({ sourceId, itemId, threadId, result }).pipe(
          Effect.catchTags(storageFailure("updateRunResult")),
        ),
    ),
  });
});

export const layer = Layer.effect(WorkLinkStore, make);
