import { createContext, type RefObject, useContext, useEffect, useRef } from "react";

import { anchoredToastManager, toastManager } from "../../components/ui/toast";

type WorkToast = Parameters<typeof toastManager.add>[0];

/** A toast that a later one of the same `kind` replaces while it is open, restyled by `counted`. */
export interface WorkToastRepeat {
  readonly kind: string;
  /** The changes to the toast when it stands for `count` (2 or more) of its kind. */
  readonly counted: (count: number) => Partial<WorkToast>;
}

/** The zero-height element at the bottom of the item panel that Work's toasts sit above. */
export const WorkToastAnchor = createContext<RefObject<HTMLElement | null> | null>(null);

interface OpenToast {
  readonly manager: typeof toastManager;
  readonly anchor: HTMLElement | null;
  readonly kind: string | undefined;
  readonly count: number;
}

// Shared by every caller, so repeats of a kind merge whichever Work surface raised them.
const openToasts = new Map<string, OpenToast>();

const closeToast = (id: string) => {
  const open = openToasts.get(id);
  if (open === undefined) return;
  openToasts.delete(id);
  open.manager.close(id);
};

/**
 * Puts a toast's buttons on lines under its text, which then takes the toast's full width; beside
 * the text, a few buttons squeeze it to a word per line and push the rest past the toast's edge.
 */
const stackActions = (toast: WorkToast): WorkToast =>
  toast.actionProps === undefined || toast.data?.actionLayout !== undefined
    ? toast
    : { ...toast, data: { ...toast.data, actionLayout: "stacked-end" } };

/** Closes the toasts raised above `anchor`, which would float loose once it leaves the page. */
export function closeWorkToastsAbove(anchor: HTMLElement) {
  for (const [id, open] of openToasts) if (open.anchor === anchor) closeToast(id);
}

/**
 * Raises Work's toasts above the bottom of the item panel, clear of the controls they report on,
 * and closes those when the caller unmounts; without a panel they go app-wide and stay. `anchorRef`
 * is for a caller that renders the panel itself, outside its `WorkToastAnchor`.
 */
export function useWorkToasts(anchorRef?: RefObject<HTMLElement | null>) {
  const contextAnchorRef = useContext(WorkToastAnchor);
  const added = useRef(new Set<string>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleanup only: an item's toasts and their Undo must not outlive its detail
  useEffect(() => {
    const ids = added.current;
    return () => {
      for (const id of ids) closeToast(id);
      ids.clear();
    };
  }, []);

  const add = (toast: WorkToast, repeat?: WorkToastRepeat) => {
    const anchor = (anchorRef ?? contextAnchorRef)?.current ?? null;
    const previous =
      repeat === undefined
        ? undefined
        : [...openToasts].find(([, open]) => open.kind === repeat.kind);
    const count = (previous?.[1].count ?? 0) + 1;
    if (previous !== undefined) closeToast(previous[0]);
    const shown = {
      ...stackActions(toast),
      ...(repeat !== undefined && count > 1 ? repeat.counted(count) : {}),
      onClose: () => {
        openToasts.delete(id);
        toast.onClose?.();
      },
    };
    const manager = anchor === null ? toastManager : anchoredToastManager;
    const id =
      anchor === null
        ? toastManager.add(shown)
        : anchoredToastManager.add({
            ...shown,
            positionerProps: { anchor, side: "top", align: "center" },
          });
    openToasts.set(id, { manager, anchor, kind: repeat?.kind, count });
    if (anchor !== null) added.current.add(id);
    return id;
  };

  return { add };
}
