import {
  createWorkEnvironmentAtoms,
  createWorkSupportAtom,
  factoryOwnsThread,
  linksByThread,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { WorkThreadLink } from "@t3tools/contracts/fd/work-management";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentServerConfigsAtom } from "../../state/server";

export const workEnvironment = createWorkEnvironmentAtoms(connectionAtomRuntime);
export const workSupportAtom = createWorkSupportAtom(environmentServerConfigsAtom);

const EMPTY_LINKS: ReadonlyArray<WorkThreadLink> = [];

/** Open links of one environment grouped by thread, from one request per environment. */
export const threadLinksAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const result = get(workEnvironment.links({ environmentId, input: {} }));
    const links = Option.getOrElse(AsyncResult.value(result), () => ({ links: EMPTY_LINKS }));
    return linksByThread(links.links);
  }).pipe(Atom.setIdleTTL(5 * 60_000), Atom.withLabel(`work:thread-links:${environmentId}`)),
);

/** Whether Factory runs this thread, read once outside React; false until its links load. */
export function readFactoryOwnsThread(threadRef: ScopedThreadRef): boolean {
  if (!appAtomRegistry.get(workSupportAtom).has(threadRef.environmentId)) return false;
  const grouped = appAtomRegistry.get(threadLinksAtom(threadRef.environmentId));
  return factoryOwnsThread(grouped.get(threadRef.threadId) ?? EMPTY_LINKS);
}
