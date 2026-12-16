import type {
  FactoryCriterionCheck,
  FactoryFindingSeverity,
  FactoryReview,
  FactoryReviewSummary,
} from "@t3tools/contracts/fd/factory";

import { namesAiTool } from "../git/publishedText.ts";
import { findingLocation } from "./location.ts";

/** What a review is judged against. */
export interface FactoryReviewContext {
  /** The task's planned acceptance criteria; null for a single item without a plan. */
  readonly criteriaCount: number | null;
  /** The project's `blockingSeverities`. */
  readonly blockingSeverities: ReadonlyArray<FactoryFindingSeverity>;
  /**
   * The class each criterion got when the delivery started, by number; a criterion without one
   * is checked in review. Absent for a review with none, such as an integrate review.
   */
  readonly criterionClasses?: ReadonlyArray<{
    readonly criterion: number;
    readonly check: FactoryCriterionCheck;
  }>;
  /**
   * A workspace of several repositories: each one's path in it, which a finding's `repository`
   * names. Absent for a project of one repository, whose findings name none.
   */
  readonly repositories?: ReadonlyArray<string>;
}

export type FactoryReviewProblemRule =
  | "duplicate_finding_id"
  | "finding_repository_missing"
  | "finding_repository_unknown"
  | "finding_path_outside_repository"
  | "repeated_criterion"
  | "criterion_out_of_range"
  | "requirement_missing"
  | "requirement_names_ai_tool"
  | "evidence_names_ai_tool"
  | "criterion_class_mismatch"
  | "evidence_path_missing"
  | "evidence_path_outside_worktree"
  | "evidence_not_changed";

/** A structural problem the reviewer can correct, so the description says exactly what to fix. */
export interface FactoryReviewProblem {
  readonly rule: FactoryReviewProblemRule;
  readonly description: string;
}

export type FactoryReviewBlockingRule =
  | "changes_required"
  | "blocking_finding"
  | "missing_evidence"
  | "criterion_not_verified"
  | "criterion_absent";

export interface FactoryReviewBlockingReason {
  readonly rule: FactoryReviewBlockingRule;
  /** Bounded; the full review stays in the delivery's evidence. */
  readonly description: string;
}

type FindingCounts = FactoryReviewSummary["findings"];

type FactoryAcceptanceEntry = FactoryReview["acceptance"][number];

/**
 * Whether review checks the criterion: one the reviewer left to the pull request stage or the
 * owner never blocks a review, whatever its status.
 */
export const checkedInReview = (check: FactoryAcceptanceEntry) =>
  (check.checked_at ?? "review") === "review";

/**
 * An invalid review goes back to the reviewer and is never judged; a valid one blocks the task
 * (port of Looper's `validateReview`) or passes, and carries the counts its summary shows.
 */
export type FactoryReviewValidation =
  | { readonly status: "invalid"; readonly problems: ReadonlyArray<FactoryReviewProblem> }
  | {
      readonly status: "blocking";
      readonly reasons: ReadonlyArray<FactoryReviewBlockingReason>;
      readonly findings: FindingCounts;
    }
  | { readonly status: "passing"; readonly findings: FindingCounts };

const MAX_QUOTED = 120;

const quote = (text: string) =>
  JSON.stringify(text.length > MAX_QUOTED ? `${text.slice(0, MAX_QUOTED)}…` : text);

/** Values that occur more than once, with their counts, in first-seen order. */
const repeats = <T>(values: ReadonlyArray<T>) => {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].filter(([, count]) => count > 1);
};

const listed = (repositories: ReadonlyArray<string>) =>
  repositories.map((repository) => JSON.stringify(repository)).join(", ");

/**
 * Problems with where a finding is: in a workspace it names one of its repositories and a path
 * no other repository nested in that one holds; in a single repository it names none.
 */
