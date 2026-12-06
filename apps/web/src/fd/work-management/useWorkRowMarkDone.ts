import {
  runWorkUndo,
  workStatusInput,
  workStatusUndo,
  workUndoMessage,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { useGT, useMessages } from "gt-react";

import { toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { workCommands } from "./state";

/**
 * Mark done from a Work row, with the panel's toast and Undo. App-wide toasts: the row leaves its
 * group once the item is done, and its Undo must outlive it. A change the row cannot finish (a
 * stale revision, a transition to pick) opens the item with `openItem` after saying why.
 */
export function useWorkRowMarkDone(input: {
  readonly onStale: () => void;
  readonly openItem: (item: WorkItemSummary) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const setStatus = useAtomCommand(workCommands.setStatus);
  const restoreResult = useAtomCommand(workCommands.restoreResult);

  return async (environmentId: EnvironmentId, item: WorkItemSummary) => {
    const releaseId = randomUUID();
    const outcome = workWriteOutcome(
      await setStatus({
        environmentId,
        input: workStatusInput(item, { status: "done" }, { releaseId }),
      }),
    );
    switch (outcome._tag) {
      case "success": {
        const undo = workStatusUndo(item, outcome.value, releaseId);
        toastManager.add({
          type: "success",
          title: gt`${{ key: item.key }} marked done`,
          ...(undo === null
            ? {}
            : {
                actionProps: {
                  children: gt`Undo`,
                  onClick: async () => {
                    const message = workUndoMessage(
                      item.key,
                      await runWorkUndo(undo, {
                        setStatus: (status) => setStatus({ environmentId, input: status }),
                        restoreResult: (result) => restoreResult({ environmentId, input: result }),
                      }),
                      messages,
                    );
                    if (message !== null) {
                      toastManager.add({
                        type: "error",
                        title: gt`Undo not applied`,
                        description: message,
                      });
                    }
                  },
                },
              }),
        });
        return;
      }
      case "stale":
        toastManager.add({
          type: "error",
          title: gt`${{ key: item.key }} changed since it was loaded. It has been reloaded; try again.`,
        });
        input.onStale();
        return;
      case "candidates":
        toastManager.add({
          type: "error",
          title: gt`Pick how to mark ${{ key: item.key }} done in its panel.`,
        });
        input.openItem(item);
        return;
      case "failed":
        toastManager.add({
          type: "error",
          title: gt`Could not mark ${{ key: item.key }} done`,
          description: outcome.message,
        });
        return;
    }
  };
}
