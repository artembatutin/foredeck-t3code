import { useLocation } from "@tanstack/react-router";

const MAX_ENTRIES = 50;
const scrollTops = new Map<string, number>();

/**
 * Where the Factory page was scrolled, per history entry, for this session: going back to Factory
 * (closing an item it opened, or the browser's Back) lands where it was; a new visit starts at top.
 */
export function useFactoryPageScroll() {
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  return {
    restore: (element: HTMLElement | null) => {
      if (element === null || entry === undefined) return;
      element.scrollTop = scrollTops.get(entry) ?? 0;
    },
    onScroll: (event: { readonly currentTarget: HTMLElement }) => {
      if (entry === undefined) return;
      scrollTops.delete(entry);
      scrollTops.set(entry, event.currentTarget.scrollTop);
      if (scrollTops.size > MAX_ENTRIES) scrollTops.delete(scrollTops.keys().next().value!);
    },
  };
}
