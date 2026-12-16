import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import {
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  EnvironmentAuthorizationError,
} from "../../auth.ts";
import {
  BranchFetchInput,
  BranchHygieneError,
  BranchListInput,
  BranchListResult,
  BranchProjectInput,
  BranchRestoreInput,
  CleanupPreview,
  CleanupRemoveInput,
  CleanupRemoveResult,
  WorktreeListResult,
} from "./schemas.ts";

/** Spread into core's `WS_METHODS`, RPC group and scope tables, so each core edit stays one line. */
export const BRANCH_HYGIENE_WS_METHODS = {
  branchHygieneList: "branchHygiene.list",
  branchHygieneWorktrees: "branchHygiene.worktrees",
  branchHygienePreview: "branchHygiene.preview",
  branchHygieneFetch: "branchHygiene.fetch",
  branchHygieneRemove: "branchHygiene.remove",
  branchHygieneRestore: "branchHygiene.restore",
} as const;

const RpcError = Schema.Union([BranchHygieneError, EnvironmentAuthorizationError]);

export const BranchHygieneRpcs = [
  Rpc.make(BRANCH_HYGIENE_WS_METHODS.branchHygieneList, {
    payload: BranchListInput,
    success: BranchListResult,
    error: RpcError,
  }),
  Rpc.make(BRANCH_HYGIENE_WS_METHODS.branchHygieneWorktrees, {
    payload: BranchProjectInput,
    success: WorktreeListResult,
    error: RpcError,
  }),
  Rpc.make(BRANCH_HYGIENE_WS_METHODS.branchHygienePreview, {
    payload: BranchProjectInput,
    success: CleanupPreview,
    error: RpcError,
  }),
  Rpc.make(BRANCH_HYGIENE_WS_METHODS.branchHygieneFetch, {
    payload: BranchFetchInput,
    success: Schema.Void,
    error: RpcError,
  }),
  Rpc.make(BRANCH_HYGIENE_WS_METHODS.branchHygieneRemove, {
    payload: CleanupRemoveInput,
    success: CleanupRemoveResult,
    error: RpcError,
  }),
  Rpc.make(BRANCH_HYGIENE_WS_METHODS.branchHygieneRestore, {
    payload: BranchRestoreInput,
    success: Schema.Void,
    error: RpcError,
  }),
] as const;

/** Reads, authorized server-side only; the client never guards them. */
export const BRANCH_HYGIENE_RPC_READ_SCOPES = {
  [BRANCH_HYGIENE_WS_METHODS.branchHygieneList]: AuthOrchestrationReadScope,
  [BRANCH_HYGIENE_WS_METHODS.branchHygieneWorktrees]: AuthOrchestrationReadScope,
  [BRANCH_HYGIENE_WS_METHODS.branchHygienePreview]: AuthOrchestrationReadScope,
} as const;

/** Writes, guarded on the client through `permissionAtom` and again on the server. */
export const BRANCH_HYGIENE_CLIENT_GUARDED_RPC_SCOPES = {
  [BRANCH_HYGIENE_WS_METHODS.branchHygieneFetch]: AuthSourceControlWriteScope,
  [BRANCH_HYGIENE_WS_METHODS.branchHygieneRemove]: AuthSourceControlWriteScope,
  [BRANCH_HYGIENE_WS_METHODS.branchHygieneRestore]: AuthSourceControlWriteScope,
} as const;

export const BRANCH_HYGIENE_RPC_INSTRUMENTATION = Object.fromEntries(
  Object.values(BRANCH_HYGIENE_WS_METHODS).map((method) => [method, "branchHygiene"] as const),
) as {
  readonly [
    Method in (typeof BRANCH_HYGIENE_WS_METHODS)[keyof typeof BRANCH_HYGIENE_WS_METHODS]
  ]: "branchHygiene";
};
