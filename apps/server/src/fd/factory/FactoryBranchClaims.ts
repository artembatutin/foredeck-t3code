import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { BranchClaims, type BranchClaim, BranchClaimsError } from "../branch-hygiene/index.ts";
import * as FactorySettings from "./FactorySettings.ts";
import { parentBranchOf } from "./git/parentBranch.ts";
import { FactoryBranchStore } from "./persistence/FactoryBranchStore.ts";

/**
 * Tells branch cleanup which branches Factory's deliveries made, and which are still at work. A
 * parent item's branch is at work while any delivery started from it is.
 */
export const layer = Layer.effect(
  BranchClaims,
  Effect.gen(function* () {
    const branches = yield* FactoryBranchStore;
    const settings = yield* FactorySettings.FactorySettings;
    return BranchClaims.of({
      read: Effect.fn("FactoryBranchClaims.read")(
        function* (projectId) {
          const saved = yield* settings.get(projectId);
          const claims: BranchClaim[] = [];
          const parents = new Map<string, BranchClaim>();
          for (const row of yield* branches.listBranches(projectId)) {
            const status =
              row.status === "done" || row.status === "cancelled" ? row.status : "active";
            const endedAt = status === "active" ? null : row.updatedAt;
            claims.push({
              id: row.deliveryId,
              label: row.itemId,
              workKey: `${row.sourceId}\0${row.itemId}`,
              branch: row.branch,
              worktreePath: row.worktreePath,
              status,
              endedAt,
            });
            const parent = parentBranchOf(row.baseRef, saved.branches.parentBranchPattern);
            if (parent === undefined || parents.get(parent)?.status === "active") continue;
            parents.set(parent, {
              id: `parent:${parent}`,
              label: parent,
              workKey: `parent:${parent}`,
              branch: parent,
              worktreePath: null,
              status: status === "active" ? "active" : "done",
              endedAt,
            });
          }
          return {
            proposeAfterDays: saved.cleanup.proposeAfterDays,
            claims: [...claims, ...parents.values()],
          };
        },
        Effect.mapError((cause) => new BranchClaimsError({ cause })),
      ),
    });
  }),
);
