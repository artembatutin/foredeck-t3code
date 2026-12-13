import { type KeyboardEvent, useRef } from "react";

/**
 * Claims an Escape pressed in an item panel edit box, so neither the panel's own handler nor
 * the page's Escape observer closes the item. True when the key was Escape.
 */
export function consumeEditEscape(event: KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.nativeEvent.isComposing) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/**
 * The control that opens an edit. After `returnFocus`, it takes focus as it mounts again, once
 * the edit box is gone; `returning` stays true until then.
 */
export function useEditOpener() {
  const returning = useRef(false);
  return {
    attach: (node: HTMLElement | null) => {
      if (node === null || !returning.current) return;
      returning.current = false;
      node.focus();
    },
    returnFocus: () => {
      returning.current = true;
    },
    returning: () => returning.current,
  };
}
