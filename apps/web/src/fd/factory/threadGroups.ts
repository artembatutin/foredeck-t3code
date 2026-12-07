import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createFactoryThreadGroupsAtom,
  factoryListUnderParent,
  type FactoryThreadGroup,
  type FactoryThreadGroups,
} from "@t3tools/client-runtime/fd/factory";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type { FactoryDeliveryListInput } from "@t3tools/contracts/fd/factory";
import { Atom } from "effect/reactivity";

import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { environmentSummaries } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";
import { factoryEnvironment } from "./state";

/** Every delivery, ended ones included, so an ended delivery's threads group as well. */
const ALL_DELIVERIES: FactoryDeliveryListInput = {};

const groupsAtom = createFactoryThreadGroupsAtom({
  environmentsAtom: environmentSummaries.environmentsAtom,
  supported: factoryEnvironment.supported,
  deliveries: (environmentId) =>
    factoryEnvironment.deliveries({ environmentId, input: ALL_DELIVERIES }),
  threadIndex: environmentThreadShells.environmentThreadIndexAtom,
  hiddenThreadKeysAtom: environmentThreadShells.hiddenThreadKeysAtom,
});

const listUnderParentAtom = Atom.make((get) =>
  factoryListUnderParent(get(environmentThreadShells.delegatedUnderParentAtom), get(groupsAtom)),
).pipe(Atom.withLabel("factory:list-under-parent"));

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
 * The threads the sidebar leaves out of its top level, by thread key: those shown under a parent
 * and those under a delivery's author row.
 */
export function useFactoryListUnderParent(): ReadonlySet<string> {
  return useAtomValue(listUnderParentAtom);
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

/**
 * Whether the group shows its threads, and whether the owner may close it: it stays open while
 * one of its threads is the open thread or waits on the owner.
 */
export function useFactoryThreadGroupOpen(group: FactoryThreadGroup) {
  const key = threadKey({ environmentId: group.environmentId, threadId: group.authorThreadId });
  const chosen = useAtomValue(openFamily(key));
  const setChosen = useAtomSet(openFamily(key));
  const route = useThreadRouteRef();
  const routeThreadId =
    route !== null && route.environmentId === group.environmentId ? route.threadId : null;
  const held = group.threads.some(
    (thread) => thread.waitsOnOwner || thread.threadId === routeThreadId,
  );
  return {
    open: held || chosen,
    held,
    routeThreadId,
    toggle: () => setChosen(!chosen),
  };
}
