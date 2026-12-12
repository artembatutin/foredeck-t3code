import { useAtomValue } from "@effect/atom-react";
import {
  FACTORY_CANCEL_TEXT,
  type FactoryDeliveryFamily,
  type FactoryFleetRow,
} from "@t3tools/client-runtime/fd/factory";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { ArrowUpRightIcon, EllipsisIcon } from "lucide-react";
import { useState } from "react";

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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { useAtomCommand } from "../../state/use-atom-command";
import { factoryErrorText } from "./deliver";
import { FactoryRunOnModelDialog } from "./FactoryRunOnModelDialog";
import { factoryEnvironment } from "./state";

/**
 * A fleet row's other moves, as its item's panel offers them: Stop after this stage, Run on another
 * model while its stage waits for a usage limit, Cancel delivery behind the panel's confirmation,
 * and opening its pull request, author thread and item.
 * Its row shows it only to a viewer who may cancel; a refused command is handed to `onError`.
 */
export function FactoryFleetRowMenu({
  row,
  connected,
  onOpen,
  onError,
}: {
  row: FactoryFleetRow;
  connected: boolean;
  onOpen: () => void;
  onError: (error: string | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { environmentId, deliveryId, controls } = row;
  const permitted = {
    stop: useAtomValue(factoryEnvironment.stop.permissionAtom(environmentId)),
    reject: useAtomValue(factoryEnvironment.rejectPlan.permissionAtom(environmentId)),
    runOnModel: useAtomValue(factoryEnvironment.runOnModel.permissionAtom(environmentId)),
  };
  const [choosingModel, setChoosingModel] = useState(false);
  const stop = useAtomCommand(factoryEnvironment.stop);
  const cancel = useAtomCommand(factoryEnvironment.cancel);
  const [pending, setPending] = useState<"stop" | "cancel" | null>(null);
  // What the open confirmation said cancelling ends; it closes once that is no longer so.
  const [confirming, setConfirming] = useState<FactoryDeliveryFamily | null>(null);
  const cancelling = confirming !== null && confirming === row.family && controls.cancel;
  // Adjusted during render: a confirmation that no longer holds closes and does not come back.
  if (confirming !== null && !cancelling) setConfirming(null);

  const busy = pending !== null || !connected;
  // As in the panel: a plan waiting at its gate is ended by its Reject, so Cancel is not offered too.
  const cancelOffered = controls.cancel && !(row.deliveryStatus === "waiting" && permitted.reject);
  const run = async (action: "stop" | "cancel") => {
    setPending(action);
    onError(null);
    const input = { environmentId, input: { deliveryId } };
    const result = await (action === "stop" ? stop : cancel)(input);
    setPending(null);
    if (result._tag === "Failure") onError(factoryErrorText(result.cause));
  };
  const pullRequestUrl = row.pullRequest?.url;
  const threadId = row.authorThreadId;

  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`More actions for ${{ label: row.itemKey ?? row.title }}`}
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {controls.stop && permitted.stop ? (
            <MenuItem disabled={busy} onClick={() => void run("stop")}>
              {pending === "stop" ? gt`Stopping…` : gt`Stop after this stage`}
            </MenuItem>
          ) : null}
          {row.limitedModel !== undefined && permitted.runOnModel ? (
            <MenuItem disabled={busy} onClick={() => setChoosingModel(true)}>
              <T>Run on another model</T>
            </MenuItem>
          ) : null}
          {pullRequestUrl === undefined ? null : (
            <MenuItem render={<a href={pullRequestUrl} target="_blank" rel="noreferrer" />}>
              <T>Open pull request</T>
              <ArrowUpRightIcon />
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
            <MenuItem
              variant="destructive"
              disabled={busy}
              onClick={() => setConfirming(row.family)}
            >
              {pending === "cancel" ? gt`Cancelling…` : gt`Cancel delivery`}
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
      {choosingModel ? (
        <FactoryRunOnModelDialog row={row} open onOpenChange={setChoosingModel} onError={onError} />
      ) : null}
      <AlertDialog
        open={cancelling}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Cancel the delivery of <Var>{row.itemKey ?? row.title}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {messages(FACTORY_CANCEL_TEXT[confirming ?? "single"])}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Keep it</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={!cancelling || busy}
              onClick={() => {
                if (!cancelling) return;
                setConfirming(null);
                void run("cancel");
              }}
            >
              <T>Cancel delivery</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
