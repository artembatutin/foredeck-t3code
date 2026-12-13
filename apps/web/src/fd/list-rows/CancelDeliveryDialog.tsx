import {
  FACTORY_CANCEL_TEXT,
  type FactoryDeliveryFamily,
} from "@t3tools/client-runtime/fd/factory";
import { T, useGT, useMessages, Var } from "gt-react";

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
import { FD_DIALOG_BUTTON_SIZE } from "./kit";

/**
 * The one confirmation before a Factory delivery is cancelled, saying what cancelling it ends.
 * `family` is null while that is still being read; it cannot be confirmed until known.
 */
export function CancelDeliveryDialog({
  open,
  onOpenChange,
  subject,
  family,
  disabled = false,
  onConfirm,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The item's key or title. */
  readonly subject: string;
  readonly family: FactoryDeliveryFamily | null;
  readonly disabled?: boolean;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>
              Cancel the delivery of <Var>{subject}</Var>?
            </T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            {family === null
              ? gt`Checking what cancelling it ends…`
              : messages(FACTORY_CANCEL_TEXT[family])}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button size={FD_DIALOG_BUTTON_SIZE} variant="outline" />}>
            <T>Keep it</T>
          </AlertDialogClose>
          <Button
            size={FD_DIALOG_BUTTON_SIZE}
            variant="destructive"
            disabled={disabled || family === null}
            onClick={onConfirm}
          >
            <T>Cancel delivery</T>
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
