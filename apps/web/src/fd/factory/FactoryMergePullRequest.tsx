import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  factoryRepositoriesInMergeOrder,
  type FactoryRepositoryRow,
} from "@t3tools/client-runtime/fd/factory";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import * as Atom from "effect/reactivity/Atom";
import { T, select, useGT } from "gt-react";
import { type ComponentProps, useState } from "react";

import { allowedPullRequestMergeMethods } from "@t3tools/client-runtime/pull-request-actions";
import {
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
import { useWorkToasts } from "../work-management";
import { factoryErrorText } from "./deliver";
import { useWorkSourceTakesDone } from "./hooks";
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
  /**
   * Whether it spans several repositories: Factory then merges every one of its pull requests, in
   * the project's order and none unless all can, instead of the host merging the one shown.
   */
  readonly severalRepositories?: boolean | undefined;
  /** With `severalRepositories`, each repository it changed; the merge orders them as it merges. */
  readonly repositories?: ReadonlyArray<FactoryRepositoryRow> | undefined;
}

/**
 * Merging a delivery's pull request from any surface: offered only while the host allows it,
 * confirmed first, pinned to the head the confirmation opened on. Where the item's source can mark
 * items done and this connection may ask for it, Merge first asks Factory to mark the item done when
 * the merge lands, whatever the source's close-on-merge setting; a refused ask still merges.
 */
export function useFactoryMerge(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly reference: PullRequestRef | null;
  readonly delivery: FactoryMergeDelivery | null;
}) {
  const gt = useGT();
  const toasts = useWorkToasts();
  const { environmentId, projectId, reference, delivery } = input;
  const closeItemOnMerge = useAtomCommand(factoryEnvironment.closeItemOnMerge);
  const mergeThroughFactory = useAtomCommand(factoryEnvironment.merge);
  const factoryMergePermitted = useAtomValue(
    factoryEnvironment.merge.permissionAtom(environmentId),
  );
  const several = delivery?.severalRepositories === true;
  const mergeOrder = useEnvironmentQuery(
    several ? factoryEnvironment.settings({ environmentId, input: { projectId } }) : null,
  ).data?.repositoryMergeOrder;
  const repositories = factoryRepositoriesInMergeOrder(
    delivery?.repositories ?? [],
    mergeOrder ?? [],
  );
  // What one Merge asks for, in the order Factory merges them.
  const toMerge = repositories
    .flatMap((row) =>
      row.state === "open" && row.pullRequest !== null
        ? [`${row.name ?? row.key} #${row.pullRequest.number}`]
        : [],
    )
    .join(", then ");
  const closeItemPermitted = useAtomValue(
    factoryEnvironment.closeItemOnMerge.permissionAtom(environmentId),
  );
  const takesDone = useWorkSourceTakesDone(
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
    takesDone === true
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
  const mergeable =
    reference !== null &&
    (!several || factoryMergePermitted) &&
    resolveThreadPanelPullRequestAction(detail) === "merge";
  // Adjusted during render: a confirmation closes once the host no longer allows the merge.
  if (armed !== null && !mergeable) setArmed(null);
  const method = resolvePullRequestMergeMethod(
    detail == null ? [] : allowedPullRequestMergeMethods(detail),
    null,
    resolveProjectDefaultMergeMethod(),
    lastSelectedMergeMethod,
  );
  const methodKey = method === "fast-forward" ? "fastForward" : method;
  const number = reference?.number ?? 0;
  const close = () => setArmed(null);
  const mergeNow = async () => {
    close();
    if (mergingKey === null) return perform("merge", method);
    setMergingDeliveries((keys) => ({ ...keys, [mergingKey]: true }));
    if (several && delivery !== null) {
      // Never the host's merge of the one shown, which could leave the others open.
      const result = await mergeThroughFactory({
        environmentId,
        input: { deliveryId: delivery.deliveryId },
      });
      if (result._tag === "Failure") {
        toasts.add({
          type: "error",
          title: gt`Factory did not merge this delivery's pull requests`,
          description: factoryErrorText(result.cause),
        });
      }
    } else {
      // The runner reports a failed merge itself and never rejects.
      await perform("merge", method);
    }
    setMergingDeliveries((keys) =>
      Object.fromEntries(Object.entries(keys).filter(([key]) => key !== mergingKey)),
    );
  };
  const mergeAndMarkDone = async (itemKey: string, request: () => Promise<string | null>) => {
    setMarking(true);
    const failure = await request();
    setMarking(false);
    // The merge is what was asked for; the item then waits on its owner with Mark done.
    if (failure !== null) {
      toasts.add({
        type: "error",
        title: gt`${{ key: itemKey }} will not be marked done on merge`,
        description: failure,
      });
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
          <AlertDialogTitle>
            {several
              ? gt`Merge every pull request of this delivery?`
              : gt`Merge pull request #${{ number }}?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {several
              ? markDone === undefined
                ? gt`Factory merges ${{ pullRequests: toMerge }}, in that order and none unless all can. If one fails to merge, Factory stops there and the rest stay open.`
                : gt`Factory merges ${{ pullRequests: toMerge }}, in that order and none unless all can, and marks ${{ key: markDone.itemKey }} done when they land. If one fails to merge, Factory stops there and the rest stay open.`
              : markDone === undefined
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
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button size="sm" variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          <Button
            size="sm"
            disabled={merging || marking}
            onClick={() =>
              void (markDone === undefined
                ? mergeNow()
                : mergeAndMarkDone(markDone.itemKey, markDone.request))
            }
          >
            <T context="verb, merges a pull request">Merge</T>
          </Button>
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
    /** With `severalRepositories`, each repository in the order they merge; else none. */
    repositories: several ? repositories : [],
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
