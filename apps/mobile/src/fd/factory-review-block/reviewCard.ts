import type { FactoryFindingSeverity, FactoryReview } from "@t3tools/contracts/fd/factory";

const SEVERITIES: ReadonlyArray<FactoryFindingSeverity> = ["high", "medium", "low"];
const CLAMP_CHARACTERS = 280;
export const REVIEW_CLAMP_LINES = 3;

export interface FactoryReviewFindingGroup {
  readonly severity: FactoryFindingSeverity;
  readonly findings: FactoryReview["findings"];
}

/** Findings by severity, most severe first, leaving out severities with none. */
export function factoryReviewFindingGroups(
  review: FactoryReview,
): ReadonlyArray<FactoryReviewFindingGroup> {
  return SEVERITIES.flatMap((severity) => {
    const findings = review.findings.filter((finding) => finding.severity === severity);
    return findings.length > 0 ? [{ severity, findings }] : [];
  });
}

/** Whether review text is long enough to clamp behind "Show more", as the web card decides. */
export function isLongReviewText(text: string): boolean {
  return text.length > CLAMP_CHARACTERS || text.split("\n").length > REVIEW_CLAMP_LINES;
}

/** `file:line`, or the file alone when the finding concerns the whole file. */
export function factoryFindingLocation(file: string, line: number | null): string {
  return line === null ? file : `${file}:${line}`;
}
