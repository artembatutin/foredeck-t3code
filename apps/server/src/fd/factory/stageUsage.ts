import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import type { FactoryStageRunUsage } from "@t3tools/contracts/fd/factory";
import * as Effect from "effect/Effect";

import type * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";

/**
 * What one run's provider turns used: their input, cached input and output summed, and the
 * highest context any reached. Undefined when no turn reports usage, as on a provider that
 * reports `unavailable`.
 */
const sumTurnUsage = (
  turns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "tokenUsage" | "turnTokenUsage">>,
): FactoryStageRunUsage | undefined => {
  let reported = false;
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let outputTokens = 0;
  let peakContextTokens: number | undefined;
  for (const { tokenUsage, turnTokenUsage } of turns) {
    if (turnTokenUsage !== undefined && turnTokenUsage.usageStatus !== "unavailable") {
      reported = true;
      inputTokens += turnTokenUsage.inputTokens ?? 0;
      cachedInputTokens += turnTokenUsage.cachedInputTokens ?? 0;
      outputTokens += turnTokenUsage.outputTokens ?? 0;
    }
    if (tokenUsage !== undefined) {
      peakContextTokens = Math.max(peakContextTokens ?? 0, tokenUsage.usedTokens);
    }
  }
  if (!reported) return undefined;
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    ...(peakContextTokens === undefined ? {} : { peakContextTokens }),
  };
};

/**
 * Each run's usage, read from its thread's projected run attempts and their provider turns. A
 * repair on the author's thread is a run of its own, so it counts only its own turns. A thread
 * that is gone reads as no usage.
 */
export const readStageUsage = (projections: ProjectionStore.ProjectionStoreV2["Service"]) =>
  Effect.fn("FactoryStageUsage.read")(function* (
    runs: ReadonlyArray<{ readonly threadId: ThreadId | null; readonly runId: RunId | null }>,
  ) {
    const runsByThread = new Map<ThreadId, Set<RunId>>();
    for (const { threadId, runId } of runs) {
      if (threadId === null || runId === null) continue;
      const ids = runsByThread.get(threadId) ?? new Set<RunId>();
      ids.add(runId);
      runsByThread.set(threadId, ids);
    }
    const usage = new Map<RunId, FactoryStageRunUsage>();
    for (const [threadId, runIds] of runsByThread) {
      const read = yield* Effect.gen(function* () {
        const { attempts } = yield* projections.getThreadRecords(threadId, ["attempts"]);
        const runOfAttempt = new Map(
          attempts.flatMap((attempt) =>
            runIds.has(attempt.runId) ? [[attempt.id, attempt.runId] as const] : [],
          ),
        );
        if (runOfAttempt.size === 0) return [];
        const { providerTurns } = yield* projections.getThreadRecords(threadId, ["providerTurns"], {
          providerTurnAttemptIds: [...runOfAttempt.keys()],
        });
        return providerTurns.flatMap((turn) => {
          const runId =
            turn.runAttemptId === null ? undefined : runOfAttempt.get(turn.runAttemptId);
          return runId === undefined ? [] : [{ runId, turn }];
        });
      }).pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed([]) }));
      for (const runId of runIds) {
        const summed = sumTurnUsage(
          read.flatMap((entry) => (entry.runId === runId ? [entry.turn] : [])),
        );
        if (summed !== undefined) usage.set(runId, summed);
      }
    }
    return usage;
  });
