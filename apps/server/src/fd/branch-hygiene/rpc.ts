import { RpcScopeAuthorization } from "@t3tools/contracts/rpc";
import { BRANCH_HYGIENE_WS_METHODS, BranchHygieneRpcs } from "@t3tools/contracts/fd/branch-hygiene";
import * as Effect from "effect/Effect";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { RpcInstrumentation } from "../../observability/RpcInstrumentation.ts";
import { BranchHygiene } from "./BranchHygiene.ts";

/** The procedures with the server's middleware, in core's order. */
const BranchHygieneServerRpcGroup = RpcGroup.make(...BranchHygieneRpcs)
  .middleware(RpcScopeAuthorization)
  .middleware(RpcInstrumentation);

/** The methods `ws.ts` leaves out of its own handler layer. */
export const WS_METHOD_TAGS = Object.values(BRANCH_HYGIENE_WS_METHODS);

const M = BRANCH_HYGIENE_WS_METHODS;

/** Thin handlers: each calls one branch hygiene service method. */
export const layerWsRpc = BranchHygieneServerRpcGroup.toLayer(
  Effect.gen(function* () {
    const service = yield* BranchHygiene;
    return {
      [M.branchHygieneList]: service.list,
      [M.branchHygieneWorktrees]: service.worktrees,
      [M.branchHygienePreview]: service.preview,
      [M.branchHygieneFetch]: service.fetch,
      [M.branchHygieneRemove]: (input) => service.remove(input),
      [M.branchHygieneRestore]: service.restore,
    };
  }),
);
