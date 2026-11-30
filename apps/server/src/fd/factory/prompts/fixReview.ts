import type { FactoryReview } from "@t3tools/contracts/fd/factory";

import { describeFinding, type FactoryReviewFinding, repairRules } from "./repair.ts";

/**
 * A blocking review's reasons besides its findings: missing evidence as judged, then each
 * criterion it left unverified with its text, the approved integrate criterion or else the
 * reviewer's `requirement`, and what the reviewer found. Mirrors `validate.ts`'s blocking reasons.
 */
export const otherBlockingReasons = (evidence: {
  readonly blockingReasons: ReadonlyArray<{ readonly rule: string; readonly description: string }>;
  readonly review: Pick<FactoryReview, "acceptance">;
  /** An integrate review's criteria; absent for a task's own review. */
  readonly criteria?: ReadonlyArray<{ readonly criterion: number; readonly text: string }>;
}): string[] => {
  const planned = new Map(evidence.criteria?.map(({ criterion, text }) => [criterion, text]));
  const answered = new Set(evidence.review.acceptance.map((check) => check.criterion));
  return [
    ...evidence.blockingReasons
      .filter(({ rule }) => rule === "missing_evidence")
      .map(({ description }) => description),
    ...evidence.review.acceptance.flatMap(({ criterion, requirement, status, evidence: found }) => {
      if (status === "verified") return [];
      const text = planned.get(criterion) ?? requirement;
      const stated = text === undefined ? "" : `: ${JSON.stringify(text)}`;
      return [`Criterion ${criterion} is ${status}${stated}. The review found: ${found}`];
    }),
    ...[...planned]
      .filter(([criterion]) => !answered.has(criterion))
      .map(
        ([criterion, text]) =>
          `Criterion ${criterion} has no acceptance entry: ${JSON.stringify(text)}.`,
      ),
  ];
};

/**
 * The repair turn an author gets when an accepted review blocks its commit: the findings to fix
 * and the review's other blocking reasons. The reply is what the next review round checks.
 */
export const renderFixReviewPrompt = (input: {
  readonly rulesOverride?: string | undefined;
  /** The commit the review judged. */
  readonly headSha: string;
  readonly findings: ReadonlyArray<FactoryReviewFinding>;
  /** Blocking reasons that are not findings: criteria not verified, missing evidence. */
  readonly otherReasons: ReadonlyArray<string>;
  readonly branch: string;
  /** This fix-review round, from 1. */
  readonly round: number;
}): string => {
  const blocking = [
    ...(input.findings.length === 0
      ? []
      : [`Findings to fix:\n${input.findings.map(describeFinding).join("\n")}`]),
    ...(input.otherReasons.length === 0
      ? []
      : [`Also blocking:\n${input.otherReasons.map((reason) => `- ${reason}`).join("\n")}`]),
  ];
  return [
    `An independent review of commit ${input.headSha} on branch \`${input.branch}\` requires changes before it can be accepted.`,
    ...blocking,
    "Your task: address each of these in this worktree, then stop. If you are sure a finding is wrong, leave that code as it is and say why, with evidence.",
    input.rulesOverride ?? repairRules({ branch: input.branch, round: input.round }),
    "Finish with a reply that goes through the findings by id: what you changed for each and the committed tests that cover it, or why it needs no change. The reviewer checks your reply against the code.",
  ].join("\n\n");
};
