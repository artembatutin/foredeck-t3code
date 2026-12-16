import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { FactoryIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import { useQuietThreadShell } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { FD_TONE_MARK, FdListRow } from "../list-rows";
import { factoryErrorText } from "./deliver";
import { FactoryRowMenuButton, useFactoryFleetRowActions } from "./FactoryFleetRowMenu";
import {
  FactoryFleetRowLine,
  FactoryFleetRowMeta,
  FactoryFleetRowReason,
} from "./FactoryFleetRowMeta";
import { FactoryItemRow } from "./FactoryItemRow";
import type { FactoryFleetSection } from "./FactoryFleetSections";
import { FactoryMergeButton, useFactoryMerge } from "./FactoryMergePullRequest";
import { FACTORY_STATUS_TONE } from "./FactoryStatusBadge";
import { type FactoryFleetMetaPart, factoryFleetRowBadge } from "./fleetView";
import { factoryMergeReference } from "./itemSection";
import { factoryEnvironment } from "./state";
import { FdInlineError } from "../states";

/**
 * A Factory view row of an active delivery: its Work item as `FactoryItemRow` draws it, the
 * delivery's state once (a word after the meta and a tone on the glyph, never a second badge), the
 * one move it needs from its owner beside it, and its other moves last in the row's menu.
 */
export function FactoryFleetListRow({
  row,
  section,
  metaParts,
  sinceTitle,
  onOpen,
}: {
  row: FactoryFleetRow;
  /** The heading the row is under, whose word the row does not repeat. */
  section: FactoryFleetSection;
  /** The delivery's own parts, from `factoryFleetRowMeta`. */
  metaParts: ReadonlyArray<FactoryFleetMetaPart>;
  /** The absolute time the elapsed part counts from. */
  sinceTitle: string;
  onOpen: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, waitsOnThreadId, askingThreadId } = row;
  const connected = useConnectedEnvironmentIds().includes(environmentId);
  const resumePermitted = useAtomValue(factoryEnvironment.resume.permissionAtom(environmentId));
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
  const actions = useFactoryFleetRowActions({ row, connected, onOpen, onError: setError });

  const badge = factoryFleetRowBadge(row, section);
  const tone = FACTORY_STATUS_TONE[row.presentation.tone];
  const stage = metaParts.find((part) => part.kind === "stage")?.text;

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
    ) : row.action === "answer" && askingThreadId !== undefined ? (
      // Opening the thread focuses its composer; the reply there resumes the delivery.
      <Button
        size="xs"
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId, threadId: askingThreadId },
          })
        }
      >
        <T>Answer</T>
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

  const below = (
    <>
      {row.action === "merge" ? merge.dialog : null}
      {actions.dialogs}
      {error !== null ? (
        <FdInlineError className="col-span-full px-3">{error}</FdInlineError>
      ) : null}
    </>
  );
  // The word its heading says is left out, and a running stage's name is said once, by the stage.
  const word = badge === null || badge.word === stage ? null : badge;
  const delivery: ReactNode = (
    <>
      {word === null ? null : (
        <span
          data-row-delivery-state=""
          className={`shrink-0 font-medium ${FD_TONE_MARK[FACTORY_STATUS_TONE[word.tone]].text}`}
        >
          {word.word}
        </span>
      )}
      <FactoryFleetRowLine parts={metaParts} stages={row.stages} sinceTitle={sinceTitle} />
      {/* A pull request waiting on its owner is named by the line under the row already. */}
      {row.pullRequest === undefined || row.pullRequestLine !== undefined ? null : (
        <a
          href={row.pullRequest.url}
          target="_blank"
          rel="noreferrer"
          className="pointer-events-auto relative z-10 shrink-0 tabular-nums underline-offset-2 hover:text-foreground hover:underline"
        >
          #{row.pullRequest.number}
        </a>
      )}
    </>
  );

  if (row.item === undefined) {
    return (
      <div role="listitem" className="col-span-full grid grid-cols-subgrid">
        <FdListRow
          glyph={<FactoryIcon aria-hidden className="size-4" />}
          reference={row.itemKey}
          title={row.title}
          meta={
            <FactoryFleetRowMeta
              parts={metaParts}
              stages={row.stages}
              sinceTitle={sinceTitle}
              line={<span className="flex min-w-0 items-center gap-1.5">{delivery}</span>}
            />
          }
          onSelect={onOpen}
          aside={{
            move: action,
            menu: <FactoryRowMenuButton label={row.itemKey ?? row.title} items={actions.items} />,
          }}
        />
        {below}
      </div>
    );
  }
  return (
    <FactoryItemRow
      environmentId={environmentId}
      projectId={row.projectId}
      item={row.item}
      tone={tone}
      delivery={delivery}
      deliveryBelow={<FactoryFleetRowReason parts={metaParts} />}
      move={action}
      renderMenuItems={() => actions.items}
      onOpen={onOpen}
      listItem={{ "data-delivery": row.key }}
    >
      {below}
    </FactoryItemRow>
  );
}
