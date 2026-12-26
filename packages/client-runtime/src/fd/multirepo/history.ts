import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { mSource, msg, plural, part } from "gt-i18n";
import type { M } from "gt-i18n";
import { selectRepositoryCheckpoints } from "./checkpointSelection.ts";

/** All repository groups use the same recorded turn, including unavailable siblings. */
export function repositoryHistoryGroups(
  projection: OrchestrationV2ThreadProjection,
  runId: RunId | null,
  resolve: M = mSource,
) {
  const toTurnCount =
    runId === null
      ? projection.checkpoints
          .filter(
            (checkpoint) =>
              (projection.thread.workspaceBinding?.repositories.length ?? 0) > 1 ||
              (checkpoint.status === "ready" &&
                projection.runs.some(
                  (run) => run.id === checkpoint.runId && run.status === "completed",
                )),
          )
          .reduce((maximum, checkpoint) => Math.max(maximum, checkpoint.appRunOrdinal ?? 0), 0)
      : (projection.runs.find((run) => run.id === runId)?.ordinal ??
        projection.checkpoints.find((checkpoint) => checkpoint.runId === runId)?.appRunOrdinal ??
        0);
  return {
    toTurnCount,
    groups: (projection.thread.workspaceBinding?.repositories ?? []).map((repository) => {
      const checkpoints = selectRepositoryCheckpoints(projection, repository.id);
      const snapshot = (runId === null ? projection.checkpoints : checkpoints).find(
        (checkpoint) =>
          checkpoint.appRunOrdinal === toTurnCount &&
          projection.checkpointScopes.some(
            (scope) => scope.id === checkpoint.scopeId && scope.repository?.id === repository.id,
          ),
      );
      const baselineReady = projection.checkpoints.some(
        (checkpoint) =>
          checkpoint.ordinalWithinScope === 0 &&
          checkpoint.status === "ready" &&
          projection.checkpointScopes.some(
            (scope) => scope.id === checkpoint.scopeId && scope.repository?.id === repository.id,
          ),
      );
      const available = snapshot?.status === "ready" && (runId !== null || baselineReady);
      const incomplete = checkpoints.some(
        (checkpoint) =>
          checkpoint.appRunOrdinal !== null &&
          checkpoint.appRunOrdinal <= toTurnCount &&
          checkpoint.status !== "ready",
      );
      return {
        repository,
        available,
        message: !available
          ? resolve(msg("Snapshot unavailable"))
          : runId === null
            ? incomplete
              ? resolve(msg("Combined diff available; some turn snapshots are unavailable"))
              : resolve(msg("Combined conversation diff"))
            : snapshot.filesAvailable === false
              ? resolve(msg("File list unavailable"))
              : resolve(
                  msg`${plural({ count: snapshot.files.length }, { one: part`${{ count: snapshot.files.length }} changed file`, other: part`${{ count: snapshot.files.length }} changed files` })}`,
                ),
        files: available && runId !== null ? snapshot.files : [],
      };
    }),
  };
}
