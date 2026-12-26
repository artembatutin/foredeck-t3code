import type { PullRequestReviewVerdict } from "@t3tools/contracts/pullRequest";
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
