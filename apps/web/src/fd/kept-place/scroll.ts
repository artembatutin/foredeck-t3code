import { type RefObject, useLayoutEffect } from "react";

import { observeResize } from "../../lib/observeResize";

interface Place {
  readonly top: number;
  readonly left: number;
}

const places = new Map<string, Place>();
const START: Place = { top: 0, left: 0 };
/** Past this, rows that arrive no longer move the list to where it was. */
const RESTORE_MS = 10_000;
const TAKES_OVER = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * Puts a scroll area back where it was left under `key`, then records where it goes. Its rows can
 * arrive after it does, so it follows them down until it is there, time runs out, or the user
 * scrolls; until then what it reports is not where the user left it, and is not recorded.
 */
export function keepScroll(element: HTMLElement, key: string): () => void {
  const place = places.get(key) ?? START;
  let restoring = true;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    restoring = false;
    clearTimeout(deadline);
    unwatch();
    children.disconnect();
  };
  const restore = () => {
    // Hidden, as a narrow page hides its list behind an open item: it waits to be shown.
    if (!restoring || (element.clientHeight === 0 && place !== START)) return;
    element.scrollTop = place.top;
    element.scrollLeft = place.left;
    if (
      Math.abs(element.scrollTop - place.top) <= 1 &&
      Math.abs(element.scrollLeft - place.left) <= 1
    ) {
      settle();
    } else {
      deadline ??= setTimeout(settle, RESTORE_MS);
    }
  };
  const watch = () => observeResize([...element.children], restore);
  let unwatch = watch();
  const children = new MutationObserver(() => {
    unwatch();
    unwatch = watch();
    restore();
  });
  const record = () => {
    if (restoring || element.clientHeight === 0) return;
    places.set(key, { top: element.scrollTop, left: element.scrollLeft });
  };
  children.observe(element, { childList: true });
  restore();
  element.addEventListener("scroll", record, { passive: true });
  for (const type of TAKES_OVER) element.addEventListener(type, settle, { passive: true });
  return () => {
    settle();
    element.removeEventListener("scroll", record);
    for (const type of TAKES_OVER) element.removeEventListener(type, settle);
  };
}

/** Keeps a scroll area's place under `key` for this session; no key while what it lists is unknown. */
export function useKeptScroll(ref: RefObject<HTMLElement | null>, key: string | undefined) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the scroll area's DOM back where it was left and listens to it while mounted
  useLayoutEffect(() => {
    if (ref.current === null || key === undefined) return;
    return keepScroll(ref.current, key);
  }, [ref, key]);
}
