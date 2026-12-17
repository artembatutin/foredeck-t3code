import { useEffect, useEffectEvent } from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isEditableFocused } from "../../lib/editableFocus";
import { registerCommands } from "../../shortcuts/dispatcher";

/**
 * Escape closes the item open beside a list before the page's own Escape leaves the page. In a
 * field of that panel it leaves the field only, so a half-written comment stays on screen.
 */
export function useFdEscapeClosesPanel(close: (() => void) | null) {
  const open = close !== null;
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    const { target } = event;
    if (target instanceof HTMLElement && isEditableFocused(target) && !isSearchField(target)) {
      target.blur();
      return;
    }
    close?.();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds an Escape scope in the shortcut dispatcher while the panel is open
  useEffect(() => {
    if (!open) return;
    return registerCommands(
      {},
      {
        when: (event) =>
          event.key === "Escape" && !event.repeat && !event.isComposing && !isCommandPaletteOpen(),
        onKeyDown: (event) => {
          event.preventDefault();
          onEscape(event);
        },
      },
    );
  }, [open]);
}

const isSearchField = (target: HTMLElement) =>
  target instanceof HTMLInputElement && target.type === "search";
