import { type RefObject, useEffect, useEffectEvent } from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isEditableFocused } from "../../lib/editableFocus";
import { registerCommands } from "../../shortcuts/dispatcher";

/** Keeps its own keys while focus is in it. */
const OVERLAY =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-modal="true"], dialog[open], [data-keybinding-capture]';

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
          event.key === "Escape" &&
          !event.repeat &&
          !event.isComposing &&
          !isCommandPaletteOpen() &&
          !(event.target instanceof Element && event.target.closest(OVERLAY) !== null),
        onKeyDown: (event) => {
          event.preventDefault();
          onEscape(event);
        },
      },
    );
  }, [open]);
}

/** What opens a row: the fd rows' title, and a pull request's row button. */
const ROW_OPENER = "[data-fd-row-open], [data-pull-request-key] > button:first-child";

/** The row a list key moves to, or null when it moves nothing, as at either end. */
export function fdListKeyStep(key: string, index: number, count: number): number | null {
  const next =
    key === "ArrowDown"
      ? index + 1
      : key === "ArrowUp"
        ? index - 1
        : key === "Home"
          ? 0
          : key === "End"
            ? count - 1
            : null;
  return next === null || next < 0 || next >= count || next === index ? null : next;
}

/**
 * Up, Down, Home and End move between the page's rows, and Down leaves the search. An open item
 * follows unless the key is held, or `follow` is off for a panel that takes the focus itself.
 */
export function useFdListKeys(
  page: RefObject<HTMLElement | null>,
  { find, follow = true }: { readonly find?: () => void; readonly follow?: boolean } = {},
) {
  const finds = find !== undefined;
  const onFind = useEffectEvent(() => find?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the list's keys in the shortcut dispatcher while the page is open
  useEffect(
    () =>
      registerCommands(
        {},
        {
          when: (event) => !event.altKey && !event.shiftKey && !event.isComposing,
          onKeyDown: (event) => {
            const root = page.current;
            const { target } = event;
            if (root === null || !root.checkVisibility() || !(target instanceof Element)) {
              return false;
            }
            if (event.metaKey || event.ctrlKey) {
              if (!finds || event.key.toLowerCase() !== "f" || target.closest(OVERLAY)) {
                return false;
              }
              event.preventDefault();
              onFind();
              return true;
            }
            if (!root.contains(target)) return false;
            const fromSearch =
              event.key === "ArrowDown" && target instanceof HTMLElement && isSearchField(target);
            if (!fromSearch && !target.matches(ROW_OPENER)) return false;
            const rows = [...root.querySelectorAll<HTMLElement>(ROW_OPENER)].filter((row) =>
              row.checkVisibility(),
            );
            const next = fdListKeyStep(
              event.key,
              fromSearch ? -1 : rows.indexOf(target as HTMLElement),
              rows.length,
            );
            const row = next === null ? undefined : rows[next];
            if (row === undefined) return false;
            event.preventDefault();
            row.focus();
            const opens =
              follow && rows.some((each) => each.getAttribute("aria-current") === "true");
            if (opens && !fromSearch && !event.repeat) row.click();
            return true;
          },
        },
      ),
    [page, finds, follow],
  );
}

const isSearchField = (target: HTMLElement) =>
  target.matches('input[type="search"], input[role="searchbox"]');
