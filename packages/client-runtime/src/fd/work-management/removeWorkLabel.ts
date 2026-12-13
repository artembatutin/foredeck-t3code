import type { WorkWriteOutcome } from "./writes.ts";

type LabelPatch = { add: ReadonlyArray<string>; remove: ReadonlyArray<string> };

/** A success notice offering an Undo, as each client shows one. */
export interface WorkUndoToast {
  readonly type: "success";
  readonly title: string;
  readonly undo: {
    readonly label: string;
    /** Says what the Undo put back. */
    readonly undone: string;
    /** Writes the Undo; false when it was not applied. */
    readonly run: () => Promise<boolean>;
  };
}

/**
 * Removes one label and, once the write succeeds, offers an Undo that adds back only that
 * label: a label patch names what changes, so the Undo cannot overwrite another label edit.
 */
export async function removeWorkLabel<A>(options: {
  readonly label: string;
  readonly title: string;
  readonly undoLabel: string;
  readonly undone: string;
  readonly changeLabels: (patch: LabelPatch) => Promise<WorkWriteOutcome<A>>;
  readonly toasts: { readonly add: (toast: WorkUndoToast) => unknown };
}) {
  const { label, changeLabels } = options;
  const outcome = await changeLabels({ add: [], remove: [label] });
  if (outcome._tag !== "success") return outcome;
  options.toasts.add({
    type: "success",
    title: options.title,
    undo: {
      label: options.undoLabel,
      undone: options.undone,
      run: async () => (await changeLabels({ add: [label], remove: [] }))._tag === "success",
    },
  });
  return outcome;
}
