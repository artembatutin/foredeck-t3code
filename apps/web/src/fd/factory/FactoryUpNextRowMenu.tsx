import { FACTORY_QUEUE_TEXT, factoryNeedsOwner } from "@t3tools/client-runtime/fd/factory";
import { workWriteOutcome } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { T, useGT, useMessages } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { useAtomCommand } from "../../state/use-atom-command";
import { removeWorkLabel, type useWorkToasts, workCommands } from "../work-management";
import { confirmFactoryDeliver } from "./confirmNeedsOwner";
import { factoryDeliverable, factoryStartRefusalText } from "./deliver";
import { useFactoryDeliverState, useFactoryStart } from "./hooks";

/**
 * An Up next row's moves: Open item, Deliver now and Remove from queue, which send what its item
 * panel's Deliver and queue toggle send; a removal offers Undo in Work's toasts. An item waiting on
 * its owner also offers to take that label off, so Factory may start it, and Deliver asks first.
 * A refused command is handed to `onError`.
 */
export function FactoryUpNextRowMenu({
  environmentId,
  projectId,
  item,
  removable,
  toasts,
  onOpen,
  onError,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  item: WorkItemSummary;
  /** Whether this session may take the item's queue label off. */
  removable: boolean;
  /** The page's, so a removal's Undo outlives the row it removed. */
  toasts: ReturnType<typeof useWorkToasts>;
  onOpen: () => void;
  onError: (error: string | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const target = { environmentId, projectId, itemRef: item.ref };
  const { destination } = useFactoryDeliverState(target);
  const start = useFactoryStart();
  const updateItem = useAtomCommand(workCommands.updateItem);
  const [pending, setPending] = useState<"deliver" | "remove" | "release" | null>(null);
  const deliverable = factoryDeliverable({ ...destination, ...target });

  const needsOwner = factoryNeedsOwner(item);
  const run = async (
    action: NonNullable<typeof pending>,
    execute: () => Promise<string | null>,
  ) => {
    setPending(action);
    onError(null);
    const failure = await execute();
    setPending(null);
    onError(failure);
  };
  const deliver = async () => {
    if (!(await confirmFactoryDeliver(item, gt`This item waits on you. Deliver anyway?`))) return;
    await run("deliver", async () => factoryStartRefusalText(await start(target), undefined));
  };
  const release = () =>
    void run("release", async () => {
      const outcome = await removeWorkLabel({
        label: FACTORY_NEEDS_OWNER_LABEL,
        title: gt`${{ key: item.key }} no longer waits on you`,
        undoLabel: gt`Undo`,
        undone: gt`Undone. ${{ key: item.key }} waits on you again`,
        changeLabels: (labels) =>
          updateItem({ environmentId, input: { ref: item.ref, labels } }).then(workWriteOutcome),
        toasts,
      });
      return outcome._tag === "failed" || outcome._tag === "stale" ? outcome.message : null;
    });
  const remove = () =>
    void run("remove", async () => {
      const outcome = await removeWorkLabel({
        label: FACTORY_AUTOPILOT_LABEL,
        title: gt`${{ key: item.key }} removed from the queue`,
        undoLabel: gt`Undo`,
        undone: gt`Undone. ${{ key: item.key }} is queued again`,
        changeLabels: (labels) =>
          updateItem({ environmentId, input: { ref: item.ref, labels } }).then(workWriteOutcome),
        toasts,
      });
      return outcome._tag === "failed" || outcome._tag === "stale" ? outcome.message : null;
    });

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`More actions for ${{ label: item.key }}`}
          />
        }
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={onOpen}>
          <T>Open item</T>
        </MenuItem>
        {deliverable ? (
          <MenuItem disabled={pending !== null} onClick={() => void deliver()}>
            {pending === "deliver" ? gt`Delivering…` : gt`Deliver now`}
          </MenuItem>
        ) : null}
        {removable && needsOwner ? (
          <MenuItem disabled={pending !== null || item.invalid !== null} onClick={release}>
            {pending === "release" ? gt`Letting Factory start it…` : gt`Let Factory start it`}
          </MenuItem>
        ) : null}
        {removable ? (
          <MenuItem disabled={pending !== null || item.invalid !== null} onClick={remove}>
            {messages(
              pending === "remove" ? FACTORY_QUEUE_TEXT.removing : FACTORY_QUEUE_TEXT.remove,
            )}
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
