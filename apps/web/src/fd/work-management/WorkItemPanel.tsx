import { useGT } from "gt-react";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import { RESIZABLE_WIDTH_PROPERTY, useResizableWidth } from "~/hooks/useResizableWidth";
import { observeResize } from "~/lib/observeResize";

import { closeWorkToastsAbove, WorkToastAnchor } from "./useWorkToasts";

export const WORK_ITEM_PANEL_WIDTH_KEY = "t3code:work-item-panel-width";
export const WORK_ITEM_PANEL_DEFAULT_WIDTH = 512;
/** Keeps the item's chip row on one or two lines. */
export const WORK_ITEM_PANEL_MIN_WIDTH = 384;
/** What the list or board beside the panel keeps. */
export const WORK_LIST_MIN_WIDTH = 448;
const KEYBOARD_STEP = 16;

/** The row the panel sits in; the caller may wrap the panel in a `display: contents` element. */
function panelRow(panel: HTMLElement): HTMLElement | null {
  let row = panel.parentElement;
  while (row !== null && getComputedStyle(row).display === "contents") row = row.parentElement;
  return row;
}

/**
 * The open item's column; a flex column so the detail's aside shrinks to it and scrolls. Its left
 * edge resizes it, and the width is remembered for the app. It takes the full width of a narrow
 * `@container/work` ancestor, the Work area, and offers no edge there. `toastAnchor` lets the
 * caller raise its own toasts above the panel, where the item's are.
 */
export function WorkItemPanel({
  children,
  toastAnchor: callerAnchor,
}: {
  readonly children: ReactNode;
  readonly toastAnchor?: RefObject<HTMLDivElement | null>;
}) {
  const gt = useGT();
  const ownAnchor = useRef<HTMLDivElement>(null);
  const toastAnchor = callerAnchor ?? ownAnchor;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleanup only: toasts above the panel must not outlive it
  useEffect(() => {
    const anchor = toastAnchor.current;
    return () => {
      if (anchor !== null) closeWorkToastsAbove(anchor);
    };
  }, [toastAnchor]);
  const [maxWidth, setMaxWidth] = useState(WORK_ITEM_PANEL_DEFAULT_WIDTH);
  const { width, setWidth, handlers } = useResizableWidth({
    storageKey: WORK_ITEM_PANEL_WIDTH_KEY,
    defaultWidth: WORK_ITEM_PANEL_DEFAULT_WIDTH,
    minWidth: WORK_ITEM_PANEL_MIN_WIDTH,
    maxWidth,
    edge: "left",
  });
  return (
    <div
      ref={(panel) => {
        const row = panel === null ? null : panelRow(panel);
        if (row === null) return;
        const measure = () =>
          setMaxWidth(Math.max(WORK_ITEM_PANEL_MIN_WIDTH, row.clientWidth - WORK_LIST_MIN_WIDTH));
        measure();
        return observeResize(row, measure);
      }}
      className="relative flex w-(--resizable-width) min-h-0 shrink-0 flex-col border-l @max-[52rem]/work:w-full @max-[52rem]/work:border-l-0"
      style={{ [RESIZABLE_WIDTH_PROPERTY]: `${width}px` } as CSSProperties}
    >
      <div
        role="separator"
        aria-label={gt`Resize item panel`}
        aria-orientation="vertical"
        aria-valuenow={width}
        aria-valuemin={WORK_ITEM_PANEL_MIN_WIDTH}
        aria-valuemax={maxWidth}
        tabIndex={0}
        className="group absolute inset-y-0 left-0 z-40 w-1 cursor-col-resize touch-none select-none outline-none any-pointer-coarse:w-2 @max-[52rem]/work:hidden"
        {...handlers}
        onDoubleClick={() => setWidth(WORK_ITEM_PANEL_DEFAULT_WIDTH)}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const step = { ArrowLeft: KEYBOARD_STEP, ArrowRight: -KEYBOARD_STEP }[event.key];
          if (step === undefined) return;
          event.preventDefault();
          event.stopPropagation();
          setWidth(width + step);
        }}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 w-px -translate-x-1/2 bg-transparent transition-colors duration-150 group-hover:bg-primary/60 group-focus-visible:bg-primary/60 group-active:bg-primary/60"
        />
      </div>
      <WorkToastAnchor value={toastAnchor}>{children}</WorkToastAnchor>
      {/* mt-auto keeps the anchor at the panel's bottom edge when the item is shorter than the panel. */}
      <div ref={toastAnchor} aria-hidden className="mt-auto h-0 shrink-0" />
    </div>
  );
}
