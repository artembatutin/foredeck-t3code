import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestCheck } from "@t3tools/contracts/pullRequest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** One read of a pull request's checks, as the host answered it. */
export interface PullRequestChecksRead {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  /** Named by a detail read; a checks-only read does not know it. */
  readonly headBranch?: string;
  readonly checks: ReadonlyArray<PullRequestCheck>;
}

/**
 * Checks a feature reports beside the host's own, such as a SonarQube quality gate. The pull
 * request service asks through this on every checks and detail read, so it imports no feature;
 * the default returns the host's checks untouched. It cannot fail: a source that cannot answer
 * leaves the host's checks as they are.
 */
export class PullRequestCheckSources extends Context.Reference<
  (read: PullRequestChecksRead) => Effect.Effect<ReadonlyArray<PullRequestCheck>>
>("t3/fd/pull-request-checks/PullRequestCheckSources", {
  defaultValue: () => (read) => Effect.succeed(read.checks),
}) {}

/**
 * What a feature knows about a pull request that its reviewer should weigh, such as the issues
 * SonarQube still flags, as text for a review prompt; null when there is nothing to say. The
 * default knows nothing, and it cannot fail.
 */
export type PullRequestReviewEvidenceSource = (input: {
  readonly projectId: ProjectId;
  readonly number: number;
}) => Effect.Effect<string | null>;

export class PullRequestReviewEvidence extends Context.Reference<PullRequestReviewEvidenceSource>(
  "t3/fd/pull-request-checks/PullRequestReviewEvidence",
  {
    defaultValue: () => () => Effect.succeed(null),
  },
) {}
