import {
  type WorkVersionCountChange,
  workVersionCountChanges,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  WorkItemSummary,
  WorkSourceId,
  WorkStatus,
} from "@t3tools/contracts/fd/work-management";
import { useSyncExternalStore } from "react";

interface Held {
  readonly key: string;
  readonly total: number;
  readonly open: number;
  /** When the write succeeded; it counts until a read newer than this has it. */
  readonly settledAt: number | null;
}

/** Settled changes are dropped this long after they settled, once every read has long had them. */
const FORGET_AFTER_MS = 10 * 60_000;

let held: ReadonlyArray<Held> = [];
const listeners = new Set<() => void>();
const publish = (next: ReadonlyArray<Held>) => {
  held = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const keyOf = (environmentId: EnvironmentId, sourceId: WorkSourceId, version: string) =>
  JSON.stringify([environmentId, sourceId, version.trim().toLowerCase()]);

/**
 * Shows `changes` on the fix version lines until the write settles: a failed write takes them back,
 * a successful one keeps them until the version's counts are read again. Call the returned
 * function once, with whether the write succeeded.
 */
export function holdVersionCounts(
  environmentId: EnvironmentId,
  sourceId: WorkSourceId,
  changes: ReadonlyArray<WorkVersionCountChange>,
): (succeeded: boolean) => void {
  if (changes.length === 0) return () => {};
  const now = Date.now();
  const mine = changes.map((change): Held => ({
    key: keyOf(environmentId, sourceId, change.version),
    total: change.total,
    open: change.open,
    settledAt: null,
  }));
  publish([
    ...held.filter((entry) => entry.settledAt === null || now - entry.settledAt < FORGET_AFTER_MS),
    ...mine,
  ]);
  return (succeeded) => {
    const settledAt = Date.now();
    publish(
      succeeded
        ? held.map((entry) => (mine.includes(entry) ? { ...entry, settledAt } : entry))
        : held.filter((entry) => !mine.includes(entry)),
    );
  };
}

const tagged = (result: unknown) =>
  typeof result === "object" &&
  result !== null &&
  "_tag" in result &&
  (result._tag === "Success" || result._tag === "success");

/** Runs a Work write with `changes` held for it; by default a result tagged success keeps them. */
export async function withVersionCounts<A>(
  environmentId: EnvironmentId,
  sourceId: WorkSourceId,
  changes: ReadonlyArray<WorkVersionCountChange>,
  write: () => Promise<A>,
  succeeded: (result: A) => boolean = tagged,
): Promise<A> {
  const settle = holdVersionCounts(environmentId, sourceId, changes);
  let kept = false;
  try {
    const result = await write();
    kept = succeeded(result);
    return result;
  } finally {
    settle(kept);
  }
}

/**
 * Runs a status write for `item` with its versions' counts held as if it landed in `to`; a status
 * not known before the write (null) holds nothing.
 */
export const withStatusVersionCounts = <A>(
  environmentId: EnvironmentId,
  item: Pick<WorkItemSummary, "ref" | "status" | "fixVersions">,
  to: WorkStatus | null,
  write: () => Promise<A>,
  succeeded?: (result: A) => boolean,
): Promise<A> =>
  withVersionCounts(
    environmentId,
    item.ref.sourceId,
    workVersionCountChanges(item, { status: to }),
    write,
    succeeded,
  );

/**
 * What the held changes add to a version's counts as read at `readAt`: those still writing and
 * those that settled after that read.
 */
export function useHeldVersionCounts(
  environmentId: EnvironmentId,
  sourceId: WorkSourceId,
  version: string,
  readAt: number,
): { readonly total: number; readonly open: number } {
  const entries = useSyncExternalStore(subscribe, () => held);
  const key = keyOf(environmentId, sourceId, version);
  let total = 0;
  let open = 0;
  for (const entry of entries) {
    if (entry.key !== key || (entry.settledAt !== null && entry.settledAt < readAt)) continue;
    total += entry.total;
    open += entry.open;
  }
  return { total, open };
}
