import { observeResize } from "~/lib/observeResize";

const PAGE_SCROLL_SELECTOR = "[data-settings-page-scroll]";

let following: AbortController | undefined;

function isSectionTarget(target: HTMLElement): boolean {
  return target.tagName === "SECTION" || /^H[1-6]$/.test(target.tagName);
}

/**
 * Scrolls a Settings target into its page: a section or heading to the top, where the page's
 * first content sits, and any other setting to the middle.
 */
export function scrollSettingsTargetIntoPane(
  target: HTMLElement,
  scrollTarget: HTMLElement,
  behavior: ScrollBehavior,
): void {
  const pane = target.closest<HTMLElement>(PAGE_SCROLL_SELECTOR);
  const content = pane?.firstElementChild;
  if (!pane || !content || !isSectionTarget(target)) {
    scrollTarget.scrollIntoView({ behavior, block: "center" });
    return;
  }
  // The page's own top padding keeps the heading clear of the pane's top fade.
  const inset = Number.parseFloat(getComputedStyle(content).paddingTop) || 0;
  const top =
    pane.scrollTop +
    scrollTarget.getBoundingClientRect().top -
    pane.getBoundingClientRect().top -
    inset;
  pane.scrollTo({ top, behavior });
}

/**
 * Keeps a Settings target in place while blocks around it render late and move it, until the
 * user scrolls, clicks or types in the page, or another target is opened.
 */
export function followSettingsTarget(target: HTMLElement, realign: () => void): void {
  following?.abort();
  following = undefined;
  const pane = target.closest<HTMLElement>(PAGE_SCROLL_SELECTOR);
  if (!pane) return;
  const controller = new AbortController();
  following = controller;
  const { signal } = controller;
  const stop = () => controller.abort();

  const contentOffset = () =>
    target.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
  let offset = contentOffset();
  let height = pane.scrollHeight;
  const unobserve = observeResize([...pane.children], () => {
    if (signal.aborted) return;
    // A target behind another tab has no box to follow.
    if (!target.isConnected || target.getClientRects().length === 0) {
      stop();
      return;
    }
    const nextOffset = contentOffset();
    const nextHeight = pane.scrollHeight;
    if (nextOffset === offset && nextHeight === height) return;
    offset = nextOffset;
    height = nextHeight;
    realign();
  });
  signal.addEventListener("abort", unobserve, { once: true });
  for (const type of ["wheel", "touchstart", "pointerdown"] as const) {
    pane.addEventListener(type, stop, { once: true, passive: true, signal });
  }
  window.addEventListener("keydown", stop, { once: true, capture: true, signal });
}
