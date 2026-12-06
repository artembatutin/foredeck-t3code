import { createContext, type RefObject, useContext, useEffect, useRef } from "react";

import { anchoredToastManager, toastManager } from "../../components/ui/toast";

type WorkToast = Parameters<typeof toastManager.add>[0];

/** The zero-height element at the bottom of the item panel that Work's toasts sit above. */
export const WorkToastAnchor = createContext<RefObject<HTMLElement | null> | null>(null);

/**
 * Raises the open item's toasts above the bottom of its panel, clear of the controls they report
 * on, and closes them when the item's detail unmounts. Without a panel they go app-wide.
 */
export function useWorkToasts() {
  const anchorRef = useContext(WorkToastAnchor);
  const added = useRef(new Set<string>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleanup only: an item's toasts and their Undo must not outlive its detail
  useEffect(() => {
    const ids = added.current;
    return () => {
      for (const id of ids) anchoredToastManager.close(id);
      ids.clear();
    };
  }, []);

  const add = (toast: WorkToast) => {
    const anchor = anchorRef?.current;
    if (!anchor) return toastManager.add(toast);
    const id = anchoredToastManager.add({
      ...toast,
      positionerProps: { anchor, side: "top", align: "center" },
    });
    added.current.add(id);
    return id;
  };

  return { add };
}
