import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type FactoryFleetRow,
  factoryRowState,
  type FactoryRowStateTone,
} from "@t3tools/client-runtime/fd/factory";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import { useQuietThreadShell } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdRowState, type FdTone } from "../list-rows";
import { FdInlineError } from "../states";
import { factoryErrorText } from "./deliver";
import { FactoryMergeButton, useFactoryMerge } from "./FactoryMergePullRequest";
import { FactoryPullRequestsMenu } from "./FactoryRepositoryList";
import { FactoryStageDots, FactoryStageTooltip } from "./FactoryStageStrip";
import { factoryMergeReference } from "./itemSection";
import { factoryEnvironment } from "./state";

const TONE = {
  yours: "attention",
  failed: "danger",
  working: "active",
  idle: "neutral",
} as const satisfies Record<FactoryRowStateTone, FdTone>;

/**
 * A delivery as its item's row shows it, the same on Factory's page and Work's: its state, the one
 * move it needs from its owner, and under the row the move's dialog or failure.
 */
export function useFactoryDeliveryRow({
  row,
  onOpen,
}: {
  row: FactoryFleetRow;
  /** Opens the row's item, where a plan is reviewed. */
  onOpen: () => void;
}): {
  readonly state: ReactNode;
  readonly move: ReactNode;
  readonly below: ReactNode;
  readonly connected: boolean;
  readonly setError: (error: string | null) => void;
} {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { environmentId, waitsOnThreadId, askingThreadId } = row;
  const key = row.itemKey ?? row.title;
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const resumePermitted = useAtomValue(factoryEnvironment.resume.permissionAtom(environmentId));
  const resume = useAtomCommand(factoryEnvironment.resume);
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const merges = row.action === "merge";
  const pullRequestThreadId = merges ? row.pullRequest?.threadId : undefined;
  const pullRequestThread = useQuietThreadShell(
    pullRequestThreadId === undefined ? null : scopeThreadRef(environmentId, pullRequestThreadId),
  );
  const merge = useFactoryMerge({
    environmentId,
    projectId: row.projectId,
    reference: factoryMergeReference({
      projectId: row.projectId,
      readyForReview: merges,
      pullRequest: row.pullRequest,
      thread: pullRequestThread,
    }),
    delivery: {
      deliveryId: row.deliveryId,
      itemRef: row.itemRef,
      itemKey: row.itemKey,
      invalid: row.item !== undefined && row.item.invalid !== null,
      severalRepositories: row.severalRepositories,
      repositories: row.repositories,
    },
  });

  const runResume = async () => {
    setResuming(true);
    setError(null);
    const result = await resume({ environmentId, input: { deliveryId: row.deliveryId } });
    setResuming(false);
    if (result._tag === "Failure") setError(factoryErrorText(result.cause));
  };
  // Opening the thread focuses its composer, where the reply resumes the delivery.
  const openThread = (threadId: ThreadId) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });

  const move =
    row.action === "resume" ? (
      <Button
        size="xs"
        disabled={resuming || !resumePermitted || !connected}
        aria-label={gt`Resume the delivery of ${{ key }}`}
        onClick={() => void runResume()}
      >
        {resuming ? gt`Resuming…` : gt({ context: "verb" })`Resume`}
      </Button>
    ) : row.action === "answer" && askingThreadId !== undefined ? (
      <Button size="xs" onClick={() => openThread(askingThreadId)}>
        <T>Answer</T>
      </Button>
    ) : row.action === "review_plan" ? (
      <Button size="xs" onClick={onOpen}>
        {gt`Review plan`}
      </Button>
    ) : row.action === "decide" && waitsOnThreadId !== undefined ? (
      <Button size="xs" onClick={() => openThread(waitsOnThreadId)}>
        <T>Open thread to decide</T>
      </Button>
    ) : merges && merge.offered ? (
      <FactoryMergeButton
        merging={merge.merging}
        disabled={merge.merging}
        aria-label={gt`Merge the pull request of ${{ key }}`}
        onClick={merge.confirm}
      />
    ) : null;

  const said = factoryRowState(row, messages);
  const state = (
    <FdRowState
      tone={TONE[said.tone]}
      phrase={said.phrase}
      lead={<FactoryStageDots steps={row.stages} tone={said.tone} />}
      reason={said.reason}
      link={
        row.pullRequest === undefined ||
        said.reason !== undefined ? null : row.severalRepositories ? (
          <FactoryPullRequestsMenu rows={merge.repositories} />
        ) : (
          <a
            href={row.pullRequest.url}
            target="_blank"
            rel="noreferrer"
            className="tabular-nums underline-offset-2 hover:text-foreground hover:underline"
          >
            #{row.pullRequest.number}
          </a>
        )
      }
      detail={
        row.stages.length === 0 && said.detail.length === 0 ? null : (
          <FactoryStageTooltip
            steps={row.stages}
            waitsOnOwner={said.tone === "yours"}
            lines={said.detail}
          />
        )
      }
      onPress={onOpen}
    />
  );
  const below =
    !merges && error === null ? null : (
      <>
        {merges ? merge.dialog : null}
        {error === null ? null : (
          <FdInlineError className="col-span-full px-3">{error}</FdInlineError>
        )}
      </>
    );
  return { state, move, below, connected, setError };
}
