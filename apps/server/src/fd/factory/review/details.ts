import {
  FACTORY_REVIEW_DETAIL_MAX_LENGTH,
  FACTORY_REVIEW_DETAILS_MAX,
  type FactoryFindingSeverity,
  type FactoryReview,
  type FactoryReviewDetails,
} from "@t3tools/contracts/fd/factory";

const SEVERITY_ORDER: Readonly<Record<FactoryFindingSeverity, number>> = {
  high: 0,
  medium: 1,
  low: 2,
};

/** `text` within the summary's bound, cut with an ellipsis when longer, never inside a pair. */
const truncated = (text: string) => {
  if (text.length <= FACTORY_REVIEW_DETAIL_MAX_LENGTH) return text;
  let end = FACTORY_REVIEW_DETAIL_MAX_LENGTH - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end).trimEnd()}…`;
};

/** The first entries up to the cap, and how many it left out. */
const capped = <A>(entries: ReadonlyArray<A>) => ({
  kept: entries.slice(0, FACTORY_REVIEW_DETAILS_MAX),
  omitted: Math.max(0, entries.length - FACTORY_REVIEW_DETAILS_MAX),
});

/** The criteria a review stated, bounded like its details, in the order it judged them. */
export const reviewCriteria = (review: FactoryReview) =>
  capped(
    review.acceptance.flatMap(({ criterion, requirement }) =>
      requirement === undefined ? [] : [{ criterion, requirement: truncated(requirement) }],
    ),
  ).kept;

/**
 * What clients see of an accepted review, computed once since snapshots never read evidence:
 * findings, unverified criteria and missing evidence, each capped and truncated, the rest counted.
 * Blocking and required findings come first, then by severity, so the cap drops the least pressing.
 */
export const reviewDetails = (
  review: FactoryReview,
  blockingSeverities: ReadonlyArray<FactoryFindingSeverity>,
): FactoryReviewDetails => {
  const findings = capped(
    review.findings
      .map((finding) => ({
        id: finding.id,
        severity: finding.severity,
        required: finding.required,
        blocking: blockingSeverities.includes(finding.severity),
        ...(finding.repository === undefined ? {} : { repository: finding.repository }),
        file: finding.file,
        line: finding.line,
        detail: truncated(finding.detail),
      }))
      // Stable, so findings of one rank keep the reviewer's order.
      .sort(
        (left, right) =>
          Number(!(left.blocking || left.required)) - Number(!(right.blocking || right.required)) ||
          SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity],
      ),
  );
  // A criterion left to the pull request or the owner is listed whatever review found, since its
  // evidence is what they read; review did not test it, so a verified one reads as untested.
  const criteria = capped(
    review.acceptance.flatMap((check) => {
      const leftFor = check.checked_at === "review" ? undefined : check.checked_at;
      if (check.status === "verified" && leftFor === undefined) return [];
      return [
        {
          criterion: check.criterion,
          status: check.status === "verified" ? ("untested" as const) : check.status,
          detail: truncated(check.evidence),
          ...(check.owner_decision === undefined
            ? {}
            : { ownerDecision: truncated(check.owner_decision) }),
          ...(leftFor === undefined ? {} : { leftFor }),
        },
      ];
    }),
  );
  const missingEvidence = capped(review.missing_evidence.map(truncated));
  return {
    findings: findings.kept,
    criteria: criteria.kept,
    missingEvidence: missingEvidence.kept,
    omitted: {
      findings: findings.omitted,
      criteria: criteria.omitted,
      missingEvidence: missingEvidence.omitted,
    },
  };
};
