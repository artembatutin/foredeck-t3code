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
import type { FactoryFleetSection } from "./FactoryFleetSections";
import { FactoryMergeButton, useFactoryMerge } from "./FactoryMergePullRequest";
import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { factoryFleetRowBadge } from "./fleetView";
import { factoryMergeReference } from "./itemSection";
import { factoryEnvironment } from "./state";
import { FdInlineError } from "../states";

/**
 * A Factory view row with its status and the one move its delivery needs from its owner together at
 * its right: Resume, Review plan (which opens the item, where the plan is decided), Merge, or
 * opening the thread where what it asks is decided. Its other moves, Stop and Cancel among them, are
 * in `FactoryFleetRowMenu`, last. In an `FdListRowGrid` these line up down the list.
 */
export function FactoryFleetListRow({
  row,
  section,
  onOpen,
  ...rowProps
}: Omit<ComponentProps<typeof FdListRow>, "onSelect" | "actions" | "aside" | "status"> & {
  row: FactoryFleetRow;
  /** The heading the row is under, whose word its badge does not repeat. */
  section: FactoryFleetSection;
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

  const badge = factoryFleetRowBadge(row, section);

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
        aside={{
          status: badge === null ? undefined : <FactoryStatusBadge presentation={badge} />,
          move: action,
          menu:
            row.readOnly || !cancelPermitted ? undefined : (
              <FactoryFleetRowMenu
                row={row}
                connected={connected}
                onOpen={onOpen}
                onError={setError}
              />
            ),
        }}
      />
      {row.action === "merge" ? merge.dialog : null}
      {error !== null ? (
        <FdInlineError className="col-span-full px-3">{error}</FdInlineError>
      ) : null}
    </>
  );
}
