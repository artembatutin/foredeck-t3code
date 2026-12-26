import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useServerConfigs } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { proposalFixRunning } from "./logic";

/** Flips when the review thread starts or ends a run: the agent proposes, then ends its turn. */
const threadActiveAtom = Atom.family((key: string) => {
  const { environmentId, threadId } = JSON.parse(key) as {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  };
  return Atom.make((get) => {
    const shell = get(environmentThreadShells.threadShellAtom({ environmentId, threadId }));
    return shell === null ? null : threadRuntimeIsActive(shell.runtime);
  }).pipe(Atom.withLabel(`agent-review:thread-active:${key}`));
});

export const agentReviewEnvironment = {
  proposal: createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
    label: "environment-data:agent-review:proposal",
    tag: WS_METHODS.agentReviewGet,
    staleTimeMs: 15_000,
    // A fix thread marks its concerns fixed from another thread; nothing announces it here.
    refreshIntervalMs: 30_000,
    refreshIntervalWhile: proposalFixRunning,
    refreshTrigger: ({ environmentId, input }) =>
      threadActiveAtom(JSON.stringify({ environmentId, threadId: input.threadId })),
  }),
};

export const agentReviewCommands = {
  start: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-review:start",
    tag: WS_METHODS.agentReviewStart,
  }),
  setDiscarded: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-review:set-discarded",
    tag: WS_METHODS.agentReviewSetDiscarded,
  }),
  post: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-review:post",
    tag: WS_METHODS.agentReviewPost,
  }),
  // The interval reads while a concern is fixing, so the query must see the fix it started.
  fix: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-review:fix",
    tag: WS_METHODS.agentReviewFix,
    onSuccess: ({ environmentId }, registry, result) =>
      Effect.sync(() =>
        registry.refresh(
          agentReviewEnvironment.proposal({
            environmentId,
            input: { threadId: result.proposal.threadId },
          }),
        ),
      ),
  }),
  // The thread's Agent review row reads the query and must drop the closed review.
  close: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:agent-review:close",
    tag: WS_METHODS.agentReviewClose,
    onSuccess: ({ environmentId }, registry, result) =>
      Effect.sync(() =>
        registry.refresh(
          agentReviewEnvironment.proposal({ environmentId, input: { threadId: result.threadId } }),
        ),
      ),
  }),
};

/** Whether the environment's server serves Agent review. */
export function useAgentReviewSupported(environmentId: EnvironmentId | null): boolean {
  const config = useServerConfigs().get(environmentId ?? ("" as EnvironmentId));
  return environmentId !== null && config?.environment.capabilities.agentReview === true;
}

const DENIED_ATOM = Atom.make(false);

/**
 * Whether an Agent review write can run now: the server serves it, the environment is connected
 * and this device holds the command's grant. The server stays authoritative.
 */
export function useAgentReviewWritable(
  environmentId: EnvironmentId | null,
  command: { readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean> },
): boolean {
  const supported = useAgentReviewSupported(environmentId);
  const connected = useWorkspaceEnvironments().some(
    (environment) =>
      environment.environmentId === environmentId && environment.connectionState === "connected",
  );
  const permitted = useAtomValue(
    environmentId === null ? DENIED_ATOM : command.permissionAtom(environmentId),
  );
  return supported && connected && permitted;
}
