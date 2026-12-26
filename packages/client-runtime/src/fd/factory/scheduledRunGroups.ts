import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import type { FactoryGroupedThread, FactoryThreadGroup } from "./threadGroups.ts";

/** What the stacking reads of a listed thread a scheduled task's run started. */
export interface ScheduledRunThread {
  readonly threadId: ThreadId;
  /** The task and project the run belongs to; runs stack only with the same key. */
  readonly stackKey: string;
  /** Creation, in epoch milliseconds. */
  readonly createdAt: number;
  /** The run asks its owner something: an approval, an answer, or a failure not yet settled. */
  readonly waitsOnOwner: boolean;
}

/** The run a listed top-level shell is, or null for a thread no scheduled task started. */
export const scheduledRunOf = (
  thread: Pick<
    OrchestrationV2ThreadShell,
    | "id"
    | "projectId"
    | "scheduledTaskId"
    | "lineage"
    | "createdAt"
    | "status"
    | "pendingRuntimeRequest"
    | "settledOverride"
  >,
): ScheduledRunThread | null => {
  if (thread.scheduledTaskId === undefined || thread.lineage.parentThreadId !== null) return null;
  return {
    threadId: thread.id,
    stackKey: `${thread.projectId}\u0000${thread.scheduledTaskId}`,
    createdAt: DateTime.toEpochMillis(thread.createdAt),
    waitsOnOwner:
      thread.pendingRuntimeRequest != null ||
      (thread.status === "failed" && thread.settledOverride !== "settled"),
  };
};

/**
 * One group per scheduled task with two or more runs listed: the newest run keeps its row and the
 * older ones sit under it, newest first. A run that waits on its owner, or that `claimed` already
 * places (a delivery's thread), keeps its own row and is not counted.
 */
export const scheduledRunGroups = (
  environmentId: EnvironmentId,
  runs: ReadonlyArray<ScheduledRunThread>,
  claimed: ReadonlySet<ThreadId>,
): ReadonlyArray<FactoryThreadGroup> => {
  const byTask = new Map<string, Array<ScheduledRunThread>>();
  for (const run of runs) {
    if (run.waitsOnOwner || claimed.has(run.threadId)) continue;
    const stack = byTask.get(run.stackKey);
    if (stack === undefined) byTask.set(run.stackKey, [run]);
    else stack.push(run);
  }
  const groups: Array<FactoryThreadGroup> = [];
  for (const stack of byTask.values()) {
    if (stack.length < 2) continue;
    const [newest, ...older] = [...stack].sort(
      (left, right) =>
        right.createdAt - left.createdAt || (left.threadId < right.threadId ? 1 : -1),
    );
    groups.push({
      kind: "scheduledTask",
      environmentId,
      authorThreadId: newest!.threadId,
      threads: older.map((run): FactoryGroupedThread => ({
        threadId: run.threadId,
        label: { kind: "run", createdAt: run.createdAt },
        waitsOnOwner: false,
      })),
    });
  }
  return groups;
};
