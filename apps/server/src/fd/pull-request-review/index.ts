import * as Layer from "effect/Layer";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as PullRequestReviewService from "./PullRequestReviewService.ts";
import * as ReviewMigrations from "./persistence/ReviewMigrations.ts";
import * as ReviewStore from "./persistence/ReviewStore.ts";
import * as ReviewPorts from "./ReviewPorts.ts";
import * as ReviewReactor from "./ReviewReactor.ts";

export { PullRequestReviewService } from "./PullRequestReviewService.ts";
export { toolLayer as pullRequestReviewToolLayer } from "./mcp/handlers.ts";
export { PullRequestReviewToolkit } from "./mcp/tools.ts";

/**
 * The review service for transports, with its store on its own migration ledger; needs the SQL
 * client, the project and settings stores, Git, the pull request service, thread launches and the
 * thread projections.
 */
export const layerLive = PullRequestReviewService.layer.pipe(
  Layer.provide(ReviewPorts.layer.pipe(Layer.provide(ProjectionStore.layer))),
  Layer.provide(ReviewStore.layer.pipe(Layer.provide(ReviewMigrations.layer))),
);

/** Records fix threads' commits as their runs end; needs the service and the orchestrator. */
export const workerLayer = ReviewReactor.layer;
