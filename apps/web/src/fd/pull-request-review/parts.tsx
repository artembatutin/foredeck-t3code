import { projectCommitUrl } from "@t3tools/client-runtime/change-request-links";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PullRequestReviewVerdict } from "@t3tools/contracts/pullRequest";
import type {
  AgentReviewConcern,
  AgentReviewProposal,
  AgentReviewWriteResult,
} from "@t3tools/contracts/fd/agent-review";
import { useNavigate } from "@tanstack/react-router";
import { mSource, T, useGT } from "gt-react";

import { useOpenLink } from "../../browser/useOpenLink";
import { Button } from "../../components/ui/button";
import { useProject } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { shortSha } from "./logic";
export { SEVERITIES, SeverityBadge, useSeverityLabel } from "../review-findings";
import { rememberWrittenProposal } from "./drafts";

/**
 * Where a concern went: a posted one links to its host comment, a fixing one to its thread and a
 * fixed one to its commit. A proposed one shows nothing.
 */
export function ConcernState({
  threadRef,
  proposal,
  concern,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly proposal: AgentReviewProposal;
  readonly concern: AgentReviewConcern;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const openLink = useOpenLink(threadRef);
  const project = useProject(
    scopeProjectRef(threadRef.environmentId, proposal.pullRequest.projectId),
  );
  const state = concern.state;
  switch (state.type) {
    case "proposed":
      return null;
    case "discarded":
      return (
        <span className="shrink-0 text-muted-foreground">
          <T>Discarded</T>
        </span>
      );
    case "posted":
      return (
        <Button
          size="xs"
          variant="link"
          onClick={(event) => void openLink(state.url, { event }).catch(console.error)}
        >
          <T>Posted</T>
        </Button>
      );
    case "fixing":
      return (
        <Button
          size="xs"
          variant="link"
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(
                scopeThreadRef(threadRef.environmentId, state.threadId),
              ),
            })
          }
        >
          <T>Fixing</T>
        </Button>
      );
    case "fixed": {
      const url = projectCommitUrl(project?.repositoryIdentity, state.commit);
      const label = gt`Fixed in ${{ commit: shortSha(state.commit) }}`;
      return url === null ? (
        <span className="shrink-0 font-mono text-muted-foreground">{label}</span>
      ) : (
        <Button
          size="xs"
          variant="link"
          onClick={(event) => void openLink(url, { event }).catch(console.error)}
        >
          {label}
        </Button>
      );
    }
  }
}

export function useVerdictLabel() {
  const gt = useGT();
  return (verdict: PullRequestReviewVerdict) =>
    verdict === "approve"
      ? gt({ context: "a review verdict" })`Approve`
      : verdict === "request-changes"
        ? gt({ context: "a review verdict" })`Request changes`
        : gt({ context: "a review verdict" })`Comment`;
}

/** A write's answer: the new proposal, or what to tell the owner. */
export function useReviewWrite(threadRef: ScopedThreadRef) {
  const gt = useGT();
  return (result: AtomCommandResult<AgentReviewWriteResult | AgentReviewProposal, unknown>) => {
    if (result._tag === "Success") {
      const written = "stale" in result.value ? result.value.proposal : result.value;
      rememberWrittenProposal(threadRef.environmentId, written);
      if ("stale" in result.value && result.value.stale)
        return gt`The review changed before your change reached it. Check the new review and try again.`;
      return null;
    }
    if (isAtomCommandInterrupted(result)) return null;
    return (
      thrownErrorMessage(squashAtomCommandFailure(result), mSource) ??
      gt`The review request failed.`
    );
  };
}
