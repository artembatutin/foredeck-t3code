import { IsoDateTime, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FactoryDeliveryId, FactoryDeliveryStatus } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { FactoryStoreError } from "./errors.ts";

/** The branch a delivery made, without the rest of its state. */
export const FactoryDeliveryBranch = Schema.Struct({
  deliveryId: FactoryDeliveryId,
  sourceId: WorkSourceId,
  itemId: WorkItemId,
  status: FactoryDeliveryStatus,
  branch: Schema.String,
  baseRef: Schema.String,
  worktreePath: Schema.NullOr(Schema.String),
  /** Its last change, which for an ended delivery is its end. */
  updatedAt: IsoDateTime,
});
export type FactoryDeliveryBranch = typeof FactoryDeliveryBranch.Type;

/** `waiting` until first looked at; `kept` is looked at again at each later close-out. */
const BranchState = Schema.Literals(["waiting", "deleted", "kept", "absent"]);
export type BranchState = typeof BranchState.Type;

/** A branch an ended delivery left, and what its cleanup did so far. */
export const StoredBranchCleanup = Schema.Struct({
  projectId: ProjectId,
  /**
   * The repository the branch is in: the owner's checkout of one of a workspace's repositories,
   * or '' for the project's own, which is every delivery's of a project that is one repository.
   */
  repository: Schema.String,
  branch: Schema.String,
  /** Null for a parent item's own branch, which no delivery made as its own. */
  deliveryId: Schema.NullOr(FactoryDeliveryId),
  sourceId: WorkSourceId,
  itemId: WorkItemId,
  ended: Schema.Literals(["done", "cancelled"]),
  /** The head its host merged, whose commits a squash or a parent's branch holds elsewhere. */
  mergedHead: Schema.NullOr(Schema.String),
  local: BranchState,
  remote: BranchState,
  sha: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
});
export type StoredBranchCleanup = typeof StoredBranchCleanup.Type;

/** Retried together at one close-out; older ones stay for the owner's own cleanup. */
const PENDING_MAX = 50;

/** The branches of a project's deliveries, and the cleanup of those that ended. */
export class FactoryBranchStore extends Context.Service<
  FactoryBranchStore,
  {
    /** Every delivery's, whatever its status, oldest first, without loading its whole state. */
    readonly listBranches: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<FactoryDeliveryBranch>, FactoryStoreError>;
    /** Replaces the branch's cleanup. */
    readonly put: (cleanup: StoredBranchCleanup) => Effect.Effect<void, FactoryStoreError>;
    /** The project's cleanups with a branch still there or not looked at, newest first. */
    readonly listPending: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<StoredBranchCleanup>, FactoryStoreError>;
    /** Each delivery's, one per repository it left its branch in. */
    readonly listByDeliveries: (
      deliveryIds: ReadonlyArray<FactoryDeliveryId>,
    ) => Effect.Effect<
      ReadonlyMap<FactoryDeliveryId, ReadonlyArray<StoredBranchCleanup>>,
      FactoryStoreError
    >;
  }
>()("t3/fd/factory/persistence/FactoryBranchStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const selectBranches = SqlSchema.findAll({
    Request: ProjectId,
    Result: FactoryDeliveryBranch,
    execute: (projectId) => sql`
      SELECT
        delivery_id AS "deliveryId",
        source_id AS "sourceId",
        item_id AS "itemId",
        status,
        json_extract(state_json, '$.branch') AS branch,
        json_extract(state_json, '$.baseRef') AS "baseRef",
        json_extract(state_json, '$.worktreePath') AS "worktreePath",
        updated_at AS "updatedAt"
      FROM fd_factory_deliveries
      WHERE project_id = ${projectId}
      ORDER BY created_at ASC, delivery_id ASC
    `,
  });
  const selectCleanups = SqlSchema.findAll({
    Request: Schema.Union([
      Schema.Struct({ pendingOf: ProjectId }),
      Schema.Struct({ deliveryIds: Schema.Array(FactoryDeliveryId) }),
    ]),
    Result: StoredBranchCleanup,
    execute: (request) => sql`
      SELECT
        project_id AS "projectId",
        repository,
        branch,
        delivery_id AS "deliveryId",
        source_id AS "sourceId",
        item_id AS "itemId",
        ended,
        merged_head AS "mergedHead",
        local_state AS local,
        remote_state AS remote,
        sha,
        reason
      FROM fd_factory_branch_cleanups
      WHERE ${
        "pendingOf" in request
          ? sql`project_id = ${request.pendingOf}
              AND (local_state IN ('waiting', 'kept') OR remote_state IN ('waiting', 'kept'))`
          : sql.in("delivery_id", request.deliveryIds)
      }
      ORDER BY updated_at DESC, repository ASC, branch ASC
      ${"pendingOf" in request ? sql`LIMIT ${PENDING_MAX}` : sql``}
    `,
  });
  const write = SqlSchema.void({
    Request: Schema.Struct({ ...StoredBranchCleanup.fields, at: Schema.String }),
    execute: (row) => sql`
      INSERT INTO fd_factory_branch_cleanups (
        project_id, repository, branch, delivery_id, source_id, item_id, ended, merged_head,
        local_state, remote_state, sha, reason, updated_at
      )
      VALUES (
        ${row.projectId}, ${row.repository}, ${row.branch}, ${row.deliveryId}, ${row.sourceId},
        ${row.itemId},
        ${row.ended}, ${row.mergedHead}, ${row.local}, ${row.remote}, ${row.sha}, ${row.reason},
        ${row.at}
      )
      ON CONFLICT (project_id, repository, branch) DO UPDATE SET
        delivery_id = excluded.delivery_id,
        source_id = excluded.source_id,
        item_id = excluded.item_id,
        ended = excluded.ended,
        merged_head = excluded.merged_head,
        local_state = excluded.local_state,
        remote_state = excluded.remote_state,
        sha = excluded.sha,
        reason = excluded.reason,
        updated_at = excluded.updated_at
    `,
  });
  return FactoryBranchStore.of({
    listBranches: Effect.fn("FactoryBranchStore.listBranches")((projectId) =>
      selectBranches(projectId).pipe(
        Effect.catchTags(FactoryStoreError.catchStorage("branches.list")),
      ),
    ),
    put: Effect.fn("FactoryBranchStore.put")((cleanup) =>
      Effect.map(DateTime.now, DateTime.formatIso).pipe(
        Effect.flatMap((at) => write({ ...cleanup, at })),
        Effect.catchTags(FactoryStoreError.catchStorage("branches.put")),
      ),
    ),
    listPending: Effect.fn("FactoryBranchStore.listPending")((projectId) =>
      selectCleanups({ pendingOf: projectId }).pipe(
        Effect.catchTags(FactoryStoreError.catchStorage("branches.listPending")),
      ),
    ),
    listByDeliveries: Effect.fn("FactoryBranchStore.listByDeliveries")((deliveryIds) =>
      (deliveryIds.length === 0 ? Effect.succeed([]) : selectCleanups({ deliveryIds })).pipe(
        Effect.map((rows) => {
          const byDelivery = new Map<FactoryDeliveryId, Array<StoredBranchCleanup>>();
          for (const row of rows) {
            if (row.deliveryId === null) continue;
            byDelivery.set(row.deliveryId, [...(byDelivery.get(row.deliveryId) ?? []), row]);
          }
          return byDelivery;
        }),
        Effect.catchTags(FactoryStoreError.catchStorage("branches.listByDeliveries")),
      ),
    ),
  });
});

export const layer = Layer.effect(FactoryBranchStore, make);
