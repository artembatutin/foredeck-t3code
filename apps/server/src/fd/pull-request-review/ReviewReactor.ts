import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { isTerminalRunStatus } from "../../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../../serverActivation.ts";
import { PullRequestReviewService } from "./PullRequestReviewService.ts";

/**
 * Marks a fix thread's concerns fixed when one of its runs ends with a new commit in the review's
 * worktree. The tail is live only: a fix whose run ended while the server was down stays fixing.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const engine = yield* Orchestrator.OrchestratorV2;
    const reviews = yield* PullRequestReviewService;
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) =>
        event.type === "run.updated" && isTerminalRunStatus(event.payload.status)
          ? reviews
              .runEnded(event.payload.threadId)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("pull request review could not record a fix", cause),
                ),
              )
          : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("pull request review thread event stream failed", cause),
        ),
      ),
    );
  }),
);