const findingPlaceProblems = (
  finding: FactoryReview["findings"][number],
  repositories: ReadonlyArray<string> | undefined,
): FactoryReviewProblem[] => {
  const id = quote(finding.id);
  const { repository } = finding;
  if (repositories === undefined) {
    return repository === undefined
      ? []
      : [
          {
            rule: "finding_repository_unknown",
            description: `Finding ${id} names repository ${quote(repository)}, but this delivery is one repository; leave its repository out.`,
          },
        ];
  }
  if (repository === undefined) {
    return [
      {
        rule: "finding_repository_missing",
        description: `Finding ${id} names no repository; set its repository to the one its file is in: ${listed(repositories)}.`,
      },
    ];
  }
  if (!repositories.includes(repository)) {
    return [
      {
        rule: "finding_repository_unknown",
        description: `Finding ${id} names repository ${quote(repository)}, which this delivery does not have; name one of ${listed(repositories)}.`,
      },
    ];
  }
  // A repository nested in this one holds the path, so this one's commits cannot change it.
  const prefix = repository === "" ? "" : `${repository}/`;
  const inWorkspace = `${prefix}${finding.file}`;
  const nested = repositories.find(
    (other) =>
      other !== repository && other.startsWith(prefix) && inWorkspace.startsWith(`${other}/`),
  );
  return nested === undefined
    ? []
    : [
        {
          rule: "finding_path_outside_repository",
          description: `Finding ${id} puts ${quote(finding.file)} in repository ${quote(repository)}, but that path is inside repository ${quote(nested)}; name that repository and the path relative to it.`,
        },
      ];
};

const structuralProblems = (
  review: FactoryReview,
  { criteriaCount, criterionClasses = [], repositories }: FactoryReviewContext,
): FactoryReviewProblem[] => {
  const problems: FactoryReviewProblem[] = [];
  for (const finding of review.findings) {
    problems.push(...findingPlaceProblems(finding, repositories));
  }
  // A reviewer never reclasses a criterion: the delivery's classes decide which ones block.
  for (const check of review.acceptance) {
    const classed =
      criterionClasses.find(({ criterion }) => criterion === check.criterion)?.check ?? "review";
    if ((check.checked_at ?? "review") !== classed) {
      problems.push({
        rule: "criterion_class_mismatch",
        description: `Criterion ${check.criterion} is classed "${classed}" for this delivery since it started; set its checked_at to "${classed}".`,
      });
    }
  }
  for (const [id, count] of repeats(review.findings.map((finding) => finding.id))) {
    problems.push({
      rule: "duplicate_finding_id",
      description: `Finding id ${quote(id)} is used ${count} times; give each finding its own id.`,
    });
  }
  const criteria = review.acceptance.map((check) => check.criterion);
  for (const [criterion, count] of repeats(criteria)) {
    problems.push({
      rule: "repeated_criterion",
      description: `Criterion ${criterion} has ${count} acceptance entries; submit one per criterion.`,
    });
  }
  if (criteriaCount !== null) {
    for (const criterion of new Set(criteria)) {
      if (criterion > criteriaCount) {
        problems.push({
          rule: "criterion_out_of_range",
          description: `Criterion ${criterion} is outside 1..${criteriaCount}; the task has ${criteriaCount} acceptance criteria.`,
        });
      }
    }
  } else {
    // Without planned criteria the review's own words are the only record of what it judged.
    for (const check of review.acceptance) {
      if (check.requirement === undefined) {
        problems.push({
          rule: "requirement_missing",
          description: `Criterion ${check.criterion} has no requirement; state the criterion it checks in one sentence.`,
        });
      }
    }
  }
  // Both kinds of summary print a stated requirement in the pull request, whose gate refuses these.
  for (const check of review.acceptance) {
    if (check.requirement !== undefined && namesAiTool(check.requirement)) {
      problems.push({
        rule: "requirement_names_ai_tool",
        description: `Criterion ${check.criterion}'s requirement names an AI agent, model or provider, which Factory never publishes; restate it without that name, including in a file name, scope value or domain.`,
      });
    }
    // A criterion left to the pull request or the owner prints its evidence in the body too.
    if (!checkedInReview(check) && namesAiTool(check.evidence)) {
      problems.push({
        rule: "evidence_names_ai_tool",
        description: `Criterion ${check.criterion} is checked at ${check.checked_at === "owner" ? "the owner" : "the pull request"}, so its evidence goes in the pull request, but it names an AI agent, model or provider, which Factory never publishes; restate it without that name, including in a file name, scope value or domain.`,
      });
    }
  }
  return problems;
};

