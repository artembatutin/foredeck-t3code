import { ProjectId } from "@t3tools/contracts";
import { FactoryDeliveryId, FactoryDeliveryStatus } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Context from "effect/Context";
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
  worktreePath: Schema.NullOr(Schema.String),
  /** Its last change, which for an ended delivery is its end. */
  updatedAt: Schema.String,
});
export type FactoryDeliveryBranch = typeof FactoryDeliveryBranch.Type;

/** Reads the branches of a project's deliveries without loading each one's whole state. */
export class FactoryBranchStore extends Context.Service<
  FactoryBranchStore,
  {
    /** Every delivery's, whatever its status, oldest first. */
    readonly listBranches: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<FactoryDeliveryBranch>, FactoryStoreError>;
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
        json_extract(state_json, '$.worktreePath') AS "worktreePath",
        updated_at AS "updatedAt"
      FROM fd_factory_deliveries
      WHERE project_id = ${projectId}
      ORDER BY created_at ASC, delivery_id ASC
    `,
  });
  return FactoryBranchStore.of({
    listBranches: Effect.fn("FactoryBranchStore.listBranches")((projectId) =>
      selectBranches(projectId).pipe(
        Effect.catchTags(FactoryStoreError.catchStorage("branches.list")),
      ),
    ),
  });
});

export const layer = Layer.effect(FactoryBranchStore, make);
