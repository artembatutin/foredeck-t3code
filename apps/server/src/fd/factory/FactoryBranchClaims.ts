import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { BranchClaims, type BranchClaim, BranchClaimsError } from "../branch-hygiene/index.ts";
import { FactoryBranchStore } from "./persistence/FactoryBranchStore.ts";

/** Tells branch cleanup which branches Factory's deliveries made, and which are still at work. */
export const layer = Layer.effect(
  BranchClaims,
  Effect.gen(function* () {
    const branches = yield* FactoryBranchStore;
    return BranchClaims.of({
      read: Effect.fn("FactoryBranchClaims.read")(
        function* (projectId) {
          const rows = yield* branches.listBranches(projectId);
          return {
            proposeAfterDays: null,
            claims: rows.map((row): BranchClaim => {
              const status =
                row.status === "done" || row.status === "cancelled" ? row.status : "active";
              return {
                id: row.deliveryId,
                label: row.itemId,
                workKey: `${row.sourceId}\0${row.itemId}`,
                branch: row.branch,
                worktreePath: row.worktreePath,
                status,
                endedAt: status === "active" ? null : row.updatedAt,
              };
            }),
          };
        },
        Effect.mapError((cause) => new BranchClaimsError({ cause })),
      ),
    });
  }),
);
