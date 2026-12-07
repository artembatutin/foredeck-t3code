import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  createFactoryThreadGroupsAtom,
  type FactoryThreadGroup,
} from "@t3tools/client-runtime/fd/factory";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { FactoryDeliveryListInput } from "@t3tools/contracts/fd/factory";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";

import { environmentThreadShells } from "../../state/threads";
import { workspaceConnections } from "../../state/workspace";
import { factoryEnvironment } from "./state";
import { factoryListedThreads } from "./threadList";

/** Every delivery, ended ones included, so an ended delivery's threads group as well. */
const ALL_DELIVERIES: FactoryDeliveryListInput = {};

const groupsAtom = createFactoryThreadGroupsAtom({
  environmentsAtom: workspaceConnections.environmentsAtom,
  supported: factoryEnvironment.supported,
  deliveries: (environmentId) =>
    factoryEnvironment.deliveries({ environmentId, input: ALL_DELIVERIES }),
  threadIndex: environmentThreadShells.environmentThreadIndexAtom,
  hiddenThreadKeysAtom: environmentThreadShells.hiddenThreadKeysAtom,
});

/** One value per author row, so a row re-renders only when its own group changes. */
const groupFamily = Atom.family((key: string) =>
  Atom.make((get) => get(groupsAtom).byAuthor.get(key) ?? null).pipe(
    Atom.withLabel(`factory:thread-group:${key}`),
  ),
);

/** The owner's choice per author row; closed by default and kept for the session. */
const openFamily = Atom.family((key: string) =>
  Atom.make(false).pipe(Atom.keepAlive, Atom.withLabel(`factory:thread-group-open:${key}`)),
);

/** `threads` as the list arranges them; see `factoryListedThreads`. */
export function useFactoryListedThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  searchQuery: string,
): ReadonlyArray<EnvironmentThreadShell> {
  const groups = useAtomValue(groupsAtom);
  return useMemo(
    () => factoryListedThreads(threads, groups, searchQuery),
    [threads, groups, searchQuery],
  );
}

/** The author row's group, or null for a row with no threads under it. */
export function useFactoryThreadGroup(ref: ScopedThreadRef): FactoryThreadGroup | null {
  return useAtomValue(groupFamily(threadKey(ref)));
}

/** Whether the group shows its threads; it stays open while one of them waits on the owner. */
export function useFactoryThreadGroupOpen(group: FactoryThreadGroup) {
  const key = threadKey({ environmentId: group.environmentId, threadId: group.authorThreadId });
  const chosen = useAtomValue(openFamily(key));
  const setChosen = useAtomSet(openFamily(key));
  const held = group.threads.some((thread) => thread.waitsOnOwner);
  return { open: held || chosen, held, toggle: () => setChosen(!chosen) };
}
