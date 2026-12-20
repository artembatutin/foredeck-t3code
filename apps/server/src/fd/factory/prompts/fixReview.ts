import type { FactoryListedRepository } from "./repositories.ts";
import type { FactoryReview } from "@t3tools/contracts/fd/factory";

import type { FactoryReviewBlockingRule } from "../review/validate.ts";
import { ASK_OWNER } from "./author.ts";
import {
  describeFinding,
  type FactoryReviewFinding,
  repairRepositoriesSections,
  repairRules,
} from "./repair.ts";

type Evidence = {
  readonly blockingReasons: ReadonlyArray<{ readonly rule: string; readonly description: string }>;
  readonly review: Pick<FactoryReview, "acceptance" | "findings">;
  /** An integrate review's criteria; absent for a task's own review. */
  readonly criteria?: ReadonlyArray<{ readonly criterion: number; readonly text: string }>;
};

const stateText = (text: string | undefined) =>
  text === undefined ? "" : `: ${JSON.stringify(text)}`;

/** The criterion a `criterion_*` reason names, from the description `validate.ts` wrote. */
const namedCriterion = (description: string) => Number(/^Criterion (\d+)\b/.exec(description)?.[1]);

/** Keyed by every rule `validate.ts` reports, so a new rule fails to typecheck until it is stated. */
const stateReason: Record<
  FactoryReviewBlockingRule,
  (evidence: Evidence, description: string) => string | null
> = {
  changes_required: (evidence) =>
    evidence.review.findings.length === 0
      ? "The verdict is changes-required, though the review lists no finding."
      : "The verdict is changes-required.",
  // The prompt's findings list each blocking finding in full.
  blocking_finding: () => null,
  missing_evidence: (_evidence, description) => description,
  criterion_not_verified: (evidence, description) => {
    const criterion = namedCriterion(description);
    const check = evidence.review.acceptance.find((entry) => entry.criterion === criterion);
    if (check === undefined) return description;
    const text =
      evidence.criteria?.find((planned) => planned.criterion === criterion)?.text ??
      check.requirement;
    return `Criterion ${criterion} is ${check.status}${stateText(text)}. The review found: ${check.evidence}`;
  },
  criterion_absent: (evidence, description) => {
    const criterion = namedCriterion(description);
    const text = evidence.criteria?.find((planned) => planned.criterion === criterion)?.text;
    return text === undefined
      ? description
      : `Criterion ${criterion} has no acceptance entry${stateText(text)}.`;
  },
};

const isBlockingRule = (rule: string): rule is FactoryReviewBlockingRule =>
  Object.hasOwn(stateReason, rule);

/**
 * Each reason the validator reported for blocking the review besides its findings, in its order.
 * An unverified criterion carries its text (the approved integrate criterion or else the reviewer's
 * `requirement`) and what the reviewer found; a rule this build does not know keeps its description.
 */
export const otherBlockingReasons = (evidence: Evidence): string[] =>
  evidence.blockingReasons.flatMap(({ rule, description }) => {
    const stated = isBlockingRule(rule) ? stateReason[rule](evidence, description) : description;
    return stated === null ? [] : [stated];
  });

/**
 * The repair turn an author gets when an accepted review blocks its commit: the findings to fix
 * and the review's other blocking reasons. The reply is what the next review round checks.
 */
export const renderFixReviewPrompt = (input: {
  readonly rulesOverride?: string | undefined;
  /** The commit the review judged. */
  readonly headSha: string;
  readonly findings: ReadonlyArray<FactoryReviewFinding>;
  /** Blocking reasons that are not findings, from `otherBlockingReasons`. */
  readonly otherReasons: ReadonlyArray<string>;
  readonly branch: string;
  /** This fix-review round, from 1. */
  readonly round: number;
  /** The project's verify command as one line, from the delivery's last receipt; none without one. */
  readonly verifyCommand?: string | undefined;
  /** A project of several repositories: each one, as the author's list names it. */
  readonly repositories?: ReadonlyArray<FactoryListedRepository> | undefined;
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
    ...repairRepositoriesSections(input.branch, input.repositories),
    ASK_OWNER,
    input.rulesOverride ??
      repairRules({
        branch: input.branch,
        round: input.round,
        verifyCommand: input.verifyCommand,
      }),
    "Finish with a reply that goes through the findings by id: what you changed for each and the committed tests that cover it, or why it needs no change. The reviewer checks your reply against the code.",
  ].join("\n\n");
};
