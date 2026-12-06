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
 * Merging a delivery's pull request from its Factory card: offered only while the host allows it,
 * confirmed first, pinned to the head the confirmation opened on. With `markDone` it can also mark
 * the item done on merge, merging only once `markDone.request` answers null (no failure text).
 */
export function useFactoryMerge(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly reference: PullRequestRef | null;
  readonly markDone?:
    | { readonly itemKey: string; readonly request: () => Promise<string | null> }
    | undefined;
}) {
  const gt = useGT();
  const { environmentId, projectId, reference, markDone } = input;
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
  const [marking, setMarking] = useState(false);
  const [markFailure, setMarkFailure] = useState<string | null>(null);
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
  const close = () => {
    setArmed(null);
    setMarkFailure(null);
  };
  const mergeAndMarkDone = async (request: () => Promise<string | null>) => {
    setMarking(true);
    setMarkFailure(null);
    const failure = await request();
    setMarking(false);
    if (failure !== null) {
      setMarkFailure(failure);
      return;
    }
    close();
    void perform("merge", method);
  };

  const dialog = (
    <AlertDialog
      open={armed !== null && mergeable}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{gt`Merge pull request #${{ number }}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {markDone === undefined
              ? gt`This merges #${{ number }} using ${select(
                  { method: methodKey },
                  {
                    merge: "merge",
                    squash: "squash",
                    rebase: "rebase",
                    fastForward: "fast-forward",
                    other: "merge",
                  },
                )}.`
              : gt`This merges #${{ number }} using ${select(
                  { method: methodKey },
                  {
                    merge: "merge",
                    squash: "squash",
                    rebase: "rebase",
                    fastForward: "fast-forward",
                    other: "merge",
                  },
                )}, and marks ${{ key: markDone.itemKey }} done when the merge lands.`}
          </AlertDialogDescription>
          {markFailure === null ? null : (
            <p className="text-destructive text-sm" role="alert">
              {markFailure}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          {markDone === undefined ? (
            <Button
              disabled={merging}
              onClick={() => {
                close();
                void perform("merge", method);
              }}
            >
              <T context="verb, merges a pull request">Merge</T>
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={merging || marking}
                onClick={() => {
                  close();
                  void perform("merge", method);
                }}
              >
                <T>Merge only</T>
              </Button>
              <Button
                disabled={merging || marking}
                onClick={() => void mergeAndMarkDone(markDone.request)}
              >
                <T>Merge and mark done</T>
              </Button>
            </>
          )}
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
