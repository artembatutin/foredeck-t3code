import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId, ProjectId, PullRequestRef } from "@t3tools/contracts";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { Atom } from "effect/reactivity";
import { T, select, useGT } from "gt-react";
import { type ComponentProps, useState } from "react";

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
import { useAtomCommand } from "../../state/use-atom-command";
import { useUiStateStore } from "../../uiStateStore";
import { factoryErrorText } from "./deliver";
import { useWorkSourceMarksDoneOnMerge } from "./hooks";
import { factoryEnvironment } from "./state";

// `<environmentId>:<deliveryId>` of each merge under way, so every surface showing that delivery's
// Merge reads Merging…, not only the one it was pressed on.
const mergingDeliveriesAtom = Atom.make<Readonly<Record<string, true>>>({}).pipe(Atom.keepAlive);

/** The delivery a merge belongs to and the item it delivers. */
export interface FactoryMergeDelivery {
  readonly deliveryId: FactoryDeliveryId;
  readonly itemRef: WorkItemRef;
  /** The item's key; undefined when its source could not be read, which offers no mark done. */
  readonly itemKey: string | undefined;
  /** Whether the item is read-only because its record cannot be read; undefined when unknown. */
  readonly invalid?: boolean | undefined;
}

/**
 * Merging a delivery's pull request from any surface: offered only while the host allows it,
 * confirmed first, pinned to the head the confirmation opened on. Where the item's source marks
 * items done as a second step and this connection may ask for it, the confirmation also offers to
 * mark the item done on merge, merging only once that request is accepted.
 */
export function useFactoryMerge(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly reference: PullRequestRef | null;
  readonly delivery: FactoryMergeDelivery | null;
}) {
  const gt = useGT();
  const { environmentId, projectId, reference, delivery } = input;
  const closeItemOnMerge = useAtomCommand(factoryEnvironment.closeItemOnMerge);
  const closeItemPermitted = useAtomValue(
    factoryEnvironment.closeItemOnMerge.permissionAtom(environmentId),
  );
  const marksDone = useWorkSourceMarksDoneOnMerge(
    environmentId,
    projectId,
    reference === null || delivery === null || delivery.itemKey === undefined
      ? null
      : delivery.itemRef.sourceId,
  );
  const markDone =
    delivery !== null &&
    delivery.itemKey !== undefined &&
    delivery.invalid !== true &&
    closeItemPermitted &&
    marksDone === true
      ? {
          itemKey: delivery.itemKey,
          request: async () => {
            const result = await closeItemOnMerge({
              environmentId,
              input: { deliveryId: delivery.deliveryId },
            });
            return result._tag === "Failure" ? factoryErrorText(result.cause) : null;
          },
        }
      : undefined;
  const mergingKey = delivery === null ? null : `${environmentId}:${delivery.deliveryId}`;
  const mergingKeys = useAtomValue(mergingDeliveriesAtom);
  const mergingElsewhere = mergingKey !== null && mergingKeys[mergingKey] === true;
  const setMergingDeliveries = useAtomSet(mergingDeliveriesAtom);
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
  const merging = pendingAction === "merge" || mergingElsewhere;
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
  const mergeNow = async () => {
    close();
    if (mergingKey === null) return perform("merge", method);
    setMergingDeliveries((keys) => ({ ...keys, [mergingKey]: true }));
    // The runner reports a failed merge itself and never rejects.
    await perform("merge", method);
    setMergingDeliveries((keys) =>
      Object.fromEntries(Object.entries(keys).filter(([key]) => key !== mergingKey)),
    );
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
    void mergeNow();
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
              : gt`Merges #${{ number }} using ${select(
                  { method: methodKey },
                  {
                    merge: "merge",
                    squash: "squash",
                    rebase: "rebase",
                    fastForward: "fast-forward",
                    other: "merge",
                  },
                )} and marks ${{ key: markDone.itemKey }} done when the merge lands.`}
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
            <Button disabled={merging} onClick={() => void mergeNow()}>
              <T context="verb, merges a pull request">Merge</T>
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                disabled={merging || marking}
                onClick={() => void mergeNow()}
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
    /** Whether Merge is offered: the host allows it, or it is under way. */
    offered: merging || mergeable,
    merging,
    confirm: () => {
      if (detail !== null && mergeable) setArmed({ head: detail.headSha });
    },
    dialog,
  };
}

/**
 * A delivery's Merge, named the same on every surface. Both labels share one grid cell, so the
 * button keeps one width whether it reads Merge or Merging….
 */
export function FactoryMergeButton({
  merging,
  ...props
}: Omit<ComponentProps<typeof Button>, "children"> & { readonly merging: boolean }) {
  const gt = useGT();
  const merge = gt({ context: "verb, merges a pull request" })`Merge`;
  const busy = gt`Merging…`;
  return (
    <Button size="xs" {...props}>
      <span className="grid">
        <span className="col-start-1 row-start-1">{merging ? busy : merge}</span>
        <span aria-hidden className="invisible col-start-1 row-start-1">
          {merging ? merge : busy}
        </span>
      </span>
    </Button>
  );
}
