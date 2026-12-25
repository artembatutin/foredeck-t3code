import type { AgentReviewSeverity } from "@t3tools/contracts/fd/agent-review";
import type { FactoryFindingSeverity } from "@t3tools/contracts/fd/factory";

/**
 * The pull request review's severity a Factory finding is shown at, for display only: what
 * blocked the commit or is required, or is high, is Blocking; else medium is Should fix and low
 * is Nit. It never changes which findings block.
 */
export const factoryFindingSeverity = (finding: {
  readonly severity: FactoryFindingSeverity;
  readonly required: boolean;
  readonly blocking?: boolean;
}): AgentReviewSeverity =>
  finding.blocking === true || finding.required || finding.severity === "high"
    ? "blocking"
    : finding.severity === "medium"
      ? "should-fix"
      : "nit";

const ORDER: Record<AgentReviewSeverity, number> = { blocking: 0, "should-fix": 1, nit: 2 };

/** Findings in shown order, Blocking first, keeping the reviewer's order within each. */
export const factoryFindingsInOrder = <
  Finding extends Parameters<typeof factoryFindingSeverity>[0],
>(
  findings: ReadonlyArray<Finding>,
): ReadonlyArray<Finding> =>
  [...findings].sort(
    (left, right) => ORDER[factoryFindingSeverity(left)] - ORDER[factoryFindingSeverity(right)],
  );
