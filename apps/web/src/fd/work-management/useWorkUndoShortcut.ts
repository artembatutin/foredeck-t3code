import { useEffect } from "react";

import { registerCommands } from "../../shortcuts/dispatcher";
import { runLatestWorkUndo } from "./useWorkToasts";

/**
 * The `work.undo` command (mod+z by default) on the Work page: runs the most recent change's Undo
 * while it is under thirty seconds old. With none, the key goes on to other scopes and the page.
 */
export function useWorkUndoShortcut() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the Work page's undo shortcut in the shortcut dispatcher until unmount
  useEffect(
    () =>
      registerCommands(
        {
          "work.undo": (event) => {
            if (event.repeat || !runLatestWorkUndo()) return false;
            event.preventDefault();
            event.stopPropagation();
          },
        },
        // Capture, as the app shell's thread undo, which declines mod+z with nothing to undo.
        { capture: true, context: () => ({ workPage: true }) },
      ),
    [],
  );
}
