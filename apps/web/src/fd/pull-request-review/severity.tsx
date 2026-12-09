import type { AgentReviewSeverity } from "@t3tools/contracts/fd/agent-review";
import { useGT } from "gt-react";

import { Badge } from "../../components/ui/badge";

const SEVERITY_VARIANT = {
  blocking: "error",
  "should-fix": "warning",
  nit: "outline",
} as const;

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

export function SeverityBadge({ severity }: { readonly severity: AgentReviewSeverity }) {
  const label = useSeverityLabel();
  return <Badge variant={SEVERITY_VARIANT[severity]}>{label(severity)}</Badge>;
}
