import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import {
  factoryRepositoriesInMergeOrder,
  type FactoryRepositoryRow,
} from "@t3tools/client-runtime/fd/factory";
import type { FactoryDeliveryId } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { canPerformPullRequestAction } from "@t3tools/client-runtime/pull-request-actions";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { select, useGT, mSource as resolveMessage } from "gt-react-native";
import { useRef, useState } from "react";
import { Alert } from "react-native";

import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import {
  mergeMethodKind,
  resolveMergeMethod,
} from "../../features/pull-requests/pullRequestActions";
import { PullRequestGlyph } from "../../features/pull-requests/pullRequestGlyphs";
import { useEnvironmentServerConfig } from "../../state/entities";
import { mobilePreferencesAtom } from "../../state/preferences";
import { composerPullRequests } from "../../state/pull-requests";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkReadable, workEnvironment } from "../work-management";
import { factoryEnvironment } from "./state";

/** "a", "a and b", "a, b and c". */
const listed = (parts: ReadonlyArray<string>, and: string) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} ${and} ${parts.at(-1)}`;

/** What a failed command squashes to; null when it succeeded. */
const failureOf = <A, E>(result: AsyncResult.AsyncResult<A, E>) =>
  AsyncResult.isFailure(result) ? { cause: squashAtomCommandFailure(result) } : null;

/** The delivery a merge belongs to and the item it delivers. */
export interface FactoryMergeDelivery {
  readonly deliveryId: FactoryDeliveryId;
  readonly itemRef: WorkItemRef;
  readonly itemKey: string;
  /** Whether the item is read-only because its record cannot be read; it is then never marked done. */
  readonly invalid: boolean;
  /**
   * Each repository of its workspace, for a delivery across several: Factory then merges every
   * open pull request, in the project's order and none unless all can, instead of the host merging
   * the one shown. Absent for a project of one repository.
   */
  readonly repositories?: ReadonlyArray<FactoryRepositoryRow>;
}

export interface FactoryMerge {
  /** Whether Merge is offered: this device may merge, the host allows it, or it is under way. */
  readonly offered: boolean;
  readonly merging: boolean;
  /** The last merge's failure, until Merge is pressed again. */
  readonly error: string | null;
  readonly confirm: () => void;
}

/**
 * Merging a delivery's pull request as web does: offered with the merge grant while the host allows
 * it, confirmed and pinned to the head the confirmation opened on. Factory is first asked to mark the
 * item done on merge where it can; once merged, the delivery is done and would refuse that ask.
 * A delivery across several repositories is merged by Factory, every pull request together.
 */
export function useFactoryMerge(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly reference: PullRequestRef | null;
  readonly delivery: FactoryMergeDelivery | null;
}): FactoryMerge {
  const gt = useGT();
  const { environmentId, projectId, reference, delivery } = input;
  const permitted = useAtomValue(composerPullRequests.runAction.permissionAtom(environmentId));
  const runAction = useAtomCommand(composerPullRequests.runAction, { reportFailure: false });
  const closeItemOnMerge = useAtomCommand(factoryEnvironment.closeItemOnMerge, {
    reportFailure: false,
  });
  const closePermitted = useAtomValue(
    factoryEnvironment.closeItemOnMerge.permissionAtom(environmentId),
  );
  const mergeThroughFactory = useAtomCommand(factoryEnvironment.merge, { reportFailure: false });
  const factoryMergePermitted = useAtomValue(
    factoryEnvironment.merge.permissionAtom(environmentId),
  );
  const workReadable = useWorkReadable(environmentId);
  const several = delivery?.repositories !== undefined;
  const asked =
    (several ? factoryMergePermitted : permitted) && reference !== null && delivery !== null;
  const sources = useEnvironmentQuery(
    asked && workReadable
      ? workEnvironment.sources({ environmentId, input: { projectId, includeDisconnected: false } })
      : null,
  );
  const target =
    reference === null
      ? null
      : {
          environmentId,
          input: {
            projectId: reference.projectId,
            repository: reference.repository,
            number: reference.number,
            ...(reference.host ? { host: reference.host } : {}),
          },
        };
  const { data: settings } = useEnvironmentQuery(
    asked && several ? factoryEnvironment.settings({ environmentId, input: { projectId } }) : null,
  );
  // Those Factory merges, in the order it merges them; the ones merged before are left alone.
  const toMerge =
    delivery?.repositories === undefined
      ? []
      : factoryRepositoriesInMergeOrder(delivery.repositories, settings?.repositoryMergeOrder ?? [])
          .filter(({ state }) => state === "open")
          .map(({ name, key }) => name ?? key);
  const { data: detail } = useEnvironmentQuery(
    asked && target !== null ? composerPullRequests.detail(target) : null,
  );
  const preferences = useAtomValue(mobilePreferencesAtom);
  const serverSettings = useEnvironmentServerConfig(environmentId)?.settings;
  const [merging, setMerging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);

  const mergeable = asked && detail !== null && canPerformPullRequestAction(detail, "merge");
  const method =
    detail === null
      ? undefined
      : resolveMergeMethod(
          detail,
          null,
          serverSettings
            ? resolveProjectSettings(serverSettings, projectId).settings.pullRequestMergeMethod
            : null,
          AsyncResult.isSuccess(preferences) ? preferences.value.pullRequestMergeMethod : undefined,
        );
  const source = sources.data?.sources.find(
    (found) => delivery !== null && found.sourceId === delivery.itemRef.sourceId,
  );
  const marksDone =
    delivery !== null &&
    !delivery.invalid &&
    closePermitted &&
    source?.capabilities.statuses.includes("done") === true;

  const merge = async (headSha: string | undefined) => {
    if (pending.current || target === null || delivery === null || method === undefined) return;
    pending.current = true;
    setMerging(true);
    setError(null);
    // A refused ask leaves the item waiting on its owner; the merge still goes ahead.
    if (marksDone) {
      await closeItemOnMerge({ environmentId, input: { deliveryId: delivery.deliveryId } });
    }
    const failure = several
      ? failureOf(
          await mergeThroughFactory({ environmentId, input: { deliveryId: delivery.deliveryId } }),
        )
      : failureOf(
          await runAction({
            ...target,
            input: {
              ...target.input,
              action: "merge",
              mergeMethod: method,
              ...(headSha ? { expectedHeadSha: headSha } : {}),
            },
          }),
        );
    pending.current = false;
    setMerging(false);
    if (failure !== null) {
      const cause = failure.cause;
      setError(
        cause instanceof Error
          ? (errorDisplayMessage(cause, resolveMessage) ?? cause.message)
          : gt`Try again.`,
      );
    }
  };

  const confirm = () => {
    if (!mergeable || detail === null || method === undefined || delivery === null) return;
    // The alert merges the head it was opened on; a head that moved since is refused.
    const headSha = detail.headSha;
    const number = detail.number;
    const key = delivery.itemKey;
    if (several) {
      const repositories = listed(
        toMerge,
        gt({ context: "joins the last two names of a list" })`and`,
      );
      Alert.alert(
        gt`Merge every pull request of this delivery?`,
        marksDone
          ? gt`Factory merges ${{ repositories }} in that order, none unless all can, and marks ${{ key }} done when they land.`
          : gt`Factory merges ${{ repositories }} in that order, and none unless all can.`,
        [
          { text: gt`Cancel`, style: "cancel" },
          {
            text: gt({ context: "verb, merges a pull request" })`Merge`,
            onPress: () => void merge(headSha),
          },
        ],
      );
      return;
    }
    Alert.alert(
      gt`Merge pull request #${{ number }}?`,
      marksDone
        ? gt`Merges #${{ number }} using ${select(
            { method: mergeMethodKind(method) },
            {
              merge: "merge",
              squash: "squash",
              rebase: "rebase",
              fastForward: "fast-forward",
              other: "merge",
            },
          )} and marks ${{ key: delivery.itemKey }} done when the merge lands.`
        : gt`This merges #${{ number }} using ${select(
            { method: mergeMethodKind(method) },
            {
              merge: "merge",
              squash: "squash",
              rebase: "rebase",
              fastForward: "fast-forward",
              other: "merge",
            },
          )}.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt({ context: "verb, merges a pull request" })`Merge`,
          onPress: () => void merge(headSha),
        },
      ],
    );
  };

  return { offered: merging || mergeable, merging, error, confirm };
}

/** A delivery's Merge with its last failure under it; nothing while Merge is not offered. */
export function FactoryMergeButton({
  merge,
  disabled,
}: {
  readonly merge: FactoryMerge;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  if (!merge.offered) return null;
  return (
    <>
      <Button
        fullWidth
        tone="primary"
        icon={PullRequestGlyph.merged}
        label={merge.merging ? gt`Merging…` : gt({ context: "verb, merges a pull request" })`Merge`}
        loading={merge.merging}
        disabled={disabled || merge.merging}
        onPress={merge.confirm}
      />
      {merge.error === null ? null : <ErrorBanner message={merge.error} />}
    </>
  );
}
