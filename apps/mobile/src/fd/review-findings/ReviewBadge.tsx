import type { AgentReviewSeverity } from "@t3tools/contracts/fd/agent-review";
import { useGT } from "gt-react-native";

import { StatusPill } from "../../components/StatusPill";

/** What a review badge says: red stops the change, amber asks for one, green passed it. */
export type ReviewTone = "blocking" | "warning" | "success" | "neutral";

const TONES = {
  blocking: ["bg-danger", "text-danger-foreground"],
  warning: ["bg-warning", "text-warning-foreground"],
  success: ["bg-adaptive-emerald-500-a12-a16", "text-adaptive-emerald-700-300"],
  neutral: ["bg-subtle", "text-foreground-secondary"],
} as const satisfies Record<ReviewTone, readonly [string, string]>;

const SEVERITY_TONE = {
  blocking: "blocking",
  "should-fix": "warning",
  nit: "neutral",
} as const satisfies Record<AgentReviewSeverity, ReviewTone>;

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
  const [pillClassName, textClassName] = TONES[tone];
  return (
    <StatusPill
      label={label}
      size="compact"
      pillClassName={pillClassName}
      textClassName={textClassName}
    />
  );
}

export function SeverityBadge({ severity }: { readonly severity: AgentReviewSeverity }) {
  const label = useSeverityLabel();
  return <ReviewBadge tone={SEVERITY_TONE[severity]} label={label(severity)} />;
}