const blockingReasons = (
  review: FactoryReview,
  context: FactoryReviewContext,
): FactoryReviewBlockingReason[] => {
  const reasons: FactoryReviewBlockingReason[] = [];
  if (review.verdict === "changes-required") {
    reasons.push({ rule: "changes_required", description: "The verdict is changes-required." });
  }
  for (const finding of review.findings) {
    if (context.blockingSeverities.includes(finding.severity)) {
      const location = findingLocation(finding);
      reasons.push({
        rule: "blocking_finding",
        description: `Finding ${quote(finding.id)} is ${finding.severity} severity at ${location}.`,
      });
    }
  }
  for (const entry of review.missing_evidence) {
    reasons.push({ rule: "missing_evidence", description: `Missing evidence: ${quote(entry)}.` });
  }
  for (const check of review.acceptance) {
    if (check.status !== "verified" && checkedInReview(check)) {
      reasons.push({
        rule: "criterion_not_verified",
        description: `Criterion ${check.criterion} is ${check.status}.`,
      });
    }
  }
  // Without planned criteria (a single item), only the submitted entries are judged.
  if (context.criteriaCount !== null) {
    const covered = new Set(review.acceptance.map((check) => check.criterion));
    for (let criterion = 1; criterion <= context.criteriaCount; criterion += 1) {
      if (!covered.has(criterion)) {
        reasons.push({
          rule: "criterion_absent",
          description: `Criterion ${criterion} has no acceptance entry.`,
        });
      }
    }
  }
  return reasons;
};

const countFindings = (findings: FactoryReview["findings"]): FindingCounts => {
  const counts = { high: 0, medium: 0, low: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
};

/**
 * The findings a blocking review asks the author to fix: the required ones and those at a
 * blocking severity, or every finding when none is either. They name the review's failure in its
 * fingerprint and are what a fix-review turn lists.
 */
export const findingsToFix = (
  review: FactoryReview,
  blockingSeverities: ReadonlyArray<FactoryFindingSeverity>,
): FactoryReview["findings"] => {
  const blocking = review.findings.filter(
    (finding) => finding.required || blockingSeverities.includes(finding.severity),
  );
  return blocking.length > 0 ? blocking : review.findings;
};

/**
 * What a blocking review leaves to the owner: each unmet criterion the reviewer marked with what
 * only the owner can decide or supply (`owner_decision`), when those criteria are all that block
 * it. Undefined when anything else blocks it, or an unmet criterion is not marked.
 */
export const ownerDecisions = (
  review: FactoryReview,
  reasons: ReadonlyArray<FactoryReviewBlockingReason>,
): ReadonlyArray<string> | undefined => {
  const unmet = review.acceptance.filter(
    (check) => check.status !== "verified" && checkedInReview(check),
  );
  if (
    unmet.length === 0 ||
    reasons.some((reason) => reason.rule !== "criterion_not_verified") ||
    unmet.some((check) => check.owner_decision === undefined)
  ) {
    return undefined;
  }
  return unmet.map(
    ({ criterion, requirement, owner_decision }) =>
      `Criterion ${criterion}${requirement === undefined ? "" : ` (${requirement})`}: ${owner_decision}`,
  );
};

/**
 * Judges a decoded review. Every structural problem is reported together, so one corrected
 * retry can fix them all; evidence paths need the worktree, see `evidencePaths.ts`.
 */
export const validateReview = (
  review: FactoryReview,
  context: FactoryReviewContext,
): FactoryReviewValidation => {
  const problems = structuralProblems(review, context);
  if (problems.length > 0) return { status: "invalid", problems };
  const findings = countFindings(review.findings);
  const reasons = blockingReasons(review, context);
  return reasons.length > 0
    ? { status: "blocking", reasons, findings }
    : { status: "passing", findings };
};
