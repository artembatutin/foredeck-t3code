import {
  factoryTopLevelThreads,
  type FactoryThreadGroups,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

/**
 * The threads the mobile list arranges: without those under a delivery's author row, except while
 * searching, which lists every thread on its own.
 */
export const factoryListedThreads = <
  T extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(
  threads: ReadonlyArray<T>,
  groups: FactoryThreadGroups,
  searchQuery: string,
): ReadonlyArray<T> =>
  searchQuery.trim() === "" ? factoryTopLevelThreads(threads, groups) : threads;
