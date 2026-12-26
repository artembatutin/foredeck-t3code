import { useAtomValue } from "@effect/atom-react";
import {
  createWorkCommands,
  factoryOwnsThread,
  type WorkBoardWorkflows,
  WORK_READ_SCOPE,
  workWorkflowQuery,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkManagementFeature,
  WorkManagementSupport,
  WorkSourceId,
  WorkThreadLink,
  WorkWorkflowStatus,
} from "@t3tools/contracts/fd/work-management";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { threadLinksAtom, workEnvironment, workSupportAtom } from "../work-thread-links";

export { workEnvironment, workSupportAtom };
export const workCommands = createWorkCommands(connectionAtomRuntime);

const EMPTY_LINKS: ReadonlyArray<WorkThreadLink> = [];

/** Every environment that advertises Work, whatever this session may do there. */
export function useWorkSupport(): ReadonlyMap<EnvironmentId, WorkManagementSupport> {
  return useAtomValue(workSupportAtom);
}

/** Environments that advertise Work and that this session may read Work on. */
export function useReadableWorkEnvironments(): ReadonlyArray<EnvironmentId> {
  const support = useWorkSupport();
  const environments = [...support.keys()].toSorted().map((environmentId) => ({ environmentId }));
  const readable = useEnvironmentsWithScope(environments, WORK_READ_SCOPE);
  return environments
    .map(({ environmentId }) => environmentId)
    .filter((environmentId) => readable.has(environmentId));
}

/** Whether any environment advertises Work: the gate for entry points (sidebar, palette). */
export function useWorkSupported(): boolean {
  return useWorkSupport().size > 0;
}

const NO_WORKFLOWS = Atom.make((): WorkBoardWorkflows => ({
  statuses: new Map(),
  priorities: new Map(),
  waiting: false,
}));

/** A source's own statuses, which choose its status marks; null until read or where it has none. */
export function useWorkStatusWorkflow(
  environmentId: EnvironmentId,
  sourceId: WorkSourceId | null,
): ReadonlyArray<WorkWorkflowStatus> | null {
  const support = useWorkSupport();
  const workflows = useAtomValue(
    sourceId === null
      ? NO_WORKFLOWS
      : workEnvironment.workflows({
          environmentId,
          sourceIds: [sourceId],
          supported: workWorkflowQuery(support.get(environmentId), sourceId) !== undefined,
        }),
  );
  return sourceId === null ? null : (workflows.statuses.get(sourceId) ?? null);
}

/** Whether Work can be shown for this environment; passive surfaces render nothing otherwise. */
export function useWorkReadable(environmentId: EnvironmentId | null): boolean {
  const support = useWorkSupport();
  const permitted = useEnvironmentScope(environmentId, WORK_READ_SCOPE);
  return environmentId !== null && support.has(environmentId) && permitted;
}

const EMPTY_THREAD_LINKS_ATOM = Atom.make(
  new Map<ThreadId, ReadonlyArray<WorkThreadLink>>() as ReadonlyMap<
    ThreadId,
    ReadonlyArray<WorkThreadLink>
  >,
);

/** The open links of a thread, for badges that must not cost a request per row. */
export function useThreadWorkLinks(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  enabled: boolean,
): ReadonlyArray<WorkThreadLink> {
  const grouped = useAtomValue(enabled ? threadLinksAtom(environmentId) : EMPTY_THREAD_LINKS_ATOM);
  return grouped.get(threadId) ?? EMPTY_LINKS;
}

/** Whether Factory runs this thread; false until its links load, so ordinary threads never flash. */
export function useFactoryOwnsThread(environmentId: EnvironmentId, threadId: ThreadId): boolean {
  const readable = useWorkReadable(environmentId);
  return factoryOwnsThread(useThreadWorkLinks(environmentId, threadId, readable));
}

const DENIED_ATOM = Atom.make(false);

/**
 * Whether a Work write can run now: the environment advertises the feature, this session holds
 * the command's grant (rechecked on execution) and the environment is connected. Every write
 * control is gated on this; the server stays authoritative.
 */
export function useWorkWritable(
  environmentId: EnvironmentId | null,
  command: { readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean> },
  feature: WorkManagementFeature,
): boolean {
  const support = useWorkSupport();
  const connected = useConnectedEnvironmentIds();
  const permitted = useAtomValue(
    environmentId === null ? DENIED_ATOM : command.permissionAtom(environmentId),
  );
  return (
    environmentId !== null &&
    permitted &&
    connected.includes(environmentId) &&
    support.get(environmentId)?.features.has(feature) === true
  );
}
