import {
  runWorkUndo,
  WORK_STATUS_LABELS,
  workStatusInput,
  workStatusUndo,
  workUndoMessage,
  workWriteOutcome,
} from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkItemSummary } from "@t3tools/contracts/fd/work-management";
import { part, plural, useGT, useMessages } from "gt-react";
import type { RefObject } from "react";

import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { workCommands, workEnvironment } from "./state";
import { useWorkToasts } from "./useWorkToasts";
import { withStatusVersionCounts } from "./versionCounts";

/**
 * Mark done from a Work row, with the panel's toast and Undo where the panel's are. The caller owns
 * the toasts: the row leaves its group once done, and its Undo must outlive it. A change the row
 * cannot finish (a stale revision, a transition to pick) opens the item after saying why.
 */
export function useWorkRowMarkDone(input: {
  readonly onStale: () => void;
  readonly openItem: (item: WorkItemSummary) => void;
  /** The open item panel's toast anchor, rendered by the caller. */
  readonly toastAnchor: RefObject<HTMLElement | null>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const toasts = useWorkToasts(input.toastAnchor);
  const setStatus = useAtomCommand(workCommands.setStatus);
  const restoreResult = useAtomCommand(workCommands.restoreResult);
  const readDetail = useAtomQueryRunner(workEnvironment.detail, {
    refresh: true,
    reportFailure: false,
  });

  return async (environmentId: EnvironmentId, item: WorkItemSummary) => {
    const releaseId = randomUUID();
    const outcome = workWriteOutcome(
      await withStatusVersionCounts(environmentId, item, "done", () =>
        setStatus({
          environmentId,
          input: workStatusInput(item, { status: "done" }, { releaseId }),
        }),
      ),
    );
    switch (outcome._tag) {
      case "success": {
        const undo = workStatusUndo(item, outcome.value, releaseId);
        const runUndo =
          undo === null
            ? null
            : async () => {
                const undoOutcome = await withStatusVersionCounts(
                  environmentId,
                  outcome.value,
                  item.status,
                  () =>
                    runWorkUndo(undo, {
                      setStatus: (status) => setStatus({ environmentId, input: status }),
                      restoreResult: (result) => restoreResult({ environmentId, input: result }),
                      loadTransitions: async () => {
                        const read = await readDetail({ environmentId, input: { ref: item.ref } });
                        return read._tag === "Success"
                          ? { _tag: "Success" as const, value: read.value.transitions }
                          : read;
                      },
                    }),
                );
                const message = workUndoMessage(item.key, undoOutcome, messages);
                if (message !== null) {
                  toasts.add({ type: "error", title: gt`Undo not applied`, description: message });
                }
                return undoOutcome._tag === "success";
              };
        const undoneLine = gt`Undone. ${{ key: item.key }} is back in ${{ status: item.nativeStatus?.name ?? messages(WORK_STATUS_LABELS[item.status]) }}`;
        toasts.add(
          {
            type: "success",
            title: gt`${{ key: item.key }} marked done`,
            ...(runUndo === null
              ? {}
              : { undo: { label: gt`Undo`, undone: undoneLine, run: runUndo } }),
          },
          {
            kind: "work-marked-done",
            counted: (count) => ({
              title: gt`${plural({ count }, { one: part`${{ count }} item marked done`, other: part`${{ count }} items marked done` })}`,
              ...(runUndo === null
                ? {}
                : { undo: { label: gt`Undo last`, undone: undoneLine, run: runUndo } }),
            }),
          },
        );
        return;
      }
      case "stale":
        toasts.add({
          type: "error",
          title: gt`${{ key: item.key }} changed since it was loaded. It has been reloaded; try again.`,
        });
        input.onStale();
        return;
      case "candidates":
        toasts.add({
          type: "error",
          title: gt`Pick how to mark ${{ key: item.key }} done in its panel.`,
        });
        input.openItem(item);
        return;
      case "failed":
        toasts.add({
          type: "error",
          title: gt`Could not mark ${{ key: item.key }} done`,
          description: outcome.message,
        });
        return;
    }
  };
}
