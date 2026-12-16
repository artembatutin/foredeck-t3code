import { useAtomValue } from "@effect/atom-react";
import type { FactoryDeliveryFamily, FactoryFleetRow } from "@t3tools/client-runtime/fd/factory";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { useAtomCommand } from "../../state/use-atom-command";
import { CancelDeliveryDialog, FdExternalLinkIcon } from "../list-rows";
import { factoryErrorText } from "./deliver";
import { FactoryRunOnModelDialog } from "./FactoryRunOnModelDialog";
import { factoryEnvironment } from "./state";

/**
 * A fleet row's own moves, as its item's panel offers them, for the end of the row's menu.
 * `dialogs` stay mounted beside the row, since the menu closes on a click.
 */
export function useFactoryFleetRowActions({
  row,
  connected,
  onOpen,
  onError,
}: {
  row: FactoryFleetRow;
  connected: boolean;
  onOpen: () => void;
  onError: (error: string | null) => void;
}): { readonly items: ReactNode; readonly dialogs: ReactNode } {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId, deliveryId, controls } = row;
  const permitted = {
    stop: useAtomValue(factoryEnvironment.stop.permissionAtom(environmentId)),
    cancel: useAtomValue(factoryEnvironment.cancel.permissionAtom(environmentId)),
    reject: useAtomValue(factoryEnvironment.rejectPlan.permissionAtom(environmentId)),
    runOnModel: useAtomValue(factoryEnvironment.runOnModel.permissionAtom(environmentId)),
    resume: useAtomValue(factoryEnvironment.resume.permissionAtom(environmentId)),
  };
  const [choosingModel, setChoosingModel] = useState(false);
  const stop = useAtomCommand(factoryEnvironment.stop);
  const cancel = useAtomCommand(factoryEnvironment.cancel);
  const resume = useAtomCommand(factoryEnvironment.resume);
  const [pending, setPending] = useState<"stop" | "cancel" | "resume" | null>(null);
  // What the open confirmation said cancelling ends; it closes once that is no longer so.
  const [confirming, setConfirming] = useState<FactoryDeliveryFamily | null>(null);
  const cancelling = confirming !== null && confirming === row.family && controls.cancel;
  // Adjusted during render: a confirmation that no longer holds closes and does not come back.
  if (confirming !== null && !cancelling) setConfirming(null);

  const busy = pending !== null || !connected;
  // As in the panel: a plan waiting at its gate is ended by its Reject, so Cancel is not offered too.
  const cancelOffered =
    permitted.cancel &&
    !row.readOnly &&
    controls.cancel &&
    !(row.deliveryStatus === "waiting" && permitted.reject);
  const run = async (action: "stop" | "cancel" | "resume") => {
    setPending(action);
    onError(null);
    const input = { environmentId, input: { deliveryId } };
    const result = await { stop, cancel, resume }[action](input);
    setPending(null);
    if (result._tag === "Failure") onError(factoryErrorText(result.cause));
  };
  const pullRequestUrl = row.pullRequest?.url;
  const threadId = row.authorThreadId;

  return {
    items: (
      <>
        {/* Its button is Answer, so going on without an answer is here. */}
        {row.action === "answer" && controls.resume && permitted.resume ? (
          <MenuItem disabled={busy} onClick={() => void run("resume")}>
            {pending === "resume" ? gt`Resuming…` : gt`Resume without an answer`}
          </MenuItem>
        ) : null}
        {controls.stop && permitted.stop && !row.readOnly ? (
          <MenuItem disabled={busy} onClick={() => void run("stop")}>
            {pending === "stop" ? gt`Stopping…` : gt`Stop after this stage`}
          </MenuItem>
        ) : null}
        {row.limitedModel !== undefined && permitted.runOnModel && !row.readOnly ? (
          <MenuItem disabled={busy} onClick={() => setChoosingModel(true)}>
            <T>Run on another model</T>
          </MenuItem>
        ) : null}
        {pullRequestUrl === undefined ? null : (
          <MenuItem render={<a href={pullRequestUrl} target="_blank" rel="noreferrer" />}>
            <T>Open pull request</T>
            <FdExternalLinkIcon />
          </MenuItem>
        )}
        {threadId === undefined ? null : (
          <MenuItem
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: { environmentId, threadId },
              })
            }
          >
            <T>Open thread</T>
          </MenuItem>
        )}
        <MenuItem onClick={onOpen}>
          <T>Open item</T>
        </MenuItem>
        {cancelOffered ? (
          <MenuItem variant="destructive" disabled={busy} onClick={() => setConfirming(row.family)}>
            {pending === "cancel" ? gt`Cancelling…` : gt`Cancel delivery`}
          </MenuItem>
        ) : null}
      </>
    ),
    dialogs: (
      <>
        {choosingModel ? (
          <FactoryRunOnModelDialog
            row={row}
            open
            onOpenChange={setChoosingModel}
            onError={onError}
          />
        ) : null}
        <CancelDeliveryDialog
          open={cancelling}
          onOpenChange={(open) => {
            if (!open) setConfirming(null);
          }}
          subject={row.itemKey ?? row.title}
          family={confirming ?? "single"}
          disabled={!cancelling || busy}
          onConfirm={() => {
            if (!cancelling) return;
            setConfirming(null);
            void run("cancel");
          }}
        />
      </>
    ),
  };
}

/** A "⋯" menu of a row's own moves alone, for a row whose Work item is unread. */
export function FactoryRowMenuButton({ label, items }: { label: string; items: ReactNode }) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`More actions for ${{ label }}`}
          />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">{items}</MenuPopup>
    </Menu>
  );
}
