import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId, ProjectId, PullRequestRef } from "@t3tools/contracts";
import { T, select, useGT } from "gt-react";
import { useState } from "react";

import {
  allowedPullRequestMergeMethods,
  resolvePullRequestMergeMethod,
  resolveThreadPanelPullRequestAction,
} from "../../components/pullRequest/pullRequestDetail.logic";
import {
  usePullRequestActionRunner,
  usePullRequestDefaultMergeMethodResolver,
} from "../../components/pullRequest/usePullRequestActions";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { pullRequestEnvironment } from "../../state/pullRequests";
import { useEnvironmentQuery } from "../../state/query";
import { useUiStateStore } from "../../uiStateStore";

/**
 * Merging a delivery's pull request from its Factory card, as the thread's details rail does:
 * offered only while the host says it can be merged, confirmed first, pinned to the head the
 * confirmation opened on. A null reference reads nothing and offers nothing.
 */
export function useFactoryMerge(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly reference: PullRequestRef | null;
}) {
  const gt = useGT();
  const { environmentId, projectId, reference } = input;
  const { data: detail } = useEnvironmentQuery(
    reference === null
      ? null
      : pullRequestEnvironment.detail({
          environmentId,
          input: { ...reference, allowStale: false },
        }),
  );
  // The head the open confirmation was opened on; null while it is closed.
  const [armed, setArmed] = useState<{ readonly head: string | undefined } | null>(null);
  const { pendingAction, perform } = usePullRequestActionRunner({
    environmentId,
    reference,
    headSha: armed === null ? detail?.headSha : armed.head,
    terminology: sourceControlClients.get(detail?.provider).changeRequest,
  });
  const lastSelectedMergeMethod = useUiStateStore((state) => state.pullRequestMergeMethod);
  const resolveProjectDefaultMergeMethod = usePullRequestDefaultMergeMethodResolver(
    environmentId,
    projectId,
  );
  const merging = pendingAction === "merge";
  const mergeable = reference !== null && resolveThreadPanelPullRequestAction(detail) === "merge";
  // Adjusted during render: a confirmation closes once the host no longer allows the merge.
  if (armed !== null && !mergeable) setArmed(null);
  const method = resolvePullRequestMergeMethod(
    allowedPullRequestMergeMethods(detail),
    null,
    resolveProjectDefaultMergeMethod(),
    lastSelectedMergeMethod,
  );
  const methodKey = method === "fast-forward" ? "fastForward" : method;
  const number = reference?.number ?? 0;

  const dialog = (
    <AlertDialog
      open={armed !== null && mergeable}
      onOpenChange={(open) => {
        if (!open) setArmed(null);
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{gt`Merge pull request #${{ number }}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {gt`This merges #${{ number }} using ${select(
              { method: methodKey },
              {
                merge: "merge",
                squash: "squash",
                rebase: "rebase",
                fastForward: "fast-forward",
                other: "merge",
              },
            )}.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            disabled={merging}
            onClick={() => {
              setArmed(null);
              void perform("merge", method);
            }}
          >
            <T context="verb, merges a pull request">Merge</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );

  return {
    /** Whether the card offers Merge pull request: the host allows it, or it is under way. */
    offered: merging || mergeable,
    merging,
    confirm: () => {
      if (detail !== null && mergeable) setArmed({ head: detail.headSha });
    },
    dialog,
  };
}
