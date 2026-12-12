import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { type ComponentProps, useState } from "react";

import { Button } from "../../components/ui/button";
import { useQuietThreadShell } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { FdListRow } from "../list-rows";
import { factoryErrorText } from "./deliver";
import { FactoryFleetRowMenu } from "./FactoryFleetRowMenu";
import { FactoryMergeButton, useFactoryMerge } from "./FactoryMergePullRequest";
import { factoryMergeReference } from "./itemSection";
import { factoryEnvironment } from "./state";

/**
 * A Factory view row with the one move its delivery needs from its owner beside it: Resume, Review
 * plan (which opens the item, where the plan is decided), Merge, or opening the thread where what it
 * asks is decided. Its other moves, Stop and Cancel among them, are in `FactoryFleetRowMenu`.
 */
export function FactoryFleetListRow({
  row,
  onOpen,
  ...rowProps
}: Omit<ComponentProps<typeof FdListRow>, "onSelect" | "actions"> & {
  row: FactoryFleetRow;
  onOpen: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, waitsOnThreadId } = row;
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const resumePermitted = useAtomValue(factoryEnvironment.resume.permissionAtom(environmentId));
  const cancelPermitted = useAtomValue(factoryEnvironment.cancel.permissionAtom(environmentId));
  const resume = useAtomCommand(factoryEnvironment.resume);
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pullRequestThreadId = row.action === "merge" ? row.pullRequest?.threadId : undefined;
  const pullRequestThread = useQuietThreadShell(
    pullRequestThreadId === undefined ? null : scopeThreadRef(environmentId, pullRequestThreadId),
  );
  const merge = useFactoryMerge({
    environmentId,
    projectId: row.projectId,
    reference: factoryMergeReference({
      projectId: row.projectId,
      readyForReview: row.action === "merge",
      pullRequest: row.pullRequest,
      thread: pullRequestThread,
    }),
    delivery: { deliveryId: row.deliveryId, itemRef: row.itemRef, itemKey: row.itemKey },
  });

  const runResume = async () => {
    setResuming(true);
    setError(null);
    const result = await resume({ environmentId, input: { deliveryId: row.deliveryId } });
    setResuming(false);
    if (result._tag === "Failure") setError(factoryErrorText(result.cause));
  };

  const action =
    row.action === "resume" ? (
      <Button
        size="xs"
        disabled={resuming || !resumePermitted || !connected}
        onClick={() => void runResume()}
      >
        {resuming ? gt`Resuming…` : gt({ context: "verb" })`Resume`}
      </Button>
    ) : row.action === "review_plan" ? (
      <Button size="xs" onClick={onOpen}>
        {gt`Review plan`}
      </Button>
    ) : row.action === "decide" && waitsOnThreadId !== undefined ? (
      <Button
        size="xs"
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId, threadId: waitsOnThreadId },
          })
        }
      >
        <T>Open thread to decide</T>
      </Button>
    ) : row.action === "merge" && merge.offered ? (
      <FactoryMergeButton
        merging={merge.merging}
        disabled={merge.merging}
        onClick={merge.confirm}
      />
    ) : undefined;

  return (
    <>
      <FdListRow
        {...rowProps}
        onSelect={onOpen}
        actions={
          row.readOnly || !cancelPermitted ? (
            action
          ) : (
            <>
              {action}
              <FactoryFleetRowMenu
                row={row}
                connected={connected}
                onOpen={onOpen}
                onError={setError}
              />
            </>
          )
        }
      />
      {row.action === "merge" ? merge.dialog : null}
      {error !== null ? (
        <p className="px-3 text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}
