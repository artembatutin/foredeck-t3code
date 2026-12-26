import { CommandId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";

import type { FactoryUsageLimit } from "./pipeline/state.ts";

// Core's recovery arms no reset older than this (`usageLimitRecovery.MAX_OVERDUE_ARM_MS`),
// which is not imported: that module sits on the import cycle `isTerminalRunStatus` describes.
const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

/**
 * The usage limit a failed run hit, when core's recovery can still continue it at the reset: a
 * reset after the run ended and not long past. Undefined for any other run.
 */
export const usageLimitOf = (
  run: OrchestrationV2Run,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem> | undefined,
  nowMs: number,
): FactoryUsageLimit | undefined => {
  const failure = latestRootProviderFailure(run, turnItems ?? []);
  if (failure?.class !== "usage_limit" || failure.resetAt == null) return undefined;
  const resetMs = Date.parse(failure.resetAt);
  const endedMs = DateTime.toEpochMillis(run.completedAt ?? run.requestedAt);
  if (!Number.isFinite(resetMs) || resetMs <= endedMs || nowMs - resetMs > MAX_OVERDUE_ARM_MS) {
    return undefined;
  }
  return {
    resetAt: failure.resetAt,
    instanceId: run.modelSelection.instanceId,
    model: run.modelSelection.model,
  };
};

/** How long past its reset a delivery waits on a limit before it blocks instead. */
const LIMIT_WAIT_GRACE_MS = 30 * 60 * 1000;

/**
 * Whether a limit's reset is so long past that core's continuation is not coming (its thread has a
 * pending request, was settled, or the gate declined it): the delivery blocks rather than waits.
 */
export const limitWaitOverdue = (limit: Pick<FactoryUsageLimit, "resetAt">, nowMs: number) =>
  nowMs - Date.parse(limit.resetAt) > LIMIT_WAIT_GRACE_MS;

/**
 * Arms core's recovery to continue the run at its reset whatever the owner's resume setting, since
 * Factory's stage waits on it. Keyed by run and reset, so arming again replays the first.
 */
export const armLimitResume = (
  threadId: ThreadId,
  runId: RunId,
  limit: FactoryUsageLimit,
): OrchestrationV2Command => ({
  type: "thread.metadata.update",
  commandId: CommandId.make(
    `factory-limit-resume:${threadId}:${runId}:${Date.parse(limit.resetAt)}`,
  ),
  threadId,
  limitRecovery: { runId, resetAt: limit.resetAt, autoResume: true, snooze: false },
});
