import type { AgentReviewSeverity } from "@t3tools/contracts/fd/agent-review";
import { useGT } from "gt-react";

import { Badge } from "../../components/ui/badge";

/** What a review badge says: red stops the change, amber asks for one, green passed it. */
export type ReviewTone = "blocking" | "warning" | "success" | "neutral";

const TONE_VARIANT = {
  blocking: "error",
  warning: "warning",
  success: "success",
  neutral: "outline",
} as const satisfies Record<ReviewTone, string>;

const SEVERITY_TONE = {
  blocking: "blocking",
  "should-fix": "warning",
  nit: "neutral",
} as const satisfies Record<AgentReviewSeverity, ReviewTone>;

export const SEVERITIES: ReadonlyArray<AgentReviewSeverity> = ["blocking", "should-fix", "nit"];

export function useSeverityLabel() {
  const gt = useGT();
  return (severity: AgentReviewSeverity) =>
    severity === "blocking"
      ? gt({ context: "a review concern's severity" })`Blocking`
      : severity === "should-fix"
        ? gt({ context: "a review concern's severity" })`Should fix`
        : gt({ context: "a review concern's severity" })`Nit`;
}

/** The one badge every review row leads with: a severity, a verdict or a criterion's status. */
export function ReviewBadge({
  tone,
  label,
}: {
  readonly tone: ReviewTone;
  readonly label: string;
}) {
  return (
    <Badge variant={TONE_VARIANT[tone]} data-review-badge={tone}>
      {label}
    </Badge>
  );
}

export function SeverityBadge({ severity }: { readonly severity: AgentReviewSeverity }) {
  const label = useSeverityLabel();
  return <ReviewBadge tone={SEVERITY_TONE[severity]} label={label(severity)} />;
}
