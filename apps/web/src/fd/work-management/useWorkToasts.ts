import { createContext, createElement, type RefObject, useContext, useEffect, useRef } from "react";

import { Spinner } from "../../components/ui/spinner";
import { anchoredToastManager, toastManager } from "../../components/ui/toast";

type BaseToast = Parameters<typeof toastManager.add>[0];

/** The least time a toast offering Undo stays open, so the owner can read it before deciding. */
const WORK_UNDO_TOAST_MS = 10_000;
/** How long the line saying what an Undo put back stays. */
const WORK_UNDONE_TOAST_MS = 2_000;
/** How long after a change the undo shortcut still reverses it, toast or not. */
const WORK_UNDO_SHORTCUT_MS = 30_000;

/**
 * The Undo a toast offers. Pressed, a spinner takes its place and the toast stays until `run`
 * returns; then it closes, and `undone` replaces it if the Undo was applied.
 */
export interface WorkToastUndo {
  /** The button's text. */
  readonly label: string;
  /** Says what was undone, such as "Undone. fd-1 is back in Backlog". */
  readonly undone: string;
  /** Writes the Undo; false when it was not applied, which the caller has already reported. */
  readonly run: () => Promise<boolean>;
}

type WorkToast = BaseToast & {
  /** It offers Undo as its action and stays at least `WORK_UNDO_TOAST_MS`. */
  readonly undo?: WorkToastUndo;
  /** Its timer starts once this settles, such as when the board has stopped scrolling to the card. */
  readonly holdUntil?: Promise<unknown>;
};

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

// The Undo of the most recent change, kept past its toast for the undo shortcut.
let latestUndo: { readonly run: () => void; readonly expiresAt: number } | null = null;

const rememberUndo = (run: () => void) => {
  latestUndo = { run, expiresAt: Date.now() + WORK_UNDO_SHORTCUT_MS };
};
const forgetUndo = (run: () => void) => {
  if (latestUndo?.run === run) latestUndo = null;
};

/** Runs the most recent change's Undo if it is under thirty seconds old; false when there is none. */
export function runLatestWorkUndo(): boolean {
  const latest = latestUndo;
  if (latest === null || Date.now() >= latest.expiresAt) return false;
  latest.run();
  return true;
}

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
const stackActions = (toast: BaseToast): BaseToast =>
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

  const add = (toast: WorkToast, repeat?: WorkToastRepeat): string => {
    const anchor = (anchorRef ?? contextAnchorRef)?.current ?? null;
    const previous =
      repeat === undefined
        ? undefined
        : [...openToasts].find(([, open]) => open.kind === repeat.kind);
    const count = (previous?.[1].count ?? 0) + 1;
    if (previous !== undefined) closeToast(previous[0]);
    const { undo, holdUntil, ...rest } = {
      ...toast,
      ...(repeat !== undefined && count > 1 ? repeat.counted(count) : {}),
    };
    const timeout =
      undo !== undefined && rest.timeout === undefined ? WORK_UNDO_TOAST_MS : rest.timeout;
    const runUndo = () => {
      forgetUndo(runUndo);
      if (undo === undefined) return;
      // A disabled spinner in its place, so the Undo cannot be pressed again while written.
      if (openToasts.has(id))
        manager.update(id, {
          timeout: 0,
          actionProps: { children: createElement(Spinner, { size: "xs" }), disabled: true },
        });
      const settle = (applied: boolean) => {
        closeToast(id);
        if (applied) add({ type: "success", title: undo.undone, timeout: WORK_UNDONE_TOAST_MS });
      };
      void undo.run().then(settle, () => settle(false));
    };
    const laidOut = stackActions(
      undo === undefined
        ? rest
        : { ...rest, actionProps: { children: undo.label, onClick: runUndo } },
    );
    const shown = {
      ...laidOut,
      // Sliding in from the window's edge, a toast showed its text before its buttons.
      data: { ...laidOut.data, fadeIn: true },
      ...(timeout === undefined ? {} : { timeout }),
      ...(holdUntil === undefined ? {} : { timeout: 0 }),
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
    if (undo !== undefined) rememberUndo(runUndo);
    if (anchor !== null) added.current.add(id);
    // `update` with `timeout` starts a fresh timer; undefined takes the provider's default.
    const start = () => {
      if (openToasts.has(id)) manager.update(id, { timeout });
    };
    void holdUntil?.then(start, start);
    return id;
  };

  return { add };
}
