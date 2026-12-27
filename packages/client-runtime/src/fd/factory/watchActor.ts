import { FACTORY_CONFLICT_MESSAGE } from "@t3tools/contracts/fd/factory";

import type { ThreadStructure } from "../../state/models.ts";
import type { PullRequestWatchActor } from "../../state/threadExecution.ts";
import type { FactoryStatusPresentation } from "./model.ts";

/**
 * Who acts on a thread whose pull request is watched: its agent while a run is live, else Factory
 * at the stage `factoryThreadStatus` gives the thread. A run is a conflict turn by the message that
 * started it, which a later message steering the same run does not change.
 */
export const pullRequestWatchActor = (input: {
  readonly working: boolean;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly factory: Pick<FactoryStatusPresentation, "word"> | null;
}): PullRequestWatchActor | null => {
  if (!input.working) {
    return input.factory === null ? null : { type: "factory", stage: input.factory.word };
  }
  const runId = input.turnItems.findLast((item) => item.type === "user_message")?.runId ?? null;
  return {
    type: "agent",
    fixingConflict:
      runId !== null &&
      input.turnItems.some(
        (item) =>
          item.type === "user_message" &&
          item.runId === runId &&
          item.messageId.startsWith(FACTORY_CONFLICT_MESSAGE),
      ),
  };
};
