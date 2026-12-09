import type { PullRequestReviewVerdict } from "@t3tools/contracts";
import type { AgentReviewSeverity } from "@t3tools/contracts/fd/agent-review";
import { useGT } from "gt-react-native";

export function useVerdictLabel() {
  const gt = useGT();
  return (verdict: PullRequestReviewVerdict) =>
    verdict === "approve"
      ? gt({ context: "a review verdict" })`Approve`
      : verdict === "request-changes"
        ? gt({ context: "a review verdict" })`Request changes`
        : gt({ context: "a review verdict" })`Comment`;
}

export function useSeverityLabel() {
  const gt = useGT();
  return (severity: AgentReviewSeverity) =>
    severity === "blocking"
      ? gt({ context: "a review concern's severity" })`Blocking`
      : severity === "should-fix"
        ? gt({ context: "a review concern's severity" })`Should fix`
        : gt({ context: "a review concern's severity" })`Nit`;
}

export const SEVERITY_TEXT: Record<AgentReviewSeverity, string> = {
  blocking: "text-danger-foreground",
  "should-fix": "text-warning-foreground",
  nit: "text-foreground-muted",
};
