import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../../state/runtime.ts";

/**
 * One client's view of a project's branches and worktrees. Nothing is pushed: each page is read
 * when shown, and read again when `changes` moves, which the client does after it changed something.
 */
export function createBranchHygieneEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const changes = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`branch-hygiene:changes:${environmentId}`)),
  );
  const refreshTrigger = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    changes(environmentId);
  const scheduler = createAtomCommandScheduler();
  const serialPerEnvironment = {
    mode: "serial",
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  } as const;
  return {
    changes,
    branches: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:branch-hygiene:branches",
      tag: WS_METHODS.branchHygieneList,
      staleTimeMs: 30_000,
      refreshTrigger,
    }),
    worktrees: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:branch-hygiene:worktrees",
      tag: WS_METHODS.branchHygieneWorktrees,
      staleTimeMs: 30_000,
      refreshTrigger,
    }),
    /** What a cleanup would remove, read each time it is asked for. */
    preview: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:branch-hygiene:preview",
      tag: WS_METHODS.branchHygienePreview,
      staleTimeMs: 0,
      refreshTrigger,
    }),
    fetch: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:branch-hygiene:fetch",
      tag: WS_METHODS.branchHygieneFetch,
      scheduler,
      concurrency: serialPerEnvironment,
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:branch-hygiene:remove",
      tag: WS_METHODS.branchHygieneRemove,
      scheduler,
      concurrency: serialPerEnvironment,
    }),
    restore: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:branch-hygiene:restore",
      tag: WS_METHODS.branchHygieneRestore,
      scheduler,
      concurrency: serialPerEnvironment,
    }),
  };
}
