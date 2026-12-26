import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useServerConfigs } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { pullRequestEnvironment } from "../../state/pullRequests";
import { environmentThreadShells } from "../../state/threads";
import { proposalFixRunning } from "./logic";

/** Flips when the review thread starts or ends a run: the agent proposes, then ends its turn. */
const threadActiveAtom = Atom.family((key: string) => {
  const { environmentId, threadId } = JSON.parse(key) as {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  };
  return Atom.make((get) => {
    const shell = get(
      environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
    );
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

const command = <
  Tag extends
    | typeof WS_METHODS.agentReviewStart
    | typeof WS_METHODS.agentReviewEdit
    | typeof WS_METHODS.agentReviewSetDiscarded
    | typeof WS_METHODS.agentReviewPost
    | typeof WS_METHODS.agentReviewClose,
>(
  label: string,
  tag: Tag,
) =>
  createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: `environment-data:agent-review:${label}`,
    tag,
  });

export const agentReviewCommands = {
  start: command("start", WS_METHODS.agentReviewStart),
  edit: command("edit", WS_METHODS.agentReviewEdit),
  setDiscarded: command("set-discarded", WS_METHODS.agentReviewSetDiscarded),
  post: command("post", WS_METHODS.agentReviewPost),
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
  close: command("close", WS_METHODS.agentReviewClose),
};

/** Whether the environment's server serves Agent review. */
export function useAgentReviewSupported(environmentId: EnvironmentId | null): boolean {
  const config = useServerConfigs().get(environmentId ?? ("" as EnvironmentId));
  return environmentId !== null && config?.environment.capabilities.agentReview === true;
}

/** Whether the environment serves Agent review and is connected; permission is the caller's. */
export function useAgentReviewAvailable(environmentId: EnvironmentId | null): boolean {
  const supported = useAgentReviewSupported(environmentId);
  const connected = useConnectedEnvironmentIds();
  return supported && environmentId !== null && connected.includes(environmentId);
}

const DENIED_ATOM = Atom.make(false);

/** Whether an Agent review write can run now; the server stays authoritative. */
export function useAgentReviewWritable(
  environmentId: EnvironmentId | null,
  write: { readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean> },
): boolean {
  const available = useAgentReviewAvailable(environmentId);
  const permitted = useAtomValue(
    environmentId === null ? DENIED_ATOM : write.permissionAtom(environmentId),
  );
  return available && permitted;
}

type PullRequestTarget = Parameters<typeof pullRequestEnvironment.activity>[0];

/** How many pages of one diff a read follows; the server places a post's lines the same way. */
const DIFF_PAGES = 10;

function readPatch(
  get: Atom.AtomContext,
  target: Parameters<typeof pullRequestEnvironment.diff>[0],
  stopAt?: (patch: string) => boolean,
): string | null {
  const pages: Array<string> = [];
  let cursor: string | undefined;
  for (let page = 0; page < DIFF_PAGES; page += 1) {
    const diff = get(
      pullRequestEnvironment.diff({
        environmentId: target.environmentId,
        input: { ...target.input, ...(cursor === undefined ? {} : { cursor }) },
      }),
    );
    if (!AsyncResult.isSuccess(diff)) return null;
    pages.push(diff.value.patch);
    if (diff.value.nextCursor === null || stopAt?.(diff.value.patch) === true) break;
    cursor = diff.value.nextCursor;
  }
  return pages.join("\n");
}

/**
 * The patches of the commits pushed since `reviewedSha`, oldest first: `{ patches: null }` when
 * the reviewed commit left the pull request, and null while they load.
 */
export const commitsSinceReviewAtom = Atom.family((key: string) => {
  const { target, reviewedSha } = JSON.parse(key) as {
    readonly target: PullRequestTarget;
    readonly reviewedSha: string;
  };
  return Atom.make((get): { readonly patches: ReadonlyArray<string> | null } | null => {
    const activity = get(pullRequestEnvironment.activity(target));
    if (!AsyncResult.isSuccess(activity)) return null;
    const commits = activity.value.commits.map((commit) => commit.oid);
    const at = commits.indexOf(reviewedSha);
    if (at === -1) return { patches: null };
    const patches: Array<string> = [];
    for (const commit of commits.slice(at + 1)) {
      const patch = readPatch(get, {
        environmentId: target.environmentId,
        input: { ...target.input, commit },
      });
      if (patch === null) return null;
      patches.push(patch);
    }
    return { patches };
  }).pipe(Atom.withLabel(`agent-review:commits-since:${key}`));
});

/** The pull request's diff up to the page that holds `file`, for a concern's lines. */
export const pullRequestPatchAtom = Atom.family((key: string) => {
  const { target, file } = JSON.parse(key) as {
    readonly target: PullRequestTarget;
    readonly file: string;
  };
  return Atom.make((get) => readPatch(get, target, (patch) => patch.includes(` b/${file}\n`))).pipe(
    Atom.withLabel(`agent-review:patch:${key}`),
  );
});
