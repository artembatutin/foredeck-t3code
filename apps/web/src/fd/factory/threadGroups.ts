import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createFactoryThreadGroupsAtom,
  type FactoryGroupedThreadLabel,
  factoryListUnderParent,
  type FactoryThreadGroup,
  factoryThreadGroupDisclosure,
  type FactoryThreadGroups,
} from "@t3tools/client-runtime/fd/factory";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { environmentSummaries } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";
import { factoryEnvironment } from "./state";

const groupsAtom = createFactoryThreadGroupsAtom({
  environmentsAtom: environmentSummaries.environmentsAtom,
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

/** The owner's choice per author row; closed by default and kept for the session. */
const openFamily = Atom.family((key: string) =>
  Atom.make(false).pipe(Atom.keepAlive, Atom.withLabel(`factory:thread-group-open:${key}`)),
);

/** The sidebar's view of the groups: author rows by their list key, grouped rows' authors. */
export interface FactorySidebarGroups {
  /** Author rows that carry threads under them, by `scopedThreadKey`. */
  readonly authorRowKeys: ReadonlySet<string>;
  /** The row a grouped thread is shown under, by `scopedThreadKey`; any other key is its own. */
  readonly rowKeyOf: (key: string | null) => string | null;
}

const scopedKeyOf = (group: Pick<FactoryThreadGroup, "environmentId" | "authorThreadId">) =>
  scopedThreadKey(scopeThreadRef(group.environmentId, group.authorThreadId));

/** `groups` as list keys, for the sidebar's rows and its drag layout. */
export const factorySidebarGroups = (groups: FactoryThreadGroups): FactorySidebarGroups => {
  const authorByScopedKey = new Map<string, string>();
  for (const group of groups.byAuthor.values()) {
    for (const { threadId } of group.threads) {
      authorByScopedKey.set(
        scopedThreadKey(scopeThreadRef(group.environmentId, threadId)),
        scopedKeyOf(group),
      );
    }
  }
  return {
    authorRowKeys: new Set([...groups.byAuthor.values()].map(scopedKeyOf)),
    rowKeyOf: (key) => (key === null ? null : (authorByScopedKey.get(key) ?? key)),
  };
};

const sidebarGroupsAtom = Atom.make((get) => factorySidebarGroups(get(groupsAtom))).pipe(
  Atom.withLabel("factory:sidebar-thread-groups"),
);

/**
 * The threads the sidebar leaves out of its top level, by thread key: those `underParent` shows
 * under a parent, which the caller reads as every list does, and those under an author row.
 */
export function useFactoryListUnderParent(underParent: ReadonlySet<string>): ReadonlySet<string> {
  return factoryListUnderParent(underParent, useAtomValue(groupsAtom));
}

export function useFactorySidebarGroups(): FactorySidebarGroups {
  return useAtomValue(sidebarGroupsAtom);
}

/**
 * The listed threads search still finds: `searchable` and the threads under an author row that
 * `inScope` admits, since search lists every thread on its own.
 */
export const factorySearchableThreads = <
  T extends {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly archivedAt: string | null;
  },
>(
  searchable: ReadonlyArray<T>,
  threads: ReadonlyArray<T>,
  underAuthor: ReadonlySet<string>,
  inScope: (thread: T) => boolean,
): ReadonlyArray<T> => {
  if (underAuthor.size === 0) return searchable;
  const grouped = threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      underAuthor.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id })) &&
      inScope(thread),
  );
  return grouped.length === 0 ? searchable : [...searchable, ...grouped];
};

const groupedKeysAtom = Atom.make((get) => new Set(get(groupsAtom).authorOf.keys())).pipe(
  Atom.withLabel("factory:grouped-thread-keys"),
);

/** Threads under an author row, by thread key. */
export function useFactoryGroupedThreadKeys(): ReadonlySet<string> {
  return useAtomValue(groupedKeysAtom);
}

/** The author row's group, or null for a row with no threads under it. */
export function useFactoryThreadGroup(ref: ScopedThreadRef): FactoryThreadGroup | null {
  return useAtomValue(groupFamily(threadKey(ref)));
}

/** One value per thread, so a row re-renders only when its own label changes. */
const labelFamily = Atom.family((key: string) =>
  Atom.make((get) => get(groupsAtom).labelOf.get(key) ?? null).pipe(
    Atom.withLabel(`factory:grouped-thread-label:${key}`),
  ),
);

/** The label of a thread that sits under its delivery's author row; null for any other thread. */
export function useFactoryGroupedThreadLabel(
  ref: ScopedThreadRef,
): FactoryGroupedThreadLabel | null {
  return useAtomValue(labelFamily(threadKey(ref)));
}

/**
 * Whether the group shows its threads, and whether the owner may close it: see
 * `factoryThreadGroupDisclosure`, with the routed thread as the open one.
 */
export function useFactoryThreadGroupOpen(group: FactoryThreadGroup) {
  const key = threadKey({ environmentId: group.environmentId, threadId: group.authorThreadId });
  const chosen = useAtomValue(openFamily(key));
  const setChosen = useAtomSet(openFamily(key));
  const route = useThreadRouteRef();
  const { open, held } = factoryThreadGroupDisclosure(group, chosen, route);
  return {
    open,
    held,
    routeThreadId:
      route !== null && route.environmentId === group.environmentId ? route.threadId : null,
    toggle: () => setChosen(!chosen),
  };
}
