import { useAtomValue } from "@effect/atom-react";
import {
  createWorkCommands,
  createWorkEnvironmentAtoms,
  createWorkSupportAtom,
  factoryOwnsThread,
  linksByThread,
  WORK_READ_SCOPE,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type {
  WorkManagementFeature,
  WorkManagementSupport,
  WorkThreadLink,
} from "@t3tools/contracts/fd/work-management";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { environmentServerConfigsAtom } from "../../state/server";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";

export const workEnvironment = createWorkEnvironmentAtoms(connectionAtomRuntime);
export const workCommands = createWorkCommands(connectionAtomRuntime);
const workSupportAtom = createWorkSupportAtom(environmentServerConfigsAtom);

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

/** Whether Work can be shown for this environment; passive surfaces render nothing otherwise. */
export function useWorkReadable(environmentId: EnvironmentId | null): boolean {
  const support = useWorkSupport();
  const permitted = useEnvironmentScope(environmentId, WORK_READ_SCOPE);
  return environmentId !== null && support.has(environmentId) && permitted;
}

/** Open links of one environment grouped by thread, from one request per environment. */
const threadLinksAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const result = get(workEnvironment.links({ environmentId, input: {} }));
    const links = Option.getOrElse(AsyncResult.value(result), () => ({ links: EMPTY_LINKS }));
    return linksByThread(links.links);
  }).pipe(Atom.setIdleTTL(5 * 60_000), Atom.withLabel(`work:thread-links:${environmentId}`)),
);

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

/** Whether Factory runs this thread, read once outside React; false until its links load. */
export function readFactoryOwnsThread(threadRef: ScopedThreadRef): boolean {
  if (!appAtomRegistry.get(workSupportAtom).has(threadRef.environmentId)) return false;
  const grouped = appAtomRegistry.get(threadLinksAtom(threadRef.environmentId));
  return factoryOwnsThread(grouped.get(threadRef.threadId) ?? EMPTY_LINKS);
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
