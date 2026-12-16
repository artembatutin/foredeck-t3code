import * as Layer from "effect/Layer";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as BranchHygieneModule from "./BranchHygiene.ts";
import * as OpenPullRequestsModule from "./OpenPullRequests.ts";

export { BranchHygiene, type BranchTarget } from "./BranchHygiene.ts";
export { BranchClaims, type BranchClaim, BranchClaimsError } from "./BranchClaims.ts";
export { readCheckoutThreads, resolvedPath, runsIn } from "./checkoutUse.ts";
export { toolLayer as branchHygieneToolLayer } from "./mcp/handlers.ts";
export { BranchHygieneToolkit } from "./mcp/tools.ts";
export { layerWsRpc, WS_METHOD_TAGS } from "./rpc.ts";

/** Needs who claims branches and the pull request service, both composed in `server.ts`. */
export const layerLive = BranchHygieneModule.layer.pipe(
  Layer.provide(OpenPullRequestsModule.layer),
  Layer.provide(ProjectionStore.layer),
);
