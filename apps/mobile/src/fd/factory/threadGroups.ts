import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createFactoryThreadGroupsAtom,
  factoryGroupedThreadLabel,
  type FactoryGroupedThreadLabel,
  type FactoryThreadGroup,
  factoryThreadGroupDisclosure,
} from "@t3tools/client-runtime/fd/factory";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react-native";
import { createContext, use, useMemo } from "react";

import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { environmentThreadShells } from "../../state/threads";
import { workspaceConnections } from "../../state/workspace";
import { factoryEnvironment } from "./state";
import { factoryListedThreads } from "./threadList";

const groupsAtom = createFactoryThreadGroupsAtom({
  environmentsAtom: workspaceConnections.environmentsAtom,
  factory: factoryEnvironment,
  threadIndex: environmentThreadShells.environmentThreadIndexAtom,
  hiddenThreadKeysAtom: environmentThreadShells.hiddenThreadKeysAtom,
});

/** One value per author row, so a row re-renders only when its own group changes. */
const groupFamily = Atom.family((key: string) =>
  Atom.make((get) => get(groupsAtom).byAuthor.get(key) ?? null).pipe(
    Atom.withLabel(`factory:thread-group:${key}`),
  ),
);

/** One value per thread, so a row re-renders only when its own label changes. */
const labelFamily = Atom.family((key: string) =>
  Atom.make((get) => get(groupsAtom).labelOf.get(key) ?? null).pipe(
    Atom.withLabel(`factory:grouped-thread-label:${key}`),
  ),
);

/** The owner's choice per author row; closed by default and kept for the session. */
const openFamily = Atom.family((key: string) =>
  Atom.make(false).pipe(Atom.keepAlive, Atom.withLabel(`factory:thread-group-open:${key}`)),
);

/**
 * The open thread's key (`scopedThreadKey`) where a list sits beside it, for a list the native
 * primary column does not hold; null where no thread is open beside the list.
 */
export const FactoryOpenThreadContext = createContext<string | null>(null);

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

/** The label of a thread that sits under its delivery's author row; null for any other thread. */
export function useFactoryGroupedThreadLabel(
  ref: ScopedThreadRef,
): FactoryGroupedThreadLabel | null {
  return useAtomValue(labelFamily(threadKey(ref)));
}

/** Each grouped thread's worded label, for lists that word their own rows such as the palette. */
export function useFactoryGroupedThreadLabels(): (ref: ScopedThreadRef) => string | null {
  const groups = useAtomValue(groupsAtom);
  const messages = useMessages();
  return useMemo(
    () => (ref: ScopedThreadRef) => {
      const label = groups.labelOf.get(threadKey(ref));
      return label === undefined ? null : factoryGroupedThreadLabel(label, messages);
    },
    [groups, messages],
  );
}

/**
 * Whether the group shows its threads, and whether the owner may close it: see
 * `factoryThreadGroupDisclosure`, with the thread open beside the list as the open one.
 */
export function useFactoryThreadGroupOpen(group: FactoryThreadGroup) {
  const key = threadKey({ environmentId: group.environmentId, threadId: group.authorThreadId });
  const chosen = useAtomValue(openFamily(key));
  const setChosen = useAtomSet(openFamily(key));
  const listOpenThreadKey = use(FactoryOpenThreadContext);
  const primaryColumn = use(NativePrimaryColumnContext);
  const openThreadKey = listOpenThreadKey ?? primaryColumn?.selectedThreadKey ?? null;
  const openThread = openThreadKey === null ? null : parseScopedThreadKey(openThreadKey);
  const { open, held } = factoryThreadGroupDisclosure(group, chosen, openThread);
  return {
    open,
    held,
    openThreadId:
      openThread !== null && openThread.environmentId === group.environmentId
        ? openThread.threadId
        : null,
    toggle: () => setChosen(!chosen),
  };
}
