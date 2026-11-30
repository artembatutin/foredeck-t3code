import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  PullRequestCheckSources,
  PullRequestReviewEvidence,
} from "../pull-request-checks/index.ts";
import * as CodeQualityService from "./CodeQualityService.ts";

/** Puts the quality gate among a pull request's checks wherever the server reads them. */
export const layerChecks = Layer.effect(
  PullRequestCheckSources,
  Effect.gen(function* () {
    return (yield* CodeQualityService.CodeQualityService).checks;
  }),
);

/** Hands a pull request's unresolved SonarQube issues to whoever reviews it. */
export const layerReviewEvidence = Layer.effect(
  PullRequestReviewEvidence,
  Effect.gen(function* () {
    return (yield* CodeQualityService.CodeQualityService).reviewEvidence;
  }),
);
